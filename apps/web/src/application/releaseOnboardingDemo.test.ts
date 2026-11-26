import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEMO_LEAN_SOURCE,
  DEMO_NOTEBOOK_BASE_TITLE,
  DEMO_PLOT_SOURCE,
  DEMO_PYTHON_SOURCE,
  buildDemoNotebookDraft,
  nextDemoNotebookTitle,
} from './demoNotebook';
import { deriveRuntimeOnboardingModel } from './runtimeOnboarding';
import { tokenizeCode } from './codeHighlight';
import { prepareExportV3 } from './backup';
import { listAllStoredNotebooks, saveMultiCellNotebook } from '../storage';
import { formatConciseRuntimeIdentity, type ValidatedRuntimeIdentity } from './pythonExecutionClient';

const SAMPLE_EPOCH = '84a934e35fc87dbef2ba9d78de0af296';
const CONNECTED_AGENT_STATE = {
  kind: 'connected' as const,
  status: Object.freeze({
    protocol_version: 1 as const,
    agent_version: '0.2.0',
    session_id: 's'.repeat(64),
    lifecycle: 'running' as const,
    capabilities: Object.freeze(['probe', 'status'] as const),
  }),
  checkedAt: 1000,
};
const PY_RUNTIME: ValidatedRuntimeIdentity = {
  implementation: 'CPython',
  version: '3.13.18',
  build: '20261026',
  arch: 'windows-x86_64',
};
const LEAN_RUNTIME: ValidatedRuntimeIdentity = {
  implementation: 'Lean',
  version: '4.35.0',
  build: 'eb6cafb7290e8bd5f2937522d8d804f58f02bafc',
  arch: 'x86_64-w64-windows-gnu',
};

describe('NEXT-052 runtime onboarding & independent Python/Lean dashboard model', () => {
  it('distinguishes all onboarding states and never fabricates runtime identities before observation', () => {
    const disconnected = deriveRuntimeOnboardingModel({
      agentState: { kind: 'unpaired' },
      pythonHostStatus: { kind: 'not_connected', reason: 'Not connected' },
      leanHostStatus: { kind: 'not_connected', reason: 'Not connected' },
      observedPythonRuntime: null,
      observedLeanRuntime: null,
      disconnectedDuringExecution: false,
    });
    expect(disconnected.phase).toBe('disconnected');
    expect(disconnected.python.observedConciseIdentity).toBeNull();
    expect(disconnected.lean.observedConciseIdentity).toBeNull();
    expect(JSON.stringify(disconnected)).not.toMatch(/3\.13\.18|4\.35\.0/);
    expect(disconnected.guidance.steps.join(' ')).toContain('Sigmath Host Manager');
    expect(disconnected.guidance.steps.join(' ')).toContain('Setup Runtimes...');
    expect(disconnected.guidance.steps.join(' ')).toContain('Sigmath Runtime Provisioner');
    expect(disconnected.guidance.advancedDeveloperNotes.join(' ')).toContain('sigmath-python-host.exe');

    const pairing = deriveRuntimeOnboardingModel({
      agentState: { kind: 'pairing', requestId: 'a'.repeat(32), deadline: 60_000 },
      pythonHostStatus: { kind: 'not_connected', reason: 'Not connected' },
      leanHostStatus: { kind: 'not_connected', reason: 'Not connected' },
      observedPythonRuntime: null,
      observedLeanRuntime: null,
      disconnectedDuringExecution: false,
    });
    expect(pairing.phase).toBe('pairing_required');
    expect(pairing.hostBadge).toBe('Pairing required');

    const checking = deriveRuntimeOnboardingModel({
      agentState: { kind: 'checking' },
      pythonHostStatus: { kind: 'checking' },
      leanHostStatus: { kind: 'checking' },
      observedPythonRuntime: null,
      observedLeanRuntime: null,
      disconnectedDuringExecution: false,
    });
    expect(checking.phase).toBe('connecting');

    const diagnosticOnly = deriveRuntimeOnboardingModel({
      agentState: CONNECTED_AGENT_STATE,
      pythonHostStatus: { kind: 'diagnostic_only', reason: 'Diagnostic-only host' },
      leanHostStatus: { kind: 'diagnostic_only', reason: 'Diagnostic-only host' },
      observedPythonRuntime: null,
      observedLeanRuntime: null,
      disconnectedDuringExecution: false,
    });
    expect(diagnosticOnly.phase).toBe('diagnostic_only');
    expect(diagnosticOnly.python.kind).toBe('diagnostic_only');
    expect(diagnosticOnly.lean.kind).toBe('diagnostic_only');
    expect(diagnosticOnly.guidance.steps.join(' ')).toContain('Experimental execution (Python / Lean)');

    // Independent readiness: Python ready + Lean unavailable, no fabricated versions
    const pythonOnly = deriveRuntimeOnboardingModel({
      agentState: CONNECTED_AGENT_STATE,
      pythonHostStatus: {
        kind: 'ready',
        capabilities: { version: 1, host_epoch: SAMPLE_EPOCH, python_available: true },
      },
      leanHostStatus: {
        kind: 'runtime_unavailable',
        hostEpoch: SAMPLE_EPOCH,
        reason: 'Managed Lean toolchain unavailable',
      },
      observedPythonRuntime: null,
      observedLeanRuntime: null,
      disconnectedDuringExecution: false,
    });
    expect(pythonOnly.phase).toBe('experimental_host');
    expect(pythonOnly.python.kind).toBe('ready');
    expect(pythonOnly.python.badge).toBe('Python ready');
    expect(pythonOnly.python.observedConciseIdentity).toBeNull();
    expect(pythonOnly.lean.kind).toBe('unavailable');
    expect(pythonOnly.lean.badge).toBe('Lean unavailable');
    expect(pythonOnly.guidance.steps.join(' ')).toContain('Sigmath Runtime Provisioner');

    // Both ready with observed validated runtime identities
    const bothObserved = deriveRuntimeOnboardingModel({
      agentState: CONNECTED_AGENT_STATE,
      pythonHostStatus: {
        kind: 'ready',
        capabilities: { version: 1, host_epoch: SAMPLE_EPOCH, python_available: true },
      },
      leanHostStatus: {
        kind: 'ready',
        capabilities: { version: 1, host_epoch: SAMPLE_EPOCH, lean_available: true },
      },
      observedPythonRuntime: PY_RUNTIME,
      observedLeanRuntime: LEAN_RUNTIME,
      disconnectedDuringExecution: false,
    });
    expect(bothObserved.phase).toBe('experimental_host');
    expect(bothObserved.python.observedConciseIdentity).toBe('CPython 3.13.18');
    expect(bothObserved.lean.observedConciseIdentity).toBe('Lean 4.35.0');
    expect(formatConciseRuntimeIdentity(null)).toBeNull();

    // Session expired
    const expired = deriveRuntimeOnboardingModel({
      agentState: { kind: 'disconnected', reason: 'expired' },
      pythonHostStatus: { kind: 'not_connected', reason: 'Expired' },
      leanHostStatus: { kind: 'not_connected', reason: 'Expired' },
      observedPythonRuntime: null,
      observedLeanRuntime: null,
      disconnectedDuringExecution: false,
    });
    expect(expired.phase).toBe('session_expired');
    expect(expired.hostBadge).toBe('Session expired');

    // Host disconnected during execution
    const midRunDrop = deriveRuntimeOnboardingModel({
      agentState: { kind: 'disconnected', reason: 'network' },
      pythonHostStatus: { kind: 'not_connected', reason: 'Disconnected' },
      leanHostStatus: { kind: 'not_connected', reason: 'Disconnected' },
      observedPythonRuntime: null,
      observedLeanRuntime: null,
      disconnectedDuringExecution: true,
    });
    expect(midRunDrop.phase).toBe('host_disconnected_during_execution');
    expect(midRunDrop.hostTone).toBe('danger');
  });
});

describe('NEXT-052 canonical four-cell mathematical demo notebook', () => {
  beforeEach(async () => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase('research-notebooks');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve();
    });
  });

  it('allocates collision-safe titles and creates independent Schema v3 notebooks persisting cleanly to IndexedDB & Backup v3', async () => {
    expect(nextDemoNotebookTitle([])).toBe(DEMO_NOTEBOOK_BASE_TITLE);
    expect(nextDemoNotebookTitle([DEMO_NOTEBOOK_BASE_TITLE])).toBe(
      `${DEMO_NOTEBOOK_BASE_TITLE} (2)`,
    );
    expect(
      nextDemoNotebookTitle([DEMO_NOTEBOOK_BASE_TITLE, `${DEMO_NOTEBOOK_BASE_TITLE} (2)`]),
    ).toBe(`${DEMO_NOTEBOOK_BASE_TITLE} (3)`);

    const firstDraft = buildDemoNotebookDraft([]);
    const firstSaved = await saveMultiCellNotebook(firstDraft);
    const secondDraft = buildDemoNotebookDraft([firstSaved.title]);
    const secondSaved = await saveMultiCellNotebook(secondDraft);

    expect(firstSaved.schema).toBe(3);
    expect(firstSaved.revision).toBe(1);
    expect(firstSaved.title).toBe(DEMO_NOTEBOOK_BASE_TITLE);
    expect(secondSaved.title).toBe(`${DEMO_NOTEBOOK_BASE_TITLE} (2)`);
    expect(firstSaved.id).not.toBe(secondSaved.id);

    const firstCellIds = new Set(firstSaved.cells.map((c) => c.id));
    for (const c of secondSaved.cells) {
      expect(firstCellIds.has(c.id)).toBe(false);
    }

    expect(firstSaved.cells.map((c) => c.type)).toEqual(['markdown', 'plot', 'python', 'lean']);
    expect(firstSaved.edges).toEqual([]);
    expect(firstSaved.cells[0].source).toContain('f(x) = x^2');
    expect(firstSaved.cells[0].source).toContain('not** constitute a general proof');
    expect(firstSaved.cells[1].source).toBe(DEMO_PLOT_SOURCE);
    expect(firstSaved.cells[2].source).toBe(DEMO_PYTHON_SOURCE);
    expect(firstSaved.cells[3].source).toBe(DEMO_LEAN_SOURCE);

    const listed = await listAllStoredNotebooks();
    expect(listed.notebooks).toHaveLength(2);

    const backupJson = await prepareExportV3();
    const parsedBackup = JSON.parse(backupJson) as { version: number; notebooks: unknown[] };
    expect(parsedBackup.version).toBe(3);
    expect(parsedBackup.notebooks).toHaveLength(2);
    expect(backupJson).not.toContain('stdout');
    expect(backupJson).not.toContain('cleanup_confirmed');
  });
});

describe('NEXT-052 offline Python & Lean syntax tokenizer', () => {
  it('preserves exact source text verbatim across Unicode math symbols, CRLF, tabs, comments, and strings', () => {
    const pythonSample =
      '# Sum of squares\r\nvalues = [n**2 for n in range(1, 5)]\nmsg = f"sum={sum(values)}"\nprint(values)\t# tab';
    const pyTokens = tokenizeCode(pythonSample, 'python');
    expect(pyTokens.map((t) => t.text).join('')).toBe(pythonSample);
    expect(pyTokens.some((t) => t.kind === 'keyword' && t.text === 'for')).toBe(true);
    expect(pyTokens.some((t) => t.kind === 'builtin' && t.text === 'print')).toBe(true);
    expect(pyTokens.some((t) => t.kind === 'comment')).toBe(true);
    expect(pyTokens.some((t) => t.kind === 'string')).toBe(true);

    const leanSample = [
      '/- nested /- comment -/ end -/',
      'theorem modus_ponens (P Q : Prop)',
      '    (h₁ : P → Q) (h₂ : P) : Q := by',
      '  -- exact proof with astral 𝕏',
      '  exact h₁ h₂',
      'example : False := by sorry',
    ].join('\n');
    const leanTokens = tokenizeCode(leanSample, 'lean');
    expect(leanTokens.map((t) => t.text).join('')).toBe(leanSample);
    expect(leanTokens.some((t) => t.kind === 'keyword' && t.text === 'theorem')).toBe(true);
    expect(leanTokens.some((t) => t.kind === 'tactic' && t.text === 'exact')).toBe(true);
    expect(leanTokens.some((t) => t.kind === 'type' && t.text === 'Prop')).toBe(true);
    expect(leanTokens.some((t) => t.kind === 'operator' && t.text === '→')).toBe(true);
    expect(leanTokens.some((t) => t.kind === 'warning' && t.text === 'sorry')).toBe(true);
    expect(leanTokens.some((t) => t.kind === 'comment' && t.text.includes('nested'))).toBe(true);
  });
});
