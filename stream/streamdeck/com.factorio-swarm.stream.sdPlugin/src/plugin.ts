// The Stream Deck plugin: one action whose setting chooses its role. It shows the state the control server pushes (server-sent
// events on 127.0.0.1) and sends a fixed command per key press. It has no other reach: no OBS, no files, no shell.
import http from 'node:http';
import { connectWs } from './wslite.ts';
import { commandFor, faceFor, faceSvg, isRole, type Role, type State } from './keys.ts';

const ACTION = 'com.factorio-swarm.stream.role';
const CONTROL_PORT = Number(process.env.SWARM_STREAM_PORT) || 4470;

function argValue(name: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : '';
}

const port = Number(argValue('-port'));
const uuid = argValue('-pluginUUID');
const registerEvent = argValue('-registerEvent');

const keys = new Map<string, Role | undefined>(); // context -> role
let state: State = { obs: { connected: false } };
let ws: ReturnType<typeof connectWs> | undefined;

const send = (o: object) => ws?.send(JSON.stringify(o));
function render(context: string): void {
  const role = keys.get(context);
  if (!role) { send({ event: 'setImage', context, payload: { image: '', target: 0 } }); send({ event: 'setTitle', context, payload: { title: 'choose role' } }); return; }
  send({ event: 'setTitle', context, payload: { title: '' } });
  send({ event: 'setImage', context, payload: { image: faceSvg(faceFor(role, state)), target: 0 } });
}
const renderAll = () => { for (const c of keys.keys()) render(c); };

function post(cmd: string, arg: string | undefined, done: (ok: boolean) => void): void {
  const body = JSON.stringify({ cmd, ...(arg !== undefined ? { arg } : {}) });
  const req = http.request({ host: '127.0.0.1', port: CONTROL_PORT, path: '/cmd', method: 'POST', timeout: 4000, headers: { 'content-type': 'application/json', 'x-swarm': '1', 'content-length': Buffer.byteLength(body) } }, (res) => { res.resume(); res.on('end', () => done(res.statusCode === 200)); });
  req.on('error', () => done(false));
  req.on('timeout', () => req.destroy());
  req.end(body);
}

function follow(): void {
  let chunk = '';
  let beat = Date.now();
  const retry = () => setTimeout(follow, 2000);
  const req = http.get({ host: '127.0.0.1', port: CONTROL_PORT, path: '/events', headers: { accept: 'text/event-stream' } }, (res) => {
    res.setEncoding('utf8');
    const watchdog = setInterval(() => { if (Date.now() - beat > 40_000) req.destroy(); }, 10_000);
    res.on('data', (d: string) => {
      beat = Date.now();
      chunk += d;
      for (let i = chunk.indexOf('\n\n'); i >= 0; i = chunk.indexOf('\n\n')) {
        const ev = chunk.slice(0, i);
        chunk = chunk.slice(i + 2);
        if (ev.startsWith('data: ')) { try { state = JSON.parse(ev.slice(6)); renderAll(); } catch { /* ignore a bad line */ } }
      }
    });
    res.on('close', () => { clearInterval(watchdog); state = { obs: { connected: false } }; renderAll(); retry(); });
  });
  req.on('error', () => { state = { obs: { connected: false } }; renderAll(); retry(); });
}

function onMessage(text: string): void {
  let m: any;
  try { m = JSON.parse(text); } catch { return; }
  if (m.action !== undefined && m.action !== ACTION) return;
  const ctx: string = m.context;
  if (m.event === 'willAppear' || m.event === 'didReceiveSettings') {
    const r = m.payload?.settings?.role;
    keys.set(ctx, isRole(r) ? r : undefined);
    render(ctx);
  } else if (m.event === 'willDisappear') keys.delete(ctx);
  else if (m.event === 'keyDown') {
    const role = keys.get(ctx);
    const c = role ? commandFor(role, state) : null;
    if (!c) { send({ event: 'showAlert', context: ctx }); return; }
    post(c.cmd, c.arg, (ok) => { if (!ok) send({ event: 'showAlert', context: ctx }); });
  } else if (m.event === 'propertyInspectorDidAppear') send({ event: 'getSettings', context: ctx });
}

if (port && uuid && registerEvent) {
  ws = connectWs(port, { open: () => { send({ event: registerEvent, uuid }); follow(); }, message: onMessage, close: () => process.exit(0) });
}
