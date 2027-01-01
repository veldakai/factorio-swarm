// Unit: tool calls that are stopped (agent/src/loop.ts callTool and the loop around it), with the real Player behind the guard where the gate matters.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Player } from '../../../rig/src/player.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Cancelled } from '../../../rig/src/cancel.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { Budget } from '../../src/budget.ts';
import { guardHands, noBoardHands } from '../../src/hands-guard.ts';
import { callTool, runTask, type RunTaskOptions } from '../../src/loop.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools, freshAfterAct, keepingFarLooks, keepingOtherLooks, walkingFirst, withReason, ToolRegistry, type Tool, type ToolContext } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { fakeHands, sleep } from './helpers.ts';

const NONE = { type: 'object', properties: {}, required: [], additionalProperties: false } as const;
const tool = (run: Tool['run'], over: Partial<Tool> = {}): Tool => ({ name: 'slow', description: 'test', input_schema: NONE as any, run, ...over });
function realPlayer() {
  const sent: any[] = [];
  const bridge = { raw: async (r: any) => {
    if (r.op === 'gui') return { ok: true, widgets: [] };
    if (r.op === 'lua') return { ok: true, result: JSON.stringify({ alive: true, name: 't', position: { x: 0, y: 0 }, zoom: 1, density: 2, render_mode: 'game', opened: 'none', cursor: '\0', tick: 1, inventory: [], crafting: [] }) };
    sent.push(r); return { ok: true };
  }, close() {} };
  const p = new Player(bridge as any, 't');
  return { p, sent, hands: Object.assign(p, { looks: new Looks(p) }) };
}
function task(model: ScriptedModel, t: Tool | Tool[], hands: any, over: Partial<RunTaskOptions> = {}) {
  const spans: SpanRecord[] = [];
  return { spans, run: () => runTask({ agent: 'a', goal: 'g', system: 'S', model, tools: new ToolRegistry().add(...[t].flat()), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: createTracer({ sink: (s) => spans.push(s) }), maxSteps: 5, timeoutMs: 5000, ...over }) };
}
const lastResult = (m: ScriptedModel, i: number) => JSON.parse((m.requests[i].messages.at(-1) as any).content[0].content);

test('a tool that ignores its signal is given up at the limit, the task stops, and it sends nothing later (real Player, guarded hands)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-'));
  try {
    for (const mk of ['board', 'no board']) {
      const f = realPlayer();
      const hands: any = mk === 'board' ? guardHands(f.hands as any, { board: new Board(dir), agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' }) : noBoardHands(f.hands as any);
      let on = true, tries = 0;
      const stubborn = tool(async (h) => { while (on && tries < 1000) { tries++; try { await h.openMap(); } catch { /* it does not care */ } await sleep(5); } return { ok: true }; });
      const t = task(new ScriptedModel([calls([['slow', {}]]), say('never')]), stubborn, hands, { toolTimeoutMs: 60 });
      const out = await t.run();
      assert.equal(out.kind === 'stopped' && out.reason, 'tool_timeout', mk);
      const n = f.sent.length, k = tries;
      assert.ok(n > 0);
      await sleep(100);
      assert.ok(tries > k, 'it still tries');
      assert.equal(f.sent.length, n, mk);
      on = false;
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a tool cut at its limit that heeds the stop: the model reads the partial result and the task goes on', async () => {
  const model = new ScriptedModel([calls([['slow', {}]]), say('ok')]);
  const t = task(model, tool(async (_h, _i, ctx) => { while (!ctx!.signal.aborted) await sleep(5); return { ok: true, gathered: 7, interrupted: 'timeout' }; }), fakeHands().hands, { toolTimeoutMs: 30 });
  assert.equal((await t.run()).kind, 'done');
  assert.deepEqual(lastResult(model, 1), { ok: true, gathered: 7, interrupted: 'timeout' });
  assert.equal(t.spans.find((s) => s.name === 'tool slow')!.attributes['swarm.tool.interrupted'], 'timeout');
});

test('a success that lands after the limit, without naming the stop, is kept and the task goes on', async () => {
  const model = new ScriptedModel([calls([['slow', {}]]), say('ok')]);
  const t = task(model, tool(async () => { await sleep(150); return { ok: true, made: 5 }; }), fakeHands().hands, { toolTimeoutMs: 50 });
  assert.equal((await t.run()).kind, 'done');
  assert.deepEqual(lastResult(model, 1), { ok: true, made: 5 });
});

test('a tool that never settles still stops the task with tool_timeout', async () => {
  const model = new ScriptedModel([calls([['slow', {}]]), say('never')]);
  const out = await task(model, tool(() => new Promise(() => {})), fakeHands().hands, { toolTimeoutMs: 50 }).run();
  assert.equal(out.kind === 'stopped' && out.reason, 'tool_timeout');
});

test('a primitive cut off by the gate becomes a result that says it was stopped and may be half done', async () => {
  const f = realPlayer();
  const model = new ScriptedModel([calls([['slow', {}]]), say('ok')]);
  const t = task(model, tool(async (h) => { for (;;) await h.chat('x'); }), noBoardHands(f.hands as any), { toolTimeoutMs: 100 });
  assert.equal((await t.run()).kind, 'done');
  const r = lastResult(model, 1);
  assert.deepEqual([r.ok, r.interrupted], [false, 'timeout']);
  assert.match(r.reason, /^stopped: the time for this call ran out\. Part of it may be done: look before you call it again$/);
});

test('the time of the task runs out in a tool: its partial result is kept in the conversation, later calls of the turn are skipped, the task stops', async () => {
  const model = new ScriptedModel([calls([['slow', {}], ['slow', {}]]), say('never')]);
  let runs = 0;
  const out = await task(model, tool(async (_h, _i, ctx) => { runs++; while (!ctx!.signal.aborted) await sleep(5); return { ok: true, did: 3, interrupted: 'timeout' }; }), fakeHands().hands, { timeoutMs: 60 }).run();
  assert.equal(out.kind === 'stopped' && out.reason, 'task_limit');
  assert.equal(runs, 1);
  const blocks = out.messages.at(-1)!.content as any[];
  assert.match(blocks[0].content, /"did":3/);
  assert.match(blocks[1].content, /skipped: the time of this task is used up/);
});

test('the kill of the process (halt) stops the tool and the task, and no model call follows', async () => {
  const f = realPlayer();
  const model = new ScriptedModel([calls([['slow', {}]]), say('never')]);
  const t = task(model, tool(async (h) => { for (;;) { await h.chat('x'); await sleep(5); } }), noBoardHands(f.hands as any));
  setTimeout(() => f.p.halt(), 50);
  const t0 = Date.now();
  const out = await t.run();
  assert.equal(out.kind === 'stopped' && out.reason, 'interrupted');
  assert.equal(model.requests.length, 1);
  assert.ok(Date.now() - t0 < 1500, String(Date.now() - t0));
});

test('a hook past its limit can send nothing any more', async () => {
  const f = realPlayer();
  let on = true;
  const t = task(new ScriptedModel([say('x')]), [], noBoardHands(f.hands as any), { hookTimeoutMs: 30, hookGraceMs: 30, beforeStep: async () => { for (let k = 0; on && k < 1000; k++) { try { await f.p.tap('x'); } catch { /* goes on */ } await sleep(5); } return undefined; } });
  assert.equal((await t.run()).kind, 'stopped');
  const n = f.sent.length;
  await sleep(80);
  assert.equal(f.sent.length, n);
  on = false;
});

test('chat stops gather, build_plan, upgrade, route_belt, build_smelter, build_mine, build_assemblers, build_coal_feed, fix_power, refuel_round, wait_until and fight through the same signal, also behind the board guard; no other tool watches the chat', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-'));
  try {
    const reg = guardTools(defaultTools({ interrupted: async () => true }), new Board(dir), 'a1');
    assert.deepEqual(reg.specs().map((s) => s.name).filter((n) => reg.get(n)!.watch), ['gather', 'build_plan', 'build_layout', 'upgrade', 'build_ghosts', 'route_belt', 'long_belt', 'route_pipe', 'build_smelter', 'build_mine', 'build_assemblers', 'build_coal_feed', 'fix_power', 'refuel_round', 'wait_until', 'fight', 'clear_nest', 'launch_rocket', 'platform_build', 'base_layout', 'orbital_drop', 'platform_go', 'ship_status', 'robot_build', 'laser_strike', 'remove_ghosts', 'robot_remove', 'drive_to', 'tank_nest', 'kill_demolisher', 'board_platform', 'drop_to_planet', 'rail_bridge', 'artillery_aim']);
    const slowMine = fakeHands({ mine: async () => { await sleep(700); return { ok: true, gained: { 'iron-ore': 1 } }; }, nearby: async () => [{ name: 'iron-ore', type: 'resource', position: { x: 2, y: 2 }, minable: true, dist: 1 }] });
    const g = await callTool(reg.get('gather')!, slowMine.hands, { resource: 'iron-ore', count: 50 }, { limitMs: 60_000 });
    assert.equal(g.result.interrupted, 'chat', JSON.stringify(g));
    const w = await callTool(reg.get('wait_until')!, fakeHands().hands, { until: 'seconds', what: '', where: '', count: 0, max_seconds: 60 }, { limitMs: 90_000 });
    assert.equal(w.result.interrupted, 'chat');
    assert.ok((w.result.waited_seconds as number) < 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('every wrapper passes the context on to the tool it wraps', async () => {
  let got: ToolContext | undefined;
  const inner = tool(async (_h, _i, ctx) => { got = ctx; return { ok: true }; });
  const ctx = { signal: new AbortController().signal };
  for (const wrap of [withReason, (t: Tool) => walkingFirst(t, 'x'), (t: Tool) => freshAfterAct(t, 'hover'), keepingOtherLooks, (t: Tool) => keepingFarLooks(t, { target: false })]) {
    got = undefined;
    await wrap(inner).run(fakeHands().hands, { name: 'lab', x: 1, y: 1 }, ctx);
    assert.equal(got, ctx);
  }
});

test('callTool: a tool that names another reason than the one it was stopped for is corrected', async () => {
  const c = await callTool(tool(async (_h, _i, ctx) => { while (!ctx!.signal.aborted) await sleep(5); return { ok: true, interrupted: 'chat', placed: 2 }; }), fakeHands().hands, {}, { limitMs: 30 });
  assert.deepEqual(c.result, { ok: true, interrupted: 'timeout', placed: 2 });
});

test('callTool: a signal given by the caller (a takeover) stops the call; already aborted, the tool never starts', async () => {
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new Cancelled('takeover')), 30);
  let runs = 0;
  const t = tool(async (_h, _i, ctx) => { runs++; while (!ctx!.signal.aborted) await sleep(5); return { ok: false, reason: 'no path' }; });
  const a = await callTool(t, fakeHands().hands, {}, { limitMs: 5000, signals: [ctl.signal] });
  assert.equal(a.result.interrupted, 'takeover');
  assert.match(String(a.result.reason), /something more important came up \(no path\)/);
  const b = await callTool(t, fakeHands().hands, {}, { limitMs: 5000, signals: [ctl.signal] });
  assert.match(String(b.result.reason), /^not started/);
  assert.equal(runs, 1);
});
test('callTool: laser_strike is seen through: neither an alarm far from the body nor a plain order ends it; an enemy near the body and an URGENT order do', async () => {
  const run = async (o: { near?: boolean; urgent?: string }) => {
    let asked = 0;
    const strike = tool(async (_h, _i, ctx) => { for (let i = 0; i < 60 && !ctx!.signal.aborted; i++) await sleep(20); return ctx!.signal.aborted ? { ok: false, reason: 'cut', line: '8 of 8 stand' } : { ok: true }; }, { name: 'laser_strike', nearOnly: true });
    const c = await callTool(strike, fakeHands().hands, {}, { limitMs: 20_000, defence: { alarm: async () => { asked++; return true; } } as never, near: () => async () => !!o.near, ordered: async (inFight) => (inFight ? o.urgent : 'A new order from the owner\'s side: "NOW: plates".') });
    assert.equal(asked, 0, 'the alarm for an attack elsewhere is not asked');
    return c;
  };
  assert.deepEqual((await run({})).result, { ok: true });
  assert.equal((await run({ near: true })).why, 'alarm');
  const u = await run({ urgent: 'An urgent order came in: "NOW: URGENT: come home".' });
  assert.deepEqual([u.why, u.result.interrupted, u.result.line], ['takeover', 'takeover', '8 of 8 stand']);
  assert.match(String(u.result.reason), /come home".* laser_strike was ended for it/);
  assert.equal(defaultTools({}).get('laser_strike')!.nearOnly, true);
});
