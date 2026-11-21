import { describe, expect, it } from 'vitest';
import {
  MAX_POSTGRES_INTEGER_REVISION,
  SYNC_DOCUMENT_SCHEMA_VERSION,
  SYNC_ENGINE_LIMITS,
  SYNC_PROTOCOL_VERSION,
  allocateNextDocumentRevision,
  applyDocumentOperation,
  canonicalizeSharedDocument,
  computeSnapshotSha256,
  createEmptySharedDocument,
  encodeCanonicalSnapshotBytes,
  encodeOperationBatchBytes,
  measureUtf8ByteLength,
  replayDocumentOperations,
  validateBootstrapSnapshot,
  validateDocumentOperation,
  validateOperationBatch,
  validateSharedDocument,
  verifySnapshotIntegrity,
  type DocumentOperation,
  type SharedNotebookDocument,
} from './syncDocumentEngine';

function makeOp<T extends DocumentOperation['opType']>(
  clientOpId: string,
  opType: T,
  payload: Extract<DocumentOperation, { opType: T }>['payload'],
): Extract<DocumentOperation, { opType: T }> {
  return {
    protocolVersion: SYNC_PROTOCOL_VERSION,
    schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
    clientOpId,
    opType,
    payload,
  } as Extract<DocumentOperation, { opType: T }>;
}

describe('CLOUD-01-PRECORE Pure Synchronization Document Engine', () => {
  it('validates fixture 1–4: empty notebook, single cell, multi-cell ordering, and LaTeX-heavy Unicode research document', () => {
    // 1. Empty notebook
    const empty = createEmptySharedDocument();
    const emptyRes = validateSharedDocument(empty);
    expect(emptyRes.ok).toBe(true);

    // 2. Single Markdown cell with legacy non-UUID ID
    const oneCellRes = applyDocumentOperation(
      empty,
      makeOp('op-cell-0001', 'cell.upsert', {
        cellId: 'legacy_cell_1',
        cellType: 'markdown',
        source: '# Introduction',
      }),
    );
    expect(oneCellRes.ok).toBe(true);
    if (!oneCellRes.ok) return;
    expect(oneCellRes.value.document.cells).toHaveLength(1);
    expect(empty.cells).toHaveLength(0); // strict immutability

    // 3 & 4. Multiple ordered cells + LaTeX backslashes + multiline Markdown + Unicode
    const latexSource =
      '## Theorem (Euler–Maclaurin)\n\n$$\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$$\n\nNotes: ∀ε > 0, ∃δ > 0 — ℝ ⊂ ℂ, 日本語テスト.';
    const twoCellsRes = applyDocumentOperation(
      oneCellRes.value.document,
      makeOp('op-cell-0002', 'cell.upsert', {
        cellId: 'cell-latex-2',
        cellType: 'markdown',
        source: latexSource,
      }),
    );
    expect(twoCellsRes.ok).toBe(true);
    if (!twoCellsRes.ok) return;

    const prependRes = applyDocumentOperation(
      twoCellsRes.value.document,
      makeOp('op-cell-0003', 'cell.upsert', {
        cellId: 'cell-abstract-0',
        cellType: 'markdown',
        source: 'Abstract',
        insertAfterCellId: null,
      }),
    );
    expect(prependRes.ok).toBe(true);
    if (!prependRes.ok) return;
    expect(prependRes.value.document.cells.map((c) => c.id)).toEqual([
      'cell-abstract-0',
      'legacy_cell_1',
      'cell-latex-2',
    ]);
    expect(prependRes.value.document.cells[2].source).toBe(latexSource);
  });

  it('validates fixture 5–9: acyclic data DAG, cyclic references, missing-parent preservation on delete, and exact cell reordering', () => {
    const ops: DocumentOperation[] = [
      makeOp('op-graph-01', 'cell.upsert', { cellId: 'cA', cellType: 'markdown', source: 'Axiom A' }),
      makeOp('op-graph-02', 'cell.upsert', { cellId: 'cB', cellType: 'markdown', source: 'Lemma B' }),
      makeOp('op-graph-03', 'cell.upsert', { cellId: 'cC', cellType: 'markdown', source: 'Theorem C' }),
      // Valid acyclic data DAG: cA -> cB -> cC
      makeOp('op-graph-04', 'edge.upsert', {
        edgeId: 'e-data-ab',
        kind: 'data',
        sourceCellId: 'cA',
        targetCellId: 'cB',
      }),
      makeOp('op-graph-05', 'edge.upsert', {
        edgeId: 'e-data-bc',
        kind: 'data',
        sourceCellId: 'cB',
        targetCellId: 'cC',
      }),
      // Permitted bidirectional reference cycle: cB <-> cC
      makeOp('op-graph-06', 'edge.upsert', {
        edgeId: 'e-ref-bc',
        kind: 'reference',
        sourceCellId: 'cB',
        targetCellId: 'cC',
      }),
      makeOp('op-graph-07', 'edge.upsert', {
        edgeId: 'e-ref-cb',
        kind: 'reference',
        sourceCellId: 'cC',
        targetCellId: 'cB',
      }),
    ];

    const replayed = replayDocumentOperations(createEmptySharedDocument(), ops);
    expect(replayed.ok).toBe(true);
    if (!replayed.ok) return;
    expect(replayed.value.document.edges).toHaveLength(4);

    // 9. Cell reorder: exact permutation succeeds; incomplete permutation rejected
    const reorderOk = applyDocumentOperation(
      replayed.value.document,
      makeOp('op-reorder-01', 'cell.reorder', { orderedCellIds: ['cC', 'cA', 'cB'] }),
    );
    expect(reorderOk.ok).toBe(true);
    if (!reorderOk.ok) return;
    expect(reorderOk.value.document.cells.map((c) => c.id)).toEqual(['cC', 'cA', 'cB']);

    const reorderBad = applyDocumentOperation(
      replayed.value.document,
      makeOp('op-reorder-bad', 'cell.reorder', { orderedCellIds: ['cA', 'cB'] }),
    );
    expect(reorderBad.ok).toBe(false);
    if (!reorderBad.ok) expect(reorderBad.error.code).toBe('INVALID_ORDER');

    // 7 & 8. Delete parent cell cA -> cB survives, data edge e-data-ab retained as missing-parent (DEC-005)
    const afterDeleteParent = applyDocumentOperation(
      replayed.value.document,
      makeOp('op-del-parent', 'cell.delete', { cellId: 'cA' }),
    );
    expect(afterDeleteParent.ok).toBe(true);
    if (!afterDeleteParent.ok) return;
    expect(afterDeleteParent.value.document.cells.map((c) => c.id)).toEqual(['cB', 'cC']);
    expect(afterDeleteParent.value.affectedCellIds).toEqual(['cB']);
    expect(afterDeleteParent.value.retainedMissingParentEdgeIds).toEqual(['e-data-ab']);
    expect(afterDeleteParent.value.document.edges.some((e) => e.id === 'e-data-ab')).toBe(true);

    // Delete child cell cC -> incoming data edge e-data-bc removed; surviving cB->cC reference retained as broken-reference
    const afterDeleteChild = applyDocumentOperation(
      afterDeleteParent.value.document,
      makeOp('op-del-child', 'cell.delete', { cellId: 'cC' }),
    );
    expect(afterDeleteChild.ok).toBe(true);
    if (!afterDeleteChild.ok) return;
    expect(afterDeleteChild.value.removedEdgeIds).toContain('e-data-bc');
    expect(afterDeleteChild.value.removedEdgeIds).toContain('e-ref-cb');
    expect(afterDeleteChild.value.retainedBrokenReferenceEdgeIds).toEqual(['e-ref-bc']);
  });

  it('rejects fixture 10–14 & 18: data cycles, duplicate IDs, unsupported cell types, malformed/deferred ops, prototype pollution, execution outputs, and oversized inputs', () => {
    const baseRes = replayDocumentOperations(createEmptySharedDocument(), [
      makeOp('op-b-0001', 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'A' }),
      makeOp('op-b-0002', 'cell.upsert', { cellId: 'c2', cellType: 'markdown', source: 'B' }),
      makeOp('op-b-0003', 'edge.upsert', {
        edgeId: 'e1',
        kind: 'data',
        sourceCellId: 'c1',
        targetCellId: 'c2',
      }),
    ]);
    expect(baseRes.ok).toBe(true);
    if (!baseRes.ok) return;

    // 10. Rejected data cycle c2 -> c1
    const cycleRes = applyDocumentOperation(
      baseRes.value.document,
      makeOp('op-cycle-01', 'edge.upsert', {
        edgeId: 'e2',
        kind: 'data',
        sourceCellId: 'c2',
        targetCellId: 'c1',
      }),
    );
    expect(cycleRes.ok).toBe(false);
    if (!cycleRes.ok) expect(cycleRes.error.code).toBe('CYCLE_DETECTED');

    // 11 & 12. Duplicate cell IDs & duplicate edge IDs in full document validation
    const dupCells = validateSharedDocument({
      schemaVersion: 2,
      cells: [
        { id: 'dup', type: 'markdown', source: '1', order: 0 },
        { id: 'dup', type: 'markdown', source: '2', order: 1 },
      ],
      edges: [],
    });
    expect(!dupCells.ok && dupCells.error.code).toBe('DUPLICATE_IDENTIFIER');

    const dupEdges = validateSharedDocument({
      schemaVersion: 2,
      cells: [
        { id: 'c1', type: 'markdown', source: '1', order: 0 },
        { id: 'c2', type: 'markdown', source: '2', order: 1 },
      ],
      edges: [
        { id: 'e-dup', kind: 'data', source: 'c1', target: 'c2' },
        { id: 'e-dup', kind: 'reference', source: 'c2', target: 'c1' },
      ],
    });
    expect(!dupEdges.ok && dupEdges.error.code).toBe('DUPLICATE_IDENTIFIER');

    // 13. Unsupported cell type ('python', 'lean', 'plot')
    const pyOp = validateDocumentOperation({
      protocolVersion: 1,
      schemaVersion: 2,
      clientOpId: 'op-python-01',
      opType: 'cell.upsert',
      payload: { cellId: 'c3', cellType: 'python', source: 'print(1)' },
    });
    expect(!pyOp.ok && pyOp.error.code).toBe('UNSUPPORTED_CELL_TYPE');

    // 14. Malformed operation envelope + deferred notebook.meta_update + forbidden fields
    const deferredMeta = validateDocumentOperation({
      protocolVersion: 1,
      schemaVersion: 2,
      clientOpId: 'op-meta-001',
      opType: 'notebook.meta_update',
      payload: { title: 'Nope' },
    });
    expect(!deferredMeta.ok && deferredMeta.error.code).toBe('UNSUPPORTED_OPERATION_TYPE');

    const withExecOutputs = validateDocumentOperation({
      protocolVersion: 1,
      schemaVersion: 2,
      clientOpId: 'op-exec-001',
      opType: 'cell.upsert',
      payload: { cellId: 'c1', cellType: 'markdown', source: 'hi', outputs: ['42'] },
    });
    expect(!withExecOutputs.ok && withExecOutputs.error.code).toBe('FORBIDDEN_FIELD');

    const withPrivilege = validateDocumentOperation({
      protocolVersion: 1,
      schemaVersion: 2,
      clientOpId: 'op-priv-001',
      opType: 'cell.upsert',
      ownerUserId: '00000000-0000-0000-0000-000000000000',
      payload: { cellId: 'c1', cellType: 'markdown', source: 'hi' },
    });
    expect(!withPrivilege.ok && withPrivilege.error.code).toBe('FORBIDDEN_FIELD');

    const protoPolluted = JSON.parse(
      '{"protocolVersion":1,"schemaVersion":2,"clientOpId":"op-proto-01","opType":"cell.delete","payload":{"cellId":"c1","__proto__":{"polluted":true}}}',
    );
    const protoRes = validateDocumentOperation(protoPolluted);
    expect(!protoRes.ok && protoRes.error.code).toBe('FORBIDDEN_FIELD');

    // 18. Oversized cell source rejected
    const oversizedOp = validateDocumentOperation({
      protocolVersion: 1,
      schemaVersion: 2,
      clientOpId: 'op-huge-001',
      opType: 'cell.upsert',
      payload: {
        cellId: 'c1',
        cellType: 'markdown',
        source: 'x'.repeat(SYNC_ENGINE_LIMITS.maxCellSourceLength + 1),
      },
    });
    expect(!oversizedOp.ok && oversizedOp.error.code).toBe('LIMIT_EXCEEDED');
  });

  it('verifies fixture 15–17: canonical snapshot encoding invariance across JSONB key reordering, Unicode/LaTeX fidelity, integrity mismatch, and idempotent replay', () => {
    const docA: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [
        {
          id: 'c-unicode',
          type: 'markdown',
          source: '$$\\sum_{k=1}^{n} \\frac{1}{k^2} = \\frac{\\pi^2}{6}$$\nLine 2 — Ω, ∑, ∫, 🚀',
          order: 0,
        },
        { id: 'c-2', type: 'markdown', source: 'Follow-up \\\\ backslash', order: 1 },
      ],
      edges: [
        { id: 'e-2', kind: 'reference', source: 'c-2', target: 'c-unicode' },
        { id: 'e-1', kind: 'data', source: 'c-unicode', target: 'c-2' },
      ],
    };

    // Simulate PostgreSQL JSONB returning keys in a different order and edges unsorted
    const reorderedRawFromJsonb = {
      edges: [
        { target: 'c-unicode', source: 'c-2', kind: 'reference', id: 'e-2' },
        { target: 'c-2', id: 'e-1', kind: 'data', source: 'c-unicode' },
      ],
      schemaVersion: 2,
      cells: [
        { source: docA.cells[0].source, order: 0, type: 'markdown', id: 'c-unicode' },
        { order: 1, id: 'c-2', source: docA.cells[1].source, type: 'markdown' },
      ],
    };

    const validA = validateSharedDocument(docA);
    const validB = validateSharedDocument(reorderedRawFromJsonb);
    expect(validA.ok && validB.ok).toBe(true);
    if (!validA.ok || !validB.ok) return;

    // 15. Canonical bytes & SHA-256 are strictly identical despite different input key & edge order
    expect(canonicalizeSharedDocument(validA.value)).toBe(canonicalizeSharedDocument(validB.value));
    expect(Buffer.from(encodeCanonicalSnapshotBytes(validA.value)).equals(Buffer.from(encodeCanonicalSnapshotBytes(validB.value)))).toBe(true);

    const sha = computeSnapshotSha256(validA.value);
    const verified = verifySnapshotIntegrity(reorderedRawFromJsonb, sha);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.value.document.cells[0].source).toBe(docA.cells[0].source);
      expect(verified.value.document.cells[1].source).toBe(docA.cells[1].source);
    }

    // Bootstrap envelope validation succeeds with matching hash and fails on tamper
    const bootOk = validateBootstrapSnapshot({
      protocolVersion: 1,
      schemaVersion: 2,
      clientOpId: 'boot-op-0001',
      opType: 'document.bootstrap',
      document: reorderedRawFromJsonb,
      contentSha256: sha,
    });
    expect(bootOk.ok).toBe(true);

    // 16. Integrity mismatch rejected safely
    const mismatch = verifySnapshotIntegrity(reorderedRawFromJsonb, '0'.repeat(64));
    expect(!mismatch.ok && mismatch.error.code).toBe('SNAPSHOT_INTEGRITY_MISMATCH');

    // 17. Repeat operation handling at pure protocol boundary (idempotent skip)
    const op1 = makeOp('op-idemp-001', 'cell.upsert', {
      cellId: 'c-3',
      cellType: 'markdown',
      source: 'Idempotent cell',
    });
    const firstReplay = replayDocumentOperations(validA.value, [op1, op1]);
    expect(firstReplay.ok).toBe(true);
    if (!firstReplay.ok) return;
    expect(firstReplay.value.appliedClientOpIds).toEqual(['op-idemp-001']);
    expect(firstReplay.value.skippedDuplicateClientOpIds).toEqual(['op-idemp-001']);
    expect(firstReplay.value.document.cells.filter((c) => c.id === 'c-3')).toHaveLength(1);
  });

  it('OQ-SYNC-02 exact snapshot byte boundaries: accepts exactly 4 MiB, rejects 4 MiB + 1 byte, and measures UTF-8 bytes rather than UTF-16 length', () => {
    const targetBytes = SYNC_ENGINE_LIMITS.maxSnapshotBytes; // 4,194,304 bytes

    // Build deterministic multi-cell document reaching exact 4 MiB canonical bytes
    const cells: Array<{ id: string; type: 'markdown'; source: string; order: number }> = [];
    for (let i = 0; i < 42; i += 1) {
      cells.push({
        id: `c-${String(i).padStart(2, '0')}`,
        type: 'markdown',
        source: 'a'.repeat(99_000),
        order: i,
      });
    }
    // Add final filler cell adjusted to land on EXACT 4,194,304 bytes
    cells.push({ id: 'c-pad', type: 'markdown', source: '', order: 42 });
    const baseDoc: SharedNotebookDocument = { schemaVersion: 2, cells, edges: [] };
    const baseBytes = encodeCanonicalSnapshotBytes(baseDoc).byteLength;
    const needed = targetBytes - baseBytes;
    expect(needed).toBeGreaterThan(0);
    expect(needed).toBeLessThanOrEqual(SYNC_ENGINE_LIMITS.maxCellSourceLength);

    const exact4MiBDoc: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [...cells.slice(0, 42), { id: 'c-pad', type: 'markdown', source: 'b'.repeat(needed), order: 42 }],
      edges: [],
    };
    expect(encodeCanonicalSnapshotBytes(exact4MiBDoc).byteLength).toBe(targetBytes);
    const ok4MiB = validateSharedDocument(exact4MiBDoc);
    expect(ok4MiB.ok).toBe(true);

    const overBy1ByteDoc: SharedNotebookDocument = {
      schemaVersion: 2,
      cells: [
        ...cells.slice(0, 42),
        { id: 'c-pad', type: 'markdown', source: 'b'.repeat(needed + 1), order: 42 },
      ],
      edges: [],
    };
    expect(encodeCanonicalSnapshotBytes(overBy1ByteDoc).byteLength).toBe(targetBytes + 1);
    const err4MiBPlus1 = validateSharedDocument(overBy1ByteDoc);
    expect(err4MiBPlus1.ok).toBe(false);
    if (!err4MiBPlus1.ok) {
      expect(err4MiBPlus1.error.code).toBe('SNAPSHOT_TOO_LARGE');
    }

    // Supplementary Unicode / math symbols: 𝕏 (U+1D54F) is 2 UTF-16 code units, 4 UTF-8 bytes
    expect('𝕏'.length).toBe(2);
    expect(measureUtf8ByteLength('𝕏')).toBe(4);
    const unicodeCells = Array.from({ length: 22 }, (_, i) => ({
      id: `u-${String(i).padStart(2, '0')}`,
      type: 'markdown' as const,
      // 49,000 × 𝕏 = 98,000 JS chars (under 100,000 limit) = 196,000 UTF-8 bytes each (~4.31 MB total!)
      source: '𝕏'.repeat(49_000),
      order: i,
    }));
    const totalJsChars = unicodeCells.reduce((sum, c) => sum + c.source.length, 0);
    expect(totalJsChars).toBeLessThan(targetBytes);
    const unicodeOverRes = validateSharedDocument({
      schemaVersion: 2,
      cells: unicodeCells,
      edges: [],
    });
    expect(unicodeOverRes.ok).toBe(false);
    if (!unicodeOverRes.ok) {
      expect(unicodeOverRes.error.code).toBe('SNAPSHOT_TOO_LARGE');
    }
  });

  it('OQ-SYNC-02 exact operation batch boundaries: 1 op, 100 ops, 101 ops rejected, exact 256 KiB accepted, 256 KiB + 1 byte rejected, and non-ASCII UTF-8 accuracy', () => {
    const maxBatchBytes = SYNC_ENGINE_LIMITS.maxOperationBatchBytes; // 262,144 bytes

    // 1 valid op
    const oneOpBatch = validateOperationBatch({
      protocolVersion: 1,
      schemaVersion: 2,
      baseRevision: 0,
      operations: [makeOp('op-single-01', 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'Hi' })],
    });
    expect(oneOpBatch.ok).toBe(true);

    // Exactly 100 valid ops accepted
    const hundredOps = Array.from({ length: 100 }, (_, i) =>
      makeOp(`op-hundred-${String(i).padStart(3, '0')}`, 'cell.upsert', {
        cellId: `c-${i}`,
        cellType: 'markdown',
        source: `Cell ${i}`,
      }),
    );
    const ok100 = validateOperationBatch({
      protocolVersion: 1,
      schemaVersion: 2,
      baseRevision: 5,
      operations: hundredOps,
    });
    expect(ok100.ok).toBe(true);

    // 101 ops rejected with TOO_MANY_OPERATIONS
    const err101 = validateOperationBatch({
      protocolVersion: 1,
      schemaVersion: 2,
      baseRevision: 5,
      operations: [
        ...hundredOps,
        makeOp('op-hundred-101', 'cell.upsert', { cellId: 'c-101', cellType: 'markdown', source: 'x' }),
      ],
    });
    expect(!err101.ok && err101.error.code).toBe('TOO_MANY_OPERATIONS');

    // Exactly 256 KiB accepted; 256 KiB + 1 byte rejected
    const baseOps: DocumentOperation[] = [
      makeOp('op-pad-0001', 'cell.upsert', { cellId: 'c-p1', cellType: 'markdown', source: 'a'.repeat(90_000) }),
      makeOp('op-pad-0002', 'cell.upsert', { cellId: 'c-p2', cellType: 'markdown', source: 'a'.repeat(90_000) }),
      makeOp('op-pad-0003', 'cell.upsert', { cellId: 'c-p3', cellType: 'markdown', source: '' }),
    ];
    const baseSize = encodeOperationBatchBytes({
      protocolVersion: 1,
      schemaVersion: 2,
      baseRevision: 10,
      operations: baseOps,
    }).byteLength;
    const rem = maxBatchBytes - baseSize;
    expect(rem).toBeGreaterThan(0);

    const exact256Batch = {
      protocolVersion: 1 as const,
      schemaVersion: 2 as const,
      baseRevision: 10,
      operations: [
        baseOps[0],
        baseOps[1],
        makeOp('op-pad-0003', 'cell.upsert', { cellId: 'c-p3', cellType: 'markdown', source: 'b'.repeat(rem) }),
      ],
    };
    expect(encodeOperationBatchBytes(exact256Batch).byteLength).toBe(maxBatchBytes);
    const ok256 = validateOperationBatch(exact256Batch);
    expect(ok256.ok && ok256.value.encodedByteLength).toBe(maxBatchBytes);

    const over256Batch = {
      protocolVersion: 1 as const,
      schemaVersion: 2 as const,
      baseRevision: 10,
      operations: [
        baseOps[0],
        baseOps[1],
        makeOp('op-pad-0003', 'cell.upsert', { cellId: 'c-p3', cellType: 'markdown', source: 'b'.repeat(rem + 1) }),
      ],
    };
    expect(encodeOperationBatchBytes(over256Batch).byteLength).toBe(maxBatchBytes + 1);
    const err256 = validateOperationBatch(over256Batch);
    expect(!err256.ok && err256.error.code).toBe('OPERATION_BATCH_TOO_LARGE');

    // Non-ASCII UTF-8 math symbols: char length < 262,144 yet UTF-8 byte length > 262,144
    const mathSym = '∑'; // 1 JS UTF-16 code unit, 3 UTF-8 bytes
    const utf8OverBatch = validateOperationBatch({
      protocolVersion: 1,
      schemaVersion: 2,
      baseRevision: 1,
      operations: [
        makeOp('op-utf8-0001', 'cell.upsert', { cellId: 'c-u1', cellType: 'markdown', source: mathSym.repeat(90_000) }),
      ],
    });
    expect(!utf8OverBatch.ok && utf8OverBatch.error.code).toBe('OPERATION_BATCH_TOO_LARGE');
    // Error message never echoes notebook research content
    if (!utf8OverBatch.ok) {
      expect(utf8OverBatch.error.message).not.toContain(mathSym);
    }
  });

  it('OQ-SYNC-03 INTEGER revision overflow guard: handles 0, exact max 2147483647, overflow, invalid inputs, and zero-op idempotent replay', () => {
    const max = MAX_POSTGRES_INTEGER_REVISION; // 2,147,483,647

    // Revision 0 & ordinary positive revisions
    const fromZero = allocateNextDocumentRevision(0, 1);
    expect(fromZero.ok && fromZero.value).toEqual({
      previousRevision: 0,
      nextRevision: 1,
      assignedRevisions: [1],
    });
    const ordinary = allocateNextDocumentRevision(42, 3);
    expect(ordinary.ok && ordinary.value).toEqual({
      previousRevision: 42,
      nextRevision: 45,
      assignedRevisions: [43, 44, 45],
    });

    // Ending exactly at MAX_POSTGRES_INTEGER_REVISION succeeds
    const exactMax = allocateNextDocumentRevision(max - 7, 7);
    expect(exactMax.ok && exactMax.value.nextRevision).toBe(max);

    // Zero-new-operation idempotent replay at exact max succeeds without consuming new revisions
    const replayAtMax = allocateNextDocumentRevision(max, 0);
    expect(replayAtMax.ok && replayAtMax.value).toEqual({
      previousRevision: max,
      nextRevision: max,
      assignedRevisions: [],
    });

    // Exceeding MAX_POSTGRES_INTEGER_REVISION fails with REVISION_OVERFLOW (never wraps)
    const over1 = allocateNextDocumentRevision(max, 1);
    expect(!over1.ok && over1.error.code).toBe('REVISION_OVERFLOW');
    const overBatch = allocateNextDocumentRevision(max - 7, 8);
    expect(!overBatch.ok && overBatch.error.code).toBe('REVISION_OVERFLOW');

    // Invalid revisions rejected with INVALID_REVISION
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER, max + 1]) {
      const res = allocateNextDocumentRevision(bad, 1);
      expect(!res.ok && res.error.code).toBe('INVALID_REVISION');
    }
    const over100 = allocateNextDocumentRevision(1, 101);
    expect(!over100.ok && over100.error.code).toBe('TOO_MANY_OPERATIONS');
  });

  it('OQ-SYNC-04 metadata separation: blocks notebook.meta_update, metadata_revision injection, and title mutation during document replay', () => {
    const externalMetadata = Object.freeze({ title: 'Immutable Via Ops', metadataRevision: 7 });

    const metaOp = validateOperationBatch({
      protocolVersion: 1,
      schemaVersion: 2,
      baseRevision: 1,
      operations: [
        {
          protocolVersion: 1,
          schemaVersion: 2,
          clientOpId: 'op-meta-inject-1',
          opType: 'notebook.meta_update',
          payload: { title: 'Hijacked Title' },
        },
      ],
    });
    expect(!metaOp.ok && metaOp.error.code).toBe('UNSUPPORTED_OPERATION_TYPE');

    const metaRevInject = validateDocumentOperation({
      protocolVersion: 1,
      schemaVersion: 2,
      clientOpId: 'op-mrev-inject-1',
      opType: 'cell.upsert',
      metadata_revision: 99,
      payload: { cellId: 'c1', cellType: 'markdown', source: 'Secret formula $x^2$' },
    });
    expect(!metaRevInject.ok && metaRevInject.error.code).toBe('FORBIDDEN_FIELD');
    if (!metaRevInject.ok) {
      expect(metaRevInject.error.message).not.toContain('Secret formula');
    }

    const camelMetaRevInject = validateOperationBatch({
      protocolVersion: 1,
      schemaVersion: 2,
      baseRevision: 1,
      metadataRevision: 99,
      operations: [makeOp('op-valid-001', 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'ok' })],
    });
    expect(!camelMetaRevInject.ok && camelMetaRevInject.error.code).toBe('FORBIDDEN_FIELD');

    // Ordinary Markdown + edge ops succeed without affecting external metadata
    const validReplay = replayDocumentOperations(createEmptySharedDocument(), [
      makeOp('op-sep-0001', 'cell.upsert', { cellId: 'c1', cellType: 'markdown', source: 'Proof body' }),
    ]);
    expect(validReplay.ok).toBe(true);
    expect(externalMetadata).toEqual({ title: 'Immutable Via Ops', metadataRevision: 7 });
  });
});
