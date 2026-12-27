// Unit: what the team is told about its power plants (power-forecast.ts), how often (board.ts), and that it never costs the low-power alarm
// (upkeep.ts). The numbers are those of two nights on Nauvis: a day of 25,000 ticks, 304 accumulators of 5 MJ, two neighbouring reactors.
import { memDir } from './mem-disk.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { PlantFacts, PlantPart, PowerWindow } from '../../../rig/src/senses.ts';
import { burnOf } from '../../../rig/src/routines/refuel.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { makeUpkeep, boardBoilerTeam, type UpkeepHands } from '../../src/upkeep.ts';
import { Board, PLANT_LOOK_TICKS } from '../../src/board.ts';
import { atNight, overText, powerText, standing, standText, wastedHeat, wasteText } from '../../src/power-forecast.ts';

const at = { x: 74, y: -40 };
/** n machines, off of them standing for want of lacks. */
const part = (n: number, off = 0, lacks: 'water' | 'fuel' | 'steam' = 'steam', where = at): PlantPart =>
  ({ n, ok: n - off, units: n, on: n - off, mine: n - off, off: Array.from({ length: off }, () => ({ ...where, units: 1, lacks })) });
const clock = { dusk: 0.25, evening: 0.45, morning: 0.55, dawn: 0.75, ticks_per_day: 25000, sun: 1 };
const FULL = 304 * 5e6;
/** The first evening: the batteries are full, the sun is going. */
const first: PlantFacts = { planet: 'nauvis', satisfaction: 1, wish: 240e6, made: 240e6, solar: 0, charge: FULL, capacity: FULL, other: 0, here: true, ms: 5,
  parts: { 'steam-engine': part(105), boiler: part(53), 'steam-turbine': part(22), 'heat-exchanger': part(13) }, hot: { n: 2, heat: 4, ...at }, day: { now: 0.3, ...clock } };
/** The same evening with half a charge: the batteries end minutes before dawn, not seconds. */
const half: PlantFacts = { ...first, charge: FULL / 2 };
/** The second day: 8 of 16 exchangers have no water, 12 of 25 turbines no steam. */
const second: PlantFacts = { ...first, parts: { ...first.parts, 'steam-turbine': part(25, 12), 'heat-exchanger': part(16, 8, 'water') } };

test('at night: turbines as far as the exchangers with water feed them, engines as far as the boilers with fuel do', () => {
  assert.equal(Math.round(atNight(first) / 1e5) / 10, 222.5, '22 turbines (128 of 130 MW) and 105 engines (94.5 of 95.4 MW)');
  assert.equal(Math.round(atNight(second) / 1e5) / 10, 170.2, '13 turbines with steam under 80 MW of exchangers');
  assert.equal(Math.round(atNight({ ...second, parts: { 'steam-turbine': part(25), 'heat-exchanger': part(16, 8, 'water') } }) / 1e6), 80, 'the exchangers with water hold them');
  assert.equal(Math.round(atNight({ ...first, parts: { 'steam-engine': part(105), boiler: part(53, 43, 'fuel') } }) / 1e6), 18, '10 fuelled boilers');
  assert.equal(Math.round(atNight({ ...first, parts: { 'steam-turbine': part(10) } }) / 1e5) / 10, 58.2, 'steam out of the ground: no exchanger holds them');
});

test('the first night: warned at dusk, with the charge there is and the wasted heat', () => {
  const t = powerText(half)!;
  assert.match(t, /^Power on nauvis will run out about \d+ minutes? before dawn: 240 MW wanted, 223 MW made without sun, 17 MW missing, batteries at 50 % now\. Help, cheapest first: 3 more heat-exchanger and 6 more steam-turbine on the wasted reactor heat; about 420 more solar-panel and \d+ more accumulator\.$/);
  const s = (x: PlantFacts) => Number(/about (\d+) minutes? before/.exec(powerText(x)!)![1]);
  assert.ok(s({ ...first, charge: 0.25 * FULL }) > s(half), 'less charge ends earlier');
  assert.equal(powerText(first), undefined, 'full batteries end under a minute before dawn: nothing to say');
  assert.equal(powerText({ ...first, wish: 225e6 }), undefined, '1520 MJ carry 2.5 MW through the night');
  assert.match(powerText({ ...first, wish: 225e6, charge: 0.06 * FULL })!, /will run out/, 'the charge there is counts, not a full battery');
  assert.equal(powerText({ ...first, wish: 222e6, charge: 0 }), undefined, 'nothing missing');
});

test('batteries empty before dawn, use capped: short now with what is wanted, no forecast', () => {
  const t = powerText({ ...first, satisfaction: 214.3 / 240, made: 214.3e6, charge: 0, day: { now: 0.6, ...clock } })!;
  assert.match(t, /^Power on nauvis is short now: 240 MW wanted, 214 MW made, 26 MW missing, batteries at 0 %\. Help/);
  assert.doesNotMatch(t, /will run out/);
  assert.match(powerText({ ...first, satisfaction: 0.979, made: 235e6 })!, /short now: 240 MW wanted, 235 MW made/, 'machines at low power, whatever the batteries hold');
  assert.match(powerText({ ...half, satisfaction: 0.98 })!, /will run out/, 'at the bound: satisfied');
});

test('the second day: no charge and nothing left over by day is short now, at 0 % at dusk too; a morning that charges is silent', () => {
  const day = { ...second, charge: 0, made: 240e6 };
  assert.match(powerText({ ...day, solar: 60e6, day: { now: 0.9, ...clock } })!, /^Power on nauvis is short now: 240 MW wanted, 230 MW made, 9\.8 MW missing, batteries at 0 %\. Help, cheapest first: mend what stands \(12 steam-turbine without steam, 8 heat-exchanger without water\); /);
  assert.match(powerText({ ...day, solar: 60e6, day: { now: 0.25, ...clock } })!, /short now/);
  assert.match(powerText({ ...day, solar: 72e6, day: { now: 0.9, ...clock } })!, /will run out/, 'it charges, but by dusk far too little');
  const morning = { ...first, wish: 230e6, charge: 0, solar: 65e6, day: { now: 0.8, ...clock } }; // 7.5 MW for a night of 125 s: a full battery carries it
  assert.equal(powerText(morning), undefined, 'by dusk the batteries are full again');
  assert.match(powerText({ ...morning, solar: 0, day: { now: 0.3, ...clock } })!, /short now/, 'the same empty batteries after dusk');
  assert.equal(powerText({ ...first, day: undefined }), undefined, 'where the sun does not set there is no night');
});

test('wasted heat is named by day and with full batteries, only when exchangers and turbines can not take it', () => {
  const noon = { ...first, wish: 200e6, solar: 65e6, day: { now: 0, ...clock } };
  assert.equal(powerText(noon), undefined);
  assert.equal(wasteText(noon), 'Reactor heat is wasted around 74, -40: 2 nuclear-reactor at 990 degrees or more give 160 MW, the 13 heat-exchanger and 22 steam-turbine that work take 128 MW at most, 32 MW are lost. To use it: build 3 more heat-exchanger and 6 more steam-turbine.');
  assert.match(wasteText(second)!, /take 76 MW at most, 84 MW are lost\. To use it: get the 8 heat-exchanger and 12 steam-turbine that stand to work, then build 3 more steam-turbine\.$/);
  const parts = { 'heat-exchanger': part(16), 'steam-turbine': part(28) };
  assert.equal(wastedHeat({ ...first, parts }), undefined, '160 MW for 160 MW');
  assert.ok(wastedHeat({ ...first, parts: { ...parts, 'heat-exchanger': part(15) } }));
  assert.equal(wastedHeat({ ...first, hot: undefined }), undefined, 'no reactor at 990');
});

test('standing parts: what, where, the loss once per chain, and what to look at', () => {
  assert.deepEqual(standing(second), { 'steam-turbine without steam': 12, 'heat-exchanger without water': 8 });
  assert.equal(standText(second, Object.keys(standing(second))), '8 heat-exchanger without water around 74, -40, so 12 steam-turbine stand: 70 MW missing; look at the water pipe.');
  assert.equal(standText(second, ['steam-turbine without steam']), standText(second, Object.keys(standing(second))), 'the cause is named also when it was told before');
  assert.equal(standText(second, ['heat-exchanger without water']), '8 heat-exchanger without water around 74, -40: 80 MW missing; look at the water pipe.');
  const coal = { ...first, parts: { boiler: { ...part(53, 5, 'fuel'), off: [...part(3, 3, 'fuel').off, ...part(2, 2, 'fuel', { x: 400, y: 10 }).off] } } };
  assert.equal(standText(coal, ['boiler without fuel']), '5 boiler without fuel around 74, -40 and 400, 10: 9 MW missing; look at the fuel belt.');
  assert.equal(overText({ ...second, parts: { 'steam-turbine': part(25, 2) } }, Object.keys(standing(second))), 'Over: only 2 steam-turbine without steam now, no more heat-exchanger without water on nauvis.');
});

test('no line is longer than the board keeps', () => {
  const all = { ...second, wish: 1240e6, satisfaction: 0.5, parts: { ...second.parts, 'steam-engine': part(105, 100), boiler: { ...part(53, 50, 'fuel'), off: [...part(50, 25, 'fuel').off, ...part(50, 25, 'water').off] } } };
  for (const t of [powerText(all)!, wasteText(all)!, standText(all, Object.keys(standing(all)))]) assert.ok(t.length < 300, `${t.length}: ${t}`);
  const night = powerText({ ...all, satisfaction: 1, charge: 0.5 * FULL })!;
  assert.ok(night.length < 300, `${night.length}: ${night}`);
});

const DAY = 25000, none = { stands: {}, power: false, short: false, waste: false };
test('parts that stand are told at the second look in a row, once, and over once; the board of a new process knows', async () => {
  const dir = memDir('plant-'), k = 'heat-exchanger without water';
  let t = 0;
  const look = (n: number) => new Board(dir).plantSeen('nauvis', t += PLANT_LOOK_TICKS, DAY, { ...none, stands: n ? { [k]: n } : {} }).then((r) => [...r.stands.map(() => 'stands'), ...r.over.map(() => 'over')].join());
  assert.deepEqual([await look(2), await look(2)], ['', ''], 'two are not worth a word');
  assert.deepEqual([await look(3), await look(0), await look(3)], ['', '', ''], 'not in a row');
  assert.equal(await look(3), 'stands');
  assert.deepEqual([await look(8), await look(2), await look(3), await look(3)], ['', '', '', ''], 'one story, also when one look sees it better');
  assert.deepEqual([await look(2), await look(0), await look(0)], ['', 'over', '']);
  assert.deepEqual([await look(5), await look(5)], ['', 'stands'], 'a new story');
});

test('power and waste once a game day each, and each planet apart', async () => {
  const board = new Board(memDir('plant-')), both = { ...none, power: true, waste: true };
  const says = async (planet: string, tick: number, seen: typeof none) => { const r = await board.plantSeen(planet, tick, DAY, seen); return [r.power && 'power', r.waste && 'waste'].filter(Boolean).join(); };
  assert.equal(await says('vulcanus', 100, both), 'power,waste', 'the power line has no megawatts of the heat: the waste line is told too');
  assert.equal(await says('nauvis', 200, both), 'power,waste', 'vulcanus mutes nobody');
  assert.equal(await says('nauvis', 200 + DAY - 1, both), '');
  assert.equal(await says('nauvis', 200 + DAY, { ...none, waste: true }), 'waste');
  assert.equal(await says('nauvis', 201 + DAY, both), 'power', 'the waste line does not mute the power line');
  assert.equal(await says('nauvis', 202 + DAY, { ...both, short: true }), 'power', 'a forecast told does not mute short now');
  assert.equal(await says('nauvis', 203 + DAY, { ...both, short: true }), '');
  assert.equal(await board.plantDue('nauvis', 1000), true);
  assert.equal(await board.plantDue('nauvis', 1000 + PLANT_LOOK_TICKS - 1), false);
  assert.equal(await board.plantDue('vulcanus', 1000), true);
  assert.equal(await board.plantDue('nauvis', 1000 + PLANT_LOOK_TICKS), true);
});

/** Agents of one team beside a pole; what each look at the plants shows is set by the test. */
function team(names = ['kit'], board = new Board(memDir('plant-'))) {
  const w = { tick: 3600, plants: 0, window: { satisfaction: 1, output: 24e7, max: 3e8, demand: 24e7, planet: 'nauvis' } as PowerWindow, plant: (): PlantFacts => first, failed: [] as string[] };
  const hands = {
    guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => 0, changed: () => {},
    pole: async () => ({ name: 'substation', position: { x: 0, y: 0 }, network: 1 }),
    powerLook: async (_: unknown, plant?: (w: PowerWindow) => Promise<boolean>) => {
      if (!(await plant?.(w.window))) return w.window;
      w.plants++;
      try { return { ...w.window, plant: w.plant() }; } catch (e) { return { ...w.window, plantFailed: (e as Error).message }; }
    },
    walkTo: async () => ({ ok: true }), takeFrom: async () => ({ ok: false, reason: 'none' }), round: async () => { throw new Error('no round'); },
  } as unknown as UpkeepHands;
  const ups = names.map((n) => makeUpkeep({ memory: new Memory(), tick: async () => w.tick, hands, burn: burnOf(loadGameData()), failed: (e) => w.failed.push((e as Error).message), boilerTeam: boardBoilerTeam(board, n, async () => w.tick) }));
  const step = async (tick: number) => { w.tick = tick; for (const u of ups) await u.step(); };
  const heard = async () => (await board.list('pax')).messages.map((m) => m.text);
  return { board, w, step, heard };
}

test('the way through: one look at the plants per 5 minutes for the team, the lines reach the others', async () => {
  const s = team(['kit', 'mira']);
  s.w.plant = () => second;
  for (let t = 3600; t < 3600 + PLANT_LOOK_TICKS; t += 1800) await s.step(t);
  assert.equal(s.w.plants, 1, 'though the window was read each minute');
  assert.deepEqual(await s.heard(), [], 'parts stand: no line on waste or running out');
  await s.step(3600 + PLANT_LOOK_TICKS);
  assert.equal(s.w.plants, 2);
  assert.deepEqual(await s.heard(), ['8 heat-exchanger without water around 74, -40, so 12 steam-turbine stand: 70 MW missing; look at the water pipe.']);
  assert.deepEqual(s.w.failed, []);
});

test('a stray line does not take the look, and a slow look is noted', async () => {
  const s = team();
  s.w.window = { ...s.w.window, max: 0, demand: 999_999 };
  await s.step(3600);
  assert.equal(s.w.plants, 0);
  s.w.window = { ...s.w.window, demand: 1e6 };
  s.w.plant = () => ({ ...first, ms: 20 });
  await s.step(7200);
  assert.deepEqual([s.w.plants, s.w.failed.length], [1, 0]);
  s.w.plant = () => ({ ...first, ms: 21 });
  await s.step(7200 + PLANT_LOOK_TICKS);
  assert.deepEqual(s.w.failed, ['the look at the power plants took 21 ms']);
});

test('a failure in the new part goes to the trace and the low-power alarm opens all the same', async () => {
  for (const how of ['read', 'facts', 'board'] as const) {
    const board = new Board(memDir('plant-'));
    if (how === 'board') board.plantSeen = async () => { throw new Error('the board is busy'); };
    const s = team(['kit'], board);
    s.w.window = { ...s.w.window, satisfaction: 0.5 };
    if (how === 'read') s.w.plant = () => { throw new Error('unknown key'); };
    if (how === 'facts') s.w.plant = () => ({ ...first, parts: undefined }) as unknown as PlantFacts;
    await s.step(3600);
    assert.equal((await s.board.powerAlarm())?.satisfaction, 0.5, how);
    assert.equal(s.w.failed.length, 1, how);
    if (how === 'read') assert.deepEqual(s.w.failed, ['the look at the power plants failed: unknown key']);
  }
});

test('while parts stand only their line is told; the other two come when nothing stands', async () => {
  const s = team();
  s.w.plant = () => ({ ...first, parts: { 'steam-turbine': part(28), 'heat-exchanger': part(16, 8, 'water') } });
  await s.step(3600);
  await s.step(3600 + PLANT_LOOK_TICKS);
  assert.equal((await s.heard()).length, 1);
  s.w.plant = () => half;
  await s.step(3600 + 2 * PLANT_LOOK_TICKS);
  await s.step(3600 + 3 * PLANT_LOOK_TICKS);
  const heard = await s.heard();
  assert.deepEqual(heard.slice(1).map((l) => l.slice(0, 5)).sort(), ['Over:', 'Power', 'React'], heard.join(' / '));
});

test('a forecast told at dusk, then a night at 40 % satisfaction: short now is told the same day', async () => {
  const s = team(), power = async () => (await s.heard()).filter((l) => l.startsWith('Power on nauvis'));
  s.w.plant = () => half;
  await s.step(3600);
  assert.match((await power()).join(), /will run out/);
  s.w.plant = () => ({ ...first, satisfaction: 0.4, made: 96e6, charge: 0, day: { now: 0.5, ...clock } });
  await s.step(3600 + PLANT_LOOK_TICKS);
  assert.equal((await power()).length, 2);
  assert.match((await power())[1]!, /is short now: 240 MW wanted, 96 MW made/);
  await s.step(3600 + 2 * PLANT_LOOK_TICKS);
  assert.equal((await power()).length, 2, 'once a game day');
});

test('a 2 MW outpost with none of the turbines or engines of the planet gives no forecast', () => {
  const theirs = { 'steam-turbine': { ...part(22), mine: 0 }, 'steam-engine': { ...part(105), mine: 0 } };
  const outpost: PlantFacts = { ...first, parts: theirs, here: false, wish: 2e6, made: 2e6, charge: 0, capacity: 0, hot: undefined };
  assert.equal(powerText(outpost), undefined);
  assert.match(powerText({ ...outpost, here: true })!, /will run out/);
  assert.match(powerText({ ...outpost, parts: {} })!, /will run out/, 'a planet without turbines or engines');
});

const away: PlantFacts = { ...first, here: false, wish: 2e6, made: 1e6, satisfaction: 0.5, charge: 0, capacity: 0, hot: undefined };

test('an outpost that always comes first does not hold the planet slot, nor is it read again each minute', async () => {
  const s = team(), read: string[] = [];
  let net = 2;
  const hands = { guiOpen: async () => false, cursor: async () => null, position: async () => ({ x: 0, y: 0 }), carried: async () => 0, changed: () => {},
    pole: async () => ({ name: 'substation', position: { x: 0, y: 0 }, network: net }),
    powerLook: async (_: unknown, plant?: (w: PowerWindow) => Promise<boolean>) => {
      if (!(await plant?.(s.w.window))) return s.w.window;
      read.push(`${net}@${s.w.tick}`);
      return { ...s.w.window, plant: net === 2 ? away : first };
    } } as unknown as UpkeepHands;
  const up = makeUpkeep({ memory: new Memory(), tick: async () => s.w.tick, hands, burn: burnOf(loadGameData()), boilerTeam: boardBoilerTeam(s.board, 'kit', async () => s.w.tick) });
  // the outpost's glance comes first each time, the main base's a minute later
  for (let t = 3600; t <= 3600 + PLANT_LOOK_TICKS + 7200; t += 7200) for (const n of [2, 1]) {
    net = n; s.w.tick = t + (n === 1 ? 3600 : 0); await up.step();
  }
  assert.deepEqual(read.map((r) => r[0]), ['2', '1', '2', '1'], read.join(' '));
  const main = read.filter((r) => r.startsWith('1@')).map((r) => Number(r.slice(2)));
  assert.ok(main[1]! - main[0]! <= PLANT_LOOK_TICKS + 3600, read.join(' '));
});

test('short now of an outpost leaves the daily limit of the main base alone', async () => {
  const board = new Board(memDir('plant-')), short = { ...none, power: true, short: true };
  const says = async (tick: number, outpost?: number) => (await board.plantSeen('nauvis', tick, DAY, { ...short, outpost })).power;
  assert.equal(await says(1000, 2), true);
  assert.equal(await says(19000), true);
  assert.equal(await says(19001, 2), false, 'once a game day for that outpost');
});
