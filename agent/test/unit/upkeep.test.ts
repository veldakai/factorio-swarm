// Unit: the fuel upkeep rung (estimate, trigger, caps, chest-first supply) and its place in the charter driver, with a fake clock and body.
import { UPKEEP_STEP_MS } from '../../src/turn.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../../rig/src/senses.ts';
import { burnOf, estimateFuel, type Burn, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { makeUpkeep, FLOOR_SECONDS, GAP_TICKS, QUICK_GAP_TICKS, MAX_IDLE_GAP_TICKS, MAX_QUICK, UPKEEP_TARGET, VISIT_SECONDS, type UpkeepHands } from '../../src/upkeep.ts';
import { runTask } from '../../src/loop.ts';
import { Budget } from '../../src/budget.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';
import { runCharter } from '../../src/driver.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import type { Charter } from '../../src/goals.ts';
import type { Outcome } from '../../src/loop.ts';

// A drill burns 100 kW and an item of fuel is 2.4 MJ: one item lasts 24 s, five last exactly 120 s (the floor).
const burn: Burn = { watts: (n) => (n === 'burner-mining-drill' || n === 'stone-furnace' ? 100000 : undefined), joules: () => 2.4e6 };
const DRILL: Pos = { x: 10, y: 10 };
const hover = (over: Partial<Hovered>): Hovered => ({ name: 'burner-mining-drill', type: 'mining-drill', position: DRILL, status: 'working', fuel: [{ name: 'coal', count: 5 }], ...over });
const IRON_DRILL = (over: Partial<Hovered> = {}) => hover({ mining_target: { name: 'iron-ore', position: DRILL }, ...over } as Partial<Hovered>);
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });

function rig(o: { carried?: number; gui?: boolean; round?: (n: number) => RefuelResult | Error; take?: () => { ok: false; reason: string; refused?: true } | { ok: true; taken: Record<string, number> }; maxRounds?: number; maxNotes?: number; cursor?: string; lookThrows?: boolean; chest?: { held: number } } = {}) {
  const memory = new Memory();
  const st = { tick: 1000, carried: o.carried ?? 20, gui: o.gui ?? false, cursor: (o.cursor ?? null) as string | null, clock: 0, calls: [] as string[], rounds: 0, targets: [] as number[], opts: [] as { machines: unknown[]; lookOnly?: boolean; collect?: unknown }[], pos: { x: 0, y: 0 } };
  const hands: UpkeepHands = {
    guiOpen: async () => st.gui,
    cursor: async () => st.cursor,
    position: async () => st.pos,
    carried: async () => st.carried,
    walkTo: async (p) => { st.calls.push(`walk ${p.x},${p.y}`); st.pos = p; return { ok: true }; },
    takeFrom: async (e, item) => {
      st.calls.push(`take ${e.name} ${item}`);
      const r = o.take?.() ?? { ok: true as const, taken: { coal: o.chest ? o.chest.held : 40 } };
      if (o.chest && r.ok) o.chest.held = 0;
      if (r.ok) st.carried += r.taken.coal ?? 0;
      return r;
    },
    ...(o.chest ? { putBack: async (_e: unknown, _item: string, n: number) => { st.calls.push(`putback ${n}`); o.chest!.held += n; st.carried -= n; return { ok: true }; } } : {}),
    round: async (r) => {
      st.targets.push(r.target); st.opts.push(r); st.calls.push(`round ${r.machines.map((m) => `${m.name}@${m.position.x}`).join(',')}`);
      const res = o.round?.(++st.rounds) ?? { ok: true as const, item: 'coal', target: r.target, reserve: 0, carried: st.carried, left: st.carried - 15, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 2, added: 15, now: 17 })), unreachable: [], seconds: 3, routine: 'refuel_round', version: 1 };
      if (res instanceof Error) throw res;
      return res;
    },
    look: async (e) => { st.calls.push(`look ${e.name}`); if (o.lookThrows) throw new Error('character is nil'); },
    changed: (k) => st.calls.push(`changed ${k}`),
  };
  const up = makeUpkeep({ memory, tick: async () => st.tick, hands, burn, maxRounds: o.maxRounds, maxNotes: o.maxNotes, now: () => st.clock });
  return { memory, st, up, hands };
}

test('estimate: the look minus the burning since, nothing burnt while seen idle, stale facts still count', () => {
  const m = new Memory();
  see(m, hover({}), 0);
  see(m, hover({ position: { x: 20, y: 20 }, status: 'waiting_for_source_items' }), 0);
  see(m, hover({ name: 'wooden-chest', type: 'container', position: { x: 1, y: 1 }, fuel: undefined }), 0);
  const at = (tick: number) => Object.fromEntries(estimateFuel(m, { tick, wall: 0 }, burn).map((e) => [e.position.x, Math.round(e.seconds)]));
  assert.deepEqual(at(0), { 10: 120, 20: 120 });
  assert.deepEqual(at(60 * 100), { 10: 20, 20: 120 }); // 100 s later: the working one burnt 100 s, the idle one nothing
  assert.deepEqual(at(60 * 340), { 10: 0, 20: 80 }); // idle seen over 5 minutes ago: the time beyond counts as burnt
  assert.deepEqual(at(60 * 100000), { 10: 0, 20: 0 }); // far past the freshness window: floored at 0, not negative
});

test('estimate: a machine without fuel is 0 s, the data of the game gives real burn rates', () => {
  const m = new Memory();
  see(m, hover({ fuel: undefined, status: 'no_fuel' }), 0);
  assert.equal(estimateFuel(m, { tick: 0, wall: 0 }, burn)[0].seconds, 0);
  const b = burnOf(loadGameData());
  assert.equal(b.watts('burner-mining-drill'), 150000);
  assert.equal(b.joules('coal'), 4e6);
  assert.equal(b.watts('wooden-chest'), undefined);
  const real = new Memory();
  see(real, hover({ fuel: [{ name: 'coal', count: 10 }] }), 0);
  assert.equal(Math.round(estimateFuel(real, { tick: 0, wall: 0 }, b)[0].seconds), 267); // 10 coal at 150 kW
});

test('trigger boundary: exactly the floor does not fire, one tick under does', async () => {
  const r = rig();
  see(r.memory, hover({}), 1000);
  assert.equal(await r.up.step(), undefined); // 120 s left, floor 120
  r.st.tick = 1001;
  const rep = await r.up.step();
  assert.ok(rep?.ran && rep.ok, JSON.stringify(rep));
  assert.equal(r.up.rounds(), 1);
});

test('a round tells the model in one line what it did and where it stands; machines that are about to be low go along', async () => {
  const r = rig();
  see(r.memory, hover({ fuel: [{ name: 'coal', count: 1 }] }), 1000); // 24 s
  see(r.memory, hover({ name: 'stone-furnace', type: 'furnace', position: { x: 30, y: 0 }, fuel: [{ name: 'coal', count: 12 }] }), 1000); // 288 s: under the visit limit of 300
  see(r.memory, hover({ position: { x: 50, y: 0 }, fuel: [{ name: 'coal', count: 13 }] }), 1000); // 312 s: left alone
  const rep = (await r.up.step())!;
  assert.ok(rep.ran && rep.ok);
  assert.ok(!rep.line.includes('\n'));
  assert.match(rep.line, /^Fuel upkeep \(done for you, it walked\): burner-mining-drill at 10, 10 \(about 24 s left\) was low; added 30 coal to 2 machines;/);
  assert.deepEqual(r.st.calls.filter((c) => c.startsWith('round')), ['round burner-mining-drill@10,stone-furnace@30']);
});

test('thresholds: floor 120 s, visit under 300 s, 300 s between rounds, fill to 25, boundary values', async () => {
  assert.deepEqual([FLOOR_SECONDS, VISIT_SECONDS, GAP_TICKS / 60, UPKEEP_TARGET], [120, 300, 300, 25]);
  const r = rig({ carried: 500 });
  see(r.memory, hover({ fuel: [{ name: 'coal', count: 1 }] }), 1000);
  see(r.memory, hover({ position: { x: 20, y: 0 }, fuel: [{ name: 'coal', count: 12 }] }), 1000); // 288 s: goes along
  see(r.memory, hover({ position: { x: 30, y: 0 }, fuel: [{ name: 'coal', count: 13 }] }), 1000); // 312 s: stays
  await r.up.step();
  assert.deepEqual(r.st.targets, [25]);
  assert.deepEqual(r.st.calls.filter((c) => c.startsWith('round')), ['round burner-mining-drill@10,burner-mining-drill@20']);
  r.st.tick += GAP_TICKS - 1; // 299.98 s later everything is low again, but the gap is not over
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 1;
  assert.ok((await r.up.step())?.ran);
  // exactly 300 s of fuel is not visited (under 300 is)
  const e = rig();
  see(e.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(e.memory, hover({ position: { x: 20, y: 0 }, fuel: [{ name: 'coal', count: 12.5 as number }] }), 1000);
  await e.up.step();
  assert.deepEqual(e.st.calls.filter((c) => c.startsWith('round')), ['round burner-mining-drill@10']);
});

test('mid-task a round waits for the task boundary unless a machine is estimated empty', async () => {
  const r = rig();
  see(r.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), 1000); // 48 s: low, not empty
  assert.equal(await r.up.step({ boundary: false }), undefined);
  assert.equal(r.st.calls.length, 0);
  assert.ok((await r.up.step({ boundary: true }))?.ran); // the attempt was not used up by the wait
  const e = rig();
  see(e.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000); // empty
  assert.ok((await e.up.step({ boundary: false }))?.ran);
});

test('caps: one round per 300 game seconds, boundary exact, and a run-wide cap', async () => {
  const r = rig({ maxRounds: 2, carried: 500 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 0);
  assert.ok((await r.up.step())?.ran);
  r.st.tick += GAP_TICKS - 1;
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 1;
  assert.ok((await r.up.step())?.ran); // second and last
  r.st.tick += 10 * GAP_TICKS;
  assert.match((await r.up.step())!.line, /^Fuel upkeep has stopped/); // told once
  assert.equal(await r.up.step(), undefined);
  assert.equal(r.up.rounds(), 2);
});

test('the bag is short: coal comes from the remembered coal chest first, then the round runs', async () => {
  const r = rig({ carried: 3 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 5, y: 5 }, fuel: undefined, status: undefined, contents: [{ name: 'iron-plate', count: 40 }] }), 1000);
  const rep = (await r.up.step())!;
  assert.ok(rep.ok && rep.ran, JSON.stringify(rep));
  assert.deepEqual(r.st.calls.filter((c) => !c.startsWith('changed')), ['walk 40,0', 'take wooden-chest coal', 'look wooden-chest', 'round burner-mining-drill@10']);
  assert.match(rep.line, /took 40 coal from the wooden-chest at 40, 0/);
  assert.ok(r.st.calls.includes('changed inventory'));
});

test('dry drill, a chest with 3 coal (under the chest goal): upkeep takes it all; for 9 no walk to a furnace, nor to a drill seen on iron', async () => {
  const chest = { held: 3 };
  const r = rig({ carried: 0, chest });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 3 }] }), 1000);
  const rep = (await r.up.step())!;
  assert.ok(r.st.calls.includes('take wooden-chest coal'), rep.line);
  assert.ok(r.st.calls.includes('round burner-mining-drill@10'), rep.line);
  assert.ok(!r.st.calls.some((c) => c.startsWith('putback')));
  assert.equal(chest.held, 0);
  assert.equal(r.st.carried, 3);
  const few = rig({ carried: 0, chest: { held: 9 } });
  see(few.memory, hover({ name: 'stone-furnace', type: 'furnace', fuel: undefined, status: 'no_fuel' }), 1000);
  see(few.memory, IRON_DRILL({ position: { x: 20, y: 0 }, fuel: undefined, status: 'no_fuel' }), 1000);
  see(few.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 9 }] }), 1000);
  assert.equal((await few.up.step())!.ran, false);
  assert.deepEqual(few.st.calls, []);
});

test('dry drill, a chest with 12: the drill gets what it needs, the chest keeps what is left', async () => {
  const chest = { held: 12 };
  const r = rig({ carried: 20, chest });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 12 }] }), 1000);
  const rep = (await r.up.step())!;
  assert.ok(rep.ran, rep.line);
  assert.equal(r.st.carried, 25, 'the bag holds the drill target');
  assert.equal(chest.held, 7);
});

test('enough coal in the bag: the chest is not visited', async () => {
  const r = rig({ carried: 30 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  await r.up.step();
  assert.deepEqual(r.st.calls.filter((c) => !c.startsWith('changed')), ['round burner-mining-drill@10']);
});

test('a chest a coal drill drops into counts when it was never looked at; one that was looked at empty does not', async () => {
  const r = rig({ carried: 0 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, hover({ position: { x: 20, y: 0 }, mining_target: { name: 'coal', position: { x: 20, y: 0 } }, drop_target: { name: 'wooden-chest', position: { x: 20, y: -2 } } }), 1000);
  await r.up.step();
  assert.ok(r.st.calls.includes('take wooden-chest coal'));
  const e = rig({ carried: 0 });
  see(e.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(e.memory, hover({ position: { x: 20, y: 0 }, mining_target: { name: 'coal', position: { x: 20, y: 0 } }, drop_target: { name: 'wooden-chest', position: { x: 20, y: -2 } } }), 1000);
  see(e.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 20, y: -2 }, fuel: undefined, contents: undefined }), 1000);
  const rep = (await e.up.step())!;
  assert.ok(!rep.ran);
  assert.ok(!e.st.calls.some((c) => c.startsWith('take')));
});

test('a drill-fed chest seen empty 300 s ago is a source again: upkeep walks there and takes; seen empty 20 s ago it is not', async () => {
  for (const [ago, took] of [[300, true], [20, false]] as const) {
    const r = rig({ carried: 0 });
    see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
    see(r.memory, hover({ position: { x: 20, y: 0 }, mining_target: { name: 'coal', position: { x: 20, y: 0 } }, drop_target: { name: 'wooden-chest', position: { x: 20, y: -2 } } }), 1000);
    see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 20, y: -2 }, fuel: undefined, contents: undefined }), 1000);
    r.st.tick = 1000 + ago * 60;
    const rep = (await r.up.step())!;
    assert.equal(r.st.calls.includes('take wooden-chest coal'), took, rep.line);
    if (!took) assert.match(rep.line, /the chest at 20, -2 that your coal drill fills probably holds about 2 coal by now \(empty 20 s ago\): too little yet/);
  }
});

test('no coal anywhere: the model is told to get coal, with the patch position when it is charted; once, and again after a shortage that ended, capped per run', async () => {
  const r = rig({ carried: 0, maxNotes: 2 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  r.memory.remember('map', 'k', { patches: [{ resource: 'iron-ore', centroid: { x: 1, y: 1 } }, { resource: 'coal', centroid: { x: -50, y: 30 } }, { resource: 'coal', centroid: { x: 300, y: 300 } }] }, { tick: 1000, wall: 0 });
  const a = (await r.up.step())!;
  assert.equal(a.ran, false);
  assert.match(a.line, /you carry no coal and no remembered chest holds any\. Get coal now \(gather coal; the nearest coal patch you know is around -50, 30\)/);
  assert.equal(r.st.calls.filter((c) => c.startsWith('round')).length, 0);
  assert.equal(r.up.rounds(), 0);
  assert.equal(await r.up.step(), undefined); // same moment
  const later = async (coal: number) => { r.st.tick += GAP_TICKS; r.st.carried = coal; see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), r.st.tick); return r.up.step(); };
  assert.equal(await later(0), undefined); // the same shortage
  assert.ok((await later(100))?.ran);
  assert.match((await later(0))!.line, /you carry no coal/); // fuelled in between: a new shortage
  assert.ok((await later(100))?.ran);
  assert.equal(await later(0), undefined); // two notes were the cap
  const n = rig({ carried: 0 });
  see(n.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.match((await n.up.step())!.line, /none is charted yet, look at the map/);
});

test('a window the model opened: nothing runs and the attempt is not used up', async () => {
  const r = rig({ gui: true });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.equal(await r.up.step(), undefined);
  assert.equal(r.st.calls.length, 0);
  r.st.gui = false;
  assert.ok((await r.up.step())?.ran);
});

test('failures are reported, never thrown: a round that throws, one that fails, a chest that cannot be emptied', async () => {
  const t = rig({ round: () => new Error('bridge lost') });
  see(t.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  const a = (await t.up.step())!;
  assert.ok(a.ran && !a.ok);
  assert.match(a.line, /^Fuel upkeep failed: bridge lost/);
  const f = rig({ round: () => ({ ok: false, reason: 'out of coal', item: 'coal', target: 20, reserve: 0, carried: 2, left: 2, machines: [], unreachable: [], seconds: 1, routine: 'refuel_round', version: 1 }) });
  see(f.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.match((await f.up.step())!.line, /^Fuel upkeep failed: out of coal/);
  const c = rig({ carried: 0, take: () => ({ ok: false, reason: 'item not in the entity' }) });
  see(c.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(c.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, contents: [{ name: 'coal', count: 30 }] }), 1000);
  const n = (await c.up.step())!;
  assert.ok(!n.ran);
  assert.match(n.line, /could not take coal from the wooden-chest at 40, 0 \(item not in the entity\)/);
});

// ---- in the charter driver ----
const tiny: Charter = { name: 't', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 'Get 5 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 5 } }] };
const done = (o: Partial<Outcome> & { costUsd: number }): Outcome => ({ kind: 'done', text: 'ok', problem: false, steps: 1, messages: [], ...o }) as Outcome;

function driver(runOne: (goal: string, t: any, hooks: any) => Promise<Outcome>, extra: object = {}) {
  const spans: SpanRecord[] = [];
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  let tick = 0;
  const run = () => runCharter({ agent: 'a1', charter: tiny, memory: new Memory(), events: [], tracer, clock: { tick: async () => (tick += 10) }, runOne, limits: { maxAttempts: 1 }, ...extra });
  return { run, spans };
}

test('driver: the model sees the upkeep line before its step, a span records it and the result counts the rounds', async () => {
  const lines = ['Fuel upkeep (done for you): ok'];
  const upkeep = { step: async (_o?: unknown) => { const l = lines.shift(); return l ? { line: l, ran: true, ok: true } : undefined; }, rounds: () => 1, notes: () => 0 };
  let seen: (string | undefined)[] = [];
  const d = driver(async (_g, _t, hooks) => { seen = [await hooks.beforeStep(), await hooks.beforeStep()]; return done({ costUsd: 0.01 }); }, { upkeep });
  const r = await d.run();
  assert.deepEqual(seen, ['Fuel upkeep (done for you): ok', undefined]);
  assert.equal(r.upkeepRounds, 1);
  const s = d.spans.find((x) => x.name === 'upkeep')!;
  assert.equal(s.attributes['swarm.upkeep_line'], 'Fuel upkeep (done for you): ok');
  assert.equal(d.spans.find((x) => x.name === 'charter')!.attributes['swarm.upkeep_rounds'], 1);
});

test('driver: only the first step of a task is a boundary, and within the task the upkeep runs every UPKEEP_STEP_MS', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const seen: (boolean | undefined)[] = [];
  const upkeep = { step: async (o?: { boundary?: boolean }) => { seen.push(o?.boundary); return undefined; }, rounds: () => 0, notes: () => 0 };
  const d = driver(async (_g, _t, hooks) => { const step = async (ms: number) => { t.mock.timers.tick(ms); await hooks.beforeStep(); }; await step(0); await step(UPKEEP_STEP_MS - 1); await step(1); await step(UPKEEP_STEP_MS); return done({ costUsd: 0 }); }, { upkeep });
  await d.run();
  assert.deepEqual(seen, [true, false, false]);
});

test('driver: an upkeep that throws becomes a line to the model, not an error', async () => {
  const upkeep = { step: async () => { throw new Error('boom'); }, rounds: () => 0, notes: () => 0 };
  let seen: string | undefined;
  const d = driver(async (_g, _t, hooks) => { seen = await hooks.beforeStep(); return done({ costUsd: 0 }); }, { upkeep });
  await d.run();
  assert.equal(seen, 'Fuel upkeep failed: boom');
});

test('driver: the cost of a task that is killed mid-way is in the result (summed from its model-call spans)', async () => {
  const ctl = new AbortController();
  const d = driver(async (_g, t) => {
    t.startSpan('chat m', { kind: 'CLIENT' }).setAttributes({ 'swarm.cost_usd': 0.03 });
    t.startSpan('chat m', { kind: 'CLIENT' }).setAttributes({ 'swarm.cost_usd': 0.02 });
    setTimeout(() => ctl.abort(new Error('SIGTERM')), 5);
    return new Promise<Outcome>(() => {}); // never returns: the process is being killed
  }, { signal: ctl.signal });
  const r = await d.run();
  assert.equal(r.outcome, 'stopped');
  assert.equal(r.stopReason, 'interrupted');
  assert.ok(Math.abs(r.costUsd - 0.05) < 1e-9, String(r.costUsd));
  assert.ok(Math.abs(Number(d.spans.find((x) => x.name === 'charter')!.attributes['swarm.cost_usd']) - 0.05) < 1e-9);
});

test('driver: a task that returns after the kill is counted once; a capped task counts too', async () => {
  const ctl = new AbortController();
  const d = driver(async (_g, t) => {
    t.startSpan('chat m').setAttributes({ 'swarm.cost_usd': 0.04 });
    ctl.abort(new Error('SIGTERM'));
    return { kind: 'stopped', reason: 'max_steps', detail: 'cap', steps: 3, costUsd: 0.04, messages: [] } as Outcome;
  }, { signal: ctl.signal });
  const r = await d.run();
  assert.ok(Math.abs(r.costUsd - 0.04) < 1e-9, String(r.costUsd));
  const c = driver(async () => ({ kind: 'stopped', reason: 'max_steps', detail: 'cap', steps: 3, costUsd: 0.07, messages: [] }) as Outcome);
  const cr = await c.run();
  assert.equal(cr.capped, 1);
  assert.ok(Math.abs(cr.costUsd - 0.07) < 1e-9);
});

test('an item in the hand: no round unless a machine is empty, then the line says the hand was cleared', async () => {
  const r = rig({ cursor: 'iron-plate' });
  see(r.memory, hover({ fuel: [{ name: 'coal', count: 2 }] }), 1000); // low, not empty
  assert.equal(await r.up.step(), undefined);
  assert.equal(r.st.calls.length, 0);
  const e = rig({ cursor: 'iron-plate' });
  see(e.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  const rep = (await e.up.step())!;
  assert.ok(rep.ran);
  assert.match(rep.line, /hand cleared \(it held iron-plate\)/);
  const n = rig();
  see(n.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.doesNotMatch((await n.up.step())!.line, /hand cleared/);
});

test('when the run-wide cap is reached the model is told once that upkeep has stopped', async () => {
  const r = rig({ maxRounds: 1 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.ok((await r.up.step())?.ran);
  const t = (await r.up.step())!;
  assert.equal(t.ran, false);
  assert.match(t.line, /^Fuel upkeep has stopped: its limit of 1 rounds .* Refuelling is your job from now on/);
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 10 * GAP_TICKS;
  assert.equal(await r.up.step(), undefined);
});

test('an idle observation is believed for 300 s; older than that the machine is unknown but that alone is no trip', async () => {
  const r = rig();
  see(r.memory, hover({ status: 'waiting_for_source_items', fuel: [{ name: 'coal', count: 50 }] }), 0);
  r.st.tick = 60 * 300; // exactly 300 s old: still believed full
  assert.equal(await r.up.step(), undefined);
  r.st.tick = 60 * 300 + 1;
  assert.equal(await r.up.step(), undefined);
  assert.deepEqual(r.st.calls, []);
  const e = estimateFuel(r.memory, { tick: 60 * 300, wall: 0 }, burn)[0];
  assert.equal(e.unknown, false);
  assert.equal(estimateFuel(r.memory, { tick: 60 * 300 + 1, wall: 0 }, burn)[0].unknown, true);
  // a machine that was working is not "unknown": it decays instead
  const w = new Memory();
  see(w, hover({}), 0);
  assert.equal(estimateFuel(w, { tick: 60 * 1000, wall: 0 }, burn)[0].unknown, false);
});

test('the upkeep step has its own wall budget, passed to the walk and to the round', async () => {
  const r = rig({ carried: 0 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  const seen: unknown[] = [];
  const hands = { ...rigHands(r), walkTo: async (_p: Pos, _r: number, ms?: number) => { seen.push(['walk', ms]); return { ok: true as const }; },
    round: async (o: { maxSeconds: number; signal?: AbortSignal; machines: unknown[]; target: number }) => { seen.push(['round', o.maxSeconds, !!o.signal]); return okRound(); } };
  const ctl = new AbortController();
  const up = makeUpkeep({ memory: r.memory, tick: async () => r.st.tick, hands, burn, now: () => 0, maxSeconds: 60 });
  await up.step({ signal: ctl.signal });
  assert.deepEqual(seen, [['walk', 57000], ['round', 60, true]]);
});

// ---- in the loop: the model never starts a step while the hook is still acting ----
function rigHands(r: ReturnType<typeof rig>): UpkeepHands { return (r as unknown as { hands: UpkeepHands }).hands; }
const okRound = (): RefuelResult => ({ ok: true, item: 'coal', target: 25, reserve: 0, carried: 5, left: 5, machines: [], unreachable: [], seconds: 1, routine: 'refuel_round', version: 1 });

test('loop: a slow beforeStep hook is aborted at its limit and awaited; no model call or tool starts before it settled', async () => {
  const events: string[] = [];
  const h = fakeHands();
  const model = new ScriptedModel([calls([['glance', {}]]), say('done')]);
  const out = await runTask({
    agent: 'a1', goal: 'g', system: 'S', model, tools: defaultTools(), hands: h.hands, budget: new Budget({ capUsdPerHour: 100 }),
    tracer: createTracer({ sink: () => {} }), maxSteps: 5, timeoutMs: 5000, hookTimeoutMs: 20, hookGraceMs: 2000,
    beforeStep: async (signal) => {
      events.push('hook start');
      await new Promise<void>((res) => signal.addEventListener('abort', () => res(), { once: true }));
      await new Promise((res) => setTimeout(res, 60)); // winding down: it is still walking
      events.push(`hook end (model calls ${model.requests.length}, hand calls ${h.calls.filter((c) => c[0] !== 'releaseAll').length})`); // the stop itself lets go of every key
      return 'Fuel upkeep: ok';
    },
  });
  assert.equal(out.kind, 'done');
  assert.deepEqual(events.slice(0, 2), ['hook start', 'hook end (model calls 0, hand calls 0)']);
});

test('loop: time that is not counted (a flight) does not end the hook; its limit goes on afterwards', async () => {
  const st = { from: 0, flown: 0, cut: false, late: 0 };
  const out = await runTask({
    agent: 'a1', goal: 'g', system: 'S', model: new ScriptedModel([say('done')]), tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }),
    tracer: createTracer({ sink: () => {} }), maxSteps: 5, timeoutMs: 5000, hookTimeoutMs: 40, hookGraceMs: 2000, uncounted: () => st.flown + (st.from && Date.now() - st.from),
    beforeStep: async (signal) => {
      st.from = Date.now();
      await new Promise((r) => setTimeout(r, 200));
      st.cut = signal.aborted; st.flown = Date.now() - st.from; st.from = 0;
      const landed = Date.now();
      await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
      st.late = Date.now() - landed;
      return undefined;
    },
  });
  assert.equal(out.kind, 'done');
  assert.ok(!st.cut && st.late > 0 && st.late < 1000, JSON.stringify(st));
});

test('loop: a hook that never settles after its abort ends the task without a model call', async () => {
  const model = new ScriptedModel([say('x')]);
  const out = await runTask({
    agent: 'a1', goal: 'g', system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }),
    tracer: createTracer({ sink: () => {} }), maxSteps: 5, timeoutMs: 5000, hookTimeoutMs: 10, hookGraceMs: 30,
    beforeStep: () => new Promise(() => {}),
  });
  assert.equal(out.kind, 'stopped');
  if (out.kind === 'stopped') { assert.equal(out.reason, 'tool_timeout'); assert.match(out.detail, /did not settle/); }
  assert.equal(model.requests.length, 0);
});

// ---- supply (the final sequence), watch rounds, collection ----
const rows = (n: number, status: string, took?: Record<string, number>) => Array.from({ length: n }, (_, i) => ({ name: 'stone-furnace', x: 30 + i * 4, y: 0, had: 5, added: 0, now: 5, status, ...(took && i === 0 ? { took } : {}) }));
const round = (machines: ReturnType<typeof rows>, over: Partial<RefuelResult> = {}): RefuelResult => ({ ok: true, item: 'coal', target: 25, reserve: 0, carried: 0, left: 0, machines, unreachable: [], seconds: 1, routine: 'refuel_round', version: 2, ...over } as RefuelResult);
const furnaceAt = (x: number, over: Partial<Hovered> = {}) => hover({ name: 'stone-furnace', type: 'furnace', position: { x, y: 0 }, fuel: [{ name: 'coal', count: 30 }], ...over });
const chestWithCoal = () => hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, contents: [{ name: 'coal', count: 60 }] });

test('supply with an empty bag and a remembered chest holding coal: takes the coal first, then one round over every remembered machine', async () => {
  const r = rig({ carried: 0 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, furnaceAt(30), 1000);
  see(r.memory, chestWithCoal(), 1000);
  r.memory.remember('placed', 'burner-mining-drill@50,0', { name: 'burner-mining-drill', position: { x: 50, y: 0 } }, { tick: 900, wall: 0 }); // placed, never looked at
  const rep = await r.up.supply();
  assert.deepEqual(r.st.calls.filter((c) => !/^changed/.test(c)), ['walk 40,0', 'take wooden-chest coal', 'look wooden-chest', 'round burner-mining-drill@10,stone-furnace@30,burner-mining-drill@50']);
  assert.equal(r.st.opts[0].lookOnly, undefined); // it has coal now: a real round
  assert.deepEqual(r.st.opts[0].collect, { items: ['iron-plate', 'copper-plate', 'steel-plate', 'stone-brick'], above: 50 });
  assert.ok(rep.ran && rep.ok, JSON.stringify(rep));
  assert.match(rep.line, /took 40 coal from the wooden-chest/);
  assert.equal(r.up.rounds(), 0); // the final is not an upkeep round and not held back by the run cap
});

test('supply with no coal anywhere still tours the machines (look only) so the finals read fresh facts, and says so', async () => {
  const r = rig({ carried: 0 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  const rep = await r.up.supply();
  assert.equal(r.st.opts[0].lookOnly, true);
  assert.match(rep.line, /carried no coal, so it only looked/);
  const none = rig();
  assert.equal((await none.up.supply()).ran, false); // nothing remembered
});

test('supply goes on when the chest cannot be reached or emptied', async () => {
  const r = rig({ carried: 0, take: () => ({ ok: false, reason: 'not in reach' }) });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, chestWithCoal(), 1000);
  const rep = await r.up.supply();
  assert.match(rep.line, /could not take coal from the wooden-chest .* \(not in reach\)/);
  assert.equal(r.st.opts[0].lookOnly, true);
});

const watchSpec = (xs: number[], sustain = 2) => ({ goal: 'furnaces-working', entity: 'stone-furnace', sustainMinutes: sustain, machines: xs.map((x) => ({ name: 'stone-furnace', position: { x, y: 0 } })) });

test('watch round: one look-only tour of the named machines at most every 40 s, exactly the gap is allowed', async () => {
  const r = rig({ round: () => round(rows(2, 'working')) });
  for (const x of [30, 34]) see(r.memory, furnaceAt(x), 1000);
  const rep = await r.up.step({ watch: watchSpec([30, 34]) });
  assert.ok(rep?.ran && rep.ok && rep.watch, JSON.stringify(rep));
  assert.equal(r.st.opts[0].lookOnly, true);
  assert.deepEqual(r.st.opts[0].machines.length, 2);
  assert.match(rep.line, /^Watch round .*looked at 2 stone-furnace: 2 working/);
  r.st.tick += 2399;
  assert.equal(await r.up.step({ watch: watchSpec([30, 34]) }), undefined);
  r.st.tick += 1; // exactly 40 s
  assert.ok((await r.up.step({ watch: watchSpec([30, 34]) }))?.watch);
  assert.equal(r.up.watches(), 2);
});

test('watch round: only as many tours as the window needs while all work; a machine that is not working restarts the count; a run-wide cap', async () => {
  const state = { status: 'working' };
  const r = rig({ round: () => round(rows(1, state.status)) });
  see(r.memory, furnaceAt(30), 1000);
  const tour = async () => { r.st.tick += 2400; return (await r.up.step({ watch: watchSpec([30]) }))?.watch === true; };
  // a 2 minute window needs 4 looks 40 s apart plus one: 4 tours here (ceil(120/40)+1)
  assert.deepEqual([await tour(), await tour(), await tour(), await tour(), await tour()], [true, true, true, true, false]);
  // another goal has its own count
  r.st.tick += 2400;
  assert.ok((await r.up.step({ watch: { ...watchSpec([30]), goal: 'other' } }))?.watch);
  const capped = rig({ round: () => round(rows(1, 'no_fuel')) });
  see(capped.memory, furnaceAt(30), 1000);
  const cu = makeUpkeep({ memory: capped.memory, tick: async () => capped.st.tick, hands: rigHands(capped), burn, maxWatch: 2, now: () => capped.st.clock });
  const seen: boolean[] = [];
  for (let i = 0; i < 4; i++) { capped.st.tick += 2400; seen.push((await cu.step({ watch: watchSpec([30]) }))?.watch === true); }
  assert.deepEqual(seen, [true, true, false, false]);
});

test('watch round: a machine without power is named with the tool that mends it; with none the line says nothing of it', async () => {
  const line = async (status: string) => { const r = rig({ round: () => round(rows(2, status)) }); see(r.memory, furnaceAt(30), 1000); return (await r.up.step({ watch: watchSpec([30, 34]) }))!.line; };
  assert.match(await line('no_power'), /2 no_power \(call fix_power on the \S+ at -?[\d.]+, -?[\d.]+\)/);
  assert.doesNotMatch(await line('working'), /fix_power/);
});

test('watch round: never with a window open or an item in the hand, and not an attempt then', async () => {
  const r = rig({ gui: true, round: () => round(rows(1, 'working')) });
  see(r.memory, furnaceAt(30), 1000);
  assert.equal(await r.up.step({ watch: watchSpec([30]) }), undefined);
  r.st.gui = false; r.st.cursor = 'iron-plate';
  assert.equal(await r.up.step({ watch: watchSpec([30]) }), undefined);
  r.st.cursor = null;
  assert.ok((await r.up.step({ watch: watchSpec([30]) }))?.watch); // the same tick: the refusals did not use the gap
  assert.equal((await rig().up.step({ watch: watchSpec([]) })), undefined); // nothing to look at
});

test('a watch round passes its own wall budget to the round', async () => {
  const r = rig({ round: () => round(rows(1, 'working')) });
  see(r.memory, furnaceAt(30), 1000);
  const up = makeUpkeep({ memory: r.memory, tick: async () => r.st.tick, hands: rigHands(r), burn, maxSeconds: 45, now: () => 0 });
  await up.step({ watch: watchSpec([30]) });
  assert.equal((r.st.opts[0] as unknown as { maxSeconds: number }).maxSeconds, 45);
});

test('upkeep and a watch round both due: one tour does both, the fuel round with coal, and the line says what it took out', async () => {
  const r = rig({ round: () => round(rows(2, 'working', { 'iron-plate': 100 })) });
  see(r.memory, hover({ fuel: [{ name: 'coal', count: 1 }] }), 1000); // 24 s: low
  see(r.memory, furnaceAt(30), 1000);
  see(r.memory, furnaceAt(34), 1000);
  const rep = await r.up.step({ watch: watchSpec([30, 34]) });
  assert.equal(r.st.opts.length, 1);
  assert.equal(r.st.opts[0].lookOnly, undefined);
  assert.equal(r.st.opts[0].machines.length, 3);
  assert.ok(rep?.watch && rep.ran);
  assert.match(rep.line, /^Fuel upkeep and watch round/);
  assert.match(rep.line, /took 100 iron-plate from the stone-furnace at 30, 0/);
  assert.equal(r.up.rounds(), 1);
  assert.equal(r.up.watches(), 1);
});

test('upkeep with no coal and a watch due: the watch tour still goes, look only, and the line says coal is missing', async () => {
  const r = rig({ carried: 0, round: () => round(rows(1, 'working')) });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, furnaceAt(30), 1000);
  const rep = await r.up.step({ watch: watchSpec([30]) });
  assert.equal(r.st.opts[0].lookOnly, true);
  assert.match(rep!.line, /runs low but you carry no coal/);
  assert.equal(r.up.rounds(), 0);
});

test('the final supply reports the chest whose take was refused, tries the next, and skips a given position', async () => {
  let n = 0;
  const r = rig({ carried: 0, take: () => (++n === 1 ? { ok: false as const, reason: 'refused: not yours', refused: true as const } : { ok: true as const, taken: { coal: 40 } }) });
  see(r.memory, hover({}), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 60, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  const rep = await r.up.supply();
  assert.deepEqual(rep.refused, [{ x: 40, y: 0 }]); // only the refused one, the second chest was used
  assert.deepEqual(r.st.calls.filter((c) => c.startsWith('take') || c.startsWith('walk')), ['walk 40,0', 'take wooden-chest coal', 'walk 60,0', 'take wooden-chest coal']);
  const r2 = rig({ carried: 0 });
  see(r2.memory, hover({}), 1000);
  see(r2.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  see(r2.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 60, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  const rep2 = await r2.up.supply({ skip: [{ x: 40, y: 0 }] });
  assert.equal(rep2.refused, undefined); // no refusal: no record
  assert.deepEqual(r2.st.calls.filter((c) => c.startsWith('take') || c.startsWith('walk')), ['walk 60,0', 'take wooden-chest coal']); // the skipped chest is not visited
});

// ---- fuel-keep: the machines must not run dry between rounds ----
const COAL_DRILL = (over: Partial<Hovered> = {}) => hover({ position: { x: 40, y: 0 }, mining_target: { name: 'coal', position: { x: 40, y: 0 } }, drop_target: { name: 'wooden-chest', position: { x: 41, y: -2 } }, ...over } as Partial<Hovered>);

test('fuel-keep: a round that was short of coal is repeated after 90 s, not 300 s, exactly at the boundary', async () => {
  assert.deepEqual([QUICK_GAP_TICKS / 60, MAX_QUICK], [90, 12]);
  const r = rig({ carried: 0 }); // needs 25 for the one machine, the bag is empty and no chest is known
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.equal((await r.up.step())?.ran, false); // no coal: told, and looked at again after 90 s
  r.st.carried = 10; // some coal now: the round runs but cannot fill the machine
  r.st.tick += QUICK_GAP_TICKS - 1;
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 1;
  const rep = (await r.up.step())!;
  assert.ok(rep.ran, JSON.stringify(rep));
  r.st.tick += QUICK_GAP_TICKS - 1;
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 1;
  assert.ok((await r.up.step())?.ran); // the short round was repeated after 90 s
});

test('fuel-keep: a round that filled everything waits the full 300 s', async () => {
  const r = rig({ carried: 500 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.ok((await r.up.step())?.ran);
  r.st.tick += QUICK_GAP_TICKS;
  assert.equal(await r.up.step(), undefined);
});

test('fuel-keep: a machine the round could not reach brings the next round forward; after each round that moved nothing the wait is longer, up to 30 min', async () => {
  const lost = (n: number): RefuelResult => ({ ok: true, item: 'coal', target: 25, reserve: 0, carried: 500, left: 400, machines: [], unreachable: [{ name: 'burner-mining-drill', x: 10 + n, y: 10, reason: 'walk: no path' }], seconds: 1, routine: 'refuel_round', version: 2 }); // a different machine each time
  const r = rig({ carried: 500, round: lost });
  see(r.memory, IRON_DRILL({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.ok((await r.up.step())?.ran);
  for (const wait of [90, 180, 360, 720, 1440, 1800, 1800]) {
    r.st.tick += wait * 60 - 1;
    assert.equal(await r.up.step(), undefined, `${wait} s less one tick`);
    r.st.tick += 1;
    assert.ok((await r.up.step())?.ran, `${wait} s`);
  }
  assert.equal(MAX_IDLE_GAP_TICKS / 60, 1800);
});

/** Three rounds to a dry furnace that move nothing: the next wait is 1200 s. Then a drill is seen dry. */
async function threeIdle(after: (st: { carried: number }, n: number) => void = () => {}) {
  const idle = (n: number): RefuelResult => { after(r.st, n); return { ok: true, item: 'coal', target: 25, reserve: 0, carried: r.st.carried, left: r.st.carried, machines: [], unreachable: [], seconds: 1, routine: 'refuel_round', version: 2 }; };
  const r: ReturnType<typeof rig> = rig({ carried: 500, round: idle });
  see(r.memory, hover({ name: 'stone-furnace', type: 'furnace', position: { x: 30, y: 0 }, fuel: undefined, status: 'no_fuel' }), 1000);
  for (const wait of [0, 300, 600]) { r.st.tick += wait * 60; assert.ok((await r.up.step())?.ran, `after ${wait} s`); }
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), r.st.tick);
  r.st.calls.length = 0;
  return r;
}
const roundsOf = (r: ReturnType<typeof rig>) => r.st.calls.filter((c) => c.startsWith('round'));

test('fuel-keep: after three idle rounds a dry drill is visited after 90 s, alone; at most 12 such visits in a row move nothing, and the furnace waits as before', async () => {
  const r = await threeIdle(), last = r.st.tick;
  r.st.tick = last + QUICK_GAP_TICKS - 1;
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 1;
  assert.ok((await r.up.step())?.ran);
  assert.deepEqual(roundsOf(r), ['round burner-mining-drill@10']);
  while (r.st.tick + 300 < last + 1200 * 60) { r.st.tick += 300; await r.up.step(); }
  assert.equal(roundsOf(r).length, MAX_QUICK);
  assert.equal(r.up.rounds(), 3); // the visits that moved nothing do not use up the rounds of the run
  r.st.tick = last + 1200 * 60;
  assert.ok((await r.up.step())?.ran);
  assert.equal(roundsOf(r).at(-1), 'round stone-furnace@30,burner-mining-drill@10');
});

test('fuel-keep: after a round that left no coal, 12 coal end the wait for a dry drill; without coal nobody walks', async () => {
  const r = await threeIdle((st, n) => { if (n === 3) st.carried = 0; });
  r.st.tick += 2 * QUICK_GAP_TICKS;
  assert.equal(await r.up.step(), undefined);
  assert.deepEqual(roundsOf(r), []);
  r.st.carried = 12;
  r.st.tick += QUICK_GAP_TICKS;
  assert.ok((await r.up.step())?.ran);
  assert.deepEqual(roundsOf(r), ['round burner-mining-drill@10']);
});

test('fuel-keep: the coal drill is kept topped up early and is filled first', async () => {
  const r = rig({ carried: 500 });
  see(r.memory, IRON_DRILL({ position: { x: 10, y: 10 }, fuel: [{ name: 'coal', count: 1 }] }), 1000); // 24 s: due
  see(r.memory, COAL_DRILL({ fuel: [{ name: 'coal', count: 20 }] }), 1000); // 480 s left: not low for an ordinary drill, but it feeds everything
  see(r.memory, hover({ position: { x: 70, y: 0 }, fuel: [{ name: 'coal', count: 20 }] }), 1000); // 480 s: an ordinary drill is left alone
  const rep = (await r.up.step())!;
  assert.ok(rep.ran && rep.ok, JSON.stringify(rep));
  assert.deepEqual(r.st.calls.filter((c) => c.startsWith('round')), ['round burner-mining-drill@10,burner-mining-drill@40']);
  assert.deepEqual((r.st.opts[0] as { priority?: { position: Pos }[] }).priority?.map((m) => m.position.x), [40]);
});

test('fuel-keep: a coal drill under twice the floor starts a round on its own', async () => {
  const r = rig({ carried: 500 });
  see(r.memory, COAL_DRILL({ fuel: [{ name: 'coal', count: 10 }] }), 1000); // 240 s = exactly 2 x the floor: not yet
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 1;
  assert.ok((await r.up.step())?.ran);
});

test('fuel-keep: the chest is looked at again after coal was taken from it, also when that look throws', async () => {
  const r = rig({ carried: 3 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  const rep = (await r.up.step())!;
  assert.ok(rep.ok && rep.ran);
  const calls = r.st.calls.filter((c) => !c.startsWith('changed'));
  assert.deepEqual(calls, ['walk 40,0', 'take wooden-chest coal', 'look wooden-chest', 'round burner-mining-drill@10']);
  const t = rig({ carried: 3, lookThrows: true }); // a dead character: the look throws, the round still runs
  see(t.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(t.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 40, y: 0 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  const rep2 = (await t.up.step())!;
  assert.ok(rep2.ran && rep2.ok, JSON.stringify(rep2));
  assert.ok(t.st.calls.some((c) => c.startsWith('round')));
});

test('fuel-keep: the final supply passes the coal drills as priority and looks at the chest again', async () => {
  const r = rig({ carried: 3 });
  see(r.memory, COAL_DRILL({ fuel: undefined, status: 'no_fuel' }), 1000);
  see(r.memory, hover({ name: 'wooden-chest', type: 'container', position: { x: 41, y: -2 }, fuel: undefined, status: undefined, contents: [{ name: 'coal', count: 40 }] }), 1000);
  const rep = await r.up.supply();
  assert.ok(rep.ran && rep.ok, JSON.stringify(rep));
  assert.ok(r.st.calls.includes('look wooden-chest'));
  assert.deepEqual((r.st.opts[0] as { priority?: { position: Pos }[] }).priority?.map((m) => m.position.x), [40]);
});

test('fuel-keep: twelve short retries do not use up the rounds of the run', async () => {
  const short = (): RefuelResult => ({ ok: false, reason: 'out of coal', item: 'coal', target: 25, reserve: 0, carried: 500, left: 0, machines: [], unreachable: [], seconds: 1, routine: 'refuel_round', version: 2 });
  const r = rig({ carried: 500, round: short, maxRounds: 2 });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  assert.ok((await r.up.step())?.ran); // a first round: 1 of 2
  for (let i = 0; i < MAX_QUICK; i++) { r.st.tick += MAX_IDLE_GAP_TICKS; assert.ok((await r.up.step())?.ran, `retry ${i}`); }
  assert.equal(r.up.rounds(), 1);
  r.st.tick += MAX_IDLE_GAP_TICKS; // the short retries are used up: a normal round, the second of 2
  const rep = (await r.up.step())!;
  assert.ok(rep.ran && !/stopped/.test(rep.line), rep.line);
  assert.equal(r.up.rounds(), 2);
});

test('fuel-keep: a machine unreachable twice in a row is skipped for 10 game minutes, named once, and brings no quick retry', async () => {
  const lostRound = (): RefuelResult => ({ ok: true, item: 'coal', target: 25, reserve: 0, carried: 500, left: 400, machines: [], unreachable: [{ name: 'burner-mining-drill', x: 10, y: 10, reason: 'walk: no path' }], seconds: 1, routine: 'refuel_round', version: 2 });
  const r = rig({ carried: 500, round: lostRound });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  const first = (await r.up.step())!;
  assert.ok(first.ran && !/free a way/.test(first.line));
  r.st.tick += QUICK_GAP_TICKS; // first loss: a quick retry
  const second = (await r.up.step())!;
  assert.ok(second.ran && /cannot reach burner-mining-drill at 10, 10: free a way or fuel it by hand/.test(second.line), second.line);
  const calls0 = r.st.calls.length;
  r.st.tick += GAP_TICKS; // not quick, and skipped: nothing runs
  assert.equal(await r.up.step(), undefined);
  r.st.tick += 36000 - GAP_TICKS - 1; // exactly 10 minutes minus one tick since the mark
  assert.equal(await r.up.step(), undefined);
  assert.equal(r.st.calls.length, calls0);
  r.st.tick += 1; // 10 minutes: tried again
  assert.ok((await r.up.step())?.ran);
});

test('fuel-keep: a machine not walked to for an attack near it is not taken for unreachable: tried again soon, each time', async () => {
  const r = rig({ carried: 500, round: (): RefuelResult => ({ ok: true, item: 'coal', target: 25, reserve: 0, carried: 500, left: 400, machines: [], unreachable: [{ name: 'burner-mining-drill', x: 10, y: 10, reason: 'walk: not walked to 10, 10: an attack 5 tiles from it, at 15, 10, 3 s ago' }], seconds: 1, routine: 'refuel_round', version: 2 }) });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  for (let i = 0; i < 3; i++) { const u = await r.up.step(); assert.ok(u?.ran && !/free a way/.test(u.line), `${i} ${u?.line}`); r.st.tick += QUICK_GAP_TICKS; }
});

test('fuel-keep: a later look at a skipped machine lifts the skip', async () => {
  const lostRound = (): RefuelResult => ({ ok: true, item: 'coal', target: 25, reserve: 0, carried: 500, left: 400, machines: [], unreachable: [{ name: 'burner-mining-drill', x: 10, y: 10, reason: 'walk: no path' }], seconds: 1, routine: 'refuel_round', version: 2 });
  const r = rig({ carried: 500, round: lostRound });
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), 1000);
  await r.up.step(); r.st.tick += QUICK_GAP_TICKS; await r.up.step(); // marked
  r.st.tick += GAP_TICKS;
  assert.equal(await r.up.step(), undefined);
  see(r.memory, hover({ fuel: undefined, status: 'no_fuel' }), r.st.tick - 10); // someone looked at it since
  assert.ok((await r.up.step())?.ran);
});


test('the line says what the round saw of each fuelled machine after the fuel went in, and nothing for one it did not fuel', async () => {
  const r = rig({ round: () => ({ ok: true, item: 'coal', target: 25, reserve: 0, carried: 40, left: 10, machines: [
    { name: 'burner-mining-drill', x: 10, y: 10, had: 1, added: 19, now: 20, status: 'working' }, { name: 'stone-furnace', x: 30, y: 0, had: 12, added: 0, now: 12, status: 'working' }], unreachable: [], seconds: 3, routine: 'refuel_round', version: 1 }) });
  see(r.memory, hover({ fuel: [{ name: 'coal', count: 1 }] }), 1000);
  see(r.memory, hover({ name: 'stone-furnace', type: 'furnace', position: { x: 30, y: 0 }, fuel: [{ name: 'coal', count: 12 }] }), 1000);
  const rep = (await r.up.step())!;
  assert.match(rep.line, /after fuelling: burner-mining-drill at 10, 10 holds 20 fuel, working;/);
  assert.ok(!/stone-furnace at 30, 0 holds/.test(rep.line));
});

test('many hand-fed machines: a fuel round says a coal belt ends the walking, not again within 10 minutes', async () => {
  const run = async (n: number) => {
    const r = rig({ carried: 400 });
    for (let i = 0; i < n; i++) see(r.memory, hover({ position: { x: 10 + 3 * i, y: 10 }, fuel: undefined, status: 'no_fuel' }), r.st.tick);
    const first = (await r.up.step())!.line;
    r.st.tick += GAP_TICKS;
    return [first, (await r.up.step())?.line ?? ''];
  };
  const [a, b] = await run(8);
  assert.match(a, /8 furnaces and burner drills live on coal that is carried .*one coal belt/);
  assert.doesNotMatch(b, /live on coal that is carried/);
  assert.doesNotMatch((await run(7))[0], /live on coal that is carried/);
});
