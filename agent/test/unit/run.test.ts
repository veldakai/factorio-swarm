// Unit tests: `swarm agent run` wiring with a fake connection and a fake SDK client (no game, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { QUIET_MS } from '../../src/self-defence.ts';
import { executeRun, failedRun, rateReadable, guardRejections } from '../../src/run.ts';
import { Player, neutralState } from '../../../rig/src/player.ts';
import { KEYS } from '../../../rig/src/keys.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { defaultTools, ToolRegistry } from '../../src/tools.ts';
import type { PlanModel } from '../../src/planner.ts';
import { AnthropicModel, ScriptedModel, calls, say } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';
import { takeLock } from '../../src/lock.ts';
import { Board } from '../../src/board.ts';
import { loadPlaybook } from '../../src/playbooks.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';

const args = { agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 };

function deps(dir: string, model: any) {
  let closed = 0, connected = 0;
  return {
    d: { model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'agents', 'a1', 'spend.json'), lockFile: path.join(dir, 'agents', 'a1', 'run.lock'),
      connect: async () => { connected++; return { hands: fakeHands().hands, close: () => { closed++; } }; } },
    closed: () => closed, connected: () => connected,
  };
}

test('a stopped run (signal) puts the client back to neutral and names what stays open; a neutral step that hangs does not hold the exit longer than its bound', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const ctl = new AbortController();
    ctl.abort(new Error('SIGTERM'));
    const warns: string[] = [];
    let neutralCalls = 0;
    const mk = (neutral: () => Promise<{ ok: boolean; open: string[] }>) => {
      const t = deps(dir, new ScriptedModel([say('all done')]));
      const connect = async () => ({ hands: fakeHands().hands, close: () => {}, neutral: async () => { neutralCalls++; return neutral(); } });
      return { ...t.d, connect, signal: ctl.signal, warn: (l: string) => warns.push(l) };
    };
    await executeRun(args, mk(async () => ({ ok: false, open: ['the map (chart_zoomed_in)'] })));
    assert.equal(neutralCalls, 1);
    assert.deepEqual(warns, ['stop: still open: the map (chart_zoomed_in)']);
    const t0 = Date.now();
    await executeRun(args, mk(() => new Promise(() => {})));
    assert.equal(neutralCalls, 2);
    assert.ok(Date.now() - t0 >= 5500 && Date.now() - t0 < 9000, `bound held: ${Date.now() - t0} ms`);
    // a run that was not signalled does not touch the client at the end
    const t = deps(dir, new ScriptedModel([say('all done')]));
    await executeRun(args, { ...t.d, connect: async () => ({ hands: fakeHands().hands, close: () => {}, neutral: async () => { neutralCalls++; return { ok: true, open: [] }; } }) });
    assert.equal(neutralCalls, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a credentials error from the SDK prints one line, closes the bridge and leaves no trace file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    for (const err of [new Anthropic.CredentialsError('Could not resolve authentication\nmethod'), new Anthropic.AuthenticationError(401, {}, 'bad key', new Headers())]) {
      const model = new AnthropicModel({ client: { beta: { messages: { create: async () => { throw err; } } } } as any });
      const t = deps(dir, model);
      await assert.rejects(executeRun(args, t.d), (e: Error) => /^no usable credentials \(/.test(e.message) && !e.message.includes('\n') && /ant auth login/.test(e.message));
      assert.equal(t.closed(), 1);
      assert.equal(fs.existsSync(path.join(dir, 'traces', 'r1')), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a rejected first request stops with one line naming the problem, no trace and no spend', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const err = Anthropic.APIError.generate(400, { error: { type: 'invalid_request_error', message: "tools.2.custom: bad\nschema" } }, "tools.2.custom: bad\nschema", new Headers());
    const model = new AnthropicModel({ client: { beta: { messages: { create: async () => { throw err; } } } } as any });
    const t = deps(dir, model);
    await assert.rejects(executeRun(args, t.d), (e: Error) => /^the API rejected the first request/.test(e.message) && e.message.includes('tools.2.custom: bad schema') && !e.message.includes('\n'));
    assert.equal(t.closed(), 1);
    assert.equal(fs.existsSync(path.join(dir, 'traces', 'r1')), false);
    assert.equal(fs.existsSync(t.d.spendFile), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without the combat role the prompt does not name playbook combat', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const model = new ScriptedModel([say('all done')]);
    await executeRun(args, deps(dir, model).d);
    const seen = JSON.stringify(model.requests[0]!.system);
    assert.match(seen, /combat: defence \(/); // the index line: folder, then names with their short lines
    assert.doesNotMatch(seen, /combat: combat \(|, combat \(|playbook combat/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the combat playbook, outside the system prompt, is not counted among its playbooks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const model = new ScriptedModel([say('all done')]), t = deps(dir, model);
    await executeRun({ ...args, playbooks: ['combat', 'defence'] } as any, t.d);
    const system = model.requests[0]!.system, shared = loadPlaybook('defence').body.length;
    const trace = fs.readFileSync(path.join(dir, 'traces', 'r1', 'a1.jsonl'), 'utf8');
    assert.equal(Number(/"swarm\.context\.chars\.system":(\d+)/.exec(trace)?.[1]), system.length - shared);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a normal run returns the outcome lines, writes the trace and keeps the spend for the next run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const t = deps(dir, new ScriptedModel([say('all done')]));
    const lines = await executeRun(args, t.d);
    assert.match(lines[0], /^done: all done/);
    assert.equal(t.closed(), 1);
    assert.ok(fs.existsSync(path.join(dir, 'traces', 'r1', 'a1.jsonl')));
    const spend = JSON.parse(fs.readFileSync(t.d.spendFile, 'utf8'));
    assert.equal(spend.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a credentials error after the first model call keeps the trace and reports the stopped outcome', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    let n = 0;
    const model = new AnthropicModel({ client: { beta: { messages: { create: async () => {
      if (n++ === 0) return { model: 'claude-sonnet-5-5', stop_reason: 'tool_use', stop_details: null, content: [{ type: 'tool_use', id: 'x', name: 'glance', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } };
      throw new Anthropic.AuthenticationError(401, {}, 'expired', new Headers());
    } } } } as any });
    const t = deps(dir, model);
    const lines = await executeRun(args, t.d);
    assert.match(lines[0], /^stopped \(model_error\): auth/);
    assert.ok(fs.existsSync(path.join(dir, 'traces', 'r1', 'a1.jsonl')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a second run for the same agent is refused at once, a stale lock is taken over, and the lock is released', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const t = deps(dir, new ScriptedModel([say('ok')]));
    const lock = t.d.lockFile;
    const release = takeLock(lock, 'agent a1'); // "another run" (this process)
    await assert.rejects(executeRun(args, t.d), /agent a1 is already running \(pid \d+/);
    assert.equal(t.connected(), 0);
    assert.ok(fs.existsSync(lock)); // the refused run did not remove the owner's lock
    release();
    assert.equal(fs.existsSync(lock), false);
    // stale: a pid that is gone
    fs.writeFileSync(lock, '2147483646');
    const lines = await executeRun(args, t.d);
    assert.match(lines[0], /^done/);
    assert.equal(fs.existsSync(lock), false); // released on exit
    // released on a failing run too
    const bad = deps(dir, new ScriptedModel([]));
    await executeRun(args, bad.d).catch(() => {});
    assert.equal(fs.existsSync(lock), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the board learns from the run which items its tools name: "until a tool for it exists" (tech-use.ts)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const clock = { t: 1e9 }, board = new Board(path.join(dir, 'board'), { now: () => clock.t }), look = () => ({ stands: new Map<string, number>() }), known = ['cliff-explosives'];
    assert.equal(board.toolFor('steel-furnace'), false, 'before a run');
    await executeRun(args, { ...deps(dir, new ScriptedModel([say('all done')])).d, board });
    assert.equal(board.toolFor('steel-furnace'), true);
    assert.equal(board.toolFor('cliff-explosives'), false);
    const reviews = async () => (await board.allTasks('lead')).length;
    await board.newTech('a1', known, look, loadGameData);
    await board.complete((await board.carryJob('a1', true))!.id, 'a1', 'done', 'NOT NOW cliff-explosives: nothing throws them, until a tool for it exists');
    clock.t += 10 * 60_000;
    await board.newTech('a1', known, look, loadGameData);
    assert.equal(await reviews(), 1, 'no tool names it');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rateReadable follows the tool registry: true with look_production, false without', () => {
  assert.equal(rateReadable(defaultTools()), true);
  assert.equal(rateReadable(new ToolRegistry()), false);
});

test('--planner: the planner is told the production look exists, its calls are in the spend record, and a failed start plan ends the run as stopped with a failing first line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    fs.mkdirSync(path.join(dir, 'charters'));
    fs.writeFileSync(path.join(dir, 'charters', 'intent.json'), JSON.stringify({ name: 'intent', version: 1, text: 'build something', profile: {}, goals: [] }));
    const prompts: string[] = [];
    const planModel: PlanModel = { id: 'claude-opus-5-5', async call(_s, user) { prompts.push(user); return { text: '{"goals":[],"drops":[],"tasks":[],"looks":[],"note":""}', stopReason: 'end_turn', usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, model: 'claude-opus-5-5' }; } };
    const t = deps(dir, new ScriptedModel([]));
    const lines = await executeRun({ ...args, goal: undefined, charter: 'intent', planner: true } as any, { ...t.d, chartersDir: path.join(dir, 'charters'), planModel,
      connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => 100 }) });
    assert.match(lines[0], /^stopped \(planner\): .*rejected/);
    assert.ok(failedRun(lines[0]));
    assert.equal(prompts.length, 2); // asked, sent back once
    assert.match(prompts[0], /look_production/);
    assert.ok(!/no production statistics look/.test(prompts[0]));
    const spend = JSON.parse(fs.readFileSync(t.d.spendFile, 'utf8')) as { usd: number }[];
    assert.equal(spend.length, 2); // both plan calls are in the agent's own record
    assert.ok(spend.every((e) => e.usd > 0));
    assert.ok(fs.existsSync(path.join(dir, 'agents', 'a1', 'planner-spend.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stop while a tool keeps sending keys: after the latch only neutral input reaches the bridge, and the abandoned tool fails without crashing the run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    fs.mkdirSync(path.join(dir, 'charters'));
    fs.writeFileSync(path.join(dir, 'charters', 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 't', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] }));
    let map = false;
    const sent: { at: string; key: string }[] = [];
    let phase = 'running';
    const bridge = { raw: async (r: any) => {
      if (r.op === 'lua') return { ok: true, result: JSON.stringify({ name: 'a1', position: { x: 0, y: 0 }, zoom: 1, density: 2, tick: 1, health: 250, reach: { build: 10, reach: 10, resource: 2.7 }, render_mode: map ? 'chart_zoomed_in' : 'game', opened: 'none', cursor: '\0', inventory: [], crafting: [] }) };
      for (const s of r.op === 'seq' ? r.steps : [r]) if (s.op === 'key' && s.down) { sent.push({ at: phase, key: s.key }); if (s.key === KEYS['toggle-map']) map = !map; }
      return { ok: true };
    }, close() {} };
    const player = new Player(bridge as any, 'a1');
    const fh = fakeHands({ walkTo: async () => { for (;;) { await player.tap('toggle-map'); await new Promise((r) => setTimeout(r, 15)); } } });
    const ctl = new AbortController();
    const unhandled: unknown[] = [];
    const seen = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', seen);
    const off = guardRejections(ctl.signal);
    const t = deps(dir, new ScriptedModel([calls([['walk_to', { x: 5, y: 5 }]]), say('x') as any]));
    const running = executeRun({ ...args, goal: undefined as any, charter: 'c', maxSteps: 6 }, { ...t.d, chartersDir: path.join(dir, 'charters'), signal: ctl.signal,
      connect: async () => ({ hands: fh.hands, close: () => {}, memory: new Memory(), tick: async () => 100, halt: () => { phase = 'halted'; player.halt(); }, neutral: () => neutralState(player, { timeoutMs: 3000 }) }) });
    for (let i = 0; i < 100 && sent.length < 3; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(sent.length >= 3, 'the tool is sending');
    ctl.abort(new Error('SIGTERM'));
    await running;
    const n = sent.length;
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(sent.length, n, 'nothing after the run ended');
    assert.equal(sent.filter((s) => s.at === 'halted').length <= 1, true, 'after the latch only neutral own map key');
    assert.equal(map, false, 'the map is closed at the end');
    off();
    process.off('unhandledRejection', seen);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an attacked agent with an empty gun and 30 magazines in the bag loads while it waits for the model', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    let attacked = false, magazines = 0, spare = 30;
    let loaded = () => {};
    const done = new Promise<void>((r) => { loaded = r; });
    const loads: (string | undefined)[] = [];
    const fh = fakeHands();
    Object.assign(fh.hands, {
      loadGun: async (item?: string) => { loads.push(item); magazines = 10; spare = 20; attacked = false; loaded(); return { ok: true, loaded: 10 }; },
      key: async () => {}, tap: async () => {}, wheel: async () => {}, moveMouse: async () => {}, toScreen: (p: unknown) => p,
      view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: 'game' }),
    });
    const combat = async () => ({ tick: 100, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: magazines ? 'firearm-magazine' : null, magazines,
      loadedSlot: magazines ? 1 : null, selectedSlot: 1, spare, armour: null, alerts: [], turrets: [],
      enemies: attacked ? [{ name: 'small-biter', kind: 'unit', count: 1, nearest: { x: 3, y: 0 }, distance: 3 }] : [] });
    let duringCall: unknown;
    const waiting = async () => { attacked = true; await Promise.race([done, new Promise((r) => setTimeout(r, 5000).unref())]); duringCall = [...loads]; return say('all done'); };
    const t = deps(dir, new ScriptedModel([waiting as any]));
    await executeRun({ ...args, maxSteps: 1 }, { ...t.d, connect: async () => ({ hands: fh.hands, close: () => {}, memory: new Memory(), tick: async () => 100, combat }) });
    assert.deepEqual(duringCall, [undefined]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('guardRejections: an unhandled rejection after the signal is ignored; before it the error is rethrown', async () => {
  const ctl = new AbortController();
  const off = guardRejections(ctl.signal);
  const handlers = process.listeners('unhandledRejection');
  const mine = handlers[handlers.length - 1] as (e: unknown) => void;
  assert.throws(() => mine(new Error('boom')), /boom/);
  ctl.abort(new Error('SIGTERM'));
  assert.doesNotThrow(() => mine(new Error('halted: the run is stopping')));
  off();
});

test('one memory of refusals for all tasks of a run: a later task hears that the same call was refused before', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    fs.mkdirSync(path.join(dir, 'charters'));
    fs.writeFileSync(path.join(dir, 'charters', 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 't', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] }));
    const fh = fakeHands({ mine: async () => ({ ok: false, reason: 'water there' }) });
    const told: string[] = [];
    let tasks = 0;
    const answer = (request: any) => {
      const results = JSON.stringify(request.messages).match(/"type":"tool_result"/g)?.length ?? 0; // none: a task starts
      if (!results) { tasks++; return calls([['mine', { name: 'tree-01', x: 1, y: 1, reason: '' }]]); }
      if (results === 1) told.push(JSON.stringify(request.messages));
      return calls([['finish_task', { status: 'blocked', reason: 'water there', waits_for: '' }]]);
    };
    const t = deps(dir, new ScriptedModel(Array(20).fill(answer)));
    await executeRun({ ...args, goal: undefined as any, charter: 'c', maxSteps: 8 }, { ...t.d, chartersDir: path.join(dir, 'charters'), connect: async () => ({ hands: fh.hands, close: () => {}, memory: new Memory(), tick: async () => 100 }) });
    assert.ok(tasks >= 2, `tasks: ${tasks}`);
    assert.doesNotMatch(told[0]!, /time in/);
    assert.match(told[1]!, /2nd time in 1 min with this same reason/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('board_list starts anew with each task: a later task is told a message again, its history holds no earlier answer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    fs.mkdirSync(path.join(dir, 'charters'));
    fs.writeFileSync(path.join(dir, 'charters', 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 't', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] }));
    const board = new Board(path.join(dir, 'board')), listed: string[] = [];
    await board.message('b2', 'a1', 'the ore is north');
    const answer = (request: any) => {
      const results = request.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((b: any) => b.type === 'tool_result');
      if (!results.length) return calls([['board_list', { all: false, drop: [] }]]);
      if (results.length === 1) listed.push(JSON.stringify(results[0]));
      return calls([['finish_task', { status: 'blocked', reason: 'water there', waits_for: '' }]]);
    };
    const t = deps(dir, new ScriptedModel(Array(20).fill(answer)));
    await executeRun({ ...args, goal: undefined as any, charter: 'c', team: true, maxSteps: 8 }, { ...t.d, board, chartersDir: path.join(dir, 'charters'), connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => 100 }) });
    assert.ok(listed.length >= 2, `tasks: ${listed.length}`);
    assert.match(listed[1]!, /the ore is north/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the run wires the science line of the team, with the stock of the robots\' store, and refuses once to end a task for want of what lies there', async (t2) => {
  const real = Date.now;
  t2.mock.method(Date, 'now', () => real() + QUIET_MS); // the attack of the test above is over: with trouble the store is not looked at
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    fs.mkdirSync(path.join(dir, 'charters'));
    fs.writeFileSync(path.join(dir, 'charters', 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 't', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] }));
    const fh = fakeHands(), memory = new Memory(), now = { tick: 90, wall: Date.now() }, all = { free: 9, all: 9 };
    const v = { ports: [{ name: 'roboport', position: { x: 0, y: 0 }, construction: 55, logistic: 25, network: 1 }], chests: [], omitted: { ports: 0, chests: 0 }, networks: [{ id: 1, construction: all, logistic: all, items: [{ name: 'calcite', count: 2400 }, { name: 'automation-science-pack', count: 7 }] }] };
    (fh.hands.looks as any).p = { name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(v) }) } };
    memory.remember('research', 'me', { name: 'logistics', progress: 0.1 }, now);
    memory.remember('production_10m', 'me', { frame: '10m', rows: [{ item: 'automation-science-pack', produced: 5, consumed: 9 }] }, now);
    const seen: string[] = [], end = calls([['finish_task', { status: 'blocked', reason: 'the foundries need calcite', waits_for: 'calcite 300' }]]);
    const answer = (request: unknown) => { seen.push(JSON.stringify(request)); return end; };
    const t = deps(dir, new ScriptedModel([answer, answer, say('x'), say('x')] as any)), board = new Board(path.join(dir, 'board'));
    await executeRun({ ...args, goal: undefined as any, charter: 'c', team: true, maxSteps: 8 }, { ...t.d, board, chartersDir: path.join(dir, 'charters'), connect: async () => ({ hands: fh.hands, close: () => {}, memory, tick: async () => 100 }) });
    assert.match(seen[0]!, /science: for logistics the labs lack most automation-science-pack \(5 made, 9 used a minute, 7 in stock\)/);
    assert.match(seen[1]!, /the task goes on: calcite is there: the robots' store on this planet holds 2,400 calcite: bag_request calcite 300/);
    assert.equal(await board.researchRecord((r) => r.run?.name), 'logistics');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every task says where the agent stands, with the planet', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const seen: string[] = [];
    const model = new ScriptedModel([say('all done')]), call = model.call.bind(model);
    model.call = (...a: Parameters<typeof call>) => { seen.push(JSON.stringify(a)); return call(...a); };
    await executeRun(args, deps(dir, model).d);
    assert.match(seen[0]!, /You stand on NAUVIS at 1, 2\./);
    // A read that fails names no planet.
    seen.length = 0;
    const t = deps(dir, model), hands = fakeHands().hands;
    hands.self = async () => { throw new Error('no answer'); };
    await executeRun(args, { ...t.d, connect: async () => ({ hands, close: () => {} }) });
    assert.doesNotMatch(seen[0]!, /You stand (on|aboard)|NAUVIS at/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the tool texts name the items the team has asked tools for', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const board = new Board(path.join(dir, 'board'), { now: () => 1e9 });
    await executeRun(args, { ...deps(dir, new ScriptedModel([say('all done')])).d, board });
    const unnamed = ['foundry', 'substation', 'chemical-plant', 'flamethrower-turret', 'heat-exchanger', 'artificial-soil', 'overgrowth-soil'].filter((item) => !board.toolFor(item));
    assert.deepEqual(unnamed, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
