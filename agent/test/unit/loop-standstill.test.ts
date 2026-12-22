// Unit: an agent in stay mode never stands still because of a goal that broke or is blocked: the repair, the retry clock, the stage that moves on, the stop causes, the pause.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { charterSig, dutyLines, RETRY_TICKS, runCharter, STAGE_HOLD_TICKS, unblockLines, type CharterResult } from '../../src/driver.ts';
import type { Charter, Goal } from '../../src/goals.ts';
import { activeClock } from '../../src/loop.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

const OK = { kind: 'done', steps: 1, costUsd: 0, text: 'ok', problem: false, messages: [] } as any;
const BLOCKED = (reason: string) => ({ ...OK, text: reason, claim: { status: 'blocked', reason } }) as any;
const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const feed: Goal = { id: 'aim', title: 'Aim a drill into a furnace', kind: 'task', check: { kind: 'state', is: 'output_into', entity: 'electric-mining-drill', into: ['stone-furnace'], count: 1 } };
const wood: Goal = { id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) };
const stone: Goal = { id: 'stone', title: 'Carry 3 stone', kind: 'task', check: inv('stone', 3) };
const charterOf = (goals: Goal[], extra: Partial<Charter> = {}): Charter => ({ name: 'stage-one', version: 1, text: 'x', profile: {}, goals: goals.map((g) => ({ id: g.id + '-part', title: g.title + ' part', kind: 'milestone', children: [g] })), ...extra });

type World = { tick: number; memory: Memory; drill(feeds: boolean): void; bag(items: Record<string, number>): void };
/** One stay run on a fake game; it ends by abort after maxSleeps polls of step ticks each. */
async function play(c: Charter, o: { team?: boolean; stay?: boolean; step?: number; maxSleeps?: number; seedDone?: string[]; world?: World; helpEveryMs?: number; onSleep?: (w: World, n: number) => void; turn: (prompt: string, w: World, hooks: any, end: () => void) => Promise<any> | any }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'standstill-'));
  const memory = o.world?.memory ?? new Memory();
  const w: World = o.world ?? { tick: 100_000, memory,
    drill: (feeds) => memory.remember('at', 'd', { name: 'electric-mining-drill', type: 'mining-drill', position: { x: 5, y: 5 }, status: 'working', ...(feeds ? { drop_target: { name: 'stone-furnace' } } : {}) } as any, { tick: w.tick, wall: 0 }),
    bag: (items) => memory.remember('inventory', 'me', Object.entries(items).map(([name, count]) => ({ name, count })), { tick: w.tick, wall: 0 }) };
  const ac = new AbortController(), spans: any[] = [], said: string[] = [], calls: { prompt: string; tick: number }[] = [];
  const end = () => ac.abort(new Error('over'));
  let sleeps = 0;
  const out: CharterResult = await runCharter({ agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: (s) => spans.push(s) }), clock: { tick: async () => w.tick }, signal: ac.signal,
    ...(o.team === false ? {} : { team: new Team({ board: new Board(dir), agent: 'a1', charter: c, memory }) }),
    ...(o.seedDone ? { seed: { charter: c.name, version: 1, sig: charterSig(c), goals: Object.fromEntries(o.seedDone.map((id) => [id, { done: true, reason: 'held once', tick: 5, attempts: 0, lookTurns: 0 }])) } } : {}),
    sleep: async () => { w.tick += o.step ?? 1800; sleeps++; o.onSleep?.(w, sleeps); if (sleeps > (o.maxSleeps ?? 400)) end(); await new Promise((r) => setImmediate(r)); },
    ...(o.stay === false ? {} : { stay: { waitMs: 0, helpEveryMs: o.helpEveryMs ?? 1e12, chatWaiting: async () => false, say: async (l: string) => { said.push(l); } } }),
    runOne: async (prompt: string, _t: unknown, hooks: any) => { calls.push({ prompt, tick: w.tick }); return o.turn(prompt, w, hooks, end); } } as any);
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, spans, said, calls, w, named: (n: string) => spans.filter((s) => s.name === n) };
}
const minutes = (r: { calls: { tick: number }[] }) => r.calls.map((c) => (c.tick - r.calls[0]!.tick) / 3600);

for (const team of [true, false]) test(`a final goal that was done and broke is repaired at once, in one call (${team ? 'team' : 'solo'}, stay)`, async () => {
  let stopped = 0;
  const w0: { w?: World } = {};
  const r = await play(charterOf([feed]), { team, seedDone: ['aim', 'aim-part'], maxSleeps: 40, turn: async (_p, w, hooks) => {
    w0.w = w; w.drill(false);
    if (await hooks.afterTool('look_at') === 'stop') { stopped++; return OK; } // the defect: the latch said done
    w.drill(true);
    assert.equal(await hooks.afterTool('look_at'), 'stop', 'the repaired goal ends the turn');
    return OK;
  }, onSleep: (w) => { if (!w0.w) w.drill(false); } });
  assert.equal(stopped, 0, 'a look at the broken machine does not end the turn');
  assert.equal(r.calls.length, 1, r.calls.map((c) => c.prompt.slice(0, 80)).join(' | '));
  assert.ok(r.w.memory.keys('at').length && (r.w.memory.recall<any>('at', 'd', { tick: r.w.tick, wall: 0 })!.value.drop_target), 'repaired');
});

test('retry clock: not a tick before 2, 5 and 10 minutes, at the tick itself, then every 10; never given up', async () => {
  for (const team of [true, false]) {
    let due = 0, last = 0, n = 0;
    const r = await play(charterOf([wood]), { team, maxSleeps: 60, turn: (_p, w) => { last = w.tick; due = RETRY_TICKS[Math.min(n++, 2)]!; return BLOCKED('no trees'); },
      step: 0, onSleep: (w) => { w.tick = w.tick < last + due - 1 ? last + due - 1 : w.tick + 1; } }); // first to one tick before, then to the tick
    if (team) assert.deepEqual(minutes(r).slice(0, 6), [0, 2, 7, 17, 27, 37]); // alone the first set is three attempts: the next test
    assert.ok(r.calls.length > 8, 'still tried: ' + r.calls.length);
    assert.equal(r.out.stopReason, 'interrupted');
  }
});

test('solo: three attempts, then one per retry', async () => {
  let n = 0;
  const r = await play(charterOf([wood]), { team: false, step: 3600, turn: (_p, _w, _h, end) => { if (n++ === 6) end(); return OK; } });
  assert.deepEqual(minutes(r), [0, 0, 0, 2, 7, 17, 27]);
});

test('a relevant change brings the retry forward, from a quarter of the wait on, with a full set of attempts', async () => {
  const quarter = RETRY_TICKS[0]! / 4;
  let blockedAt = 0, n = 0;
  const r = await play(charterOf([wood]), { step: 0, onSleep: (w, k) => { if (k === 1) w.bag({ 'iron-axe': 1 }); w.tick = k === 1 ? blockedAt + quarter - 1 : w.tick + 1; },
    turn: (_p, w, _h, end) => { if (!blockedAt) { blockedAt = w.tick; return BLOCKED('no axe'); } if (n++ === 2) end(); return OK; } });
  assert.deepEqual(r.calls.map((c) => c.tick - blockedAt), [0, quarter, quarter, quarter]);
  assert.match(r.named('team_retry')[0].attributes['swarm.retry_reason'], /changed/);
});

test('the retry prompt shows the failing check, the entities with places, the last failures, and allows any fix', async () => {
  let n = 0;
  const r = await play(charterOf([feed]), { step: 3600, turn: (_p, w, _h, end) => { w.drill(false); if (n++ === 1) end(); return BLOCKED('the drill faces "north"'); } });
  const p = r.calls[1]!.prompt;
  assert.doesNotMatch(r.calls[0]!.prompt, /Failing check/);
  assert.match(p, /Failing check: "Aim a drill into a furnace" counts as done .*It reads now: /);
  assert.match(p, /The entities it is about: .*electric-mining-drill.*5, ?5/);
  assert.match(p, /What the last tries reported: "the drill faces \\"north\\""/);
  assert.match(p, /Any sensible fix is allowed/);
  assert.match(unblockLines(new Memory(), 1, [feed], new Map(), ['x']).join('\n'), /You know of no electric-mining-drill or stone-furnace yet/);
});

test('nothing open but a blocked goal: free-play turns that name it, no sleep between them', async () => {
  const r = await play(charterOf([wood]), { helpEveryMs: 0, maxSleeps: 3, turn: (p) => (/Your goal now/.test(p) ? BLOCKED('no trees') : OK) });
  const free = r.calls.filter((c) => /Nothing else of the charter can be worked right now/.test(c.prompt));
  assert.equal(free.length, 5);
  assert.match(free[0]!.prompt, /- Carry 2 wood: no trees/);
  assert.equal(r.named('free_play')[0].attributes['swarm.free_play_state'], 'blocked');
});

test('stage: a goal blocked for 5 minutes stops holding it (not a tick before); it is an open duty in the span, the chat line and the next stage', async () => {
  for (const team of [true, false]) {
    const c = charterOf([stone, wood], { next: 'stage-two' });
    let at = 0;
    const r = await play(c, { team, step: 0, turn: (p, w) => { if (/Your goal now: Carry 3 stone/.test(p)) { w.bag({ stone: 3 }); return OK; } at ||= w.tick; return BLOCKED('no trees here'); },
      onSleep: (w) => { w.tick = w.tick < at + STAGE_HOLD_TICKS - 1 ? at + STAGE_HOLD_TICKS - 1 : w.tick + 1; } });
    assert.equal(r.out.advance, 'stage-two', r.out.detail);
    assert.equal(r.out.outcome, 'partial');
    assert.match(r.out.detail, /open duties: Carry 2 wood \(no trees here\)/);
    assert.ok(r.w.tick >= at + STAGE_HOLD_TICKS, `advanced ${r.w.tick - at} ticks after the block`);
    assert.equal(r.named('stage_left_to_upkeep').at(-1).attributes['swarm.open_duties'], 'wood: no trees here');
    assert.equal(r.said.at(-1), 'Moving on to Stage two. Still open from Stage one: Carry 2 wood; I keep an eye on it.');
    // the next stage: its first goal prompt names the duty; once the duty holds it is forgotten
    const next = await play(charterOf([{ ...stone, id: 'more', title: 'Carry 9 stone', check: inv('stone', 9) }], { name: 'stage-two' }), { team, world: r.w, turn: (_p, _w, _h, end) => { end(); return OK; } });
    assert.match(next.calls[0]!.prompt, /Open duties from earlier stages[\s\S]*- Carry 2 wood: counts as done .*Last failure: "no trees here"/);
    const held = { since: new Map(), looks: new Map() };
    r.w.bag({ wood: 2 });
    assert.deepEqual(dutyLines(r.w.memory, r.w.tick, c, held), []);
    assert.deepEqual(r.w.memory.keys('duty'), []);
  }
});

test('stage: a goal blocked for less than 5 minutes holds the stage', async () => {
  let at = 0;
  const r = await play(charterOf([wood], { next: 'stage-two' }), { step: 0, maxSleeps: 20, turn: (_p, w) => { at ||= w.tick; return BLOCKED('no trees'); }, onSleep: (w) => { w.tick = at + STAGE_HOLD_TICKS - 1; } });
  assert.equal(r.out.advance, undefined);
  assert.equal(r.out.outcome, 'stopped');
});

test('without stay nothing changes: stuck after three attempts, blocked when it was declared, no retry', async () => {
  for (const [team, turn, want] of [[false, OK, 'stuck'], [false, BLOCKED('no'), 'blocked'], [true, OK, 'stuck']] as const) {
    const r = await play(charterOf([wood], { next: 'stage-two' }), { team, stay: false, turn: () => turn });
    assert.equal(r.out.outcome, want);
    assert.equal(r.out.advance, undefined);
    assert.equal(r.calls.length, 3);
  }
});

test('stop causes: in stay mode a tool or task limit is an attempt that failed with a plain reason; without stay it ends the run', async () => {
  for (const [reason, detail] of [['tool_timeout', 'the tool gather did not finish within 180 s'], ['task_limit', 'the task reached its time limit of 1800 s during a model call']] as const) {
    const cut = { kind: 'stopped', reason, detail, steps: 1, costUsd: 0, messages: [] } as any;
    let n = 0;
    const r = await play(charterOf([wood]), { turn: (_p, _w, _h, end) => { if (n++ === 1) end(); return cut; } });
    assert.equal(r.calls.length, 2);
    assert.match(r.calls[1]!.prompt, new RegExp(`the last attempt was cut off: ${detail}`));
    assert.equal(r.said.filter((l) => /My AI is not answering/.test(l)).length, 0, 'not model trouble');
    const e = await play(charterOf([wood]), { stay: false, turn: () => cut });
    assert.deepEqual([e.out.outcome, e.out.stopReason, e.calls.length], ['stopped', reason, 1]);
  }
});

test('active time: a gap of exactly ten ticks counts, a longer one is a pause', () => {
  for (const [gap, counted] of [[10_000, 10_000], [10_001, 1000]] as const) {
    let t = 0;
    const c = activeClock(1000, () => t);
    t += gap;
    assert.equal(c.now(), counted);
    c.stop();
  }
});

test('a paused process (SIGSTOP, as in a paused play session) does not use up its task limit', async () => {
  const loop = new URL('../../src/loop.ts', import.meta.url).href;
  const code = `import { runTask } from '${loop}'; import { ToolRegistry } from '${new URL('../../src/tools.ts', import.meta.url).href}'; import { Budget } from '${new URL('../../src/budget.ts', import.meta.url).href}'; import { createTracer } from '${new URL('../../src/trace.ts', import.meta.url).href}';
    const model = { name: 'm', call: () => { console.log('ready'); return new Promise((r) => setTimeout(() => r({ content: [{ type: 'text', text: 'ok' }], stopReason: 'end_turn', usage: { input: 1, output: 1 }, model: 'claude-sonnet-5-5' }), 600)); } };
    const out = await runTask({ agent: 'a', goal: 'g', system: 'S', model, tools: new ToolRegistry(), hands: { releaseAll: async () => {} }, budget: new Budget({ capUsdPerHour: 100 }), tracer: createTracer({ sink: () => {} }), maxSteps: 2, timeoutMs: 1500, clockTickMs: 20 });
    console.log(out.kind + ' ' + (out.reason ?? '') + ' ' + (out.detail ?? ''));`;
  const child = spawn(process.execPath, ['--input-type=module-typescript', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  const guard = setTimeout(() => child.kill('SIGKILL'), 15_000);
  let text = '', paused = false;
  child.stdout.on('data', (d) => { text += d; if (!paused && /ready/.test(text)) { paused = true; child.kill('SIGSTOP'); setTimeout(() => child.kill('SIGCONT'), 2500); } }); // paused for longer than the whole limit
  await new Promise((r) => child.on('exit', r));
  clearTimeout(guard);
  assert.ok(paused);
  assert.match(text, /^done/m, text);
});
