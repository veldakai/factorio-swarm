// The order of the coded duties (duties.ts): a simulated hour of the real duties under an order, whose turn it is, the two minutes in ten, looks
// that rest, the word on where the body stands, errors and the telemetry line, and the wiring in run.ts. A model of the game, not the game.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Cancelled, inputStop } from '../../../rig/src/cancel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { burnOf, type RefuelResult } from '../../../rig/src/routines/refuel.ts';
import type { ArmHands } from '../../../rig/src/routines/arm.ts';
import type { AmmoHands } from '../../../rig/src/routines/turret-ammo.ts';
import type { RepairHands } from '../../../rig/src/routines/repair-area.ts';
import type { End } from '../../../rig/src/belt-junk.ts';
import { gearBody } from '../../../rig/test/unit/gear-body.ts';
import { armourDuty } from '../../src/armour.ts';
import { beltDuty } from '../../src/belt-duty.ts';
import { Board } from '../../src/board.ts';
import { DutyBook, dutyChain, ERROR_MS, KEEP_MS, LEAST_MS, LOOK_MS, MOVED_TILES, ORDER_MS, PASS_MS, tellMove, WINDOW_MS, type ChainOptions, type Duty } from '../../src/duties.ts';
import { REST_MS } from '../../src/look-rest.ts';
import { gearDuty } from '../../src/gear.ts';
import type { Outcome } from '../../src/loop.ts';
import { calls, say, ScriptedModel } from '../../src/model.ts';
import { repairDuty } from '../../src/repair.ts';
import { executeRun } from '../../src/run.ts';
import { armer, Stocks } from '../../src/stocks.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { Turns } from '../../src/turn.ts';
import { PIERCING, turretAmmoDuty } from '../../src/turret-ammo.ts';
import { boardBoilerTeam, makeUpkeep, type Upkeep, type UpkeepHands, type UpkeepReport } from '../../src/upkeep.ts';
import { Waiter } from '../../src/wait.ts';
import { fakeHands } from './helpers.ts';

type Pos = { x: number; y: number };
const PLAIN = 'firearm-magazine', MIN = 60_000, PACE = 9;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const NAMES = ['power', 'armour', 'fuel', 'arms', 'gear', 'repair', 'belts', 'turret ammunition'];

/** The chain as it was until December 24, 2026: each duty behind the one before it, at the first step of a task only. */
const nested = (o: ChainOptions): Upkeep => ({ ...o.fuel, step: async (s) => {
  const boundary = s?.boundary !== false, first = boundary ? await o.first!.run(s?.signal) : undefined;
  let r = await o.fuel.step(s);
  for (const d of [o.arms!, ...o.turns]) {
    if (!boundary || (r && (d.name === 'arms' || d.name === 'gear' || !('reminder' in r)))) continue;
    r = await d.run(s?.signal) ?? r;
  }
  return r ?? first;
} });

/** An hour of one agent with an order open: tasks of 8 minutes, a model step every 15 s, one boiler at 100 kW. The duties are the real ones, the body is a model. */
async function hour(chain: (o: ChainOptions) => Upkeep) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duty-hour-'));
  try {
    const start = Date.now(), pass = (ms: number) => mock.timers.tick(Math.round(ms)), tick = async () => 1_000_000 + Math.round((Date.now() - start) * 0.06);
    const board = new Board(dir), memory = new Memory(), spans: SpanRecord[] = [], tracer = createTracer({ sink: (s) => spans.push(s) });
    await board.addPlan('human:pat', 'NOW a1: build the wall');
    const asked: Record<string, number> = Object.fromEntries(NAMES.map((n) => [n, 0])), first: Record<string, number> = {}, spent: { from: number; ms: number; name: string }[] = [];
    const counted = (d: Duty): Duty => ({ name: d.name, run: async (signal) => { asked[d.name]!++; const from = Date.now(); first[d.name] ??= Math.round((from - start) / MIN); try { return await d.run(signal); } finally { if (Date.now() > from) spent.push({ name: d.name, from, ms: Date.now() - from }); } } });
    const me = { pos: { x: 0, y: 0 } as Pos }, chest = { x: 30.5, y: 20.5 }, held: Record<string, number> = { [PLAIN]: 500, [PIERCING]: 1000 };
    const magazines = () => body.inv.reduce((n, s) => n + (/-magazine$/.test(s.name) ? s.count : 0), 0);
    /** As the real Player: a stopped call sends no input. */
    const act = (ms: number) => { const stopped = inputStop(); if (stopped) throw stopped; pass(ms); };
    const go = async (p: Pos, reach: number) => {
      for (let d = dist(p, me.pos); d > reach; d = dist(p, me.pos)) { const g = Math.min(1, d - reach) / d; act(1000 / PACE); me.pos = { x: me.pos.x + (p.x - me.pos.x) * g, y: me.pos.y + (p.y - me.pos.y) * g }; if (d - reach <= 1) break; }
      return { ok: true };
    };
    const body = gearBody([{ name: 'submachine-gun', count: 1 }, { name: 'repair-pack', count: 10 }], { guns: ['pistol', null, null], armor: 'heavy-armor' });
    const add = (item: string, n: number) => { const s = body.inv.find((x) => x.name === item); if (s) s.count += n; else body.inv.push({ name: item, count: n }); };
    const self = async () => ({ ...await body.h.self(), position: me.pos, reach: { reach: 10 }, inventory: body.inv.filter((s) => s.count > 0).map((s) => ({ ...s })) });
    const combat = async () => ({ tick: await tick(), health: 250, maxHealth: 250, position: me.pos, gun: 'submachine-gun', loadedSlot: 1, magazines: 10, spare: magazines(), enemies: [], turrets: [], alerts: [] }) as never;

    // fuel: two hand-fed drills, first without coal in the bag (the notice), from the fifth minute with
    const DRILLS = [{ x: 8, y: 8 }, { x: 12, y: 8 }];
    const drill = async (p: Pos, coal: number) => memory.remember('at', `burner-mining-drill@${p.x},${p.y}`, { name: 'burner-mining-drill', type: 'mining-drill', position: p, status: 'working', fuel: [{ name: 'coal', count: coal }], mining_target: { name: 'iron-ore', position: p } }, { tick: await tick(), wall: 0 });
    for (const p of DRILLS) await drill(p, 2);
    let rounds = 0, lastTurret = start, longest = 0;
    // one hand-fed boiler that burns 1.5 coal a minute (at 100 kW, which is also what the agent reckons), and a pole beside the place of work: a click on it takes 2 s
    const BOILER = { x: -8.5, y: 20 }, tank = { coal: 20, at: start, dry: 0 };
    const seeBoiler = async () => memory.remember('at', 'boiler', { name: 'boiler', type: 'boiler', position: BOILER, status: tank.coal ? 'working' : 'no_fuel', fuel: tank.coal ? [{ name: 'coal', count: Math.floor(tank.coal) }] : [] }, { tick: await tick(), wall: 0 });
    const burnt = () => { const s = (Date.now() - tank.at) / 1000, rate = 100 / 4000, last = tank.coal / rate; tank.dry += Math.max(0, s - last); tank.coal = Math.max(0, tank.coal - s * rate); tank.at = Date.now(); };
    await seeBoiler();
    const fuel = makeUpkeep({ memory, tick, burn: burnOf(loadGameData()), boilerTeam: boardBoilerTeam(board, 'a1', tick), hands: {
      calm: async () => true, pole: async () => (dist(me.pos, { x: 0, y: 0 }) < 12 ? { name: 'small-electric-pole', position: { x: 2, y: 2 }, network: 1 } : undefined), powerLook: async () => { act(2000); burnt(); return tank.coal ? { satisfaction: 1, output: 1e6, max: 2e6, demand: 1e6 } : { satisfaction: 0, output: 0, max: 0, demand: 1e6 }; },
      guiOpen: async () => false, cursor: async () => null, position: async () => me.pos, carried: async () => (Date.now() - start < 5 * MIN ? 0 : 200), walkTo: go, takeFrom: async () => ({ ok: false, reason: 'none' }), changed: () => {},
      round: async (r) => { if (r.machines[0]!.name === 'boiler') { await go(BOILER, 6); act(2000); burnt(); const had = Math.floor(tank.coal); if (!r.lookOnly) tank.coal = r.target; await seeBoiler(); return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 200, left: 150, machines: [{ name: 'boiler', ...BOILER, had, added: r.lookOnly ? 0 : r.target - had, now: Math.floor(tank.coal), status: 'working' }], unreachable: [], seconds: 6, routine: 'refuel_round', version: 1 } as unknown as RefuelResult; }
        rounds++; for (const m of r.machines) { await go(m.position, 6); act(2000); await drill(m.position, r.target); }
        return { ok: true, item: 'coal', target: r.target, reserve: 0, carried: 200, left: 150, machines: r.machines.map((m) => ({ name: m.name, x: m.position.x, y: m.position.y, had: 2, added: 23, now: r.target })), unreachable: [], seconds: 6, routine: 'refuel_round', version: 1 } as unknown as RefuelResult; },
    } as UpkeepHands });

    memory.remember('at', 'chest', { name: 'iron-chest', type: 'container', position: chest, contents: Object.entries(held).map(([name, count]) => ({ name, count })) }, { tick: await tick() - 100, wall: 0 });
    const stocks = new Stocks({ agent: 'a1', memory, tick, board });
    const arms = armer({ stocks, combat, tick, agent: 'a1', memory, board, look: async () => {}, hands: {
      self, walkTo: go, opened: async () => null, clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), space: async () => 1000,
      openEntity: async () => ({ ok: true, opened: { inventories: { contents: { size: 32, items: Object.entries(held).map(([name, count], i) => ({ slot: i + 1, name, count })) } } } }),
      pickFromSlot: async (_e: unknown, _r: string, slot: number, n: number) => { const item = Object.keys(held)[slot - 1]!; act(1000); held[item]! -= n; add(item, n); return { ok: true, item, count: n }; },
    } as unknown as ArmHands });

    const broken = [5, 9].map((x) => ({ name: 'gun-turret', type: 'ammo-turret', position: { x, y: 0 }, health: 100, max: 400 }));
    let aimed: { position: Pos } | undefined, down = false;
    /** For the duties that wait on timers: time passes while they run. */
    const timed = (run: Duty['run']): Duty['run'] => async (signal) => {
      let on = true;
      void (async () => { while (on) { await new Promise((r) => setImmediate(r)); if (on) pass(50); } })();
      try { return await run(signal); } finally { on = false; }
    };
    const repair = repairDuty({ tick, trouble: () => false, claim: async () => true, hands: {
      self, craft: async () => ({ ok: false, reason: 'none' }), pickItem: body.h.pickItem, clearCursor: body.h.clearCursor, closeGui: async () => ({ ok: true }), walkTo: go, room: async () => true, standForClick: async (p: Pos) => go(p, 8),
      select: async (e: { position: Pos }) => { aimed = e; return { ok: true, screen: { x: 0, y: 0 }, at: e.position }; }, aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }), moveMouse: async () => {}, stands: async () => true, combat,
      button: async (d: boolean) => { down = d; },
      damaged: async () => { const w = down && broken.find((b) => b.position.x === aimed?.position.x); if (w) w.health = Math.min(400, w.health + 20); return broken.filter((b) => b.health < b.max).map((b) => ({ ...b })); },
    } as unknown as RepairHands });

    const jam: End = { tail: [{ x: 0.5, y: -58, items: ['iron-ore'], lanes: [['iron-ore'], []] }, { x: 1.5, y: -58, items: ['coal'], lanes: [['coal'], []] }], takers: [{ name: 'boiler', x: 0, y: -56, takes: ['coal'], waiting: true }], sources: [] };
    const belts = beltDuty({ agent: 'a1', board, tick, trouble: () => false, hands: { ends: async () => [jam], self: async () => ({ position: me.pos, opened: 'none', cursor: null }), combat, walkTo: go, clear: async () => ({ ok: true }) } as never });

    const turrets = Array.from({ length: 30 }, (_, i) => ({ x: 20 + (i % 6) * 4, y: -20 + Math.floor(i / 6) * 4, kind: PLAIN }));
    await board.turretLooks('a1', turrets.map((t) => ({ x: t.x, y: t.y, ammo: 10, kind: PLAIN, tick: 900_000 })));
    const ammo = turretAmmoDuty({ agent: 'a1', memory, tick, stocks, board, fetch: arms.fetch, medium: () => true, nests: () => [], ingredients: () => [], trouble: () => false, hands: {
      self, walkTo: go, combat, enemyAt: async () => false, crowd: async () => ({ count: 0 }), turrets: async () => [],
      load: async (p: Pos, item: string, n: number) => { act(2500); turrets.find((t) => dist(t, p) < 0.5)!.kind = item; add(item, -n); add(PLAIN, 10); lastTurret = Date.now(); return { ok: true, moved: n, turrets: [{ x: p.x, y: p.y, moved: n, holds: n }] }; },
    } as unknown as AmmoHands });

    const book = new DutyBook({ agent: 'a1', tracer });
    const armour = armourDuty({ hands: body.h, take: {} as ArmHands, tick, chests: async () => [] });
    const fuelAt: number[] = [];
    let says: Parameters<Upkeep['step']>[0];
    const f = counted({ name: 'fuel', run: () => { fuelAt.push(Date.now()); return fuel.step(says); } }), power = counted({ name: 'power', run: () => fuel.vital!(says) });
    const chained = chain({ book, first: counted({ name: 'armour', run: (s) => armour.step(s) }), arms: counted({ name: 'arms', run: (s) => arms.duty(s) }), ordered: async () => (await board.orders('a1')).length > 0,
      fuel: { ...fuel, step: (s) => { says = s; return f.run(); }, ...(fuel.vital ? { vital: (s) => { says = s; return power.run(); } } : {}) },
      turns: [{ name: 'gear', run: timed(gearDuty({ hands: body.h, tick })) }, { name: 'repair', run: timed(repair) }, { name: 'belts', run: belts }, { name: 'turret ammunition', run: ammo }].map(counted) });
    const parent = tracer.startSpan('charter'), killed = () => false;
    const turns = new Turns({ agent: 'a1', tracer, parent, stay: true, killed, say: async () => {}, upkeep: chained, waiter: new Waiter({ tracer, parent, killed, upkeep: async () => {} }),
      runOne: async (_g, _t, hooks) => {
        for (let i = 0; i < 32 && Date.now() - start < 60 * MIN; i++) { const from = Date.now(); await hooks.beforeStep!(); longest = Math.max(longest, Date.now() - from); me.pos = { x: 0, y: 0 }; pass(15_000); }
        return { kind: 'done', text: 'ok', problem: false, steps: 32, costUsd: 0, messages: [] } as Outcome;
      } });
    while (Date.now() - start < 60 * MIN) await turns.modelTurn('work', 'go');
    burnt();
    const asks = [...fuelAt, Date.now()].map((t, i, l) => t - (l[i - 1] ?? start));
    // the most time the duties took in any ten minutes: all of them, and those the minute is for
    const most = (list: typeof spent) => Math.max(...list.map((a) => list.reduce((n, b) => n + Math.max(0, Math.min(a.from + WINDOW_MS, b.from + b.ms) - Math.max(a.from, b.from)), 0)));
    return { asked, first_turn_min: first, turrets_done_min: Math.round((lastTurret - start) / MIN), fuel_rounds: rounds, magazines: magazines(), gun: body.g.guns[0], mended: broken.filter((b) => b.health === 400).length, outages_told: board.events('message').filter((m) => String(m.text).startsWith('power is short')).length, jam_told: board.events('message').some((m) => String(m.text).startsWith('Belt blocked at')), changed: turrets.filter((t) => t.kind === PIERCING).length,
      most_s_in_ten_min: Math.round(most(spent) / 1000), without_power_s: Math.round(most(spent.filter((x) => x.name !== 'power')) / 1000), longest_wait_s: Math.round(longest / 1000), longest_without_fuel_look_s: Math.round(Math.max(...asks) / 1000), boiler_dry_s: Math.round(tank.dry), lines: spans.filter((s) => s.name === 'duty_turns').map((s) => String(s.attributes['swarm.duty_line'])), errors: spans.filter((s) => s.name === 'duty_error').map((s) => String(s.attributes['swarm.duty_error'])) };
  } finally { mock.timers.reset(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('an hour with an order open, small fuel needs, two broken turrets, a belt jam, 30 plain turrets and a boiler to feed: every duty has its turn, and the boiler never runs dry', async (t) => {
  const was = await hour(nested), now = await hour(dutyChain);
  t.diagnostic(`before ${JSON.stringify(was)}`);
  t.diagnostic(`after ${JSON.stringify(now)}`);
  for (const n of NAMES) assert.ok(now.asked[n]! >= 18, `${n} ${now.asked[n]}`);
  assert.deepEqual([now.gun, now.mended, now.jam_told, now.changed, now.errors], ['submachine-gun', 2, true, 30, []]);
  assert.ok(now.magazines >= 60 && now.fuel_rounds >= 3, JSON.stringify(now));
  assert.ok(now.without_power_s <= ORDER_MS / 1000 && now.most_s_in_ten_min <= ORDER_MS / 1000 + 40, `${now.without_power_s}, ${now.most_s_in_ten_min} s in ten minutes`);
  assert.equal(now.boiler_dry_s, 0);
  assert.ok(now.lines.length >= 5 && now.lines.every((l) => l.endsWith('no turn: none')), now.lines.join('\n'));
  assert.ok(now.first_turn_min['turret ammunition']! <= 5 && now.turrets_done_min < was.turrets_done_min, JSON.stringify(now));
  assert.ok(was.asked['turret ammunition']! < 8 && was.first_turn_min['turret ammunition']! > 20, 'the order before: a few turns, the first after three tasks');
});

/** A chain of named duties on a clock of its own. */
function rig(o: Partial<ChainOptions> & { vitalSays?: () => UpkeepReport | undefined; fuelSays?: () => UpkeepReport | undefined; takes?: Record<string, number>; ran?: string[]; throws?: Record<string, unknown> } = {}) {
  const st = { ms: 10_000_000, ordered: false, log: [] as string[] }, spans: SpanRecord[] = [];
  const book = new DutyBook({ agent: 'a1', tracer: createTracer({ sink: (s) => spans.push(s) }), now: () => st.ms });
  const duty = (name: string): Duty => ({ name, run: async () => { st.log.push(name); st.ms += o.takes?.[name] ?? 0; if (o.throws?.[name]) throw o.throws[name]; return o.ran?.includes(name) ? { line: `${name}.`, ran: true, ok: true, reminder: true } as UpkeepReport : undefined; } });
  const chain = dutyChain({ book, fuel: { step: async () => { await duty('fuel').run(); return o.fuelSays?.(); }, ...(o.vitalSays ? { vital: async () => { await duty('power').run(); return o.vitalSays!(); } } : {}) } as unknown as Upkeep, arms: duty('arms'), turns: ['x', 'y', 'z'].map(duty), ordered: async () => st.ordered, ...o });
  const step = async (s: Parameters<Upkeep['step']>[0] = { boundary: true }) => { st.log = []; const r = await chain.step(s); return { r, log: st.log.join(' ') }; };
  return { st, spans, book, step };
}

test('a notice about fuel holds nobody back and is kept; a fuel round takes the step', async () => {
  let says: UpkeepReport = { line: 'No coal.', ran: false, ok: false };
  const w = rig({ fuelSays: () => says, ran: ['x'] });
  const a = await w.step();
  assert.deepEqual([a.log, a.r], ['fuel arms x', { line: 'No coal. x.', ran: true, ok: false }]);
  says = { ...says, quiet: true };
  assert.equal((await w.step()).r!.quiet, undefined, 'a quiet notice does not silence the others');
  says = { line: 'fuelled.', ran: true, ok: true };
  assert.equal((await w.step()).log, 'fuel');
});

test('one duty that has work per step, and the one that waited longest goes first; fuel and arms come before all of them', async () => {
  const w = rig({ ran: ['x', 'y', 'z'] }), seen: string[] = [];
  for (let i = 0; i < 5; i++) { seen.push((await w.step()).log); w.st.ms += 1000; }
  assert.deepEqual(seen, ['fuel arms x', 'fuel arms y', 'fuel arms z', 'fuel arms x', 'fuel arms y']);
  const slow = rig({ takes: { x: 5000 } });
  assert.equal((await slow.step()).log, 'fuel arms x', 'five seconds without a word are work too');
  assert.equal((await rig({ takes: { x: 4999 } }).step()).log, 'fuel arms x y z');
});

test('inside a task they have a turn once a minute; in a vehicle only power and boilers go on, wherever the step is', async () => {
  let seated = false;
  const w = rig({ seated: async () => seated, vitalSays: () => undefined }), inside = async () => (await w.step({ boundary: false })).log;
  assert.equal((await w.step()).log, 'power fuel arms x y z');
  w.st.ms += PASS_MS - 1;
  assert.equal(await inside(), 'power fuel');
  w.st.ms += 1;
  seated = true;
  assert.deepEqual([await inside(), (await w.step()).log], ['power', 'power'], 'at the first step of a task and in a wait too');
  seated = false;
  assert.equal(await inside(), 'power fuel arms x y z');
  assert.equal(await inside(), 'power fuel');
});

test('under an order all duties together have two minutes in ten, of which those that take turns leave a part to fuel and arms; without one they have their time', async () => {
  assert.equal(ORDER_MS, 120_000);
  const free = ORDER_MS - 6000 - KEEP_MS - LEAST_MS - 20_000; // 6 s are kept for the end of a stopped duty
  const v = rig({ takes: { x: 20_000, y: free }, ran: ['x', 'y'] });
  v.st.ordered = true;
  assert.deepEqual([(await v.step()).log, (await v.step()).log, (await v.step()).log], ['fuel arms x', 'fuel arms y', 'fuel arms z x'], 'five seconds are left: z is begun');
  const takes: Record<string, number> = { x: 20_000, y: free + 1 }, ran = ['x', 'y'], w = rig({ takes, ran, fuelSays: () => (takes.fuel ? { line: 'fuelled.', ran: true, ok: true } : undefined) }), logs: string[] = [];
  w.st.ordered = true;
  for (let i = 0; i < 3; i++) logs.push((await w.step()).log);
  takes.fuel = 20_000;
  for (let i = 0; i < 2; i++) logs.push((await w.step()).log);
  assert.deepEqual(logs, ['fuel arms x', 'fuel arms y', 'fuel arms', 'fuel', '']);
  w.st.ordered = false;
  assert.equal((await w.step()).log, 'fuel');
  w.st.ordered = true;
  assert.equal((await w.step()).log, '');
  w.st.ms += WINDOW_MS;
  assert.equal((await w.step()).log, 'fuel', 'ten minutes on it is given back');
});

test('power and boilers come before everything, do not count and go on when the two minutes are spent; what they did takes the step, what they say does not', async () => {
  let says: UpkeepReport | undefined;
  const takes: Record<string, number> = { power: 40_000, x: ORDER_MS - 16_000 }, w = rig({ vitalSays: () => says, takes, ran: ['x'] });
  w.st.ordered = true;
  assert.equal((await w.step()).log, 'power', 'five seconds are work');
  takes.power = 0;
  assert.equal((await w.step()).log, 'power fuel arms x', 'the 40 s of before are not off the two minutes');
  takes.fuel = 10_000;
  assert.equal((await w.step()).log, 'power fuel');
  assert.equal((await w.step()).log, 'power fuel', 'a look at the fuel that found nothing is not off the two minutes');
  w.book.count('y', w.book.now() - 10_000, true, true);
  assert.equal((await w.step()).log, 'power', 'the two minutes are spent');
  says = { line: 'the boiler was dry: filled.', ran: true, ok: true };
  assert.deepEqual(await w.step(), { log: 'power', r: says });
  w.st.ordered = false; takes.fuel = 0;
  says = { line: 'the boiler has no water', ran: false, ok: true };
  assert.equal((await w.step()).log, 'power fuel arms z x');
});

test('a look that found nothing is not off the two minutes and rests: two minutes, from the third on four, then eight; work ends the rest, a quick look needs none', async () => {
  const takes: Record<string, number> = { x: LOOK_MS }, ran: string[] = [], w = rig({ takes, ran }), at: number[] = [];
  w.st.ordered = true;
  const left = w.book.left(), start = w.book.now(), quick: string[] = [];
  for (let s = 0; s < 40 * 60; s += 10) { const { log } = await w.step(); if (log.includes('x')) at.push(Math.round((w.book.now() - start - LOOK_MS) / 10_000) * 10); quick.push(log); w.st.ms = start + (s + 10) * 1000; }
  assert.deepEqual(at.map((t, i) => t - (at[i - 1] ?? t)).slice(0, 6).map((d) => Math.floor(d / 60)), [0, 2, 2, 4, 8, 8]);
  assert.ok(quick.every((l) => l.includes('y') && l.includes('z')));
  assert.equal(w.book.left(), left);
  w.st.ms += 4 * REST_MS;
  ran.push('x');
  assert.match((await w.step()).log, /x/);
  assert.match((await w.step()).log, /x/);
  const short = rig({ takes: { x: LOOK_MS - 1 } });
  assert.deepEqual([(await short.step()).log, (await short.step()).log], ['fuel arms x y z', 'fuel arms x y z']);
});

test('a failed read of the orders counts as an order: the two minutes hold', async () => {
  const w = rig({ takes: { x: ORDER_MS - 16_000 }, ran: ['x'], ordered: async () => { throw new Error('the board is locked'); } });
  assert.deepEqual([(await w.step()).log, (await w.step()).log, (await w.step()).log], ['fuel arms x', 'fuel arms', 'fuel arms']);
});

test('the time limit stands still while something holds it, and counts on afterwards', () => {
  const w = rig(), at = () => w.book.limit.now() - 10_000_000;
  w.st.ms += 1000;
  const a = w.book.hold(), b = w.book.hold();
  w.st.ms += 5000; a(); a(); w.st.ms += 5000;
  assert.deepEqual([at(), w.book.held()], [1000, true]);
  b(); w.st.ms += 1000;
  assert.deepEqual([at(), w.book.held()], [2000, false]);
});

test('coded work that moved the body more than 5 tiles: the model reads where it stands and what changed in the bag, also after a quiet, silent, stopped or failed walk', async () => {
  const run = async (tiles: number, out: UpkeepReport | undefined | Error, bag: Record<string, number> = { coal: 5, 'iron-plate': 7 }) => {
    let moved = false;
    return tellMove(async () => { moved = true; if (out instanceof Error) throw out; return out; }, async () => ({ position: { x: moved ? 10 + tiles : 10, y: 0 }, inventory: Object.entries(moved ? bag : { coal: 20, 'iron-plate': 7 }).map(([name, count]) => ({ name, count })) }));
  };
  const said: UpkeepReport = { line: 'Fuel upkeep: done.', ran: true, ok: true };
  assert.equal(await run(MOVED_TILES, said), said);
  assert.equal(await run(MOVED_TILES, undefined), undefined);
  assert.equal((await run(MOVED_TILES + 1, said, { coal: 5, 'iron-plate': 7, wood: 2 }))!.line, 'Fuel upkeep: done. You stand at 16, 0 now, 6 tiles from where you were; in your bag: -15 coal, +2 wood.');
  assert.deepEqual(await run(40, undefined, { coal: 20, 'iron-plate': 7 }), { ran: true, ok: true, quiet: false, reminder: true, line: 'Coded work moved you. You stand at 50, 0 now, 40 tiles from where you were; in your bag: nothing changed.' });
  const quiet = (await run(40, { ...said, quiet: true, line: 'looked at the boilers' }))!;
  assert.deepEqual([quiet.quiet, quiet.line], [false, 'looked at the boilers. You stand at 50, 0 now, 40 tiles from where you were; in your bag: -15 coal.']);
  assert.match((await run(40, new Cancelled('chat')))!.line, /^Fuel upkeep failed: stopped: .* You stand at 50, 0 now/);
  await assert.rejects(run(1, new Error('no bag')), /no bag/);
  let n = 0;
  assert.equal((await tellMove(async () => said, async () => { if (n++) throw new Error('no character'); return { position: { x: 0, y: 0 }, inventory: [] }; }))!.line, 'Fuel upkeep: done. Where you stand now could not be read.');
});

test('under an order a duty that would take longer is stopped within the two minutes, and the keys are let go', async () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  try {
    let released = 0, why: unknown;
    const book = new DutyBook({ agent: 'a1', tracer: createTracer({ sink: () => {} }) }), from = Date.now();
    const long: Duty = { name: 'long', run: (signal) => new Promise((done) => signal!.addEventListener('abort', () => { why = signal!.reason; done(undefined); }, { once: true })) };
    const chain = dutyChain({ book, fuel: { step: async () => undefined } as unknown as Upkeep, turns: [long], ordered: async () => true, stop: { releaseAll: async () => { released++; } } });
    let over = false;
    const run = chain.step({ boundary: true }).then(() => { over = true; });
    while (!over) { await new Promise((r) => setImmediate(r)); if (!why) mock.timers.tick(500); }
    await run;
    assert.ok(why instanceof Cancelled && why.why === 'timeout');
    assert.ok(Date.now() - from >= 30_000 && Date.now() - from <= ORDER_MS - KEEP_MS, `${Date.now() - from} ms`);
    assert.equal(released, 1);
  } finally { mock.timers.reset(); }
});

test('an order or an attack that comes during a duty cuts it at once, and no other begins', async () => {
  for (const ordered of [false, true]) {
    const ctl = new AbortController(), seen: string[] = [];
    const cut: Duty = { name: 'cut', run: async (signal) => { seen.push('cut'); ctl.abort(new Cancelled('takeover')); assert.ok(signal!.aborted); return undefined; } };
    const book = new DutyBook({ agent: 'a1', tracer: createTracer({ sink: () => {} }) });
    await dutyChain({ book, fuel: { step: async () => undefined } as unknown as Upkeep, turns: [cut, { name: 'next', run: async () => { seen.push('next'); return undefined; } }], ordered: async () => ordered }).step({ boundary: true, signal: ctl.signal });
    assert.deepEqual(seen, ['cut']);
  }
});

test('an error of a duty leaves a span with its text, once per kind and ten minutes; a stop is none; the others go on', async () => {
  const throws: Record<string, unknown> = { x: new Error('no turret at 12.5, -3'), y: new Cancelled('alarm') }, w = rig({ throws });
  const errors = () => w.spans.filter((s) => s.name === 'duty_error').map((s) => [s.attributes['swarm.duty'], s.attributes['swarm.duty_error']]);
  assert.equal((await w.step()).log, 'fuel arms x y z');
  throws.x = new Error('no turret at 99, 4');
  await w.step();
  assert.deepEqual(errors(), [['x', 'no turret at 12.5, -3']]);
  w.st.ms += ERROR_MS - 1;
  await w.step();
  assert.equal(errors().length, 1);
  w.st.ms += 1;
  await w.step();
  assert.deepEqual(errors()[1], ['x', 'no turret at 99, 4']);
  const fuel = rig({ throws: { fuel: new Error('the bag cannot be read') } });
  await assert.rejects(fuel.step(), /the bag cannot be read/); // turn.ts tells the model
  assert.equal(fuel.spans.filter((s) => s.name === 'duty_error').length, 1);
});

test('what the real duties catch is told: no character, for each of them', async () => {
  const dead = async (): Promise<never> => { throw new Error('there is no character'); }, seen: string[] = [], failed = (n: string) => (e: unknown) => { seen.push(`${n}: ${(e as Error).message}`); };
  const hands = { gear: dead, self: dead, damaged: dead, combat: dead, ends: dead } as never, tick = async () => 1_000_000, memory = new Memory(), stocks = new Stocks({ agent: 'a1', memory, tick });
  await gearDuty({ hands, tick, failed: failed('gear') })();
  await repairDuty({ hands, tick, trouble: () => false, failed: failed('repair') })();
  await armourDuty({ hands, take: hands, tick, chests: async () => [], failed: failed('armour') }).step();
  await beltDuty({ agent: 'a1', hands, tick, trouble: () => false, failed: failed('belts') })();
  await armer({ stocks, hands, combat: dead, tick, agent: 'a1', memory, look: dead, failed: failed('arms') }).duty();
  await turretAmmoDuty({ agent: 'a1', hands, memory, tick, stocks, fetch: async () => undefined, board: {} as never, medium: () => true, nests: () => [], ingredients: () => [], trouble: () => false, failed: failed('ammunition') })();
  assert.deepEqual(seen, ['gear', 'repair', 'armour', 'belts', 'arms', 'ammunition'].map((n) => `${n}: there is no character`));
});

test('every ten minutes one line: which duty ran how often and how long, and which had no turn', async () => {
  let says: UpkeepReport | undefined = { line: 'fuelled.', ran: true, ok: true };
  const w = rig({ fuelSays: () => says, takes: { fuel: 3000 } }), lines = () => w.spans.filter((s) => s.name === 'duty_turns');
  await w.step();
  w.st.ms += WINDOW_MS - 3001;
  await w.book.tell([]);
  assert.equal(lines().length, 0);
  await w.step();
  assert.deepEqual([lines()[0]!.attributes['swarm.duty_line'], lines()[0]!.attributes['swarm.duty_missed']], ['fuel 2 of 2, 6 s; no turn: arms, x, y, z', 'arms, x, y, z']);
  says = undefined;
  await w.step();
  w.st.ms += WINDOW_MS;
  await w.step();
  assert.match(String(lines()[1]!.attributes['swarm.duty_line']), /^fuel 0 of 2, 6 s; arms 0 of 2, 0 s; .*no turn: none$/);
});

/**
 * The timers of one run under the mocked clock: only they are cleared. A stopped run leaves its task behind (driver.ts, a kill), which may clear its
 * timers when the next run has begun, and the mock of Node would then take away whichever timer of that run has the same place in the queue.
 */
function ownTimers(): void {
  const made = new WeakSet<object>(), g = globalThis as unknown as Record<string, (...a: unknown[]) => object>;
  for (const [set, clear] of [['setTimeout', 'clearTimeout'], ['setInterval', 'clearInterval']] as const) {
    const start = g[set]!, end = g[clear]!;
    g[set] = (...a) => { const t = start(...a); made.add(t); return t; };
    g[clear] = (t) => (t && made.has(t as object) ? end(t) : {});
  }
}

/** A run of one agent in a team under an order, one task of up to `steps` model steps 31 s apart; what it traced and what the model read. */
async function teamRun(o: { steps: number; hands?: object; conn?: object; pump?: boolean; board?: (b: Board) => unknown }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duty-run-'));
  mock.timers.enable({ apis: o.pump ? ['Date', 'setTimeout', 'setInterval'] : ['Date'], now: 1_800_000_000_000 });
  let on = !!o.pump;
  if (on) ownTimers();
  if (on) void (async () => { while (on) { await new Promise((r) => setImmediate(r)); if (on) mock.timers.tick(50); } })();
  try {
    const board = new Board(path.join(dir, 'board'));
    await board.addPlan('human:pat', 'NOW a1: build the wall');
    await o.board?.(board);
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 200 } }] }));
    const ctl = new AbortController(), scripted = new ScriptedModel([...Array.from({ length: o.steps }, () => calls([['glance', {}]])), say('ok')]);
    let n = 0, read = '';
    const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { read = JSON.stringify(a[0]); mock.timers.tick(31_000); if (++n === o.steps) ctl.abort(); return scripted.call(...a); } } as never;
    const combat = async () => ({ tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', ammo: PLAIN, magazines: 80, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts: [] }) as never;
    let tick = 100;
    await executeRun({ agent: 'a1', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 100, maxSteps: 40 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board,
      agentNames: ['a1', 'a2'], connect: async () => ({ hands: Object.assign(fakeHands().hands, o.hands), close: () => {}, memory: new Memory(), tick: async () => (tick += 1000), combat, ...o.conn }) });
    const spans = fs.readFileSync(path.join(dir, 'traces', 'r1', 'a1.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as SpanRecord);
    return { spans, read, line: String(spans.find((s) => s.name === 'duty_turns')?.attributes['swarm.duty_line']), errors: spans.filter((s) => s.name === 'duty_error').map((s) => `${s.attributes['swarm.duty']}: ${s.attributes['swarm.duty_error']}`) };
  } finally { on = false; mock.timers.reset(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the combat role in a run: its playbook is in the holder\'s prompt only, and with another agent in the game fuel is left to it', async () => {
  const look = { conn: { online: async () => ['a1', 'a2'] } };
  const holder = await teamRun({ steps: 2, ...look, board: async (b) => { await b.heartbeat('a2'); await b.setCombat('a1'); } });
  const other = await teamRun({ steps: 2, ...look, board: async (b) => { await b.heartbeat('a2'); await b.setCombat('a2'); } });
  assert.match(holder.read, /# Playbook: combat/);
  assert.doesNotMatch(other.read, /# Playbook: combat/);
  const power = (r: { errors: string[] }) => r.errors.filter((e) => e.startsWith('power')).length; // the fake hands cannot look at power
  assert.equal(power(holder), 0);
  assert.ok(power(other) > 0);
});

test('a chat line ends a coded walk within a second, a flight only once it is over', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    const st = { fleeing: true, chat: false, cut: 0, secs: 0 }, tracer = createTracer({ sink: () => {} }), parent = tracer.startSpan('charter'), killed = () => false;
    const second = async () => { st.secs++; mock.timers.tick(1000); for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
    const upkeep = { fleeing: () => st.fleeing, step: async (s: { signal: AbortSignal }) => {
      st.chat = true;
      for (let i = 0; i < 5; i++) await second();
      assert.equal(s.signal.aborted, false, 'the flight goes on');
      st.fleeing = false;
      await second();
      if (s.signal.aborted) st.cut = st.secs;
      return undefined;
    } } as unknown as Upkeep;
    const turns = new Turns({ agent: 'a1', tracer, parent, stay: true, killed, say: async () => {}, upkeep, chat: async () => st.chat, waiter: new Waiter({ tracer, parent, killed, upkeep: async () => {} }), runOne: async () => ({}) as Outcome });
    await turns.upkeep({ boundary: true });
    assert.equal(st.cut, 6);
  } finally { mock.timers.reset(); }
});

test('a run in a team under an order: inside one long task each duty is asked, and the errors of the body are told', async () => {
  const { spans, line, errors } = await teamRun({ steps: 24 });
  for (const d of NAMES) assert.ok(Number(new RegExp(`${d} \\d+ of (\\d+)`).exec(line)?.[1]) >= 5, `${d}: ${line}`);
  assert.ok(spans.filter((s) => s.name === 'task').length <= 1);
  for (const d of ['gear', 'repair', 'belts']) assert.equal(errors.filter((l) => l.startsWith(`${d}: `)).length, 2, errors.join('\n')); // twelve minutes: twice, not at each of the turns
});

test('a run: a noted turret that a screen shows loaded counts as seen then', async () => {
  const shown: object[] = [];
  await teamRun({ steps: 3, board: (b) => { const real = b.turretLooks.bind(b); b.turretLooks = (agent, facts) => { shown.push(...facts.filter((f) => f.shown)); return real(agent, facts); }; },
    conn: { combat: async () => ({ tick: 5000, surface: 'nauvis', half: { x: 20, y: 11 }, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', ammo: PLAIN, magazines: 80, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [{ x: 2, y: 0, loaded: true }], alerts: [] }) } });
  assert.deepEqual(shown[0], { x: 2, y: 0, ammo: 0, tick: 5000, shown: true });
});

test('a run away from Nauvis: no belts and no turrets of the base at home among the duties', async () => {
  const { line, errors } = await teamRun({ steps: 24, conn: { place: async () => ({ surface: 'vulcanus' }) } });
  assert.match(line, /gear \d+ of [1-9].*repair \d+ of [1-9]/);
  assert.doesNotMatch([line, ...errors].join('\n'), /belts|turret ammunition/);
});

test('a run in which coded work moves the body: the next step of the model reads where it stands', async () => {
  let x = 0;
  const me = await fakeHands().hands.self();
  const { read } = await teamRun({ steps: 3, hands: { self: async () => ({ ...me, position: { x: (x += 10), y: 0 } }) } });
  assert.match(read, /You stand at \d+, 0 now, \d+ tiles from where you were; in your bag: nothing changed\./);
});

test('a run: an empty boiler beside an attack is walked to at once when no other burns, else after a minute', async () => {
  const walks = async (other: number, steps = 3) => {
    let walked = 0;
    const memory = new Memory(), boiler = (x: number, coal: number) => memory.remember('at', `boiler@${x},0`, { name: 'boiler', type: 'boiler', position: { x, y: 0 }, status: coal ? 'working' : 'no_fuel', fuel: coal ? [{ name: 'coal', count: coal }] : [] }, { tick: 100, wall: 0 });
    boiler(100, 0); boiler(140, other);
    await teamRun({ steps, conn: { memory, combat: async () => ({ tick: 5000, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', ammo: PLAIN, magazines: 80, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts: [{ type: 'turret_fire', name: 'gun-turret', x: 110, y: 0, tick: 4990 }] }) },
      hands: { looks: fakeHands({}, { inventory: async () => ({ ok: true, value: [{ name: 'coal', count: 200 }] }) } as never).hands.looks, walkTo: async (p: Pos) => { if (p.x === 100) walked++; return { ok: false, reason: 'no way' }; } } });
    return walked;
  };
  assert.ok((await walks(0)) >= 1);
  assert.equal(await walks(50, 2), 0);
  assert.ok((await walks(50, 4)) >= 1);
});

test('a run: a walk of a duty leaves its two records, and none goes to an attack', async () => {
  const at = async (alerts: object[]) => {
    let walked = 0;
    const { spans } = await teamRun({ steps: 24, conn: { combat: async () => ({ tick: 5000, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', ammo: PLAIN, magazines: 80, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts }) },
      hands: { walkTo: async (p: Pos) => { if (p.x === 100) walked++; return { ok: true, position: p }; }, view: async function (this: { walkTo(p: Pos): Promise<unknown> }) { await this.walkTo({ x: 100, y: 0 }); throw new Error('no screen'); } } });
    return { walked, of: (name: string) => spans.filter((s) => s.name === name && s.attributes['swarm.trip'] === 'repair').map((s) => `${s.attributes['swarm.trip_target']}: ${s.attributes['swarm.trip_ended'] ?? 'begun'}`) };
  };
  const calm = await at([]);
  assert.ok(calm.walked >= 1);
  assert.equal(calm.of('coded_trip_start')[0], '100, 0: begun');
  assert.match(calm.of('coded_trip')[0]!, /^100, 0: /);
  assert.equal(calm.of('coded_trip').length, calm.walked);
  const hot = await at([{ type: 'turret_fire', name: 'gun-turret', x: 110, y: 0, tick: 4990 }]);
  assert.deepEqual([hot.walked, hot.of('coded_trip_start')], [0, []]);
});

test('a run in which a duty hangs under an order: after its time the keys are let go by the hands of the run', { timeout: 60_000 }, async () => {
  let hung = 0, at = 0, freed = 0;
  const self = fakeHands().hands.self;
  await teamRun({ steps: 4, pump: true, hands: {
    // the repair duty asks for the view first, and nothing comes back
    view: () => { hung++; at ||= Date.now(); return new Promise(() => {}); }, self,
    releaseAll: async () => { if (hung) freed ||= Date.now(); } } });
  assert.ok(hung && freed, `${hung} ${freed}`);
  assert.ok(freed - at >= LEAST_MS && freed - at <= ORDER_MS, `${freed - at} ms`);
});

/**
 * A run whose repair duty holds the book as a flight of the turret round does (duty.hold), for 'flight' seconds, and then waits on: when its work was
 * stopped, in seconds after the landing (below 0: in the flight), and why. at: what happens 5 s into the flight.
 */
async function flown(o: { flight: number; at?: (b: Board) => Promise<void>; combat?: (on: boolean) => object }): Promise<{ after: number; why: unknown }> {
  let book: DutyBook | undefined, board: Board | undefined, on = false, begun = false;
  const out = { after: NaN, why: undefined as unknown }, left = DutyBook.prototype.left, spy = mock.method(DutyBook.prototype, 'left', function (this: DutyBook) { book = this; return left.call(this); });
  const seconds = async (n: number) => { for (let i = 0; i < 4 * n && !inputStop(); i++) await new Promise((r) => setTimeout(r, 250)); };
  try {
    await teamRun({ steps: 2, pump: true, board: (b) => { board = b; }, ...(o.combat ? { conn: { combat: async () => o.combat!(on) } } : {}), hands: { view: async () => {
      if (begun || !book) throw new Error('no screen');
      begun = true;
      const land = book.hold(), landing = Date.now() + o.flight * 1000;
      await seconds(5);
      on = true;
      await o.at?.(board!);
      await seconds(o.flight - 5);
      if (!inputStop()) land();
      await seconds(120);
      out.after = Math.round((Date.now() - landing) / 1000); out.why = (inputStop() as { reason?: unknown } | undefined)?.reason ?? String(inputStop());
      land();
      throw new Error('no screen');
    } } });
    return out;
  } finally { spy.mock.restore(); }
}

test('a run in which a flight takes longer than the hook before a step may (90 s): it comes to its end, the rest is cut in time', { timeout: 60_000 }, async () => {
  const { after, why } = await flown({ flight: 150 });
  assert.ok(after >= 0 && after <= 95, `${after} s after the landing: ${why}`);
});

test('a run in which an urgent order comes during a flight: it waits for the landing, and no longer', { timeout: 60_000 }, async () => {
  const { after, why } = await flown({ flight: 20, at: async (b) => { await b.addPlan('human:pat', 'NOW a1: URGENT come to the gate'); } });
  assert.ok(after >= 0 && after <= 3, `${after} s after the landing: ${why}`);
});

test('a run in which the team calls to a far attack during a flight: it waits for the landing, and no longer', { timeout: 60_000 }, async () => {
  const { after, why } = await flown({ flight: 20, combat: (on) => ({ tick: 5000, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: PLAIN, magazines: 80, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts: on ? [{ type: 'entity_under_attack', name: 'stone-furnace', x: 180, y: 0, tick: 4990 }] : [] }) });
  assert.ok(after >= 0 && after <= 3, `${after} s after the landing: ${why}`);
});

test('a run in which the body sits in a car: power is looked after, no other duty begins', async () => {
  const car = { tick: 1, name: 'car', position: { x: 0, y: 0 }, orientation: 0, speed: 0, health: 450, max: 450, fuel: 1, gas: 0, wheel: 0 };
  const { line, errors } = await teamRun({ steps: 24, hands: { bridge: { raw: async (r: { code?: string }) => { if (/P\.riding_state/.test(r.code ?? '')) return { ok: true, result: JSON.stringify(car) }; throw new Error('the fake bridge answers nothing'); } } } });
  assert.match(line, /^power \d+ of [1-9]\d*, \d+ s; no turn: armour, fuel, arms, gear, repair, belts, turret ammunition, unclaimed items, bag requests$/);
  assert.deepEqual(errors.filter((e) => !/^(power look|ore falls): /.test(e)), []); // the hands have no screen to look at; the ore watch only reads
});

test('a run empties a landed pod by itself and puts the items into the chest that holds them', async () => {
  const me = await fakeHands().hands.self(), did: string[] = [], bag = [{ name: 'wood', count: 4 }];
  let there = true;
  const pod = { name: 'cargo-pod-container', x: 20, y: 0, onScreen: true }, fight = { tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', enemies: [], turrets: [], alerts: [], friends: [] };
  const { spans, errors } = await teamRun({ steps: 12, board: (b) => b.chests('a1', () => [{ name: 'iron-chest', x: 30, y: 0, items: { pipe: 5 }, tick: 1 }]), hands: {
    self: async () => ({ ...me, position: { x: 0, y: 0 }, inventory: bag }), freeSlots: async () => 40, ptsPerTile: () => 32, view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game' }),
    takeFrom: async (e: { name: string }) => { did.push(`take ${e.name}`); there = false; bag.push({ name: 'pipe', count: 50 }); return { ok: true, taken: { pipe: 50 } }; },
    insertInto: async (e: { position: Pos }, item: string) => { did.push(`put ${item} at ${e.position.x}`); bag.pop(); return { ok: true, moved: 50 }; },
    looks: Object.assign(fakeHands({}, {}).hands.looks, { at: async (e: object) => ({ ok: true, value: { ...e, contents: [{ name: 'pipe', count: 5 }] }, tick: 1, ageTicks: 0, remembered: false }) }),
    bridge: { raw: async (r: { code?: string }) => {
      const c = r.code ?? '';
      if (c.includes('unclaimed_cargo')) return { ok: true, result: JSON.stringify({ surface: 'nauvis', pods: there ? [pod] : [], ground: {} }) };
      if (c.includes('entity_under_attack = defines')) return { ok: true, result: JSON.stringify(fight) };
      if (/P\.riding_state/.test(c)) return { ok: true, result: 'null' };
      throw new Error('the fake bridge answers nothing');
    } } } });
  assert.deepEqual([did, errors.filter((e) => e.startsWith('unclaimed'))], [['take cargo-pod-container', 'put pipe at 30'], []]);
  assert.deepEqual(spans.filter((s) => s.name === 'coded_trip_start' && s.attributes['swarm.trip'] === 'unclaimed items').map((s) => s.attributes['swarm.trip_target']), ['20, 0']);
});
