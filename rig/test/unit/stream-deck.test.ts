import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ROLES, commandFor, faceFor, faceSvg, type State } from '../../../stream/streamdeck/com.factorio-swarm.stream.sdPlugin/src/keys.ts';
import { connectWs } from '../../../stream/streamdeck/com.factorio-swarm.stream.sdPlugin/src/wslite.ts';
import { startControl, type Command } from '../../src/stream/control.ts';
import { frame, parseFrames } from './fake-obs.ts';

const S: State = { obs: { connected: true, onAir: 'Focus' }, layout: { focus: 'kit', strip: true, labels: false, owner: true }, slots: ['mira', 'kit', null, null], feeds: [{ name: 'mira', state: 'down' }, { name: 'kit', state: 'live' }, { name: 'owner', state: 'down' }] };

test('keys: every role sends the right command', () => {
  assert.deepEqual(ROLES.map((r) => commandFor(r, S)), [
    { cmd: 'overview' }, { cmd: 'grid' }, { cmd: 'board' }, { cmd: 'starting' }, { cmd: 'brb' }, { cmd: 'code' }, { cmd: 'grafana' }, { cmd: 'focus', arg: 'owner' },
    { cmd: 'focus', arg: 'mira' }, { cmd: 'focus', arg: 'kit' }, null, null, { cmd: 'focus', arg: 'next' }, { cmd: 'focus', arg: 'prev' }, { cmd: 'strip', arg: 'toggle' }, { cmd: 'labels', arg: 'toggle' },
  ]);
});

test('keys: faces show the agent name, the scene on air, dim empty slots, a feed that is down, and OBS off', () => {
  assert.deepEqual(faceFor('focus-1', S), { title: 'mira', sub: 'offline', on: false, dim: false, red: false });
  assert.equal(faceFor('focus-2', S).on, true, 'the focused agent in the Focus scene is highlighted');
  assert.deepEqual(faceFor('focus-3', S), { title: 'empty', sub: '', on: false, dim: true, red: false });
  assert.equal(faceFor('overview', S).on, false);
  assert.equal(faceFor('overview', { ...S, obs: { connected: true, onAir: 'Overview' } }).on, true);
  assert.equal(faceFor('focus-owner', S).sub, '');
  assert.deepEqual([faceFor('strip', S).sub, faceFor('labels', S).sub], ['ON', 'OFF']);
  assert.equal(faceFor('focus-owner', { ...S, layout: { ...S.layout, owner: false } }).dim, true);
  const off = faceFor('overview', { obs: { connected: false } });
  assert.deepEqual([off.dim, off.sub], [true, 'OBS off']);
  assert.match(decodeURIComponent(faceSvg(faceFor('code', { ...S, code: { state: 'missing' } }))), /<circle[^>]*#e5383b/);
  assert.doesNotMatch(decodeURIComponent(faceSvg(faceFor('focus-2', S))), /<circle/);
  assert.match(decodeURIComponent(faceSvg({ title: 'a<b>&"', sub: '', on: false, dim: false, red: false })), /a&lt;b&gt;&amp;&quot;/);
});

test('keys: Code is green on air, marked red without a window or when hidden for privacy, unmarked with an older server', () => {
  const at = (onAir: string, state?: string) => faceFor('code', { ...S, obs: { connected: true, onAir }, ...(state ? { code: { state } } : {}) });
  assert.deepEqual(at('Code', 'live'), { title: 'Code', sub: '', on: true, dim: false, red: false });
  assert.deepEqual(at('Focus', 'ready'), { title: 'Code', sub: '', on: false, dim: false, red: false });
  assert.deepEqual(at('Focus', 'missing'), { title: 'Code', sub: 'no window', on: false, dim: false, red: true });
  assert.deepEqual(at('Code', 'hidden'), { title: 'Code', sub: 'hidden', on: true, dim: false, red: true });
  assert.equal(at('Code').red, false);
  assert.equal(faceFor('code', { obs: { connected: false } }).sub, 'OBS off');
});

test('keys: Grafana is green on air, says hidden, starting or not running, and has no red mark without a window: the press opens it', () => {
  const at = (onAir: string, state?: string) => { const f = faceFor('grafana', { ...S, obs: { connected: true, onAir }, ...(state ? { grafana: { state } } : {}) }); return [f.title, f.sub, f.on, f.red]; };
  assert.deepEqual(at('Grafana', 'live'), ['Grafana', '', true, false]);
  assert.deepEqual(at('Focus', 'ready'), ['Grafana', '', false, false]);
  assert.deepEqual(at('Focus', 'missing'), ['Grafana', '', false, false]);
  assert.deepEqual(at('Grafana', 'opening'), ['Grafana', 'starting', true, false]);
  assert.deepEqual(at('Grafana', 'hidden'), ['Grafana', 'hidden', true, true]);
  assert.deepEqual(at('Focus', 'down'), ['Grafana', 'not running', false, true]);
  assert.deepEqual(at('Focus'), ['Grafana', '', false, false], 'an older server');
});

/** A bare WebSocket server for the plugin to register with, like the Stream Deck app. */
function fakeDeck(onMsg: (m: any, send: (o: object) => void) => void): Promise<{ port: number; close: () => void; got: any[]; send: (o: object) => void }> {
  let last: (o: object) => void = () => {};
  const got: any[] = [];
  const socks = new Set<Duplex>();
  const server = http.createServer();
  server.on('upgrade', (req, socket: Duplex) => {
    socks.add(socket);
    const accept = createHash('sha1').update((req.headers['sec-websocket-key'] as string) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (o: object) => socket.write(frame(JSON.stringify(o)));
    last = send;
    let acc: Buffer = Buffer.alloc(0);
    socket.on('data', (b: Buffer) => { const r = parseFrames(Buffer.concat([acc, b])); acc = Buffer.from(r.rest); for (const t of r.texts) { const m = JSON.parse(t); got.push(m); onMsg(m, send); } });
    socket.on('error', () => {});
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ port: (server.address() as { port: number }).port, got, close: () => { for (const s of socks) s.destroy(); server.close(); }, send: (o) => last(o) })));
}

test('wslite: handshake, masked frames both ways, a frame longer than 125 bytes', async () => {
  const deck = await fakeDeck((m, send) => send({ echo: m.text }));
  try {
    const long = 'x'.repeat(70_000);
    const msgs: string[] = [];
    const ws = connectWs(deck.port, { open: () => { ws.send(JSON.stringify({ text: 'hi' })); ws.send(JSON.stringify({ text: long })); }, message: (t) => msgs.push(t), close: () => {} });
    const end = Date.now() + 3000;
    while (msgs.length < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    assert.equal(JSON.parse(msgs[0]).echo, 'hi');
    assert.equal(JSON.parse(msgs[1]).echo.length, 70_000);
    ws.close();
  } finally { deck.close(); }
});

test('plugin end to end: registers, draws keys from the pushed state, sends one fixed command per press, alerts on an empty slot', async () => {
  const ran: Command[] = [];
  let listeners: ((s: unknown) => void)[] = [];
  let state: unknown = { obs: { connected: true, onAir: 'Overview' }, layout: { focus: 'owner', strip: true, labels: true, owner: true }, slots: ['mira', null, null, null], feeds: [{ name: 'mira', state: 'live' }] };
  const ctl = await startControl({ run: async (c) => { ran.push(c); return { ok: true, message: 'ok' }; }, state: () => state, onState: (f) => { listeners.push(f); return () => { listeners = listeners.filter((x) => x !== f); }; } }, 0);
  const deck = await fakeDeck((m, send) => {
    if (m.event === 'registerPlugin') {
      send({ event: 'willAppear', action: 'com.factorio-swarm.stream.role', context: 'k1', payload: { settings: { role: 'overview' } } });
      send({ event: 'willAppear', action: 'com.factorio-swarm.stream.role', context: 'k2', payload: { settings: { role: 'focus-1' } } });
      send({ event: 'willAppear', action: 'com.factorio-swarm.stream.role', context: 'k3', payload: { settings: { role: 'focus-3' } } });
    }
  });
  const plugin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../stream/streamdeck/com.factorio-swarm.stream.sdPlugin/src/plugin.ts');
  const child = spawn(process.execPath, [plugin, '-port', String(deck.port), '-pluginUUID', 'U1', '-registerEvent', 'registerPlugin', '-info', '{}'], { env: { ...process.env, SWARM_STREAM_PORT: String(ctl.port) }, stdio: 'ignore' });
  const until = async (f: () => boolean) => { const end = Date.now() + 5000; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 25)); assert.ok(f(), 'timed out'); };
  const images = (ctx: string) => deck.got.filter((m) => m.event === 'setImage' && m.context === ctx);
  try {
    await until(() => deck.got.some((m) => m.event === 'registerPlugin' && m.uuid === 'U1'));
    await until(() => images('k1').length > 0 && images('k2').length > 0);
    // the first state arrives with the event stream: overview is on air, so its key is green
    const face = (ctx: string) => decodeURIComponent(images(ctx).at(-1).payload.image);
    await until(() => /#1b7f46/.test(face('k1')));
    // the plugin redraws key by key, each its own message: k1's new picture can arrive before k2's, so wait for k2's too
    await until(() => />mira</.test(face('k2')));
    // a state push changes the keys: Grid goes on air, the Overview key is no longer green
    state = { ...(state as object), obs: { connected: true, onAir: 'Grid' } };
    for (const l of listeners) l(state);
    await until(() => !/#1b7f46/.test(face('k1')));
    // key presses: a fixed command each; an empty slot gives an alert and no command
    const press = (context: string, role: string) => deck.send({ event: 'keyDown', action: 'com.factorio-swarm.stream.role', context, payload: { settings: { role } } });
    press('k1', 'overview');
    await until(() => ran.length === 1);
    assert.deepEqual(ran, [{ cmd: 'overview' }]);
    press('k2', 'focus-1');
    await until(() => ran.length === 2);
    assert.deepEqual(ran[1], { cmd: 'focus', arg: 'mira' });
    press('k3', 'focus-3');
    await until(() => deck.got.some((m) => m.event === 'showAlert' && m.context === 'k3'));
    assert.equal(ran.length, 2);
    // a key whose role setting changes is redrawn for the new role
    deck.send({ event: 'didReceiveSettings', action: 'com.factorio-swarm.stream.role', context: 'k3', payload: { settings: { role: 'grid' } } });
    await until(() => />Grid</.test(face('k3')));
  } finally { child.kill(); deck.close(); await ctl.close(); }
});
