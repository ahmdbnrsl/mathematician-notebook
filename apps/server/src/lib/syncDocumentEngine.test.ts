import { describe, expect, it } from 'vitest';
import {
  SYNC_DOCUMENT_SCHEMA_VERSION,
  SYNC_ENGINE_LIMITS,
  SYNC_PROTOCOL_VERSION,
  applyDocumentOperation,
  canonicalizeSharedDocument,
  computeSnapshotSha256,
  createEmptySharedDocument,
  encodeCanonicalSnapshotBytes,
  replayDocumentOperations,
  validateBootstrapSnapshot,
  validateDocumentOperation,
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
});
