// Unit tests: the science line all agents share (agent/src/science-team.ts), with the numbers of the production window of 26 Dec 2026, 18:44 UTC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowOf, FLOW_TICKS, partsOf, runsOutNext, teamScience, type TeamFlow } from '../../src/science-team.ts';
import { scienceDuty, type TeamLook } from '../../src/science.ts';
import type { Switch } from '../../src/research-duty.ts';
import { Memory } from '../../../rig/src/memory.ts';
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

test('every agent reads the same line, whoever looked, also on another planet; the store is read once for each new look', async () => {
  const t = team(), ada = t.agent('ada'), ben = t.agent('ben'), cid = t.agent('cid');
  saw(ada.memory, 100); runs(ada.memory, 90, 'mining-productivity-3');
  const line = await ada.duty.line();
  assert.match(line!, /lack most production-science-pack.*behind it electric-furnace/);
  // ben hovered other machines, which gave him another line before
  ben.memory.remember('at', '1,1', { name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 1, y: 1 }, status: 'item_ingredient_shortage', recipe: 'iron-stick' }, { tick: 150, wall: 0 });
  cid.memory.moveTo('vulcanus');
  saw(cid.memory, 190, { 'utility-science-pack': [1, 50], calcite: [10, 40] }); // Vulcanus: not the labs' planet
  assert.equal(await ben.duty.line(), line);
  assert.equal(await cid.duty.line(), line);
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
