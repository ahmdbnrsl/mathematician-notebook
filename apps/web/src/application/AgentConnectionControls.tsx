import { useEffect, useRef, useState } from 'react';
import { createAgentClient, type ConnectionState } from './agentClient';
import './agentConnection.css';
function message(state: ConnectionState): string {
    switch (state.kind) {
        case 'connected': return 'Agent connected · Authenticated diagnostics';
        case 'pairing': return 'Awaiting approval in the trusted local Rust console. Not connected yet.';
        case 'checking': return 'Checking agent…';
        case 'unpaired': return 'Not paired';
        case 'incompatible': return 'Protocol incompatible. Check that the notebook and agent builds match.';
        case 'error': return ({ busy: 'Another pairing request is pending. Wait for it to expire or decline it in the console.', denied: 'Pairing declined.', rate_limited: 'Too many pairing attempts. Wait a minute before trying again.', unavailable: 'Local agent unavailable. Start the trusted notebook host, then connect explicitly.' })[state.code];
        case 'disconnected': return state.revocationConfirmed === false
            ? 'Disconnected locally. Browser credentials were cleared, but server-side revocation could not be confirmed. The session remains capped at its 10-minute absolute lifetime or ends on agent restart.'
            : state.reason === 'expired' ? 'Session expired. Connect again when ready.'
                : state.reason === 'network' ? 'Local agent did not respond. Connection is unconfirmed.'
                    : 'Disconnected. Connect again when ready.';
    }
}
export function AgentConnectionControls() {
    const [state, setState] = useState<ConnectionState>({ kind: 'unpaired' });
    const [remaining, setRemaining] = useState(0);
    const [pairing, setPairing] = useState(false);
    const pairingAttempt = useRef(0);
    const dialog = useRef<HTMLDialogElement>(null);
    const client = useRef<ReturnType<typeof createAgentClient> | null>(null);
    useEffect(() => {
        const active = createAgentClient(setState);
        client.current = active;
        return () => {
            active.dispose();
            client.current = null;
        };
    }, []);
    const deadline = state.kind === 'pairing' ? state.deadline : null;
    useEffect(() => {
        if (deadline === null)
            return;
        const update = () => setRemaining(Math.max(0, Math.min(60, Math.ceil((deadline - performance.now()) / 1000))));
        update();
        const timer = setInterval(update, 1000);
        return () => clearInterval(timer);
    }, [deadline]);
    const busy = state.kind === 'pairing' || state.kind === 'checking';
    return <>
    <button type="button" className="agent-connection-toggle" aria-haspopup="dialog" aria-label={`Local agent · ${state.kind}`} onClick={() => dialog.current?.showModal()}>
      <span className="agent-toggle-full">Local Agent</span>
      <span className="agent-toggle-compact" aria-hidden="true">Agent</span>
    </button>
    <dialog className="agent-connection" ref={dialog} aria-labelledby="agent-heading">
      <h2 id="agent-heading">Local agent connection</h2>
      <p>Editing, Markdown preview and browser backup work without pairing. This connection provides authenticated diagnostics only, not Python, Lean or Mathlib execution.</p>
      <p aria-live="polite" data-testid="agent-state">{message(state)}</p>
      {state.kind === 'pairing' && <>
        <p>Verify <strong>http://127.0.0.1:5173</strong> and compare the full public code with the trusted Rust console:</p>
        <code className="agent-pair-code" data-testid="pair-code">{state.requestId}</code>
        <p>Type <code>approve {state.requestId}</code> there to approve, or <code>deny {state.requestId}</code> to decline.</p>
        <p>Expires in {remaining}s · One-time request</p>
        <p>Close keeps this request active. Cancel pairing clears it from this browser; the server request expires within 60 seconds.</p>
      </>}
      {state.kind === 'connected' && <dl>
        <dt>Rust agent</dt><dd>Reachable at the same origin</dd>
        <dt>Session scope</dt><dd>Diagnostic status only · memory-only · 10 minutes absolute</dd>
        <dt>Math runtimes</dt><dd>Execution not connected</dd>
      </dl>}
      <div className="agent-actions">
        <button type="button" disabled={busy || pairing || state.kind === 'connected'} onClick={() => {
            const attempt = ++pairingAttempt.current;
            setPairing(true);
            void client.current?.pair().finally(() => {
                if (pairingAttempt.current === attempt)
                    setPairing(false);
            });
        }}>Connect Local Agent</button>
        {pairing && <button type="button" onClick={() => {
        pairingAttempt.current++;
        client.current?.cancelPairing();
        setPairing(false);
    }}>Cancel pairing</button>}
        <button type="button" disabled={state.kind !== 'connected'} onClick={() => void client.current?.checkStatus()}>Check status</button>
        <button type="button" onClick={() => void client.current?.disconnect()}>Disconnect agent</button>
        <button type="button" onClick={() => dialog.current?.close()}>Close connection</button>
      </div>
      <p>Trusted local machine prototype. If your library is empty, check the browser profile and origin. Other origins require explicit backup export and restore; nothing moves automatically.</p>
    </dialog>
  </>;
}
