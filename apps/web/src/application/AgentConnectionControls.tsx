import {useEffect,useRef,useState} from 'react';
import {createAgentClient,type ConnectionState} from './agentClient';
export function AgentConnectionControls(){
 const [state,setState]=useState<ConnectionState>({kind:'unpaired'});
 const client=useRef<ReturnType<typeof createAgentClient>|null>(null);
 useEffect(()=>{client.current=createAgentClient(setState);return()=>{client.current?.dispose();client.current=null;};},[]);
 const busy=state.kind==='pairing'||state.kind==='checking';
 return <details><summary>Local agent connection</summary>
  <p>Trusted local machine prototype at http://127.0.0.1:5173. Agent diagnostics do not establish Python or Lean readiness.</p>
  <p>If your library is empty, check the browser profile and origin. Other origins require explicit backup export and restore; nothing is moved automatically.</p>
  <p aria-live="polite" data-testid="agent-state">{state.kind==='connected'?'Connected — diagnostic service only':state.kind==='pairing'?`Compare this request code with the trusted agent console, verify the address, then type approve ${state.requestId}`:state.kind==='disconnected'?`Disconnected: ${state.reason}${state.revocationConfirmed===false?' — server revocation unconfirmed':''}`:state.kind==='error'?`Agent error: ${state.code}`:state.kind==='incompatible'?`Incompatible agent: ${state.reason}`:state.kind==='checking'?'Checking agent…':'Not paired'}</p>
  <button type="button" disabled={busy} onClick={()=>void client.current?.pair()}>Connect agent</button>
  <button type="button" disabled={!busy} onClick={()=>client.current?.cancelPairing()}>Cancel pairing</button>
  <button type="button" disabled={state.kind!=='connected'} onClick={()=>void client.current?.checkStatus()}>Check agent status</button>
  <button type="button" onClick={()=>void client.current?.disconnect()}>Disconnect agent</button>
 </details>;
}
