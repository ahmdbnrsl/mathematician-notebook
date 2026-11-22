import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Notebook } from '../storage';
import {
  CLIENT_SYNC_LIMITS,
  MAX_POSTGRES_INTEGER_REVISION,
  buildBootstrapSnapshotEnvelope,
  buildNextOperationPushBatch,
  canonicalizeSharedDocument,
  computeSnapshotSha256Hex,
  convertLocalNotebookToSharedDocument,
  diffNotebooksToDocumentOperations,
  encodeCanonicalSnapshotBytes,
  encodeOperationBatchBytes,
} from './syncDocumentAdapter';

function makeNotebook(overrides: Partial<Notebook> = {}): Notebook {
  return {
    id: 'local-nb-1',
    schema: 2,
    title: 'Spectral Notes',
    created: '2026-11-22T01:00:00.000Z',
    updated: '2026-11-22T02:00:00.000Z',
    revision: 3,
    cells: [
      { id: 'c1', type: 'markdown', source: '# Lemma\n\n$\\sum_{k=1}^n k$ — ∫π', order: 0 },
      { id: 'c2', type: 'markdown', source: 'Proof sketch with café & 🧮', order: 1 },
    ],
    edges: [
      { id: 'e-b', kind: 'reference', source: 'c2', target: 'c1' },
      { id: 'e-a', kind: 'data', source: 'c1', target: 'c2' },
    ],
    ...overrides,
  };
}

describe('CLOUD-01B syncDocumentAdapter', () => {
  it('converts local NotebookV2 to shared document excluding title/timestamps/revision and matches Node SHA-256 byte-for-byte', async () => {
    const nb = makeNotebook();
    const res = convertLocalNotebookToSharedDocument(nb);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Edges sorted deterministically by ID; no title/revision/timestamps present.
    expect(res.value.document.schemaVersion).toBe(2);
    expect(res.value.document.edges.map((e) => e.id)).toEqual(['e-a', 'e-b']);
    expect('title' in res.value.document).toBe(false);
    expect('revision' in res.value.document).toBe(false);

    const canonical = canonicalizeSharedDocument(res.value.document);
    expect(canonical.startsWith('{"cells":')).toBe(true);
    const bytes = encodeCanonicalSnapshotBytes(res.value.document);
    expect(bytes.byteLength).toBe(res.value.byteSize);

    // Byte-level parity with Node's crypto.createHash('sha256') used by apps/server syncDocumentEngine.ts.
    const nodeSha = createHash('sha256').update(bytes).digest('hex');
    const browserSha = await computeSnapshotSha256Hex(res.value.document);
    expect(browserSha).toBe(nodeSha);
    expect(browserSha).toMatch(/^[0-9a-f]{64}$/);

    const bootstrap = await buildBootstrapSnapshotEnvelope(nb, 'bootstrap-op-0001');
    expect(bootstrap.ok).toBe(true);
    if (!bootstrap.ok) return;
    expect(bootstrap.value.envelope.opType).toBe('document.bootstrap');
    expect(bootstrap.value.envelope.contentSha256).toBe(nodeSha);
  });

  it('enforces exact UTF-8 4 MiB snapshot byte ceiling (multi-byte Unicode measured in UTF-8 bytes, not UTF-16 length)', () => {
    // 4-byte UTF-8 emoji '🧮' has UTF-16 length 2, UTF-8 byte length 4.
    // 50 cells x 25,000 emojis = 1,250,000 emojis -> UTF-16 length per cell = 50,000 (<= 100,000),
    // total UTF-8 bytes > 5,000,000 (> 4,194,304).
    const chunk = '🧮'.repeat(25_000);
    const cells = Array.from({ length: 45 }, (_, i) => ({
      id: `c-${i}`,
      type: 'markdown' as const,
      source: chunk,
      order: i,
    }));
    const oversized = makeNotebook({ cells, edges: [] });
    const res = convertLocalNotebookToSharedDocument(oversized);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('SNAPSHOT_TOO_LARGE');
    }
  });

  it('rejects cyclic data dependency edges cleanly without mutating the local notebook', () => {
    const cyclic = makeNotebook({
      edges: [
        { id: 'e1', kind: 'data', source: 'c1', target: 'c2' },
        { id: 'e2', kind: 'data', source: 'c2', target: 'c1' },
      ],
    });
    const before = structuredClone(cyclic);
    const res = convertLocalNotebookToSharedDocument(cyclic);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('INVALID_DOCUMENT');
    expect(cyclic).toEqual(before);
  });

  it('emits ZERO document operations on title-only changes (OQ-SYNC-04) and minimal ordered ops on cell/edge mutations', () => {
    const base = makeNotebook();
    const renamed = { ...base, title: 'Renamed Local Title Only' };
    expect(diffNotebooksToDocumentOperations(base, renamed)).toEqual([]);

    let seq = 0;
    const nextId = () => `op-deterministic-${++seq}`;

    // Insert cell 3, edit cell 1, add edge c2 -> c3, remove edge e-b
    const edited: Notebook = {
      ...base,
      cells: [
        { ...base.cells[0], source: '# Updated Lemma' },
        base.cells[1],
        { id: 'c3', type: 'markdown', source: 'Corollary', order: 2 },
      ],
      edges: [
        { id: 'e-a', kind: 'data', source: 'c1', target: 'c2' },
        { id: 'e-c', kind: 'data', source: 'c2', target: 'c3' },
      ],
    };

    const ops = diffNotebooksToDocumentOperations(base, edited, nextId);
    expect(ops.map((o) => o.opType)).toEqual([
      'cell.upsert',
      'cell.upsert',
      'edge.delete',
      'edge.upsert',
    ]);
    expect(ops[0].payload).toEqual({
      cellId: 'c1',
      cellType: 'markdown',
      source: '# Updated Lemma',
    });
    expect(ops[1].payload).toEqual({
      cellId: 'c3',
      cellType: 'markdown',
      source: 'Corollary',
      insertAfterCellId: 'c2',
    });
    expect(ops[2].payload).toEqual({ edgeId: 'e-b' });
    expect(ops[3].payload).toEqual({
      edgeId: 'e-c',
      kind: 'data',
      sourceCellId: 'c2',
      targetCellId: 'c3',
    });

    // Deleting a parent cell while retaining its missing-parent edge emits ONLY cell.delete.
    const parentDeleted: Notebook = {
      ...base,
      cells: [{ ...base.cells[1], order: 0 }],
      edges: [{ id: 'e-a', kind: 'data', source: 'c1', target: 'c2' }],
    };
    const delOps = diffNotebooksToDocumentOperations(base, parentDeleted, nextId);
    expect(delOps.map((o) => o.opType)).toEqual(['edge.delete', 'cell.delete']);
  });

  it('slices pending operations strictly within 100 ops, 256 KiB UTF-8 bytes, and PostgreSQL INTEGER ceiling', () => {
    const manyOps = Array.from({ length: 120 }, (_, i) => ({
      protocolVersion: 1 as const,
      schemaVersion: 2 as const,
      clientOpId: `op-batch-${String(i).padStart(4, '0')}`,
      opType: 'cell.upsert' as const,
      payload: { cellId: 'c1', cellType: 'markdown' as const, source: `step ${i}` },
    }));

    const batch = buildNextOperationPushBatch(manyOps, 1);
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.value.operations).toHaveLength(CLIENT_SYNC_LIMITS.maxOperationsPerBatch);
    expect(batch.value.encodedByteLength).toBe(encodeOperationBatchBytes(batch.value).byteLength);
    expect(batch.value.encodedByteLength).toBeLessThanOrEqual(
      CLIENT_SYNC_LIMITS.maxOperationBatchBytes,
    );

    // Overflow guard at PostgreSQL INTEGER ceiling (2,147,483,647).
    const overflow = buildNextOperationPushBatch(manyOps.slice(0, 1), MAX_POSTGRES_INTEGER_REVISION);
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.code).toBe('REVISION_OVERFLOW');

    // Single op exceeding 256 KiB UTF-8 bytes (70,000 x 4-byte emoji = 280,000 bytes).
    const hugeOp = {
      protocolVersion: 1 as const,
      schemaVersion: 2 as const,
      clientOpId: 'op-huge-0001',
      opType: 'cell.upsert' as const,
      payload: { cellId: 'c1', cellType: 'markdown' as const, source: '🧮'.repeat(70_000) },
    };
    const tooLarge = buildNextOperationPushBatch([hugeOp], 1);
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.code).toBe('OPERATION_BATCH_TOO_LARGE');
  });
});
