import { Cpu, RefreshCw, Unplug } from 'lucide-react';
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
import './agentConnection.css';

function message(state: ConnectionState): string {
  switch (state.kind) {
    case 'connected':
      return 'Agent connected · Authenticated diagnostics';
    case 'pairing':
      return 'Awaiting approval in the trusted local Rust console. Not connected yet.';
    case 'checking':
      return 'Checking agent…';
    case 'unpaired':
      return 'Not paired';
    case 'incompatible':
      return 'Protocol incompatible. Check that the notebook and agent builds match.';
    case 'error':
      return {
        busy: 'Another pairing request is pending. Wait for it to expire or decline it in the console.',
        denied: 'Pairing declined.',
        rate_limited: 'Too many pairing attempts. Wait a minute before trying again.',
        unavailable: 'Local agent unavailable. Start the trusted notebook host, then connect explicitly.',
      }[state.code];
    case 'disconnected':
      return state.revocationConfirmed === false
        ? 'Disconnected locally. Browser credentials were cleared, but server-side revocation could not be confirmed. The session remains capped at its 10-minute absolute lifetime or ends on agent restart.'
        : state.reason === 'expired'
          ? 'Session expired. Connect again when ready.'
          : state.reason === 'network'
            ? 'Local agent did not respond. Connection is unconfirmed.'
            : 'Disconnected. Connect again when ready.';
  }
}

function statusTone(state: ConnectionState): 'neutral' | 'success' | 'warning' | 'danger' {
  switch (state.kind) {
    case 'connected':
      return 'success';
    case 'pairing':
    case 'checking':
      return 'warning';
    case 'incompatible':
    case 'error':
      return 'danger';
    default:
      return 'neutral';
  }
}

function statusBadgeLabel(state: ConnectionState): string {
  switch (state.kind) {
    case 'connected':
      return 'Connected';
    case 'pairing':
      return 'Waiting for approval';
    case 'checking':
      return 'Checking';
    case 'incompatible':
      return 'Incompatible';
    case 'error':
      return 'Unavailable';
    case 'disconnected':
      return 'Disconnected';
    case 'unpaired':
      return 'Not connected';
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
}

export function AgentConnectionControls({
  openRequest = null,
  renderTrigger = true,
  onStateChange,
  onExecutionTransportChange,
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

  const busy = state.kind === 'pairing' || state.kind === 'checking';
  const tone = statusTone(state);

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
          subtitle="Optional local host diagnostics on this machine."
          icon={<Cpu size={18} className="dialog-heading-icon" aria-hidden="true" />}
          closeLabel="Close local agent dialog"
          onClose={() => dialog.current?.close()}
        />

        <div className="agent-status-card">
          <div className="agent-status-row">
            <span className="agent-status-title">
              <StatusDot tone={tone} />
              <strong>Host status</strong>
            </span>
            <Badge
              tone={
                tone === 'success'
                  ? 'success'
                  : tone === 'danger'
                    ? 'danger'
                    : tone === 'warning'
                      ? 'warning'
                      : 'neutral'
              }
            >
              {statusBadgeLabel(state)}
            </Badge>
          </div>
          <p className="agent-status-message" aria-live="polite" data-testid="agent-state">
            {message(state)}
          </p>
        </div>

        {state.kind === 'pairing' ? (
          <AlertBanner tone="warning">
            <p className="agent-pair-note">
              Verify <strong>http://127.0.0.1:5173</strong> and approve this code in your local
              Rust console (expires in {remaining}s):
            </p>
            <code className="agent-pair-code" data-testid="pair-code">
              {state.requestId}
            </code>
            <p className="agent-pair-cmd">
              Run <code>approve {state.requestId}</code> or <code>deny {state.requestId}</code>.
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
            onClick={() => void client.current?.checkStatus()}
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

        <Disclosure summary="Connection details & diagnostics">
          <dl className="agent-details-list">
            <dt>Capabilities</dt>
            <dd>Authenticated diagnostics only (Python, Lean, and Mathlib runtimes not connected).</dd>
            <dt>Offline editing</dt>
            <dd>Markdown editing, KaTeX preview, and local backups work without pairing.</dd>
            {state.kind === 'connected' ? (
              <>
                <dt>Session scope</dt>
                <dd>Memory-only · 10-minute absolute lifetime</dd>
                <dt>Rust agent</dt>
                <dd>Reachable at the same origin</dd>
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
