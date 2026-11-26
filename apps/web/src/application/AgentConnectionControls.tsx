import { AlertTriangle, Cpu, RefreshCw, ShieldAlert, Unplug } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  AlertBanner,
  Badge,
  Button,
  DialogHeader,
  Disclosure,
  StatusDot,
} from '../components/ui';
import {
  createAgentClient,
  type AuthorizedExecutionTransport,
  type ConnectionState,
} from './agentClient';
import {
  deriveRuntimeOnboardingModel,
  type RuntimeOnboardingModel,
} from './runtimeOnboarding';
import './agentConnection.css';

function message(state: ConnectionState, onboarding: RuntimeOnboardingModel): string {
  switch (state.kind) {
    case 'connected':
      if (onboarding.phase === 'experimental_host') {
        return `Agent connected · ${onboarding.hostSummary}`;
      }
      if (onboarding.phase === 'diagnostic_only') {
        return 'Agent connected · Authenticated diagnostics only (execution endpoints unavailable on this host).';
      }
      return 'Agent connected · Authenticated diagnostics';
    case 'pairing':
      return 'Awaiting approval in Sigmath Host Manager. Not connected yet.';
    case 'checking':
      return 'Checking agent…';
    case 'unpaired':
      return onboarding.phase === 'host_disconnected_during_execution'
        ? onboarding.hostSummary
        : 'Not paired';
    case 'incompatible':
      return 'Protocol incompatible. Check that the notebook and agent builds match.';
    case 'error':
      return {
        busy: 'Another pairing request is pending. Approve, deny, or wait for it to expire in Sigmath Host Manager.',
        denied: 'Pairing declined.',
        rate_limited: 'Too many pairing attempts. Wait a minute before trying again.',
        unavailable: 'Local agent unavailable. Start Sigmath Host Manager, then connect explicitly.',
      }[state.code];
    case 'disconnected':
      if (onboarding.phase === 'host_disconnected_during_execution') {
        return onboarding.hostSummary;
      }
      return state.revocationConfirmed === false
        ? 'Disconnected locally. Browser credentials were cleared, but server-side revocation could not be confirmed. The session remains capped at its 10-minute absolute lifetime or ends on agent restart.'
        : state.reason === 'expired'
          ? 'Session expired. Connect again when ready.'
          : state.reason === 'network'
            ? 'Local agent did not respond. Connection is unconfirmed.'
            : 'Disconnected. Connect again when ready.';
  }
}

export interface AgentOpenRequest {
  readonly id: number;
}

export interface AgentConnectionControlsProps {
  readonly openRequest?: AgentOpenRequest | null;
  readonly renderTrigger?: boolean;
  readonly onStateChange?: (state: ConnectionState) => void;
  readonly onExecutionTransportChange?: (transport: AuthorizedExecutionTransport | null) => void;
  readonly runtimeOnboarding?: RuntimeOnboardingModel;
  readonly onRefreshCapabilities?: () => void;
}

export function AgentConnectionControls({
  openRequest = null,
  renderTrigger = true,
  onStateChange,
  onExecutionTransportChange,
  runtimeOnboarding,
  onRefreshCapabilities,
}: AgentConnectionControlsProps = {}) {
  const [state, setState] = useState<ConnectionState>({ kind: 'unpaired' });
  const [remaining, setRemaining] = useState(0);
  const [pairing, setPairing] = useState(false);
  const pairingAttempt = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const client = useRef<ReturnType<typeof createAgentClient> | null>(null);
  const lastOpenRequestId = useRef(0);

  useEffect(() => {
    const active = createAgentClient(setState);
    client.current = active;
    return () => {
      active.dispose();
      client.current = null;
      lastReportedSessionRef.current = null;
      onExecutionTransportChange?.(null);
    };
  }, [onExecutionTransportChange]);

  const lastReportedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    onStateChange?.(state);
    const liveTransport =
      state.kind === 'connected' || state.kind === 'checking'
        ? (client.current?.getExecutionTransport() ?? null)
        : null;
    const nextSession = liveTransport?.sessionId ?? null;
    if (nextSession !== lastReportedSessionRef.current) {
      lastReportedSessionRef.current = nextSession;
      onExecutionTransportChange?.(liveTransport);
    }
  }, [state, onStateChange, onExecutionTransportChange]);

  useEffect(() => {
    if (!openRequest || openRequest.id === lastOpenRequestId.current) return;
    lastOpenRequestId.current = openRequest.id;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
    }
  }, [openRequest]);

  function handleDialogClosed() {
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener && opener.isConnected) {
      opener.focus();
    }
  }

  const deadline = state.kind === 'pairing' ? state.deadline : null;
  useEffect(() => {
    if (deadline === null) return;
    const update = () =>
      setRemaining(Math.max(0, Math.min(60, Math.ceil((deadline - performance.now()) / 1000))));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [deadline]);

  const onboarding =
    runtimeOnboarding ??
    deriveRuntimeOnboardingModel({
      agentState: state,
      pythonHostStatus: {
        kind: 'not_connected',
        reason: 'Connect the experimental local execution host to check Python availability.',
      },
      leanHostStatus: {
        kind: 'not_connected',
        reason: 'Connect the experimental local execution host to check Lean 4 availability.',
      },
      observedPythonRuntime: null,
      observedLeanRuntime: null,
      disconnectedDuringExecution: false,
    });

  const busy = state.kind === 'pairing' || state.kind === 'checking';
  const tone = onboarding.hostTone;

  return (
    <>
      {renderTrigger && (
        <button
          type="button"
          className="agent-connection-toggle topbar-tool-btn"
          aria-haspopup="dialog"
          aria-label={`Local agent · ${state.kind}`}
          onClick={() => {
            openerRef.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
            dialog.current?.showModal();
          }}
        >
          <Cpu size={14} className="topbar-btn-icon" aria-hidden="true" />
          <span className="agent-toggle-full">Local Agent</span>
          <span className="agent-toggle-compact" aria-hidden="true">
            Agent
          </span>
        </button>
      )}

      <dialog
        className="ds-dialog agent-connection"
        ref={dialog}
        aria-labelledby="agent-heading"
        onClose={handleDialogClosed}
      >
        <DialogHeader
          headingId="agent-heading"
          title="Local agent connection"
          subtitle="Connect your local Windows host for optional Python 3 and core Lean 4 cell execution."
          icon={<Cpu size={18} className="dialog-heading-icon" aria-hidden="true" />}
          closeLabel="Close local agent dialog"
          onClose={() => dialog.current?.close()}
        />

        <div className="agent-status-card" data-testid="runtime-host-summary">
          <div className="agent-status-row">
            <span className="agent-status-title">
              <StatusDot tone={tone} />
              <strong>Host status</strong>
            </span>
            <span data-testid="runtime-host-badge">
              <Badge tone={tone}>{onboarding.hostBadge}</Badge>
            </span>
          </div>
          <p className="agent-status-message" aria-live="polite" data-testid="agent-state">
            {message(state, onboarding)}
          </p>
          <div className="agent-host-meta-row">
            <span>Host mode: {onboarding.hostTypeLabel}</span>
            {onboarding.hostEpochShort ? (
              <span>
                Epoch <code>{onboarding.hostEpochShort}</code>
              </span>
            ) : null}
          </div>
        </div>

        {onboarding.phase === 'host_disconnected_during_execution' ? (
          <AlertBanner tone="error" role="alert">
            <div className="runtime-inline-alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                Local host disconnected while execution was active. Process termination is
                unconfirmed — inspect Sigmath Host Manager diagnostics before reconnecting.
              </span>
            </div>
          </AlertBanner>
        ) : null}

        {state.kind === 'pairing' ? (
          <AlertBanner tone="warning">
            <p className="agent-pair-note">
              Verify <strong>http://127.0.0.1:5173</strong> and click <strong>Approve</strong> in{' '}
              <strong>Sigmath Host Manager</strong> (expires in {remaining}s):
            </p>
            <code className="agent-pair-code" data-testid="pair-code">
              {state.requestId}
            </code>
            <p className="agent-pair-cmd">
              Advanced developer CLI fallback: <code>approve {state.requestId}</code> or{' '}
              <code>deny {state.requestId}</code>.
            </p>
          </AlertBanner>
        ) : null}

        <div className="agent-actions">
          <Button
            variant="primary"
            disabled={busy || pairing || state.kind === 'connected'}
            loading={busy || pairing}
            onClick={() => {
              const attempt = ++pairingAttempt.current;
              setPairing(true);
              void client.current?.pair().finally(() => {
                if (pairingAttempt.current === attempt) setPairing(false);
              });
            }}
          >
            Connect Local Agent
          </Button>
          {pairing ? (
            <Button
              variant="secondary"
              onClick={() => {
                pairingAttempt.current++;
                client.current?.cancelPairing();
                setPairing(false);
              }}
            >
              Cancel pairing
            </Button>
          ) : null}
          <Button
            variant="secondary"
            disabled={state.kind !== 'connected'}
            leadingIcon={<RefreshCw size={13} aria-hidden="true" />}
            onClick={() => {
              void client.current?.checkStatus();
              onRefreshCapabilities?.();
            }}
          >
            Check status
          </Button>
          <Button
            variant="ghost"
            leadingIcon={<Unplug size={13} aria-hidden="true" />}
            onClick={() => void client.current?.disconnect()}
          >
            Disconnect agent
          </Button>
        </div>

        {/* Independent Python 3 and Lean 4 Runtime Readiness Dashboard */}
        <section className="runtime-cards-grid" aria-label="Local mathematical runtimes">
          {[onboarding.python, onboarding.lean].map((rt) => (
            <div
              key={rt.language}
              className="runtime-card"
              data-testid={`runtime-card-${rt.language}`}
            >
              <div className="runtime-card-head">
                <strong className="runtime-card-title">{rt.title}</strong>
                <span data-testid={`runtime-badge-${rt.language}`}>
                  <Badge tone={rt.tone}>{rt.badge}</Badge>
                </span>
              </div>
              <p className="runtime-card-summary">{rt.summary}</p>
              <dl className="runtime-card-meta">
                <dt>Observed runtime</dt>
                <dd data-testid={`runtime-observed-${rt.language}`}>
                  {rt.observedConciseIdentity ?? 'Not yet observed'}
                </dd>
              </dl>
              <p className="runtime-card-scope">{rt.scopeNote}</p>
            </div>
          ))}
        </section>

        {/* Honest local execution & native approval boundaries */}
        <div className="runtime-safety-note" data-testid="runtime-safety-note">
          <ShieldAlert size={14} aria-hidden="true" className="runtime-safety-icon" />
          <div>
            <strong>Native approval &amp; local boundaries:</strong> {onboarding.nativeApprovalNote}{' '}
            {onboarding.limitationsNote}
          </div>
        </div>

        <Disclosure summary={`Setup & troubleshooting · ${onboarding.guidance.title}`}>
          <div className="runtime-onboarding-body" data-testid="runtime-onboarding-guidance">
            <ol className="runtime-steps-list">
              {onboarding.guidance.steps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ol>
            {onboarding.guidance.troubleshooting.length > 0 ? (
              <ul className="runtime-troubleshoot-list">
                {onboarding.guidance.troubleshooting.map((tip, idx) => (
                  <li key={idx}>{tip}</li>
                ))}
              </ul>
            ) : null}
            {onboarding.guidance.advancedDeveloperNotes.length > 0 ? (
              <details className="runtime-dev-disclosure" data-testid="runtime-dev-cli-notes">
                <summary>Advanced developer CLI note</summary>
                <ul className="runtime-troubleshoot-list">
                  {onboarding.guidance.advancedDeveloperNotes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        </Disclosure>

        <Disclosure summary="Connection details & diagnostics">
          <dl className="agent-details-list">
            <dt>Host mode</dt>
            <dd>{onboarding.hostTypeLabel}</dd>
            <dt>Python 3</dt>
            <dd>
              {onboarding.python.badge}
              {onboarding.python.observedFullIdentity
                ? ` · ${onboarding.python.observedFullIdentity}`
                : ''}
            </dd>
            <dt>Lean 4</dt>
            <dd>
              {onboarding.lean.badge}
              {onboarding.lean.observedFullIdentity
                ? ` · ${onboarding.lean.observedFullIdentity}`
                : ''}{' '}
              (Mathlib not provisioned)
            </dd>
            <dt>Offline editing</dt>
            <dd>Markdown, KaTeX, Interactive Plot, and Backup v3 work without pairing.</dd>
            {state.kind === 'connected' ? (
              <>
                <dt>Session scope</dt>
                <dd>Memory-only · 10-minute absolute lifetime</dd>
                <dt>Rust agent</dt>
                <dd>Reachable at the same origin (http://127.0.0.1:5173)</dd>
              </>
            ) : null}
            <dt>Origin boundary</dt>
            <dd>
              Notebooks are stored per browser origin; move between origins via Backup export and
              import.
            </dd>
          </dl>
        </Disclosure>

        <div className="ds-dialog-footer">
          <Button variant="ghost" onClick={() => dialog.current?.close()}>
            Close connection
          </Button>
        </div>
      </dialog>
    </>
  );
}
