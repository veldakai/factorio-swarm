// Unit: stopping a running call (rig/src/cancel.ts) with the real Player over a fake client: the gate, the release, the cleanup and its bounds.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player, neutralState } from '../../src/player.ts';
import { KEYS } from '../../src/keys.ts';
import { Cancelled, cleanup, runningSignal, stopReason, stoppable, type StopReason } from '../../src/cancel.ts';

type Req = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ESC = KEYS['toggle-menu'], Q = KEYS['clear-cursor'], RIGHT = KEYS['move-right'];

/** A client: D walks right at 7 tiles a second, Escape closes the window, Q clears the cursor, the right button mines one ore every 50 ms. */
function client(start: { opened?: string; cursor?: string } = {}, o: { stuckWindow?: boolean; lifeMs?: number; coastMs?: number } = {}) {
  const st = { x: 0, opened: start.opened ?? 'none', cursor: start.cursor ?? null as string | null, ore: 0 };
  const sent: { at: number; step: Req }[] = [];
  const down = new Set<string>();
  let last = Date.now(), lifeReads = 0, coast = 0; // coast: until when it still walks after D went up
  const walking = () => down.has(RIGHT) || Date.now() < coast;
  const advance = () => { const t = Date.now(); if (walking()) st.x += ((Math.min(t, down.has(RIGHT) ? t : coast) - last) / 1000) * 7; if (down.has('mouse3')) st.ore += (t - last) / 50; last = t; };
  const ore = { name: 'iron-ore', type: 'resource', position: { x: 1, y: 0 }, box: { left_top: { x: 0.5, y: -0.5 }, right_bottom: { x: 1.5, y: 0.5 } }, direction: 0, minable: true, reachable: true, dist: 1 };
  const bridge = { raw: async (r: Req) => {
    advance();
    if (r.op === 'gui') return { ok: true, widgets: [] };
    if (r.op === 'lua') {
      const code = String(r.code);
      if (/respawn/.test(code)) { lifeReads++; if (o.lifeMs) await sleep(o.lifeMs); }
      if (/find_entities_filtered/.test(code)) return { ok: true, result: JSON.stringify([ore]) };
      return { ok: true, result: JSON.stringify({ alive: true, name: 't', position: { x: st.x, y: 0 }, zoom: 1, density: 2, tick: Math.floor(Date.now() / 16), health: 250, scale: 1.25, reach: { build: 10, reach: 10, resource: 2.7 }, render_mode: 'game', opened: st.opened,
        cursor: st.cursor ? { name: st.cursor, count: 1 } : '\0', selected: { name: 'iron-ore', type: 'resource', position: { x: 1, y: 0 } }, mining: { mining: down.has('mouse3'), progress: 0 }, walking: { walking: walking(), direction: 0 },
        inventory: st.ore >= 1 ? [{ name: 'iron-ore', count: Math.floor(st.ore) }] : [], crafting: [] }) };
    }
    for (const s of r.op === 'seq' ? r.steps : [r]) {
      if (s.op === 'wait') continue;
      sent.push({ at: Date.now(), step: s });
      const id = s.op === 'key' ? s.key : s.op === 'mouse_button' ? 'mouse' + s.button : undefined;
      if (id) { if (s.down) down.add(id); else { if (id === RIGHT && down.has(id)) coast = Date.now() + (o.coastMs ?? 0); down.delete(id); } }
      if (s.op === 'key' && s.down && s.key === ESC && !o.stuckWindow) st.opened = 'none';
      if (s.op === 'key' && s.down && s.key === Q) st.cursor = null;
    }
    return { ok: true };
  }, close() {} };
  return { p: new Player(bridge as any, 't'), bridge, st, sent, down, advance, lifeReads: () => lifeReads };
}
/** Runs work and stops it after ms. */
const stopAfter = <T>(f: ReturnType<typeof client>, ms: number, work: (signal: AbortSignal) => Promise<T>, why: StopReason = 'takeover', settleMs?: number) => {
  const ctl = new AbortController();
  const t = { stop: 0 };
  setTimeout(() => { t.stop = Date.now(); ctl.abort(new Cancelled(why)); }, ms);
  return stoppable(work, { hands: f.p, limitMs: 60_000, signals: [ctl.signal], ...(settleMs ? { settleMs } : {}) }).then((r) => ({ ...r, stop: t.stop, tookMs: Date.now() - t.stop }));
};

test('a call that ends by itself is untouched: its value or error, no reason, no cleanup input', async () => {
  const f = client({ opened: 'entity' });
  assert.deepEqual(await stoppable(async () => 5, { hands: f.p, limitMs: 1000 }), { value: 5, settled: true });
  const e = await stoppable(async () => { throw new Error('boom'); }, { hands: f.p, limitMs: 1000 });
  assert.equal((e.error as Error).message, 'boom');
  assert.equal(e.why, undefined);
  assert.equal(f.sent.length, 0);
});

test('a routine that ignores its signal and swallows every error sends nothing after the stop, while the next call can', async () => {
  const f = client();
  let on = true, refused = 0;
  const r = await stopAfter(f, 60, async () => { while (on && refused < 1000) { try { await f.p.tap('x'); await f.p.key('w', true); } catch (e) { assert.ok(e instanceof Cancelled); refused++; } await f.p.self(); await sleep(5); } }, 'chat', 100);
  assert.equal(r.why, 'chat');
  assert.equal(r.settled, false, 'given up');
  assert.equal(f.down.size, 0, 'the key it held was released');
  const n = f.sent.length;
  await sleep(100);
  assert.equal(f.sent.length, n, 'nothing sent although it still tries');
  assert.ok(refused > 5);
  // the next call sends as it likes, and the abandoned one cannot let go of its key
  await stoppable(async () => { await f.p.key('d', true); await sleep(50); }, { hands: f.p, limitMs: 1000 });
  assert.ok(f.down.has('d'));
  on = false;
});

test('an abandoned call that comes back late cannot release what the next call holds, nor clean up', async () => {
  const f = client({});
  let late: Promise<unknown> = Promise.resolve();
  await stopAfter(f, 20, () => (late = (async () => { await sleep(400); await f.p.releaseAll(); const n = await neutralState(f.p, { timeoutMs: 100 }); return n; })()), 'timeout', 50);
  await f.p.key('d', true);
  f.st.opened = 'entity';
  const n = f.sent.length;
  await late;
  assert.equal(f.sent.length, n);
  assert.ok(f.down.has('d'));
});

test('a stop while the input call still reads whether the player is alive: the input is not sent', async () => {
  const f = client({}, { lifeMs: 80 });
  const r = await stopAfter(f, 30, () => f.p.tap('x'));
  assert.ok(r.error instanceof Cancelled);
  assert.equal(f.lifeReads(), 1);
  assert.equal(f.sent.length, 0);
});

test('reads pass after the stop', async () => {
  const f = client();
  const r = await stopAfter(f, 10, async (signal) => { while (!signal.aborted) await sleep(5); return (await f.p.self()).name; });
  assert.equal(r.value, 't');
});

test('walkTo: a stop ends it within 0.5 s, keys released, and says where it got to', async () => {
  const f = client();
  const r = await stopAfter(f, 300, () => f.p.walkTo({ x: 500, y: 0 }));
  const v = r.value as any;
  assert.equal(v.ok, false);
  assert.equal(v.interrupted, 'takeover');
  assert.ok(v.position.x > 1 && v.position.x < 5, JSON.stringify(v));
  assert.equal(f.down.size, 0);
  const lastKey = f.sent.at(-1)!;
  assert.equal(lastKey.step.down, false);
  assert.ok(lastKey.at - r.stop < 500, `last key ${lastKey.at - r.stop} ms after the stop`);
  const x = f.st.x; await sleep(100); f.advance();
  assert.equal(f.st.x, x, 'it stands still');
});

test('walkTo: stopped while the character still moves after the key went up, it returns once it stands, with that position', async () => {
  const f = client({}, { coastMs: 500 });
  const r = await stopAfter(f, 200, () => f.p.walkTo({ x: 500, y: 0 }));
  const v = r.value as any;
  assert.equal(v.interrupted, 'takeover');
  assert.ok(r.tookMs >= 500, `returned after ${r.tookMs} ms`);
  f.advance();
  const x = f.st.x;
  assert.equal(v.position.x, x, 'the position it stands on');
  await sleep(100); f.advance();
  assert.equal(f.st.x, x);
});

test('neutralState: a character that never stands is reported as still walking', async () => {
  const f = client({}, { coastMs: 5000 });
  await f.p.key(RIGHT, true);
  assert.deepEqual(await neutralState(f.p, { timeoutMs: 600 }), { ok: false, open: ['still walking'] });
});

test('neutralState: a walking key left down by a killed process is let go by the next one', async () => {
  const f = client();
  await f.p.key(RIGHT, true);
  const next = new Player((f.p as any).bridge, 't'); // a new process: it holds nothing itself
  assert.deepEqual(await neutralState(next, { timeoutMs: 3000 }), { ok: true, open: [] });
  assert.equal(f.down.size, 0);
});

test('neutralState: a character carried by a belt (it moves, no walk) counts as ready', async () => {
  let x = 0;
  const p = { self: async () => ({ position: { x: x += 0.2, y: 0 }, walking: { walking: false }, render_mode: 'game', opened: 'none', cursor: null, inventory: [], crafting: [] }), closeMap: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {} };
  assert.deepEqual(await neutralState(p as any, { timeoutMs: 4000 }), { ok: true, open: [] });
});

test('mine: a stop ends the hold, the button goes up, the gain so far is reported', async () => {
  const f = client();
  const r = await stopAfter(f, 700, () => f.p.mine({ name: 'iron-ore', position: { x: 1, y: 0 } }, 20_000, 500));
  const v = r.value as any;
  assert.equal(v?.interrupted, 'takeover', JSON.stringify(r) + String(r.error));
  assert.ok(v.gained['iron-ore'] >= 1, JSON.stringify(v));
  assert.equal(f.down.size, 0);
});

test('the cleanup closes the window and empties the hand, and is the last input', async () => {
  const f = client();
  const r = await stopAfter(f, 40, async () => { await f.p.key('w', true); f.st.opened = 'entity'; f.st.cursor = 'iron-plate'; for (;;) { await f.p.tap('x'); await sleep(10); } });
  assert.ok(r.error instanceof Cancelled);
  assert.deepEqual([f.st.opened, f.st.cursor, f.down.size, r.open], ['none', null, 0, undefined]);
});

test('a window that will not close: the cleanup ends after 2 s, names it, and nothing is sent later', async () => {
  const f = client({}, { stuckWindow: true });
  const r = await stopAfter(f, 20, async (signal) => { f.st.opened = 'entity'; while (!signal.aborted) await sleep(5); });
  assert.ok(r.tookMs < 2600, String(r.tookMs));
  assert.match(String(r.open ?? 'cut off'), /window|cut off/);
  const n = f.sent.length;
  assert.ok(f.sent.at(-1)!.at - r.stop <= 2100);
  await sleep(900); // longer than one try of closeGui
  assert.equal(f.sent.length, n);
});

test('cleanup(ms): input passes until the time is over, then it is refused', async () => {
  const f = client();
  f.p.halt();
  await cleanup(async () => {
    await f.p.tap('x');
    await sleep(60);
    await assert.rejects(f.p.tap('x'), Cancelled);
  }, 50);
});

test('chat stopped with the line open: the line is closed with Escape and nothing is typed', async () => {
  const f = client();
  const r = await stopAfter(f, 60, () => f.p.chat('hello'));
  assert.ok(r.error instanceof Cancelled);
  assert.equal(f.sent.some((s) => s.step.op === 'text'), false);
  assert.equal(f.sent.filter((s) => s.step.key === ESC && s.step.down).length, 1);
});

test('the limit stops a call with reason timeout; a watch stops it with its own; a watch that throws is no reason', async () => {
  const f = client();
  const wait = (signal: AbortSignal) => new Promise<string | undefined>((r) => signal.addEventListener('abort', () => r(stopReason(signal))));
  assert.equal((await stoppable(wait, { hands: f.p, limitMs: 30 })).value, 'timeout');
  let asks = 0;
  const w = await stoppable(wait, { hands: f.p, limitMs: 5000, watch: async () => { if (++asks === 1) throw new Error('no console'); return 'chat'; } });
  assert.deepEqual([w.value, w.why, asks], ['chat', 'chat', 2]);
});

test('the limit is counted on the given clock: time the process was paused does not use it up', async () => {
  const f = client();
  const t0 = Date.now();
  const paused = () => Math.min(Date.now() - t0, 150); // the first 150 ms are a pause
  const r = await stoppable((signal) => new Promise<number>((done) => signal.addEventListener('abort', () => done(Date.now() - t0))), { hands: f.p, limitMs: 50, clock: { now: () => Date.now() - paused() } });
  assert.equal(r.why, 'timeout');
  assert.ok(r.value! >= 195, String(r.value));
});

test('halt stops the running call with reason shutdown; a call after it is never started', async () => {
  const f = client();
  setTimeout(() => f.p.halt(), 50);
  const r = await stoppable(async () => { for (;;) { await f.p.tap('x'); await sleep(5); } }, { hands: f.p, limitMs: 5000 });
  assert.equal(r.why, 'shutdown');
  let ran = false;
  const n = await stoppable(async () => { ran = true; }, { hands: f.p, limitMs: 5000 });
  assert.deepEqual([ran, n.why, n.settled], [false, 'shutdown', true]);
});

test('a call inside a call ends with the outer one, and code without its own signal sees it', async () => {
  const f = client();
  let inner: any;
  const r = await stopAfter(f, 40, async () => { inner = await stoppable(async () => { const s = runningSignal()!; while (!s.aborted) await sleep(5); return stopReason(s); }, { hands: f.p, limitMs: 5000 }); return 'outer'; }, 'alarm');
  assert.equal(inner.value, 'alarm');
  assert.equal(r.value, 'outer');
  assert.equal(runningSignal(), undefined);
});

test('two cleanups at once press Escape once', async () => {
  const f = client({ opened: 'entity' });
  await Promise.all([neutralState(f.p), neutralState(f.p)]);
  assert.equal(f.sent.filter((s) => s.step.key === ESC && s.step.down).length, 1);
});
