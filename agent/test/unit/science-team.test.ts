// Unit tests: the science line all agents share (agent/src/science-team.ts), with the numbers of the production window of 26 Dec 2026, 18:44 UTC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowOf, FLOW_TICKS, partsOf, runsOutNext, teamScience, type TeamFlow } from '../../src/science-team.ts';
import { FRESH_TICKS, NOTICE_LOOK_TICKS, HOME_TICKS, scienceDuty, USE_REST, WARN_MIN, type TeamLook } from '../../src/science.ts';
import type { Switch } from '../../src/research-duty.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { storeEyes, type StoreHands } from '../../src/store.ts';
import type { RobotView } from '../../../rig/src/robots.ts';
import type { ProductionRow } from '../../../rig/src/production.ts';

const PARTS: Record<string, string[]> = {
  'production-science-pack': ['electric-furnace', 'productivity-module', 'rail'], rail: ['iron-stick', 'steel-plate', 'stone'], 'iron-stick': ['iron-plate'],
  'electric-furnace': ['steel-plate', 'advanced-circuit', 'stone-brick'], 'productivity-module': ['advanced-circuit', 'electronic-circuit'], 'logistic-science-pack': ['inserter', 'transport-belt'],
  'metallurgic-science-pack': ['tungsten-plate'], 'utility-science-pack': ['processing-unit'],
};
const ingredients = (i: string) => PARTS[i] ?? [];
const rows = (l: Record<string, [number, number]>): ProductionRow[] => Object.entries(l).map(([item, [produced, consumed]]) => ({ item, produced, consumed }));
const SEEN: Record<string, [number, number]> = {
  'automation-science-pack': [76, 26], 'logistic-science-pack': [11, 26], 'production-science-pack': [23, 25.6], 'utility-science-pack': [11, 0],
  'electric-furnace': [4.3, 8.7], 'electronic-circuit': [411, 583], 'advanced-circuit': [136, 154], rail: [202, 260], 'iron-stick': [103, 112], 'steel-plate': [283, 206], 'productivity-module': [12, 8.7],
};
const STOCK = { 'automation-science-pack': 4700, 'logistic-science-pack': 6780, 'production-science-pack': 12, 'electric-furnace': 3, 'electronic-circuit': 2598, 'iron-stick': 0, rail: 40 };
const PACKS = { 'automation-science-pack': 1, 'logistic-science-pack': 1, 'production-science-pack': 1 };
const flow = (stock: Record<string, number> = STOCK, l = SEEN): TeamFlow => flowOf(100, rows(l), stock);
const of = (f: TeamFlow, packs: Record<string, number> = PACKS, from?: (i: string) => string | undefined) => teamScience({ tech: 'mining-productivity-3', packs, flow: f, ingredients, ...(from ? { from } : {}) });

test('the pack the labs lack most is named, not one from the store and not one the research does not take; behind it the worst gap', () => {
  const s = of(flow())!;
  assert.equal(s.step, 'production-science-pack');
  assert.equal(s.line, 'science: for mining-productivity-3 the labs lack most production-science-pack (23 made, 26 used a minute, 12 in stock); behind it electric-furnace (4.3 made, 8.7 used a minute, 3 in stock). All of the team read this: take a part nobody works on');
  assert.doesNotMatch(s.line, /utility|iron-stick/);
});

test('a part with a store for half an hour of its gap is no lack; exactly half an hour is enough', () => {
  const gap = SEEN['electric-furnace']![1] - SEEN['electric-furnace']![0];
  assert.match(of(flow({ ...STOCK, 'electric-furnace': gap * 30 }))!.line, /behind it electronic-circuit/);
  assert.match(of(flow({ ...STOCK, 'electric-furnace': gap * 30 - 1 }))!.line, /behind it electric-furnace/);
});

test('without a known stock the pack that is made least of those used is named, and the line claims no stock', () => {
  const s = of(flow({}, { ...SEEN, 'production-science-pack': [15, 15] }))!;
  assert.equal(s.step, 'production-science-pack');
  assert.doesNotMatch(s.line, /in stock/);
});

test('a direct part nobody makes stops the pack; a fluid, whose stock is never known, does not count as one', () => {
  const none = { ...SEEN, 'productivity-module': [0, 0] as [number, number] };
  assert.match(of(flow({ ...STOCK, 'productivity-module': 0 }, none))!.line, /behind it productivity-module \(0 made, 0 used/);
  assert.match(of(flow(STOCK, none))!.line, /behind it electric-furnace/);
});

test('every pack in store for half an hour: the packs do not hold research back', () => {
  const enough = of(flow({ ...STOCK, 'production-science-pack': 768 }))!;
  assert.equal(enough.step, undefined);
  assert.match(enough.line, /every pack lies in store for the next 30 min, least of all production-science-pack/);
  assert.equal(of(flow({ ...STOCK, 'production-science-pack': 767 }))!.step, 'production-science-pack');
  assert.equal(of(flow(), {}), undefined);
});

test('a pack of another planet is brought by ship, its parts are not asked for here', () => {
  const s = of(flow({ ...STOCK, 'production-science-pack': 9000 }), { ...PACKS, 'metallurgic-science-pack': 1 }, (i) => (i === 'metallurgic-science-pack' ? 'vulcanus' : undefined))!;
  assert.equal(s.step, 'metallurgic-science-pack');
  assert.match(s.line, /it comes from vulcanus, bring it by ship/);
  assert.deepEqual(partsOf(['metallurgic-science-pack'], ingredients, () => 'vulcanus'), []);
});

test('what runs out next goes by the minutes its store lasts, and by the gap when no store is known', () => {
  assert.match(runsOutNext(flow())!, /^iron-stick \(103 made, 112 used a minute, 0 in stock\)$/);
  assert.match(runsOutNext(flow({ 'electric-furnace': 436, rail: 5800 }))!, /^electric-furnace .*gone in about 99 min$/);
  assert.match(runsOutNext(flow({}))!, /^electric-furnace \(4.3 made, 8.7 used a minute\)$/);
  assert.equal(runsOutNext(flowOf(1, rows({ rail: [10, 10], 'production-science-pack': [1, 9] }), {})), undefined);
});

/** Two agents and one record, as the board keeps it. */
function team(record: Switch = {}) {
  let asked = 0;
  const look: TeamLook = { record: async (f) => f(record), packs: (t) => (t === 'mining-productivity-3' ? PACKS : { 'utility-science-pack': 1 }), stock: async () => { asked++; return STOCK; } };
  const agent = (name: string, now = () => 200) => {
    const memory = new Memory();
    return { memory, duty: scienceDuty({ agent: name, memory, tick: async () => now(), ingredients, team: look, board: { takeScienceJob: async () => true, endScienceJob: async () => {} } as never }) };
  };
  return { record, agent, asked: () => asked };
}
const saw = (m: Memory, tick: number, l = SEEN) => m.remember('production_10m', 'me', { frame: '10m', rows: rows(l) }, { tick, wall: 0 });
const runs = (m: Memory, tick: number, name: string | null) => m.remember('research', 'me', name && { name, progress: 0.1 }, { tick, wall: 0 });

test('every agent on Nauvis reads the same line, whoever looked, one on another planet reads none; the store is read once for each new look', async () => {
  const t = team(), ada = t.agent('ada'), ben = t.agent('ben'), cid = t.agent('cid');
  saw(ada.memory, 100); runs(ada.memory, 90, 'mining-productivity-3');
  const line = await ada.duty.line();
  assert.match(line!, /lack most production-science-pack.*behind it electric-furnace/);
  // ben hovered other machines, which gave him another line before
  ben.memory.remember('at', '1,1', { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 1, y: 1 }, status: 'item_ingredient_shortage', recipe: 'iron-stick' }, { tick: 150, wall: 0 });
  cid.memory.moveTo('vulcanus');
  saw(cid.memory, 190, { 'utility-science-pack': [1, 50], calcite: [10, 40] }); // Vulcanus: not the labs' planet
  assert.equal(await ben.duty.line(), line);
  assert.equal(await cid.duty.line(), undefined);
  assert.equal(await ada.duty.line(), line);
  assert.equal(t.asked(), 1);
  assert.match((await cid.duty.runsOut())!, /^calcite \(10 made, 40 used/);
  assert.match((await ben.duty.job())!.text, /the labs lack most production-science-pack/);
});

test('the newest look at the research and at production counts; an older one of a teammate changes nothing', async () => {
  const t = team(), ada = t.agent('ada'), ben = t.agent('ben');
  saw(ada.memory, 100); runs(ada.memory, 100, 'mining-productivity-3');
  runs(ben.memory, 80, 'artillery-shell-range-1'); saw(ben.memory, 80, { 'production-science-pack': [1, 1] });
  await ada.duty.line();
  assert.match((await ben.duty.line())!, /for mining-productivity-3 .*production-science-pack \(23 made/);
  runs(ben.memory, 120, 'artillery-shell-range-1');
  assert.match((await ben.duty.line())!, /for artillery-shell-range-1 the labs lack most utility-science-pack/);
  runs(ada.memory, 130, null);
  assert.doesNotMatch((await ada.duty.line()) ?? '', /lack most/, 'nothing runs: no pack is named');
});

test('a look counts for twenty minutes; one of a later save is dropped; a busy record leaves the own looks', async () => {
  const t = team();
  let now = 200;
  const ada = t.agent('ada', () => now);
  saw(ada.memory, 100); runs(ada.memory, 100, 'mining-productivity-3');
  assert.ok(await ada.duty.line());
  now = 100 + FLOW_TICKS;
  assert.match((await ada.duty.line())!, /for mining-productivity-3/);
  now++;
  assert.doesNotMatch((await ada.duty.line()) ?? '', /for mining-productivity-3/);
  const old = team({ flow: { ...flow(), tick: 9999 }, run: { name: 'mining-productivity-3', tick: 9999 } });
  assert.equal(await old.agent('ada').duty.line(), undefined);
  assert.equal(old.record.flow, undefined);
  const memory = new Memory();
  runs(memory, 100, 'mining-productivity-3');
  memory.remember('at', '1,1', { name: 'lab', type: 'lab', position: { x: 1, y: 1 }, status: 'missing_science_packs' }, { tick: 150, wall: 0 });
  const busy = scienceDuty({ agent: 'ada', memory, tick: async () => 200, ingredients, team: { record: async () => { throw new Error('busy'); }, packs: () => PACKS, stock: async () => STOCK }, board: {} as never });
  assert.match((await busy.line())!, /^science: labs hold it back/);
});

const HOUR = 3600 * 60;
/** The duty of one agent with a screen of its own; store: what its planet's robots hold. */
function watcher(record: Switch, o: { surface?: string; tick?: () => number; screen?: () => string | null; store?: number } = {}) {
  let looks = 0;
  const memory = new Memory();
  if (o.surface) memory.moveTo(o.surface);
  const look: TeamLook = {
    record: async (f) => f(record), packs: () => ({ 'automation-science-pack': 1, 'metallurgic-science-pack': 1 }),
    current: async () => { looks++; const n = o.screen ? o.screen() : 'artillery-shell-speed-1'; return n === null ? null : { name: n }; },
    stock: async (items) => Object.fromEntries(items.map((i) => [i, o.store ?? 0])),
  };
  const duty = scienceDuty({ agent: 'ada', memory, tick: async () => o.tick?.() ?? HOUR, ingredients, team: look, board: {} as never });
  return { duty, memory, looks: () => looks };
}
const METAL = 'metallurgic-science-pack';
/** A lab looked at a moment ago, holding nothing. */
const EMPTY_LAB = { '1,1': { tick: HOUR, items: {} } };
const labsNow = (stock: number, used = 18): TeamFlow => flowOf(HOUR, rows({ 'automation-science-pack': [30, 18], [METAL]: [0, used] }), { 'automation-science-pack': 9000, [METAL]: stock });

test('a finished research does not stay on the line: nobody asked a model to look, also after a reload', async () => {
  const record: Switch = { run: { name: 'mining-productivity-3', tick: HOUR / 2 }, flow: labsNow(9000) };
  const { duty, memory, looks } = watcher(record);
  memory.remember('research', 'me', { name: 'mining-productivity-3', progress: 0.9 }, { tick: HOUR / 2, wall: 0 }); // restored by the resume
  assert.match((await duty.line())!, /for artillery-shell-speed-1/);
  assert.equal(record.run?.name, 'artillery-shell-speed-1');
  await duty.line();
  assert.equal(looks(), 1, 'a note younger than a minute is not read again');
});

test('the line says which pack ends first and when, counting the labs', async () => {
  const record: Switch = { flow: labsNow(90), labs: { '1,1': { tick: HOUR, items: { [METAL]: 18 } } } };
  assert.match((await watcher(record).duty.line())!, /First to run out: metallurgic-science-pack, in 6 min \(108 in store, chests and labs, 18 used a minute\)/);
});

test('one notice to the agent on the planet that makes the pack, under twenty minutes, with what lies there', async () => {
  const at = async (stock: number) => {
    const w = watcher({ flow: labsNow(stock) }, { surface: 'vulcanus', store: 688 });
    return { w, text: await w.duty.notice() };
  };
  assert.equal((await at(18 * WARN_MIN)).text, undefined);
  const { text } = await at(18 * WARN_MIN - 1);
  assert.match(text!, /have 19 min of metallurgic-science-pack left.*688 are known to lie here on vulcanus: send it by rocket to nauvis\./);
  const record: Switch = { flow: labsNow(108) };
  let now = HOUR;
  const w = watcher(record, { surface: 'vulcanus', store: 688, tick: () => now });
  assert.ok(await w.duty.notice());
  now += 2 * 3600;
  assert.equal(await w.duty.notice(), undefined, 'said once');
  assert.equal(await watcher(record, { surface: 'vulcanus', tick: () => now }).duty.notice(), undefined, 'also after a restart');
  assert.equal(await watcher({ flow: labsNow(108) }).duty.notice(), undefined, 'not to an agent elsewhere while the labs still have some');
});

test('labs that stand: whoever may change research is told first, once, and again only after the pack was back', async () => {
  const record: Switch = { flow: labsNow(0, 0), labs: EMPTY_LAB };
  let now = HOUR;
  const w = watcher(record, { tick: () => now });
  assert.match((await w.duty.notice())!, /^Science, first of all: metallurgic-science-pack seems used up.*Get it from vulcanus\. No other research is known/);
  now += 3600;
  assert.equal(await w.duty.notice(), undefined);
  record.flow = { ...labsNow(18 * (2 * WARN_MIN + 1)), tick: now }; // a minute old at the next look: 40 minutes left
  now += 3600;
  assert.equal(await w.duty.notice(), undefined);
  record.flow = { ...labsNow(0, 0), tick: now };
  now += 3600;
  assert.match((await w.duty.notice())!, /seems used up/);
});

test('a pack made where the labs are is never ending or gone by the store: it lies on belts', async () => {
  const belts = 'automation-science-pack';
  const fed: TeamFlow = flowOf(HOUR, rows({ [belts]: [25, 69], [METAL]: [30, 18] }), { [belts]: 0, [METAL]: 9000 });
  const w = watcher({ flow: fed });
  assert.doesNotMatch((await w.duty.line())!, /First to run out|used up/);
  assert.equal(await w.duty.notice(), undefined);
  const stands: TeamFlow = flowOf(HOUR, rows({ [belts]: [0, 0], [METAL]: [0, 0] }), { [belts]: 0, [METAL]: 0 });
  const said = await watcher({ flow: stands, labs: EMPTY_LAB }).duty.notice();
  assert.match(said!, /metallurgic-science-pack seems used up/);
  assert.doesNotMatch(said!, /automation/);
});

test('another research in between does not make the notice new', async () => {
  const record: Switch = { flow: labsNow(108) };
  let now = HOUR, name = 'artillery-shell-speed-1';
  const memory = new Memory();
  memory.moveTo('vulcanus');
  const duty = scienceDuty({ agent: 'ada', memory, tick: async () => now, ingredients, board: {} as never, team: {
    record: async (f) => f(record), current: async () => ({ name }), stock: async () => ({ [METAL]: 688 }),
    packs: (t): Record<string, number> => (t === 'artillery-shell-speed-1' ? { [METAL]: 1 } : { 'automation-science-pack': 1 }),
  } });
  assert.ok(await duty.notice());
  now += 2 * 3600; name = 'other';
  assert.equal(await duty.notice(), undefined);
  assert.equal(record.run?.name, 'other');
  now += 2 * 3600; name = 'artillery-shell-speed-1';
  record.flow = { ...labsNow(108), tick: now };
  assert.equal(await duty.notice(), undefined);
});

test('nothing lies on the planet that makes the pack: no order to send, and the notice is kept for later', async () => {
  const record: Switch = { flow: labsNow(108) };
  let now = HOUR;
  assert.equal(await watcher(record, { surface: 'vulcanus', store: 0, tick: () => now }).duty.notice(), undefined);
  now += 3600;
  assert.match((await watcher(record, { surface: 'vulcanus', store: 688, tick: () => now }).duty.notice())!, /688 are known to lie here/);
});

test('the store eyes as the stock of the team: the map is opened for the read and the numbers are kept', async () => {
  const memory = new Memory();
  memory.moveTo('vulcanus');
  const gestures: string[] = [];
  const hands = { looks: { p: { bridge: {}, name: 'ada' }, memory }, openMap: async () => { gestures.push('open'); return { ok: true }; }, closeMap: async () => { gestures.push('close'); } } as unknown as StoreHands;
  const view = { networks: [{ id: 1, items: [{ name: METAL, count: 688 }] }], ports: [] } as unknown as RobotView;
  const eyes = storeEyes({ hands, memory, tick: async () => HOUR, quiet: (look) => look() }, async () => view);
  const record: Switch = { flow: labsNow(108) };
  const duty = scienceDuty({ agent: 'ada', memory, tick: async () => HOUR, ingredients, board: {} as never, team: {
    record: async (f) => f(record), current: async () => ({ name: 'x' }), packs: () => ({ [METAL]: 1 }),
    stock: async () => { const v = await eyes(); return v && { [METAL]: v.networks[0]!.items[0]!.count }; },
  } });
  assert.match((await duty.notice())!, /688 are known/);
  await eyes();
  assert.deepEqual(gestures, ['open', 'close']);
});

test('the look is over and the labs stand: one is made when the duty may, and only on the planet of the labs', async () => {
  const make = (surface?: string) => {
    const memory = new Memory();
    if (surface) memory.moveTo(surface);
    let looks = 0;
    const record: Switch = { labs: EMPTY_LAB, flow: { ...labsNow(0, 0), tick: HOUR - FLOW_TICKS - 1 } };
    const duty = scienceDuty({ agent: 'ada', memory, tick: async () => HOUR, ingredients, board: {} as never,
      look: async () => { looks++; memory.remember('production_10m', 'me', { frame: '10m', rows: rows({ [METAL]: [0, 0] }) }, { tick: HOUR, wall: 0 }); },
      team: { record: async (f) => f(record), current: async () => ({ name: 'x' }), packs: () => ({ [METAL]: 1 }), stock: async () => ({ [METAL]: 0 }) } });
    return { duty, looks: () => looks };
  };
  const at = make();
  assert.match((await at.duty.notice())!, /metallurgic-science-pack seems used up/);
  assert.equal(at.looks(), 1);
  const away = make('vulcanus');
  assert.equal(await away.duty.notice(), undefined);
  assert.equal(away.looks(), 0);
});

/** An old look with this much of the metallurgic pack, a new production window at which the store cannot be read, and labs that stand. */
function unreadStore(old: number) {
  const still = { 'automation-science-pack': [0, 0], [METAL]: [0, 0] } as Record<string, [number, number]>;
  const record: Switch = { labs: EMPTY_LAB, run: { name: 'artillery-shell-speed-1', tick: HOUR }, flow: { ...labsNow(old, 0), tick: HOUR - 600 } };
  let now = HOUR, stock: number | undefined, looked = 0;
  const memory = new Memory();
  memory.remember('production_10m', 'me', { frame: '10m', rows: rows(still) }, { tick: HOUR, wall: 0 });
  const team: TeamLook = {
    record: async (f) => f(record), packs: () => ({ 'automation-science-pack': 1, [METAL]: 1 }),
    stock: async (items) => (stock === undefined ? undefined : Object.fromEntries(items.map((i) => [i, i === METAL ? stock! : 9000]))),
  };
  const duty = scienceDuty({ agent: 'ada', memory, tick: async () => now, ingredients, team, look: async () => { looked++; }, board: {} as never });
  return { duty, record, memory, later: () => { now += 3600; }, read: (n: number) => { stock = n; }, looked: () => looked };
}

test('a store that could not be read is no stock: packs that were there and are gone are told once it is read', async () => {
  const w = unreadStore(1000);
  assert.equal(await w.duty.notice(), undefined);
  assert.deepEqual([w.record.flow!.stock, w.record.flow!.unread, w.record.flow!.tick], [{}, true, HOUR]);
  w.read(0);
  w.later();
  assert.match((await w.duty.notice())!, /metallurgic-science-pack seems used up/);
  assert.deepEqual([w.record.flow!.stock[METAL], w.record.flow!.unread, w.record.flow!.tick], [0, undefined, HOUR], 'the same look, with the store read');
  assert.equal(w.looked(), 0, 'the production window is not opened again');
});

test('a store that could not be read is no stock: packs that are back give no alarm from the old count', async () => {
  const w = unreadStore(0);
  assert.equal(await w.duty.notice(), undefined);
  w.memory.moveTo('vulcanus');
  w.read(5);
  w.later();
  await w.duty.notice();
  assert.deepEqual(w.record.flow!.stock, {}, 'the store of another planet is not the one by the labs');
  w.memory.moveTo('nauvis');
  w.read(900);
  w.later();
  assert.equal(await w.duty.notice(), undefined);
  assert.equal(w.record.flow!.stock[METAL], 900);
});

// 27 Dec 2026, 03:18 UTC: the labs used 51 a minute, the store had none, the requester chest by the labs had them.
const EM = 'electromagnetic-science-pack';
const TECHS: Record<string, Record<string, number>> = { 'scrap-recycling-productivity': { [EM]: 1 }, 'mining-productivity-3': { 'automation-science-pack': 1 }, 'laser-weapons-damage-7': { 'space-science-pack': 1 } };
const TOPICS = Object.entries(TECHS).map(([name, packs]) => ({ name, packs, units: 1000 }));
function live(o: { chest?: number; used?: number; surface?: string; record?: Switch; /** Ticks since the look at the chest. */ age?: number; /** A requester of iron plates on the board too. */ plates?: boolean; /** What the robots of its planet hold of the pack. */ store?: number }) {
  const record = o.record ?? ({ flow: flowOf(HOUR, rows({ [EM]: [0, o.used ?? 0], 'automation-science-pack': [30, 18] }), { [EM]: 0 }), queue: Object.keys(TECHS), topics: TOPICS } as unknown as Switch);
  const memory = new Memory();
  if (o.surface) memory.moveTo(o.surface);
  const chests = o.chest === undefined ? [] : [{ name: 'requester-chest', x: 22.5, y: 105.5, items: { 'automation-science-pack': 198, ...(o.chest ? { [EM]: o.chest } : {}) }, tick: HOUR - (o.age ?? 0), feeds: true }];
  if (o.plates) chests.push({ name: 'requester-chest', x: 1.5, y: 1.5, items: { 'iron-plate': 100 } as never, tick: HOUR, feeds: true });
  const duty = scienceDuty({ agent: 'kit', memory, tick: async () => HOUR, ingredients,
    board: { chests: async (_: string, change: (l: unknown[]) => unknown[]) => change(chests) } as never,
    team: { record: async (f) => f(record), packs: (n) => TECHS[n], current: async () => ({ name: 'scrap-recycling-productivity', progress: 0.86 }), stock: async () => ({ [EM]: o.store ?? 0 }) } });
  return { duty, record };
}

test('store 0 and 200 in the chest that feeds the labs: no notice, used or not', async () => {
  for (const used of [51, 0]) assert.equal(await live({ chest: 200, used }).duty.notice(), undefined);
  assert.doesNotMatch((await live({ used: 51 }).duty.line())!, /used up|First to run out/);
});

const STAND = /electromagnetic-science-pack seems used up/;
const MIN25 = 25 * 3600;

test('packs used a minute: no notice and no "Used up", with a plate requester on the board and a stale look at the packs or none', async () => {
  for (const o of [{ used: 51, plates: true }, { used: 51, plates: true, chest: 200, age: 31 * 3600 }]) {
    assert.equal(await live(o).duty.notice(), undefined);
    assert.doesNotMatch((await live(o).duty.line())!, /used up|First to run out/);
  }
  assert.match((await live({ used: 0, plates: true }).duty.notice())!, STAND, 'no use, no stock, no look');
});

test('use at the rest or below counts as none, above it the pack is not used up', async () => {
  assert.match((await live({ used: USE_REST }).duty.notice())!, STAND);
  assert.equal(await live({ used: USE_REST + 0.1 }).duty.notice(), undefined);
});

test('no use and no stock: only a fresh look that shows the pack keeps the notice back', async () => {
  assert.match((await live({ chest: 200, age: MIN25 }).duty.notice())!, STAND);
  assert.match((await live({ chest: 200, age: FRESH_TICKS + 1 }).duty.notice())!, STAND);
  for (const age of [0, FRESH_TICKS]) assert.equal(await live({ chest: 200, age }).duty.notice(), undefined);
  const lab = (tick: number) => { const w = live({}); w.record.labs = { '1,1': { tick, items: { [EM]: 1 } } }; return w.duty.notice(); };
  assert.equal(await lab(HOUR), undefined);
  assert.match((await lab(HOUR - MIN25))!, STAND);
});

test('the line with 200 in the chest and 51 used a minute says that a ship may bring more', async () => {
  assert.match((await live({ chest: 200, used: 51 }).duty.line())!, /First to run out: electromagnetic-science-pack, in 3 min \(200 in store, chests and labs, 51 used a minute\) unless a ship brings more/);
});

test('a chest that no longer shows the pack takes its old count off the record', async () => {
  const before = live({ chest: 200, used: 51 });
  await before.duty.line();
  assert.doesNotMatch((await live({ chest: 0, used: 51, record: before.record }).duty.line())!, /First to run out/);
});

test('two who ask at the same moment: one notice', async () => {
  const w = live({ chest: 0 });
  const said = await Promise.all([w.duty.notice(), live({ chest: 0, record: w.record }).duty.notice()]);
  assert.equal(said.filter(Boolean).length, 1);
});

test('the labs use the pack again though none lies in store: the next stand is told again', async () => {
  const w = live({ chest: 0 });
  assert.ok(await w.duty.notice());
  w.record.flow = { ...w.record.flow!, rows: { ...w.record.flow!.rows, [EM]: [0, 51] } };
  assert.equal(await live({ record: w.record }).duty.notice(), undefined);
  w.record.flow = { ...w.record.flow!, rows: { ...w.record.flow!.rows, [EM]: [0, 0] } };
  assert.match((await live({ record: w.record }).duty.notice())!, STAND);
});

test('everything 0 and the research standing: one notice to one agent, with only research that can run', async () => {
  const w = live({ chest: 0 });
  assert.equal(await w.duty.notice(), 'Science, first of all: electromagnetic-science-pack seems used up: none in store or made, at most 1 used a minute; look into a lab. scrap-recycling-productivity needs it. scrap-recycling-productivity is 86% done: finishing it comes first if the packs are enough (about 140 more electromagnetic-science-pack). Get it from fulgora, or else change the research queue to one whose packs are made or in stock (mining-productivity-3).');
  assert.equal(await live({ chest: 0, record: w.record }).duty.notice(), undefined);
  assert.equal(await live({ surface: 'fulgora', record: w.record }).duty.notice(), undefined);
});

test('an agent elsewhere is told only when none was heard from by the labs for longer than the limit', async () => {
  const at = async (age: number) => {
    const home = live({ chest: 0 });
    Object.assign(home.record, { homeTick: HOUR - age, feed: { tick: HOUR, items: {} } });
    return live({ surface: 'vulcanus', record: home.record }).duty.notice();
  };
  assert.equal(await at(HOME_TICKS), undefined);
  assert.match((await at(HOME_TICKS + 1))!, /seems used up/);
});

/** The team's look is `age` ticks old with this use; one: this agent's one-minute frame, taken now. */
function aged(o: { used: number; age: number; one?: number; look?: number }) {
  const at = (used: number, tick: number) => flowOf(tick, rows({ 'automation-science-pack': [30, 18], [METAL]: [0, used] }), { 'automation-science-pack': 9000, [METAL]: 0 });
  const record: Switch & { warned?: Record<string, number> } = { run: { name: 'artillery-shell-speed-1', tick: HOUR }, flow: at(o.used, HOUR - o.age) };
  const memory = new Memory();
  const saidUse = (frame: '1m' | '10m', used: number) => memory.remember(`production_${frame}`, 'me', { frame, rows: rows({ [METAL]: [0, used] }) }, { tick: HOUR, wall: 0 });
  if (o.one !== undefined) saidUse('1m', o.one);
  let looks = 0;
  const duty = scienceDuty({ agent: 'ada', memory, tick: async () => HOUR, ingredients, board: {} as never,
    ...(o.look === undefined ? {} : { look: async () => { looks++; saidUse('10m', o.look!); } }),
    team: { record: async (f) => f(record), packs: () => ({ 'automation-science-pack': 1, [METAL]: 1 }), current: async () => ({ name: 'artillery-shell-speed-1' }), stock: async () => ({ 'automation-science-pack': 9000, [METAL]: 0 }) } });
  return { duty, record, looks: () => looks };
}
const METAL_GONE = /metallurgic-science-pack seems used up/;

test('an old look with use 0 while the use is back gives silence', async () => {
  assert.equal(await aged({ used: 0, age: NOTICE_LOOK_TICKS + 1 }).duty.notice(), undefined);
  assert.equal(await aged({ used: 0, age: 19 * 3600, one: 51 }).duty.notice(), undefined);
  const w = aged({ used: 0, age: 19 * 3600, look: 51 });
  assert.equal(await w.duty.notice(), undefined);
  assert.equal(w.looks(), 1);
  assert.match((await aged({ used: 0, age: NOTICE_LOOK_TICKS }).duty.notice())!, METAL_GONE);
});

test('a fresh stop is told in time: by the one-minute frame, or by looking again at what an old look showed', async () => {
  assert.match((await aged({ used: 51, age: 5 * 3600, one: 0 }).duty.notice())!, METAL_GONE);
  const w = aged({ used: 0, age: 5 * 3600, look: 0 });
  assert.match((await w.duty.notice())!, METAL_GONE);
  assert.equal(w.looks(), 1);
  const told = aged({ used: 0, age: 5 * 3600, look: 0 });
  told.record.warned = { [`stand:${METAL}`]: HOUR - 60 };
  assert.equal(await told.duty.notice(), undefined);
  assert.equal(told.looks(), 0, 'told already: no look for it');
});

test('a look older than the notice does not make it new', async () => {
  const w = aged({ used: 51, age: 5 * 3600 });
  w.record.warned = { [`stand:${METAL}`]: HOUR - 60 };
  await w.duty.notice();
  assert.equal(w.record.warned![`stand:${METAL}`], HOUR - 60);
});

test('the standing line says none is left only by a look at most a minute old', async () => {
  const line = async (used: number, age: number) => (await aged({ used, age }).duty.line())!;
  assert.match(await line(0, NOTICE_LOOK_TICKS), METAL_GONE);
  const old = await line(0, NOTICE_LOOK_TICKS + 1);
  assert.match(old, /^science: /);
  assert.doesNotMatch(old, /used up|First to run out/);
  const ending = async (age: number) => (await watcher({ flow: { ...labsNow(18), tick: HOUR - age } }).duty.line())!;
  assert.match(await ending(NOTICE_LOOK_TICKS), /in 0 min/);
  assert.doesNotMatch(await ending(NOTICE_LOOK_TICKS + 1), /used up|First to run out/);
});

test('the send notice says 0 min left only by a look at most a minute old', async () => {
  const at = (age: number) => watcher({ flow: { ...labsNow(18), tick: HOUR - age } }, { surface: 'vulcanus', store: 688 }).duty.notice();
  assert.match((await at(NOTICE_LOOK_TICKS))!, /have 0 min of metallurgic-science-pack left/);
  assert.equal(await at(NOTICE_LOOK_TICKS + 1), undefined);
});

test('the wording claims no look into a lab, and sending packs never advises another research', async () => {
  assert.match((await aged({ used: 0, age: 0 }).duty.line())!, /\. metallurgic-science-pack seems used up: none in store or made, at most 1 used a minute; look into a lab$/);
  const w = live({ surface: 'fulgora', used: 18, store: 300 });
  w.record.flow = { ...w.record.flow!, stock: { [EM]: 100 } };
  const text = await w.duty.notice();
  assert.match(text!, /send it by rocket to nauvis\. scrap-recycling-productivity is 86% done: finishing it comes first/);
  assert.doesNotMatch(text!, /change the research|mining-productivity-3/);
});
