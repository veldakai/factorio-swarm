// Live: a slow or dying connection never causes late or stuck input, and a runaway query is stopped.
// Needs a client with the bridge of this checkout (make -C bridge exp, swarm client start NAME --bridge exp).
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Bridge, type Reply, type Step } from '../../src/bridge.ts';
import { connect, arena, close, env } from './fixture.ts';

const ctx = await connect();
const { p, truth } = ctx;
const b = await Bridge.connect(env.sock);
const UP: Step[] = [...['W', 'S'].map((key) => ({ op: 'key', key, down: false })), { op: 'mouse_button', button: 1, down: false }];
let stalled = false;
after(async () => { await b.raw({ op: 'seq', steps: UP }, 10_000); if (stalled) await settle(); b.close(); p.close(); ctx.rcon.close(); });
await arena(truth);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const walking = () => truth('return P.walking_state.walking') as Promise<boolean>;
async function until(what: string, f: () => Promise<boolean>, ms: number): Promise<number> {
  const t0 = Date.now();
  while (!(await f())) { if (Date.now() - t0 > ms) assert.fail(`not within ${ms} ms: ${what}`); await sleep(20); }
  return Date.now() - t0;
}
/** After a stall the game runs further behind the server for 20 to 40 s (key to server 190 ms instead of 60, measured), which
 *  fails the next test file: taps a key until it is quick again, for at most a minute. */
async function settle(): Promise<void> {
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(2000)) {
    const t = Date.now();
    await b.raw({ op: 'key', key: 'W', down: true });
    await until('walking', walking, 3000);
    const lag = Date.now() - t;
    await b.raw({ op: 'key', key: 'W', down: false });
    if (lag < 100) return;
  }
}
/** Another process that sends one request and stays connected, as an agent does; kill() is SIGKILL. */
async function agent(req: Step): Promise<() => void> {
  const code = `const s = require('node:net').createConnection(process.argv[1], () => { s.write(process.argv[2] + '\\n', () => console.log('sent')); }); setTimeout(() => process.exit(1), 60000);`;
  const c = spawn(process.execPath, ['-e', code, env.sock, JSON.stringify(req)], { stdio: ['ignore', 'pipe', 'inherit'] });
  after(() => { c.kill('SIGKILL'); });
  await new Promise<void>((resolve, reject) => { c.stdout.once('data', () => resolve()); c.once('exit', () => reject(new Error('agent process ended early'))); });
  return () => { c.kill('SIGKILL'); };
}
/** Keeps the game's main thread inside one C function (a pattern match with heavy backtracking) for about ms. */
async function busy(ms: number): Promise<{ query: Promise<Reply> }> {
  const code = (n: number) => `return tostring(string.find(string.rep('a', ${n}), 'a-a-b'))`;
  const t0 = Date.now();
  assert.ok((await b.raw({ op: 'lua', code: code(1000) })).ok);
  const n = Math.round(1000 * Math.cbrt(ms / (Date.now() - t0)));
  const c = await Bridge.connect(env.sock);
  stalled = true;
  return { query: c.raw({ op: 'lua', code: code(n) }).finally(() => c.close()) };
}

for (const [name, req] of [
  ['a held key', { op: 'key', key: 'W', down: true }],
  ['a sequence still running', { op: 'seq', steps: [{ op: 'key', key: 'W', down: true }, { op: 'wait', ms: 20_000 }, { op: 'key', key: 'W', down: false }] }],
] as [string, Step][]) {
  test(`killing the process stops the character: ${name}`, async (t) => {
    await arena(truth);
    const kill = await agent(req);
    await until('walking', walking, 3000);
    await sleep(500);
    assert.ok(await walking(), 'the key is held until the kill');
    kill();
    t.diagnostic(`stopped ${await until('stopped', async () => !(await walking()), 1500)} ms after the kill`);
    const at = await truth('return P.position');
    await sleep(500);
    assert.ok(close(await truth('return P.position'), at, 0.01), 'moved after the stop');
  });
}

test('killing the process releases a held mouse button', async () => {
  const me = await arena(truth);
  await truth(`P.surface.create_entity{name = 'big-rock', position = {${me.x - 2.5}, ${me.y}}} return true`);
  const over = await p.until(() => p.hover({ x: me.x - 2.5, y: me.y }), (h) => h.ok && h.selected?.name === 'big-rock', 4000, 100);
  assert.ok(over.held, 'the rock is not under the cursor');
  const kill = await agent({ op: 'mouse_button', button: 3, down: true });
  await until('mining', () => truth('return P.mining_state.mining'), 3000);
  kill();
  await until('mining stopped', async () => !(await truth('return P.mining_state.mining')), 1500);
});

test('a key pressed again by a living connection is not released with the dead one', async () => {
  await arena(truth);
  const kill = await agent({ op: 'key', key: 'W', down: true });
  await until('walking', walking, 3000);
  assert.ok((await b.raw({ op: 'key', key: 'W', down: true })).ok);
  kill();
  await sleep(700);
  const still = await walking();
  await b.raw({ op: 'key', key: 'W', down: false });
  assert.ok(still, 'the living connection lost its key');
  await until('stopped', async () => !(await walking()), 1500);
});

test('a key held by two connections stays down until the last of them ends', async () => {
  await arena(truth);
  assert.ok((await b.raw({ op: 'key', key: 'W', down: true })).ok); // the living one pressed first
  await until('walking', walking, 3000);
  const other = await Bridge.connect(env.sock);
  assert.ok((await other.raw({ op: 'key', key: 'W', down: true })).ok);
  other.close();
  await sleep(700);
  const still = await walking();
  await b.raw({ op: 'key', key: 'W', down: false });
  assert.ok(still, 'closing the second connection released the key of the first');
  await until('stopped', async () => !(await walking()), 1500);
});

test('a failed sequence does not release a key another connection holds', async () => {
  await arena(truth);
  assert.ok((await b.raw({ op: 'key', key: 'W', down: true })).ok);
  await until('walking', walking, 3000);
  const other = await Bridge.connect(env.sock);
  after(() => other.close());
  const r = await other.raw({ op: 'seq', steps: [{ op: 'nonsense' }, { op: 'key', key: 'W', down: true }, { op: 'wait', ms: 50 }, { op: 'key', key: 'W', down: false }] });
  await sleep(700);
  const still = await walking();
  await b.raw({ op: 'key', key: 'W', down: false });
  assert.equal(r.failed_step, 0);
  assert.ok(still, 'the failed sequence released the key of another connection');
  await until('stopped', async () => !(await walking()), 1500);
});

test('a click that timed out never happens; a release that timed out does', async () => {
  const me = await arena(truth);
  const at = { x: Math.floor(me.x) + 3.5, y: Math.floor(me.y) + 0.5 };
  const chests = () => truth(`return P.surface.count_entities_filtered{name = 'iron-chest'}`); // anywhere: the character may walk during the stall
  const before = await chests();
  const click: Step = { op: 'seq', steps: [{ op: 'mouse_button', button: 1, down: true }, { op: 'wait', ms: 50 }, { op: 'mouse_button', button: 1, down: false }] };
  await truth(`P.cursor_stack.set_stack{name = 'iron-chest', count = 5} return true`);
  await sleep(500);
  await p.hover(at);

  assert.ok((await b.raw({ op: 'key', key: 'S', down: true })).ok);
  const stall = await busy(8000);
  await sleep(300);
  const t0 = Date.now();
  const c = await Bridge.connect(env.sock);
  after(() => c.close());
  const [clicked, released] = await Promise.all([b.raw(click), c.raw({ op: 'key', key: 'S', down: false })]);
  const took = Date.now() - t0;
  const query = await stall.query;
  await until('the game answers again', async () => (await b.raw({ op: 'ping' })).ok, 20_000);
  await sleep(1000); // everything that was queued has run
  assert.equal(await chests(), before, 'the cancelled click was made');
  assert.equal(clicked.ok, false);
  assert.match(String(clicked.error), /cancelled and will not run/);
  assert.match(String(query.error), /started the request.*may have taken effect/);
  assert.match(String(released.error), /release.*stays queued/);
  assert.ok(took >= 4900 && took < 7000, `answered after ${took} ms`);
  assert.equal(await walking(), false, 'the late release was lost');

  const back = await arena(truth); // the same click with the game awake does build, so the check above can fail
  await truth(`P.cursor_stack.set_stack{name = 'iron-chest', count = 5} return true`);
  await sleep(500);
  const then = await chests();
  await p.hover({ x: Math.floor(back.x) + 3.5, y: Math.floor(back.y) + 0.5 });
  assert.ok((await b.raw(click)).ok);
  await until('chest built', async () => (await chests()) === then + 1, 2000);
});

test('a sequence that fails half way releases what is left to release', async () => {
  await arena(truth);
  const r = await b.raw({ op: 'seq', steps: [{ op: 'key', key: 'W', down: true }, { op: 'wait', ms: 300 }, { op: 'nonsense' }, { op: 'key', key: 'W', down: false }] });
  assert.equal(r.ok, false);
  assert.equal(r.failed_step, 2);
  await sleep(300);
  assert.equal(await walking(), false);
});

test('a runaway query is stopped, also one that catches errors, and the next query works', async (t) => {
  stalled = true; // each stops the game for 3 s
  for (const code of ['while true do end', 'while true do local all = game.surfaces[1].find_entities_filtered{} end', 'while true do pcall(function() while true do end end) end', `local t = {} for i = 1, 9 do t[i] = i end table.sort(t, function() while true do end end)`]) {
    const t0 = Date.now();
    const r = await b.raw({ op: 'lua', code });
    const took = Date.now() - t0;
    t.diagnostic(`${took} ms: ${r.error}`);
    assert.equal(r.ok, false);
    assert.match(String(r.error), /query stopped after 3 s/);
    assert.ok(took < 5000, `stopped after ${took} ms`);
    assert.equal((await b.raw({ op: 'lua', code: 'local n = 0 for i = 1, 1000000 do n = n + i end return tostring(n)' })).result, '500000500000');
  }
  assert.equal(await truth('return P.connected'), true);
});
