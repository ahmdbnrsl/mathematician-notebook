/**
 * NEXT-052 — Pure Runtime Onboarding & Independent Python / Lean Dashboard Model.
 *
 * Truth & security invariants:
 * - Derives EVERY state strictly from validated host/connection responses (`ConnectionState`,
 *   `HostCapabilityStatus`, `LeanHostCapabilityStatus`, and actually observed validated
 *   `ValidatedRuntimeIdentity` objects from completed executions).
 * - NEVER infers availability from browser platform, user agent, installed-looking files,
 *   or hardcoded version strings.
 * - NEVER exposes raw session capabilities or fabricates Install / Download / Start / Repair actions.
 */

import type { ConnectionState } from './agentClient';
import {
  formatConciseRuntimeIdentity,
  formatRuntimeIdentity,
  type ValidatedRuntimeIdentity,
} from './pythonExecutionClient';
import type { HostCapabilityStatus } from './usePythonExecution';
import type { LeanHostCapabilityStatus } from './useLeanExecution';

export type OnboardingHostPhase =
  | 'disconnected'
  | 'pairing_required'
  | 'connecting'
  | 'diagnostic_only'
  | 'experimental_host'
  | 'session_expired'
  | 'host_disconnected_during_execution'
  | 'incompatible'
  | 'unavailable';

export type RuntimeCardKind =
  | 'disconnected'
  | 'checking'
  | 'diagnostic_only'
  | 'unavailable'
  | 'ready';

export type RuntimeTone = 'neutral' | 'success' | 'warning' | 'danger';

export interface RuntimeReadinessCard {
  readonly language: 'python' | 'lean';
  readonly title: string;
  readonly kind: RuntimeCardKind;
  readonly badge: string;
  readonly tone: RuntimeTone;
  readonly summary: string;
  readonly observedConciseIdentity: string | null;
  readonly observedFullIdentity: string | null;
  readonly scopeNote: string;
}

export interface RuntimeOnboardingGuidance {
  readonly title: string;
  readonly steps: readonly string[];
  readonly troubleshooting: readonly string[];
}

export interface RuntimeOnboardingModel {
  readonly phase: OnboardingHostPhase;
  readonly hostBadge: string;
  readonly hostTone: RuntimeTone;
  readonly hostSummary: string;
  readonly hostTypeLabel: string;
  readonly hostEpochShort: string | null;
  readonly python: RuntimeReadinessCard;
  readonly lean: RuntimeReadinessCard;
  readonly nativeApprovalNote: string;
  readonly limitationsNote: string;
  readonly guidance: RuntimeOnboardingGuidance;
}

export interface DeriveRuntimeOnboardingInput {
  readonly agentState: ConnectionState;
  readonly pythonHostStatus: HostCapabilityStatus;
  readonly leanHostStatus: LeanHostCapabilityStatus;
  readonly observedPythonRuntime: ValidatedRuntimeIdentity | null;
  readonly observedLeanRuntime: ValidatedRuntimeIdentity | null;
  readonly disconnectedDuringExecution: boolean;
}

function buildPythonCard(
  agentState: ConnectionState,
  status: HostCapabilityStatus,
  observed: ValidatedRuntimeIdentity | null,
): RuntimeReadinessCard {
  const scopeNote =
    'Manual single-cell execution on saved, unlinked local notebooks (<= 8,192 B, standalone cells only).';

  if (
    agentState.kind === 'unpaired' ||
    agentState.kind === 'disconnected' ||
    agentState.kind === 'error' ||
    agentState.kind === 'incompatible'
  ) {
    return Object.freeze({
      language: 'python',
      title: 'Python 3',
      kind: 'disconnected',
      badge: 'Not connected',
      tone: 'neutral',
      summary: 'Connect and pair the experimental local execution host to check Python availability.',
      observedConciseIdentity: null,
      observedFullIdentity: null,
      scopeNote,
    });
  }

  if (agentState.kind === 'pairing' || status.kind === 'checking') {
    return Object.freeze({
      language: 'python',
      title: 'Python 3',
      kind: 'checking',
      badge: agentState.kind === 'pairing' ? 'Awaiting pairing' : 'Checking…',
      tone: 'warning',
      summary:
        agentState.kind === 'pairing'
          ? 'Approve pairing in the local host console to query Python execution capabilities.'
          : 'Querying authenticated local host for Python execution availability…',
      observedConciseIdentity: null,
      observedFullIdentity: null,
      scopeNote,
    });
  }

  switch (status.kind) {
    case 'ready':
      return Object.freeze({
        language: 'python',
        title: 'Python 3',
        kind: 'ready',
        badge: 'Python ready',
        tone: 'success',
        summary: observed
          ? `Ready for manual native-reviewed runs (${formatConciseRuntimeIdentity(observed)}).`
          : 'Ready for manual native-reviewed runs. Exact runtime version is reported on your first completed run.',
        observedConciseIdentity: formatConciseRuntimeIdentity(observed),
        observedFullIdentity: formatRuntimeIdentity(observed),
        scopeNote,
      });
    case 'diagnostic_only':
      return Object.freeze({
        language: 'python',
        title: 'Python 3',
        kind: 'diagnostic_only',
        badge: 'Diagnostic-only host',
        tone: 'neutral',
        summary:
          'Connected local host supports diagnostics only and does not expose Python execution endpoints.',
        observedConciseIdentity: null,
        observedFullIdentity: null,
        scopeNote,
      });
    case 'runtime_unavailable':
    case 'incompatible':
      return Object.freeze({
        language: 'python',
        title: 'Python 3',
        kind: 'unavailable',
        badge: 'Python unavailable',
        tone: 'warning',
        summary: status.reason,
        observedConciseIdentity: null,
        observedFullIdentity: null,
        scopeNote,
      });
    case 'not_connected':
      return Object.freeze({
        language: 'python',
        title: 'Python 3',
        kind: 'disconnected',
        badge: 'Not connected',
        tone: 'neutral',
        summary: status.reason,
        observedConciseIdentity: null,
        observedFullIdentity: null,
        scopeNote,
      });
  }
}

function buildLeanCard(
  agentState: ConnectionState,
  status: LeanHostCapabilityStatus,
  observed: ValidatedRuntimeIdentity | null,
): RuntimeReadinessCard {
  const scopeNote =
    'Manual standalone core Lean 4 checking (no Mathlib, no Infoview, not theorem-level certification).';

  if (
    agentState.kind === 'unpaired' ||
    agentState.kind === 'disconnected' ||
    agentState.kind === 'error' ||
    agentState.kind === 'incompatible'
  ) {
    return Object.freeze({
      language: 'lean',
      title: 'Lean 4',
      kind: 'disconnected',
      badge: 'Not connected',
      tone: 'neutral',
      summary: 'Connect and pair the experimental local execution host to check Lean 4 availability.',
      observedConciseIdentity: null,
      observedFullIdentity: null,
      scopeNote,
    });
  }

  if (agentState.kind === 'pairing' || status.kind === 'checking') {
    return Object.freeze({
      language: 'lean',
      title: 'Lean 4',
      kind: 'checking',
      badge: agentState.kind === 'pairing' ? 'Awaiting pairing' : 'Checking…',
      tone: 'warning',
      summary:
        agentState.kind === 'pairing'
          ? 'Approve pairing in the local host console to query Lean 4 checking capabilities.'
          : 'Querying authenticated local host for Lean 4 checking availability…',
      observedConciseIdentity: null,
      observedFullIdentity: null,
      scopeNote,
    });
  }

  switch (status.kind) {
    case 'ready':
      return Object.freeze({
        language: 'lean',
        title: 'Lean 4',
        kind: 'ready',
        badge: 'Lean ready',
        tone: 'success',
        summary: observed
          ? `Ready for manual native-reviewed proof checks (${formatConciseRuntimeIdentity(observed)}).`
          : 'Ready for manual native-reviewed proof checks. Exact toolchain version is reported on your first completed check.',
        observedConciseIdentity: formatConciseRuntimeIdentity(observed),
        observedFullIdentity: formatRuntimeIdentity(observed),
        scopeNote,
      });
    case 'diagnostic_only':
      return Object.freeze({
        language: 'lean',
        title: 'Lean 4',
        kind: 'diagnostic_only',
        badge: 'Diagnostic-only host',
        tone: 'neutral',
        summary:
          'Connected local host supports diagnostics only and does not expose Lean 4 checking endpoints.',
        observedConciseIdentity: null,
        observedFullIdentity: null,
        scopeNote,
      });
    case 'runtime_unavailable':
    case 'incompatible':
      return Object.freeze({
        language: 'lean',
        title: 'Lean 4',
        kind: 'unavailable',
        badge: 'Lean unavailable',
        tone: 'warning',
        summary: status.reason,
        observedConciseIdentity: null,
        observedFullIdentity: null,
        scopeNote,
      });
    case 'not_connected':
      return Object.freeze({
        language: 'lean',
        title: 'Lean 4',
        kind: 'disconnected',
        badge: 'Not connected',
        tone: 'neutral',
        summary: status.reason,
        observedConciseIdentity: null,
        observedFullIdentity: null,
        scopeNote,
      });
  }
}

export function deriveRuntimeOnboardingModel(
  input: DeriveRuntimeOnboardingInput,
): RuntimeOnboardingModel {
  const {
    agentState,
    pythonHostStatus,
    leanHostStatus,
    observedPythonRuntime,
    observedLeanRuntime,
    disconnectedDuringExecution,
  } = input;

  const python = buildPythonCard(agentState, pythonHostStatus, observedPythonRuntime);
  const lean = buildLeanCard(agentState, leanHostStatus, observedLeanRuntime);

  const hostEpoch =
    pythonHostStatus.kind === 'ready'
      ? pythonHostStatus.capabilities.host_epoch
      : pythonHostStatus.kind === 'runtime_unavailable'
        ? pythonHostStatus.hostEpoch
        : leanHostStatus.kind === 'ready'
          ? leanHostStatus.capabilities.host_epoch
          : leanHostStatus.kind === 'runtime_unavailable'
            ? leanHostStatus.hostEpoch
            : null;
  const hostEpochShort = hostEpoch ? hostEpoch.slice(0, 12) : null;

  const nativeApprovalNote =
    'Every Python Run and Lean Check Proof opens a native Windows review window showing the exact submitted source and SHA-256 digest before any local process starts.';
  const limitationsNote =
    'Reviewed Python code and Lean metaprogramming run with your local Windows user permissions (not a hostile-code sandbox). Only one Python or Lean request can occupy the host slot at a time, and execution outputs remain in memory only.';

  const defaultLaunchSteps = Object.freeze([
    'Start the experimental Windows execution host in a local console: sigmath-python-host.exe --notebook-host.',
    'Open Sigmath Notebook at http://127.0.0.1:5173 (same origin required for pairing).',
    'Click Connect Local Agent below, then enter approve <request_id> in the host console within 60 seconds.',
  ]);

  let phase: OnboardingHostPhase;
  let hostBadge: string;
  let hostTone: RuntimeTone;
  let hostSummary: string;
  let hostTypeLabel: string;
  let guidance: RuntimeOnboardingGuidance;

  if (agentState.kind === 'pairing') {
    phase = 'pairing_required';
    hostBadge = 'Pairing required';
    hostTone = 'warning';
    hostSummary =
      'Awaiting approval in the trusted local host console. No runtime session is active yet.';
    hostTypeLabel = 'Unverified until paired';
    guidance = Object.freeze({
      title: 'Complete pairing in your local console',
      steps: Object.freeze([
        'Verify the origin shown in your host console matches http://127.0.0.1:5173.',
        'Run the approve command shown above before the 60-second timer expires.',
      ]),
      troubleshooting: Object.freeze([
        'If pairing expires or is declined, click Connect Local Agent to start a fresh request.',
      ]),
    });
  } else if (
    agentState.kind === 'checking' ||
    (agentState.kind === 'connected' &&
      (pythonHostStatus.kind === 'checking' || leanHostStatus.kind === 'checking'))
  ) {
    phase = 'connecting';
    hostBadge = 'Connecting / checking';
    hostTone = 'warning';
    hostSummary = 'Verifying local host session and querying Python and Lean runtime availability…';
    hostTypeLabel = 'Checking host capabilities';
    guidance = Object.freeze({
      title: 'Verifying host capabilities',
      steps: Object.freeze([
        'Sigmath queries /host/execution/capabilities and /host/execution/lean/capabilities on the same authenticated session.',
      ]),
      troubleshooting: Object.freeze([
        'Routine 10-second keepalive checks do not interrupt active Python runs or Lean checks.',
      ]),
    });
  } else if (agentState.kind === 'connected') {
    const bothDiagnosticOnly =
      pythonHostStatus.kind === 'diagnostic_only' && leanHostStatus.kind === 'diagnostic_only';
    const hasExecutionSurface =
      pythonHostStatus.kind === 'ready' ||
      pythonHostStatus.kind === 'runtime_unavailable' ||
      leanHostStatus.kind === 'ready' ||
      leanHostStatus.kind === 'runtime_unavailable';

    if (bothDiagnosticOnly) {
      phase = 'diagnostic_only';
      hostBadge = 'Diagnostic-only host';
      hostTone = 'neutral';
      hostSummary =
        'Connected to the ordinary diagnostic-only local host. Markdown, KaTeX, and Interactive Plot work normally, while Python Run and Lean Check Proof remain disabled.';
      hostTypeLabel = 'Ordinary diagnostic host (no execution)';
      guidance = Object.freeze({
        title: 'Switch to the experimental execution host for Python & Lean',
        steps: Object.freeze([
          'Disconnect and stop the ordinary diagnostic host (notebook-local-agent.exe).',
          'Start sigmath-python-host.exe --notebook-host on http://127.0.0.1:5173.',
          'Reconnect and approve pairing to enable manual Python and Lean checking.',
        ]),
        troubleshooting: Object.freeze([
          'The ordinary diagnostic host intentionally rejects execution endpoints by design.',
        ]),
      });
    } else if (hasExecutionSurface) {
      phase = 'experimental_host';
      const anyReady = python.kind === 'ready' || lean.kind === 'ready';
      hostBadge = 'Experimental execution host';
      hostTone = anyReady ? 'success' : 'warning';
      hostSummary =
        python.kind === 'ready' && lean.kind === 'ready'
          ? 'Authenticated experimental execution host connected. Both Python 3 and core Lean 4 are available for manual, native-reviewed cells.'
          : python.kind === 'ready'
            ? 'Authenticated experimental execution host connected. Python 3 is ready; Lean 4 is currently unavailable on this host.'
            : lean.kind === 'ready'
              ? 'Authenticated experimental execution host connected. Core Lean 4 is ready; Python 3 is currently unavailable on this host.'
              : 'Authenticated experimental execution host connected, but neither managed Python nor pinned Lean is currently available (runtime missing or quarantined).';
      hostTypeLabel = 'Experimental execution host (Windows x64)';
      guidance = Object.freeze({
        title: 'How manual local execution works',
        steps: Object.freeze([
          'Save your unlinked local notebook before running a Python cell or checking a Lean 4 cell.',
          'Click Run (Python) or Check Proof (Lean) and review the exact source snapshot in the native Windows prompt.',
          'Approve to execute locally or Decline to cancel without starting any child process.',
        ]),
        troubleshooting: Object.freeze([
          'If a runtime shows unavailable or quarantined, check the local host console for pinned toolchain status or restart the host.',
          'Cells with incoming data dependencies are intentionally blocked until dependency-scheduled execution is implemented.',
        ]),
      });
    } else {
      phase = 'incompatible';
      hostBadge = 'Host incompatible';
      hostTone = 'danger';
      hostSummary =
        'Connected local host returned an unexpected execution capability response. Execution controls remain disabled.';
      hostTypeLabel = 'Incompatible execution host';
      guidance = Object.freeze({
        title: 'Reconcile notebook and local host builds',
        steps: defaultLaunchSteps,
        troubleshooting: Object.freeze([
          'Rebuild and package the frontend bundle together with the matching release execution host.',
        ]),
      });
    }
  } else if (disconnectedDuringExecution) {
    phase = 'host_disconnected_during_execution';
    hostBadge = 'Host disconnected during run';
    hostTone = 'danger';
    hostSummary =
      'The local execution host disconnected while a Python or Lean request was active. Process termination is unconfirmed — inspect the native host console before retrying.';
    hostTypeLabel = 'Disconnected (outcome unconfirmed)';
    guidance = Object.freeze({
      title: 'Check the local host before reconnecting',
      steps: Object.freeze([
        'Inspect the Windows console running sigmath-python-host.exe to confirm any child process exited.',
        'Restart sigmath-python-host.exe --notebook-host if it stopped, then click Connect Local Agent.',
      ]),
      troubleshooting: Object.freeze([
        'A lost HTTP response never proves a running local process terminated.',
      ]),
    });
  } else if (agentState.kind === 'disconnected' && agentState.reason === 'expired') {
    phase = 'session_expired';
    hostBadge = 'Session expired';
    hostTone = 'warning';
    hostSummary =
      'Your memory-only local host session reached its 10-minute absolute lifetime. Local editing continues normally; reconnect when you want to run Python or check Lean.';
    hostTypeLabel = 'Not connected (session expired)';
    guidance = Object.freeze({
      title: 'Reconnect to start a new 10-minute session',
      steps: Object.freeze([
        'Click Connect Local Agent to initiate a fresh pairing request.',
        'Approve the new request code in the local host console.',
      ]),
      troubleshooting: Object.freeze([
        'Sessions are memory-only by design and are never stored in browser storage or backups.',
      ]),
    });
  } else if (agentState.kind === 'incompatible') {
    phase = 'incompatible';
    hostBadge = 'Protocol incompatible';
    hostTone = 'danger';
    hostSummary =
      'Local host protocol version or diagnostic schema does not match this Sigmath build.';
    hostTypeLabel = 'Incompatible local host';
    guidance = Object.freeze({
      title: 'Align frontend and local host versions',
      steps: defaultLaunchSteps,
      troubleshooting: Object.freeze([
        'Verify both notebook-web and sigmath-python-host.exe were built from the same Sigmath revision.',
      ]),
    });
  } else if (agentState.kind === 'error') {
    phase = 'unavailable';
    hostBadge = agentState.code === 'denied' ? 'Pairing declined' : 'Host unavailable';
    hostTone = 'danger';
    hostSummary = {
      busy: 'Another pairing request is already pending in the local console. Approve, deny, or wait for it to expire.',
      denied: 'The pairing request was declined in the local console. No session was created.',
      rate_limited: 'Too many pairing attempts in a short window. Wait a minute before retrying.',
      unavailable:
        'No local Sigmath host responded at http://127.0.0.1:5173. Start the experimental Windows host first, then connect explicitly.',
    }[agentState.code];
    hostTypeLabel = 'Not connected';
    guidance = Object.freeze({
      title: 'Start and pair the local execution host',
      steps: defaultLaunchSteps,
      troubleshooting: Object.freeze([
        'Markdown, LaTeX, Interactive Plot, and Backup v3 work offline without any local host.',
        'If port 5173 is in use by another process, stop the conflicting listener before launching the host.',
      ]),
    });
  } else {
    phase = 'disconnected';
    hostBadge = 'Disconnected';
    hostTone = 'neutral';
    hostSummary =
      agentState.kind === 'disconnected' && agentState.revocationConfirmed === false
        ? 'Disconnected locally. Browser credentials were cleared, but server-side revocation could not be confirmed.'
        : 'Not connected to a local execution host. Markdown, LaTeX, and Interactive Plot work offline; pair the Windows experimental host to run Python or check Lean 4.';
    hostTypeLabel = 'Not connected';
    guidance = Object.freeze({
      title: 'Optional local Python & Lean runtime setup (Windows x64)',
      steps: defaultLaunchSteps,
      troubleshooting: Object.freeze([
        'Automated runtime installation is not yet bundled in the browser app; pinned CPython and core Lean 4 toolchains are provisioned separately on Windows.',
        'Connecting is always explicit — Sigmath never probes arbitrary ports or runs code automatically.',
      ]),
    });
  }

  return Object.freeze({
    phase,
    hostBadge,
    hostTone,
    hostSummary,
    hostTypeLabel,
    hostEpochShort,
    python,
    lean,
    nativeApprovalNote,
    limitationsNote,
    guidance,
  });
}
