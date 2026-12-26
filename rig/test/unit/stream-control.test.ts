import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { COMMANDS, parseCommand, startControl, type Command, type Engine } from '../../src/stream/control.ts';

test('the whitelist: each command with its argument rules', () => {
  assert.deepEqual(parseCommand('overview'), { cmd: 'overview' });
  assert.deepEqual(parseCommand('focus', 'owner'), { cmd: 'focus', arg: 'owner' });
  assert.deepEqual(parseCommand('focus', 'next'), { cmd: 'focus', arg: 'next' });
  assert.deepEqual(parseCommand('focus', 'mira-2'), { cmd: 'focus', arg: 'mira-2' });
  assert.deepEqual(parseCommand('add', 'kit'), { cmd: 'add', arg: 'kit' });
  assert.deepEqual(parseCommand('strip', 'toggle'), { cmd: 'strip', arg: 'toggle' });
  for (const bad of [['rm', undefined], ['__proto__', undefined], ['constructor', undefined], ['toString', undefined], [undefined, undefined], [['overview'], undefined],
    ['overview', 'x'], ['focus', undefined], ['focus', 'Mira'], ['focus', '../etc'], ['focus', 'a b'], ['focus', 'x'.repeat(21)], ['add', 'x; rm -rf /'], ['add', '$(id)'], ['add', ''], ['strip', 'maybe'], ['labels', 1]] as [unknown, unknown][])
    assert.throws(() => parseCommand(bad[0], bad[1]), /./, JSON.stringify(bad));
  assert.ok(Object.keys(COMMANDS).every((c) => !/start|stop|record|stream-key|camera|replay/.test(c) || c === 'starting'), 'no output control exists');
});

async function withServer(fn: (port: number, ran: Command[]) => Promise<void>, st: unknown = { hello: 1 }) {
  const ran: Command[] = [];
  const listeners = new Set<(s: unknown) => void>();
  const engine: Engine = { run: async (c) => { ran.push(c); return { ok: c.cmd !== 'grid', message: 'done ' + c.cmd }; }, state: () => st, onState: (f) => { listeners.add(f); return () => listeners.delete(f); } };
  const c = await startControl(engine, 0);
  try { await fn(c.port, ran); } finally { await c.close(); }
}
const call = (port: number, o: { method?: string; path?: string; headers?: Record<string, string>; body?: string; host?: string }) => new Promise<{ code: number; body: string }>((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method: o.method ?? 'POST', path: o.path ?? '/cmd', headers: { host: o.host ?? `127.0.0.1:${port}`, ...o.headers }, timeout: 3000 }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ code: res.statusCode!, body: b })); });
  r.on('error', reject); r.end(o.body);
});
const J = { 'content-type': 'application/json', 'x-swarm': '1' };

test('http: a good command runs once; bad ones never reach the engine', async () => {
  await withServer(async (port, ran) => {
    assert.equal((await call(port, { headers: J, body: JSON.stringify({ cmd: 'focus', arg: 'mira' }) })).code, 200);
    assert.deepEqual(ran, [{ cmd: 'focus', arg: 'mira' }]);
    assert.equal((await call(port, { headers: J, body: JSON.stringify({ cmd: 'grid' }) })).code, 409, 'an engine refusal is 409');
    const before = ran.length;
    assert.equal((await call(port, { headers: J, body: JSON.stringify({ cmd: 'sh', arg: 'ls' }) })).code, 400);
    assert.equal((await call(port, { headers: { 'content-type': 'application/json' }, body: '{"cmd":"overview"}' })).code, 403, 'no X-Swarm header');
    assert.equal((await call(port, { headers: { 'x-swarm': '1' }, body: '{"cmd":"overview"}' })).code, 415);
    assert.equal((await call(port, { headers: J, body: 'not json' })).code, 400);
    assert.equal((await call(port, { headers: J, body: JSON.stringify({ cmd: 'add', arg: 'x'.repeat(2000) }) })).code, 413);
    assert.equal((await call(port, { headers: J, host: 'evil.example:80', body: '{"cmd":"overview"}' })).code, 403, 'wrong Host (DNS rebinding)');
    assert.equal((await call(port, { method: 'PUT', headers: J, body: '{}' })).code, 405);
    assert.equal(ran.length, before);
  });
});

test('http: state, the overlay and the cards are served; the event stream starts with the state', async () => {
  await withServer(async (port) => {
    assert.deepEqual(JSON.parse((await call(port, { method: 'GET', path: '/state' })).body), { hello: 1 });
    assert.match((await call(port, { method: 'GET', path: '/overlay' })).body, /fetch\('\/state'/);
    assert.match((await call(port, { method: 'GET', path: '/card/brb' })).body, /Be right back/);
    assert.equal((await call(port, { method: 'GET', path: '/nope' })).code, 404);
    const first = await new Promise<string>((resolve, reject) => {
      const r = http.get({ host: '127.0.0.1', port, path: '/events', headers: { host: `127.0.0.1:${port}` }, timeout: 3000 }, (res) => { res.once('data', (d) => { resolve(String(d)); r.destroy(); }); });
      r.on('error', (e) => (/socket hang up|aborted/.test(e.message) ? undefined : reject(e)));
    });
    assert.equal(first, 'data: {"hello":1}\n\n');
  });
});

test('http: a page gets its own scene only, and only when that changed; the Code page hears a beat; no state, no beat; an unknown scene is refused', async () => {
  let s: any = { obs: { onAir: 'Grid' }, overlays: { Grid: { v: 1 }, Code: { v: 1 }, Grafana: { v: 5 } } }, broken = false, push = (_: unknown) => {};
  const seen: string[] = [];
  const c = await startControl({ run: async () => ({ ok: true, message: '' }), state: () => { if (broken) throw new Error('broken'); return s; }, onState: (f) => { push = f; return () => {}; }, pageSeen: (n) => seen.push(n) }, 0);
  const open = (path: string) => { const got: string[] = []; const r = http.get({ host: '127.0.0.1', port: c.port, path, headers: { host: `127.0.0.1:${c.port}` } }, (res) => res.on('data', (d) => got.push(...String(d).split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6))))); r.on('error', () => {}); return got; };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    const grid = open('/events?scene=Grid'), code = open('/events?scene=Code'), deck = open('/events');
    await wait(150);
    assert.deepEqual([grid, code, seen.sort()], [['{"overlay":{"v":1}}'], ['{"overlay":{"v":1},"below":[{"v":5}]}'], ['Code', 'Grid']]);
    s = { ...s, obs: { onAir: 'Code' } }; push(s);
    s = { ...s, overlays: { ...s.overlays, Grid: { v: 2 } } }; push(s);
    await wait(100);
    assert.deepEqual(grid, ['{"overlay":{"v":1}}', '{"overlay":{"v":2}}'], 'not woken by the switch');
    assert.equal(deck.length, 3, 'the Stream Deck gets every change');
    await wait(1500);
    assert.ok(code.length >= 3, `${code.length} beats`);
    assert.equal(grid.length, 2);
    broken = true;
    await wait(100);
    const n = code.length;
    await wait(1500);
    assert.equal(code.length, n, 'no state, no beat');
    broken = false;
    assert.equal((await call(c.port, { method: 'GET', path: '/state?scene=Grid' })).body, '{"overlay":{"v":2}}');
    assert.equal((await call(c.port, { method: 'GET', path: '/state?scene=Focus' })).body, '{"overlay":null}');
    for (const p of ['/overlay', '/state', '/events']) for (const bad of ['Nope', '__proto__', 'Starting%20soon', 'Grafana']) assert.equal((await call(c.port, { method: 'GET', path: `${p}?scene=${bad}` })).code, 404, p + bad);
  } finally { await c.close(); }
});

test('the server binds 127.0.0.1 only', async () => {
  await withServer(async (port) => {
    const out = await new Promise<string>((resolve) => execFile('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], (_e, o) => resolve(o)));
    assert.match(out, new RegExp('127\\.0\\.0\\.1:' + port));
    assert.doesNotMatch(out, /\*:\d+ \(LISTEN\)/);
  });
});

test('the overlay page, run as OBS runs it, reads the state from the real control server with no custom header and draws the labels', async () => {
  const state = { overlay: { canvas: { w: 1920, h: 1080 }, labels: true, tiles: [
      { feed: 'owner', label: 'human-wellczech', line: '', state: 'live', kind: 'owner', rect: { x: 0, y: 0, w: 1000, h: 600 } },
      { feed: 'mira', label: 'computer-mira', line: 'playing: <b>x</b>', state: 'live', kind: 'agent', rect: { x: 1000, y: 0, w: 500, h: 280 } }] } };
  await withServer(async (port) => {
    const page = (await call(port, { method: 'GET', path: '/overlay?v=abc' })).body;
    const script = page.slice(page.indexOf('<script>') + 8, page.indexOf('</script>'));
    let html = '';
    const seen: Record<string, unknown>[] = [];
    const sandbox: any = {
      document: { getElementById: () => ({ set innerHTML(v: string) { html = v; } }), body: { style: {} } },
      fetch: (u: string, o: Record<string, unknown>) => { seen.push({ u, ...o }); return fetch('http://127.0.0.1:' + port + u, o as RequestInit); },
      setTimeout: () => 0, // one poll is enough
    };
    vm.runInNewContext(script, sandbox);
    const until = Date.now() + 3000;
    while (!html && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    assert.match(html, /human-wellczech/);
    assert.match(html, /computer-mira/);
    assert.match(html, /playing: &lt;b&gt;x&lt;\/b&gt;/, 'status text is escaped');
    assert.deepEqual(Object.keys(seen[0]).sort(), ['cache', 'u'], 'no custom header: the page cannot send one');
    assert.equal(seen[0].u, '/state');
  }, state);
});
