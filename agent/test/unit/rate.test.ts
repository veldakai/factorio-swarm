// Unit tests: the rate check (from the production look in Memory), its sustained form, and the production tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHEST_TICKS, type Chest } from '../../src/chests.ts';
import { rememberByHand } from '../../src/by-hand-tool.ts';
import { evaluate, latchOf, rateFrames, WANTED_TICKS, type Charter, type Goal } from '../../src/goals.ts';
import { defaultTools, gapReportTool, validateInput } from '../../src/tools.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';

const clock = (tick: number) => ({ tick, wall: 0 });
const rate = (perMinute: number, windowMinutes = 10, extra: Partial<Goal> = {}): Goal =>
  ({ id: 'r', title: 'r', kind: 'task', check: { kind: 'rate', item: 'iron-plate', perMinute, windowMinutes }, ...extra });
const charter = (g: Goal): Charter => ({ name: 'c', version: 1, text: 't', profile: {}, goals: [g] });
const seeP = (m: Memory, frame: string, rows: Record<string, number>, tick: number) =>
  m.remember(`production_${frame}`, 'me', { frame, rows: Object.entries(rows).map(([item, produced]) => ({ item, produced, consumed: 0 })) }, clock(tick));
const verdict = (g: Goal, m: Memory, tick: number, since?: Map<string, number>) => evaluate(charter(g), { memory: m, events: [], tick, since }).get('r')!;

test('rate: unknown while never looked at, naming the look and the frame', () => {
  const v = verdict(rate(30), new Memory(), 100);
  assert.equal(v.status, 'unknown');
  assert.equal(v.look, 'look_production 10m');
  assert.match(v.reason, /never looked at \(frame 10m\)/);
});

test('rate: a look of another frame does not count', () => {
  const m = new Memory();
  seeP(m, '1m', { 'iron-plate': 99 }, 100);
  assert.equal(verdict(rate(30), m, 100).status, 'unknown');
  assert.equal(verdict(rate(30, 1), m, 100).status, 'done');
});

test('rate: unknown when stale (naming age and frame), not done below, done at exactly the rate and above', () => {
  const m = new Memory();
  seeP(m, '10m', { 'iron-plate': 29.99 }, 0);
  const below = verdict(rate(30), m, 100);
  assert.equal(below.status, 'not_done');
  assert.match(below.reason, /29\.99 of 30 iron-plate per minute over 10 minutes/);
  seeP(m, '10m', { 'iron-plate': 30 }, 0);
  assert.equal(verdict(rate(30), m, 100).status, 'done'); // the boundary
  seeP(m, '10m', { 'iron-plate': 55 }, 0);
  assert.equal(verdict(rate(30), m, 100).status, 'done');
  const old = verdict(rate(30), m, 18000);
  assert.equal(old.status, 'done'); // exactly the window: still fresh
  const stale = verdict(rate(30), m, 18001);
  assert.equal(stale.status, 'unknown');
  assert.match(stale.reason, /18001 ticks old/);
  assert.equal(stale.look, 'look_production 10m');
});

/** What look_by_hand saw of n furnaces making the item, so many of them on full output. */
const furnaces = (m: Memory, n: number, full: number, tick: number, o: { output?: string; item?: string } = {}) =>
  rememberByHand(m, { left_top: { x: 0, y: 0 }, right_bottom: { x: 1000, y: 10 } }, Array.from({ length: n }, (_, i) => ({ name: 'stone-furnace', x: 2 * i + 1, y: 5, status: i < full ? 'full_output' : 'working', makes: [o.item ?? 'iron-plate'], inputs: 2, missing: [], ...(o.output ? { output: o.output } : {}) })), clock(tick));

// runtime/traces/20261224-050848: kit.model.jsonl line 3 (87 of 92 on full output, 06:09), kit.jsonl line 116 (114.91 of 450, 06:14)
test('rate: kit wanted 450 iron plates a minute while 87 of 92 furnaces stood on full output: not needed, until they work again', () => {
  const m = new Memory(), T = 100_000;
  seeP(m, '10m', { 'iron-plate': 114.91 }, T);
  assert.equal(verdict(rate(450), m, T).status, 'not_done');
  furnaces(m, 92, 87, T);
  m.invalidate('byhand'); // a tool placed something since: the furnaces stand as they stood
  assert.deepEqual(verdict(rate(450), m, T), { status: 'done', reason: 'not needed: 87 of 92 furnaces on full output; 114.91 of 450 iron-plate per minute over 10 minutes; possibly diluted: a line younger than 10 minutes shows only part of its rate in this frame (look_production 1m shows the last minute)' });
  assert.notEqual(verdict(rate(450, 10, { sustainMinutes: 30 }), m, T).status, 'done', 'nothing that uses plates was seen');
  assert.equal(verdict(rate(450), m, T + WANTED_TICKS).status, 'done', 'exactly ten minutes');
  seeP(m, '10m', { 'iron-plate': 114.91 }, T + WANTED_TICKS);
  assert.equal(verdict(rate(450), m, T + WANTED_TICKS + 1).status, 'not_done', 'the look is too old');
  furnaces(m, 92, 20, T + WANTED_TICKS + 1);
  assert.equal(verdict(rate(450), m, T + WANTED_TICKS + 1).status, 'not_done', 'they work again');
});

test('rate: half of the machines full is not the majority; furnaces of another item and those nothing empties say nothing', () => {
  const go = (n: number, full: number, o = {}) => { const m = new Memory(); seeP(m, '10m', { 'iron-plate': 1 }, 0); furnaces(m, n, full, 0, o); return verdict(rate(100), m, 0).status; };
  assert.deepEqual([go(10, 5), go(10, 6)], ['not_done', 'done']);
  assert.equal(go(10, 10, { item: 'copper-plate' }), 'not_done');
  assert.equal(go(10, 10, { output: 'output (iron-plate): nothing takes it away' }), 'not_done', 'the line is not finished');
});

test('rate: a newer hover of a machine counts instead of look_by_hand; one only hovered counts when it works', () => {
  const m = new Memory(), hover = (x: number, status: string, tick: number) => m.remember('at', `stone-furnace@${x},5`, { name: 'stone-furnace', type: 'furnace', position: { x, y: 5 }, status, recipe: 'iron-plate' }, clock(tick));
  hover(1, 'full_output', 0);
  assert.equal(verdict(rate(18), m, 0).status, 'unknown', 'nothing is known to empty it');
  furnaces(m, 3, 2, 10);
  assert.match(verdict(rate(50), m, 20).reason, /^not needed: 2 of 3 furnaces on full output$/);
  hover(1, 'working', 15);
  assert.equal(verdict(rate(50), m, 20).status, 'unknown');
});

/** What look_by_hand saw of other machines, each in a row of its own. */
const others = (m: Memory, row: number, list: { name: string; status: string; makes?: string[] }[]) =>
  rememberByHand(m, { left_top: { x: 0, y: row }, right_bottom: { x: 1000, y: row + 9 } }, list.map((x, i) => ({ x: 3 * i + 1, y: row + 5, makes: [], inputs: 2, missing: [], ...x })), clock(0));

test('rate: full furnaces that together could not make the rate do not meet it; exactly the rate does', () => {
  const go = (perMinute: number) => { const m = new Memory(); seeP(m, '10m', {}, 0); furnaces(m, 3, 3, 0); return verdict(rate(perMinute), m, 0).status; };
  assert.deepEqual([go(450), go(56.26), go(56.25)], ['not_done', 'not_done', 'done'], 'a stone furnace makes 18.75 a minute');
});

test('rate: furnaces that never smelted count as not full, and not for what could be made', () => {
  const go = (full: number, never: number, perMinute: number) => {
    const m = new Memory();
    seeP(m, '10m', { 'iron-plate': 5 }, 0);
    furnaces(m, full, full, 0);
    others(m, 20, Array.from({ length: never }, () => ({ name: 'stone-furnace', status: 'no_ingredients' })));
    return verdict(rate(perMinute), m, 0).status;
  };
  assert.deepEqual([go(20, 19, 450), go(20, 20, 300), go(20, 19, 300)], ['not_done', 'not_done', 'done']);
});

test('rate: drills on a full belt meet it only when what uses the ore is seen supplied', () => {
  const go = (users: { name: string; status: string; makes?: string[] }[]) => {
    const m = new Memory(), g: Goal = { ...rate(120), check: { kind: 'rate', item: 'iron-ore', perMinute: 120, windowMinutes: 10 } };
    seeP(m, '10m', { 'iron-ore': 0 }, 0);
    others(m, 20, Array.from({ length: 4 }, () => ({ name: 'electric-mining-drill', status: 'waiting_for_space_in_destination', makes: ['iron-ore'] })));
    others(m, 40, users);
    return verdict(g, m, 0).status;
  };
  assert.equal(go([]), 'not_done', 'the belt may end nowhere');
  assert.equal(go([{ name: 'stone-furnace', status: 'working', makes: ['iron-plate'] }]), 'done');
  assert.equal(go([{ name: 'stone-furnace', status: 'working', makes: ['iron-plate'] }, { name: 'stone-furnace', status: 'no_ingredients' }]), 'not_done');
});

test('rate: a goal that must hold is met by full furnaces only while what uses the plates is seen supplied', () => {
  const go = (users: { name: string; status: string; makes?: string[] }[], chest = 0) => {
    const m = new Memory();
    seeP(m, '10m', { 'iron-plate': 5 }, 0);
    furnaces(m, 10, 9, 0);
    others(m, 20, users);
    if (chest) m.remember('at', 'steel-chest@1,99', { name: 'steel-chest', type: 'container', position: { x: 1, y: 99 }, contents: [{ name: 'iron-plate', count: chest }] }, clock(0));
    return verdict(rate(100, 10, { sustainMinutes: 30 }), m, 0).status;
  };
  const gears = (status: string) => ({ name: 'assembling-machine-1', status, makes: ['iron-gear-wheel'] });
  assert.deepEqual([go([]), go([gears('working'), gears('full_output')]), go([gears('working'), gears('item_ingredient_shortage')])], ['not_done', 'done', 'not_done']);
  assert.equal(go([{ name: 'assembling-machine-1', status: 'item_ingredient_shortage', makes: ['copper-cable'] }]), 'not_done', 'it uses no iron');
  assert.deepEqual([go([], 3000), go([], 3001)], ['not_done', 'done'], 'more than 30 minutes of it in chests');
});

test('rate: full furnaces do not meet a goal while a machine they feed is seen waiting for the plates; one that has them, or no power, does not speak against it', () => {
  const go = (users: { name: string; status: string; makes?: string[] }[]) => {
    const m = new Memory();
    seeP(m, '10m', { 'iron-plate': 5 }, 0);
    furnaces(m, 3, 3, 0);
    others(m, 20, users);
    return verdict(rate(50), m, 0).status;
  };
  const gears = (status: string) => ({ name: 'assembling-machine-1', status, makes: ['iron-gear-wheel'] });
  assert.deepEqual([go([]), go([gears('working')]), go([gears('no_power')])], ['done', 'done', 'done']);
  assert.deepEqual([go([gears('item_ingredient_shortage')]), go([gears('working'), gears('no_ingredients')])], ['not_done', 'not_done']);
  assert.equal(go([{ name: 'assembling-machine-1', status: 'item_ingredient_shortage', makes: ['copper-cable'] }]), 'done', 'it waits for copper');
});

test('rate: a machine that waits for something else while the plates lie in it is supplied, and a furnace that never smelted uses no plates', () => {
  const go = (inside: string, never = 0) => {
    const m = new Memory();
    seeP(m, '10m', { 'iron-plate': 5 }, 0);
    furnaces(m, 10, 9, 0);
    m.remember('at', 'assembling-machine-1@1,99', { name: 'assembling-machine-1', type: 'assembling-machine', position: { x: 1, y: 99 }, recipe: 'electronic-circuit', status: 'item_ingredient_shortage', contents: [{ name: inside, count: 4 }] }, clock(0));
    others(m, 20, Array.from({ length: never }, () => ({ name: 'stone-furnace', status: 'no_ingredients' })));
    return verdict(rate(100, 10, { sustainMinutes: 30 }), m, 0).status;
  };
  assert.deepEqual([go('iron-plate'), go('copper-cable')], ['done', 'not_done']);
  assert.equal(go('iron-plate', 1), 'done', 'it may be meant to make them');
});

test('rate: a chest look that a tool marked stale since does not count as store', () => {
  const m = new Memory();
  seeP(m, '10m', { 'iron-plate': 5 }, 0);
  m.remember('at', 'steel-chest@1,0', { name: 'steel-chest', type: 'container', position: { x: 1, y: 0 }, contents: [{ name: 'iron-plate', count: 4000 }] }, clock(0));
  assert.equal(verdict(rate(30), m, 0).status, 'done');
  m.invalidate('at');
  assert.equal(verdict(rate(30), m, 0).status, 'not_done');
});

test('rate: 19,000 red packs in store and 30 a minute wanted: not needed; exactly 30 minutes of it, or an old look, does not do', () => {
  const m = new Memory(), red: Goal = { ...rate(30, 1), check: { kind: 'rate', item: 'automation-science-pack', perMinute: 30, windowMinutes: 1 } };
  const chest = (x: number, count: number) => m.remember('at', `steel-chest@${x},0`, { name: 'steel-chest', type: 'container', position: { x, y: 0 }, contents: [{ name: 'automation-science-pack', count }] }, clock(0));
  seeP(m, '1m', { 'automation-science-pack': 4 }, 0);
  chest(1, 900);
  assert.equal(verdict(red, m, 0).status, 'not_done');
  chest(2, 18_100);
  assert.match(verdict(red, m, 0).reason, /^not needed: 19000 automation-science-pack in the team's chests, more than 30 minutes of its use; 4 of 30 /);
  assert.equal(verdict(red, m, CHEST_TICKS).status, 'done');
  assert.notEqual(verdict(red, m, CHEST_TICKS + 1).status, 'done');
});

test('a teammate looked into a chest with 5,000 red packs: the rate goal and a stock goal of this agent are not needed; 30 minutes of what is really used is the line', () => {
  const RED = 'automation-science-pack', m = new Memory(), red: Goal = { ...rate(60, 10), check: { kind: 'rate', item: RED, perMinute: 60, windowMinutes: 10 } };
  const stock: Goal = { ...rate(1), check: { kind: 'state', is: 'holds_item', entity: ['iron-chest', 'steel-chest'], item: RED, min: 1000, count: 2 } };
  const mate = (count: number, tick = 0) => [{ name: 'steel-chest', x: 50, y: 9, items: { [RED]: count }, tick }];
  const read = (g: Goal, chests: ReturnType<typeof mate> | undefined, tick = 0) => evaluate(charter(g), { memory: m, events: [], tick, ...(chests ? { chests } : {}) }).get('r')!;
  assert.equal(read(red, undefined).status, 'unknown', 'nobody has looked');
  assert.match(read(red, mate(5000)).reason, /^not needed: 5000 automation-science-pack in the team's chests/);
  assert.equal(read(red, mate(5000)).status, 'done');
  assert.deepEqual([read(red, mate(1800)).status, read(red, mate(1801)).status], ['unknown', 'done'], 'exactly 30 minutes is not more');
  assert.notEqual(read(red, mate(5000), CHEST_TICKS + 1).status, 'done', 'an old look');
  assert.equal(read(stock, mate(5000)).status, 'unknown', 'how much of it is used was never seen');
  m.remember('production_1h', 'me', { frame: '1h', rows: [{ item: RED, produced: 10, consumed: 20 }] }, clock(0));
  assert.deepEqual([read(stock, mate(1999)).status, read(stock, mate(2000)).status], ['unknown', 'done'], 'the amount the goal asks for lies there, in whatever chest');
  m.remember('production_10m', 'me', { frame: '10m', rows: [{ item: RED, produced: 10, consumed: 200 }] }, clock(0));
  assert.deepEqual([read(red, mate(6000)).status, read(red, mate(6001)).status], ['not_done', 'done'], 'the labs use 200 a minute');
  assert.equal(read(stock, mate(5000)).status, 'unknown', 'it lasts 25 minutes');
  const gun: Goal = { ...rate(1), check: { kind: 'state', is: 'holds_item', entity: 'gun-turret', item: RED, min: 1, count: 1 } };
  assert.notEqual(read(gun, mate(9000)).status, 'done', 'a goal about a machine is not a stock goal');
});

test('a stock shrinks by its use since the look, chest by chest; a chest that feeds a machine is no stock, but packs are', () => {
  const RED = 'automation-science-pack', m = new Memory(), min = 3600;
  const read = (item: string, chests: Chest[]) => evaluate(charter({ ...rate(60, 10), check: { kind: 'rate', item, perMinute: 60, windowMinutes: 10 } }), { memory: m, events: [], tick: 100 * min, chests }).get('r')!;
  const chest = (item: string, count: number, minutes: number, x = 1, feeds = false): Chest => ({ name: 'steel-chest', x, y: 9, items: { [item]: count }, tick: (100 - minutes) * min, ...(feeds ? { feeds: true as const } : {}) });
  assert.equal(read(RED, [chest(RED, 1801, 0)]).status, 'done');
  assert.notEqual(read(RED, [chest(RED, 1801, 15)]).status, 'done', '900 of them are used by now');
  assert.deepEqual([2700, 2701].map((n) => read(RED, [chest(RED, n, 15)]).status), ['unknown', 'done']);
  assert.match(read(RED, [chest(RED, 2701, 15)]).reason, /^not needed: 2701 automation-science-pack in the team's chests when looked at, about 1801 now, more than 30 minutes of its use$/);
  assert.equal(read(RED, [chest(RED, 1801, 0), chest(RED, 100, 15, 2)]).status, 'done', 'an empty chest takes nothing from another');
  assert.deepEqual([false, true].map((f) => read('coal', [chest('coal', 5000, 0, 1, f)]).status), ['done', 'unknown'], 'coal that feeds a machine');
  assert.equal(read(RED, [chest(RED, 5000, 0, 1, true)]).status, 'done', 'packs that feed the labs');
});

test('rate: an item the window does not list was not made: not done, with zero', () => {
  const m = new Memory();
  seeP(m, '10m', { 'copper-plate': 40 }, 0);
  const v = verdict(rate(30), m, 10);
  assert.equal(v.status, 'not_done');
  assert.match(v.reason, /^0 of 30/);
});

test('rate: unknown unmeasurable window over an hour; windows round up to a frame', () => {
  const m = new Memory();
  assert.match(verdict(rate(30, 61), m, 0).reason, /at most 60 minutes/);
  seeP(m, '1h', { 'iron-plate': 31 }, 0);
  assert.equal(verdict(rate(30, 30), m, 0).status, 'done'); // 30 minutes is covered by the hour frame
  assert.deepEqual(rateFrames(charter(rate(30, 30))), ['1h']);
  assert.deepEqual(rateFrames(charter(rate(30, 61))), []);
});

test('rate: final, not latched: it must be looked at again before a run is called complete', () => {
  assert.equal(latchOf({ kind: 'rate', item: 'x', perMinute: 1, windowMinutes: 1 }), 'final');
});

const seeHist = (m: Memory, frame: string, looks: [number, number][]) => { // [tick, produced]
  const h = looks.map(([tick, produced]) => ({ tick, rows: [{ item: 'iron-plate', produced, consumed: 0 }] }));
  m.remember(`production_${frame}`, 'history', h, clock(looks.at(-1)![0]));
  const [tick, produced] = looks.at(-1)!;
  seeP(m, frame, { 'iron-plate': produced }, tick);
};

test('rate sustained: two fresh looks a frame apart, both on target, cover two frames', () => {
  const g = rate(30, 1, { sustainMinutes: 2 });
  const m = new Memory();
  seeHist(m, '1m', [[0, 40]]);
  const one = verdict(g, m, 0);
  assert.equal(one.status, 'not_done'); // one look covers one minute
  assert.match(one.reason, /for 1\.0 of 2 game minutes/);
  assert.equal(one.look, 'look_production 1m');
  seeHist(m, '1m', [[0, 40], [3600, 40]]);
  assert.equal(verdict(g, m, 3600).status, 'done'); // exactly a frame apart: the boundary
  seeHist(m, '1m', [[0, 40], [3500, 40]]);
  assert.equal(verdict(g, m, 3500).status, 'not_done'); // closer than a frame cover less
  seeHist(m, '1m', [[0, 40], [3961, 40]]);
  assert.equal(verdict(g, m, 3961).status, 'not_done'); // more than a frame (and its slack) apart leaves a gap nobody saw
  seeHist(m, '1m', [[0, 40], [3960, 40]]);
  assert.equal(verdict(g, m, 3960).status, 'done'); // exactly the slack
});

test('rate sustained: a look below target restarts it, a stale newest look is unknown, an old on-target look does not count', () => {
  const g = rate(30, 1, { sustainMinutes: 3 });
  const m = new Memory();
  seeHist(m, '1m', [[0, 40], [3600, 10], [7200, 40]]);
  assert.equal(verdict(g, m, 7200).status, 'not_done'); // the dip in the middle cut the run
  seeHist(m, '1m', [[0, 40], [3600, 40], [7200, 40]]);
  assert.equal(verdict(g, m, 7200).status, 'done');
  assert.equal(verdict(g, m, 7200 + 7201).status, 'unknown');
  seeHist(m, '1m', [[0, 40], [3600, 40], [7200, 10]]);
  assert.equal(verdict(g, m, 7200).status, 'not_done');
});

test('rate: a low number in a long frame says it may be diluted when the line is younger than the frame', () => {
  const m = new Memory();
  seeHist(m, '10m', [[0, 0]]);
  const none = verdict(rate(30), m, 0);
  assert.equal(none.status, 'not_done');
  assert.match(none.reason, /possibly diluted/); // never seen flowing
  seeHist(m, '10m', [[0, 0], [600, 12]]);
  assert.match(verdict(rate(30), m, 600).reason, /first seen 0 s ago/);
  seeHist(m, '10m', [[0, 12], [36000, 12]]);
  assert.doesNotMatch(verdict(rate(30), m, 36000).reason, /diluted/); // seen for the whole frame: the number is real
  seeHist(m, '1m', [[0, 12]]);
  assert.doesNotMatch(verdict(rate(30, 1), m, 0).reason, /diluted/); // the shortest frame is not diluted
});

test('look_production tool: schema, frame enum, rates as two maps, nothing else', async () => {
  const t = defaultTools().get('look_production')!;
  assert.equal(validateInput(t.input_schema, { frame: '10m' }), null);
  assert.match(validateInput(t.input_schema, { frame: '5s' })!, /one of 1m, 10m, 1h/);
  assert.match(validateInput(t.input_schema, {})!, /missing "frame"/);
  const { hands, calls } = fakeHands();
  const r: any = await t.run(hands, { frame: '10m' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.produced_per_minute, { 'iron-plate': 30, 'iron-ore': 32 });
  assert.deepEqual(r.consumed_per_minute, { 'iron-plate': 12, 'iron-ore': 30 });
  assert.deepEqual(Object.keys(r).sort(), ['age_ticks', 'consumed_per_minute', 'frame', 'ok', 'produced_per_minute', 'remembered', 'seen_at_tick']);
  assert.deepEqual(calls[0], ['looks.production', '10m', { refresh: undefined }]);
  const looks: any = { production: async () => ({ ok: true, value: { frame: '1m', rows: [] }, remembered: false, age_ticks: 0, seen_at_tick: 1 }) };
  const none: any = await t.run({ ...fakeHands().hands, looks }, { frame: '1m' });
  assert.equal(none.nothing, 'nothing was made or used here in the last 1m');
});

test('gap_report: names the first short item whose inputs are fine, and the inputs that were never measured', async () => {
  const { hands, memory } = fakeHands({ self: async () => ({ tick: 100 }) });
  // gears short while plates are fine: the gear machines are the bottleneck
  seeP(memory, '10m', { 'iron-gear-wheel': 10, 'iron-plate': 200, 'iron-ore': 200 }, 90);
  const run = (input: Record<string, unknown>) => gapReportTool().run(hands, input) as Promise<any>;
  const a = await run({ item: 'iron-gear-wheel', per_minute: 30 });
  assert.equal(a.ok, true);
  assert.equal(a.goals[0].on_target, false);
  assert.equal(a.goals[0].bottlenecks[0].item, 'iron-gear-wheel');
  assert.equal(a.goals[0].measured_per_minute, 10);
  assert.deepEqual(a.goals[0].unmeasured, []);
  // gears and plates short, ore never measured: look at the ore
  seeP(memory, '10m', { 'iron-gear-wheel': 10, 'iron-plate': 20 }, 90);
  const b = await run({ item: 'iron-gear-wheel', per_minute: 30 });
  assert.deepEqual(b.goals[0].bottlenecks, []);
  assert.deepEqual(b.goals[0].unmeasured, ['iron-ore']);
  // 29 of 30 is not on target (the charter's rule is at least the target)
  seeP(memory, '10m', { 'iron-gear-wheel': 29, 'iron-plate': 60 }, 90);
  assert.equal((await run({ item: 'iron-gear-wheel', per_minute: 30 })).goals[0].on_target, false);
  // on target
  seeP(memory, '10m', { 'iron-gear-wheel': 30, 'iron-plate': 60 }, 90);
  assert.equal((await run({ item: 'iron-gear-wheel', per_minute: 30 })).goals[0].on_target, true);
});

test('gap_report: with no fresh look it says which look to make; without goals or per_minute it refuses', async () => {
  const { hands, memory } = fakeHands({ self: async () => ({ tick: 100000 }) });
  const run = (input: Record<string, unknown>, goals?: () => any[]) => gapReportTool(goals).run(hands, input) as Promise<any>;
  const never = await run({ item: 'iron-gear-wheel', per_minute: 30 });
  assert.equal(never.goals[0].look, 'look_production 10m');
  seeP(memory, '10m', { 'iron-gear-wheel': 10 }, 0);
  const old = await run({ item: 'iron-gear-wheel', per_minute: 30 });
  assert.match(old.goals[0].reason, /ticks old/);
  assert.equal((await run({})).ok, false);
  assert.equal((await run({ item: 'iron-gear-wheel' })).ok, false);
  const fromCharter = await run({}, () => [{ kind: 'rate', item: 'iron-gear-wheel', perMinute: 30, windowMinutes: 1 }]);
  assert.equal(fromCharter.goals[0].frame, '1m');
  seeP(memory, '10m', { 'iron-plate': 1 }, 99990);
  const bad = await run({ item: 'no-such-item', per_minute: 3 });
  assert.equal(bad.ok, true);
  assert.match(bad.goals[0].reason, /cannot plan/);
});
