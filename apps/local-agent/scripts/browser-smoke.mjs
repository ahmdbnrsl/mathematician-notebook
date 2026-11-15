// Windows-only, isolated Edge diagnostic. Never log IPC/CDP payloads or secrets.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const verify = (condition, message) => { if (!condition) throw new Error(message); };
async function waitUntil(check, ms, label) {
  const end = Date.now() + ms;
  do {
    const result = await check();
    if (result) return result;
    await delay(25);
  } while (Date.now() < end);
  throw new Error(label);
}
async function deadline(promise, ms, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  })]); } finally { clearTimeout(timer); }
}

function launchAgent() {
  const child = spawn(path.join(root, 'target', 'release', 'notebook-local-agent.exe'), ['--diagnostic-pipe'], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
  child.on('error', () => {});
  let logs = '';
  child.stderr.setEncoding('utf8').on('data', data => { logs += data; });
  const lines = createInterface({ input: child.stdout });
  const buffered = [];
  const waiters = [];
  lines.on('line', line => waiters.length ? waiters.shift()(line) : buffered.push(line));
  const next = () => deadline(buffered.length ? Promise.resolve(buffered.shift())
    : new Promise(resolve => waiters.push(resolve)), 10000, 'agent IPC timed out');
  return { child, exited, next, logs: () => logs,
    count: async () => { child.stdin.write('count\n'); return Number(await next()); },
    stop: async () => {
      child.stdin.end('stop\n');
      const code = await deadline(exited, 6000, 'agent shutdown timed out');
      verify(code === 0, 'agent exit failed');
    },
  };
}

async function connectCdp(url) {
  const socket = new WebSocket(url);
  await deadline(new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('browser connection failed')), { once: true });
  }), 10000, 'browser connection timed out');
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const handler = pending.get(message.id);
    if (!handler) return;
    pending.delete(message.id);
    if (message.error) handler.reject(new Error('browser command failed'));
    else handler.resolve(message.result);
  });
  const send = (method, params = {}) => deadline(new Promise((resolve, reject) => {
    const call = ++id;
    pending.set(call, { resolve, reject });
    socket.send(JSON.stringify({ id: call, method, params }));
  }), 10000, 'browser command timed out');
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    verify(!result.exceptionDetails, 'browser evaluation failed');
    return result.result.value;
  };
  return { send, evaluate, close: () => socket.close() };
}

let agent, edge, cdp, profile, hostile;
let capability = '';
let phase = 'setup';
let failed = false;
try {
  verify(process.platform === 'win32', 'Windows is required');
  const edgePath = path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  await access(edgePath);
  agent = launchAgent();
  const port = Number(await agent.next());
  capability = await agent.next();
  verify(Number.isInteger(port) && port > 0 && /^[a-f0-9]{64}$/.test(capability), 'invalid diagnostic bootstrap');
  const origin = `http://127.0.0.1:${port}`;
  profile = await mkdtemp(path.join(root, '.browser-smoke-'));
  edge = spawn(edgePath, [
    '--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-extensions', '--disable-default-apps', '--disable-breakpad', 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  edge.on('error', () => {});
  const debugPort = await waitUntil(async () => {
    try { return Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
    catch { return false; }
  }, 15000, 'Edge startup timed out');
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = pages.find(item => item.type === 'page');
  verify(page?.webSocketDebuggerUrl, 'missing browser page');
  cdp = await connectCdp(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  console.log(`Browser: ${(await cdp.send('Browser.getVersion')).product}`);
  const navigate = async url => {
    await cdp.send('Page.navigate', { url });
    await waitUntil(() => cdp.evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`),
      10000, 'navigation timed out');
  };

  phase = 'fixture opening';
  await navigate(`${origin}/`);
  verify(await agent.count() === 0, 'opening invoked a protected operation');
  verify(await cdp.evaluate("document.querySelector('#status').textContent") === 'Not run', 'fixture not idle');
  console.log('PASS fixture opens without protected invocation');

  phase = 'authorized browser action';
  // Diagnostic-only manual-entry equivalent: capability moves over in-memory
  // pipes/WebSocket to the password field, never into a URL or persisted store.
  await cdp.evaluate(`document.querySelector('#capability').value = ${JSON.stringify(capability)}; document.querySelector('#probe').click(); undefined`);
  await waitUntil(async () => await cdp.evaluate("document.querySelector('#status').textContent") !== 'Checking…',
    10000, 'probe timed out');
  verify(await cdp.evaluate("document.querySelector('#status').textContent") === 'Probe accepted', 'authorized probe failed');
  verify(await agent.count() === 1, 'authorized invocation count wrong');
  verify(await cdp.evaluate("document.querySelector('#capability').value === '' && localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === ''"), 'browser retained capability or storage');
  console.log('PASS explicit browser action accepted; input cleared; no persistent web storage');

  phase = 'authorized bounded status';
  const diagnostic = await cdp.evaluate(`fetch('/probe',{method:'POST',headers:{'Content-Type':'text/plain','X-Session-Capability':${JSON.stringify(capability)}},body:'status'}).then(async r=>({code:r.status,text:await r.text()}))`);
  verify(diagnostic.code === 200 && diagnostic.text.length <= 512, 'status response failed');
  const status = JSON.parse(diagnostic.text);
  verify(Object.keys(status).sort().join(',') === 'agent_version,capabilities,lifecycle,protocol_version,session_id', 'unexpected status fields');
  verify(status.protocol_version === 1 && status.agent_version === '0.0.1' && status.lifecycle === 'running' && JSON.stringify(status.capabilities) === '["probe","status"]' && /^[a-f0-9]{64}$/.test(status.session_id), 'status contract mismatch');
  verify(!diagnostic.text.includes(capability) && await agent.count() === 1, 'status leaked secret or invoked probe');
  verify(await cdp.evaluate("fetch('/probe',{method:'POST',headers:{'Content-Type':'text/plain'},body:'status'}).then(r=>r.status)") === 401, 'unauthorized status accepted');
  console.log('PASS authorized bounded diagnostic status; no runtime readiness; missing capability denied');

  phase = 'missing capability';
  verify(await cdp.evaluate("fetch('/probe', {method:'POST',headers:{'Content-Type':'text/plain'},body:'probe'}).then(r=>r.status)") === 401, 'missing capability accepted');
  verify(await agent.count() === 1, 'rejected request invoked handler');
  console.log('PASS missing capability causes zero additional invocations');

  phase = 'hostile browser origin';
  // Deliberately different loopback origin; no weakening of browser security.
  hostile = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end('<!doctype html><title>Hostile origin diagnostic</title><body>Cross-origin attack fixture</body>');
  });
  hostile.listen(0, '127.0.0.1');
  await once(hostile, 'listening');
  await navigate(`http://127.0.0.1:${hostile.address().port}/`);
  const attack = await cdp.evaluate(`(async()=>{
    const target=${JSON.stringify(`${origin}/probe`)};
    const preflight=await fetch(target,{method:'POST',headers:{'Content-Type':'text/plain','X-Session-Capability':${JSON.stringify(capability)}},body:'probe'}).then(()=>false,()=>true);
    const simple=await fetch(target,{method:'POST',headers:{'Content-Type':'text/plain'},body:'probe'}).then(()=>false,()=>true);
    await new Promise(resolve=>{const frame=document.createElement('iframe');frame.name='sink';document.body.append(frame);
      const form=document.createElement('form');form.method='POST';form.action=target;form.target='sink';
      const input=document.createElement('input');input.name='probe';input.value='yes';form.append(input);document.body.append(form);
      frame.addEventListener('load',resolve,{once:true});form.submit();});
    return preflight && simple;
  })()`);
  verify(attack, 'browser cross-origin response exposed');
  verify(await cdp.evaluate(`fetch(${JSON.stringify(origin + '/probe')},{method:'POST',headers:{'Content-Type':'text/plain','X-Session-Capability':${JSON.stringify(capability)}},body:'status'}).then(()=>false,()=>true)`), 'cross-origin status exposed');
  verify(await agent.count() === 1, 'cross-origin request invoked handler');
  console.log('PASS hostile preflight, simple fetch and form cause zero additional invocations');

  phase = 'opaque origin';
  await navigate('data:text/html,%3Ctitle%3EOpaque%20origin%20diagnostic%3C/title%3E');
  verify(await cdp.evaluate('location.origin') === 'null', 'opaque origin not established');
  verify(await cdp.evaluate(`fetch(${JSON.stringify(`${origin}/probe`)},{method:'POST',mode:'no-cors',headers:{'Content-Type':'text/plain'},body:'probe'}).then(()=>true,()=>true)`) === true, 'opaque origin test failed');
  verify(await agent.count() === 1, 'opaque origin invoked handler');
  console.log('PASS opaque-origin browser request causes zero additional invocations');

  phase = 'restart invalidation';
  await agent.stop();
  verify(!agent.logs().includes(capability), 'capability appeared in application logs');
  const oldCapability = capability;
  agent = launchAgent();
  const nextPort = Number(await agent.next());
  capability = await agent.next();
  const nextOrigin = `http://127.0.0.1:${nextPort}`;
  verify(capability !== oldCapability, 'session capability reused');
  const rejected = await fetch(`${nextOrigin}/probe`, {method:'POST', headers:{
    Origin:nextOrigin,'Content-Type':'text/plain','X-Session-Capability':oldCapability,
  },body:'probe'});
  verify(rejected.status === 401 && await agent.count() === 0, 'old process capability accepted');
  const staleStatus = await fetch(`${nextOrigin}/probe`, {method:'POST',headers:{Origin:nextOrigin,'Content-Type':'text/plain','X-Session-Capability':oldCapability},body:'status'});
  verify(staleStatus.status === 401, 'stale status capability accepted');
  const restarted = await fetch(`${nextOrigin}/probe`, {method:'POST',headers:{Origin:nextOrigin,'Content-Type':'text/plain','X-Session-Capability':capability},body:'status'});
  verify(restarted.status === 200 && (await restarted.json()).session_id !== status.session_id, 'status session not renewed');
  await agent.stop();
  verify(!agent.logs().includes(capability) && !agent.logs().includes(oldCapability), 'secret in logs');
  console.log('PASS process restart invalidates capability; graceful shutdown; sanitized application logs');
} catch {
  failed = true;
  // Raw exceptions or CDP messages could contain evaluated input. Never print.
  console.error(`FAIL browser smoke during ${phase} (details suppressed to protect diagnostic input)`);
} finally {
  capability = '';
  if (cdp) cdp.close();
  if (hostile) { hostile.closeAllConnections(); hostile.close(); }
  if (agent && agent.child.exitCode === null) {
    try { await agent.stop(); } catch { agent.child.kill(); }
  }
  if (edge && edge.exitCode === null) {
    edge.kill();
    await deadline(once(edge, 'exit'), 5000, 'Edge exit timed out').catch(() => {});
  }
  if (profile) {
    // Verify the absolute deletion target is our generated child of this package.
    const resolved = path.resolve(profile);
    if (path.dirname(resolved) !== root || !path.basename(resolved).startsWith('.browser-smoke-')) {
      failed = true;
      console.error('FAIL unsafe cleanup target rejected');
    } else {
      try { await rm(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
      catch { failed = true; console.error('FAIL temporary browser profile cleanup'); }
    }
  }
}
process.exitCode = failed ? 1 : 0;
