// ship_wait: how a stop's conditions read in words, what an edit makes of them, and what the tool refuses before any click.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLayout, type Layout } from '../../src/routines/platform-layout.ts';
import { editStop, floorFault, groupsOf, leftPaused, planEdit, sameConditions, stopText, type WaitEdit, type WaitWindow } from '../../src/routines/ship-wait.ts';
import type { Condition } from '../../src/routines/platform-go.ts';
import { waitEdit, shipWaitTool } from '../../../agent/src/ship-wait-tool.ts';
import { onlyLooked } from '../../../agent/src/team.ts';
import { schedulePart, type SchedulePane } from '../../src/layout.ts';

const item = (name: string, count: number, mode = 'and', sign = '≥'): Condition => ({ type: 'item_count', mode, item: name, sign, count });
const PLAN: Condition[] = [{ type: 'time', mode: 'and', ticks: 7200 }, item('firearm-magazine', 841), item('tungsten-plate', 500, 'or'), item('firearm-magazine', 400),
  { type: 'circuit', kind: 'fluid', mode: 'and', item: 'thruster-fuel', sign: '≥', count: 12000 }];
const edit = (e: Partial<WaitEdit>) => planEdit(PLAN, { do: 'set', stop: 1, group: 2, item: 'firearm-magazine', value: 700, ...e });
const after = (e: Partial<WaitEdit>) => { const r = edit(e); assert.ok('after' in r, JSON.stringify(r)); return stopText('vulcanus', r.after); };
const fault = (e: Partial<WaitEdit>) => { const r = edit(e); assert.ok('fault' in r); return r.fault; };

test('or begins a group; the text names groups, items, signs, numbers and seconds', () => {
  assert.equal(groupsOf(PLAN).length, 2);
  assert.equal(stopText('vulcanus', PLAN), 'vulcanus: group 1 [time 120 s and firearm-magazine ≥ 841] or group 2 [tungsten-plate ≥ 500 and firearm-magazine ≥ 400 and circuit thruster-fuel ≥ 12000]');
  assert.equal(stopText('nauvis', []), 'nauvis: no wait condition');
});

test('set changes the one condition of the group, add goes to the end', () => {
  assert.match(after({}), /firearm-magazine ≥ 841\] or group 2 \[tungsten-plate ≥ 500 and firearm-magazine ≥ 700 and/);
  assert.match(after({ group: 1, item: 'time', value: 60 }), /group 1 \[time 60 s/);
  assert.match(after({ do: 'add', item: 'calcite', value: 1000 }), /thruster-fuel ≥ 12000 and calcite ≥ 1000\]$/);
  assert.match(after({ do: 'add', group: 3, item: 'calcite', value: 1000 }), /12000\] or group 3 \[calcite ≥ 1000\]$/);
  assert.match(fault({ do: 'add', group: 1, item: 'calcite' }), /earlier group is not possible/);
  assert.match(fault({ do: 'add' }), /use set/);
  assert.match(fault({ group: 3 }), /no group 3/);
  assert.match(fault({ item: 'calcite' }), /no condition\(s\) on calcite/);
  assert.match(fault({ sign: '=' }), /no condition/);
  assert.match(fault({ value: 1.5 }), /whole number/);
});

test('remove keeps the groups apart when the first of a group goes, and never empties a stop', () => {
  assert.match(after({ do: 'remove', item: 'tungsten-plate' }), /841\] or group 2 \[firearm-magazine ≥ 400 and/);
  assert.match(after({ do: 'remove', group: 1, item: 'time' }), /^vulcanus: group 1 \[firearm-magazine ≥ 841\] or group 2/);
  const one = planEdit([item('calcite', 1)], { do: 'remove', stop: 1, group: 1, item: 'calcite' });
  assert.ok('fault' in one);
  assert.equal(sameConditions([item('a', 1, 'or')], [item('a', 1, 'and')]), true);
  assert.equal(sameConditions([item('a', 1), item('b', 1, 'or')], [item('a', 1), item('b', 1)]), false);
});

test('the tool reads its arguments and refuses before any click', async () => {
  const base = { action: 'set', stop: 2, group: 3, item: 'calcite', comparator: '>=', value: 1000 };
  assert.deepEqual(waitEdit(base), { edit: { do: 'set', stop: 2, group: 3, item: 'calcite', sign: '≥', value: 1000 } });
  assert.deepEqual(waitEdit({ action: 'look', stop: 0 }), {});
  for (const bad of [{ action: 'drop' }, { stop: 0 }, { item: '' }, { comparator: '>' }, { value: -1 }, { value: '' }]) assert.ok('fault' in waitEdit({ ...base, ...bad }), JSON.stringify(bad));
  const tool = shipWaitTool(async () => { throw new Error('ran'); });
  const r = await tool.run({} as never, { ...base, comparator: '>' }) as { ok: boolean; reason: string };
  assert.equal(r.ok, false);
  assert.match(r.reason, /nothing was changed/);
  assert.equal(onlyLooked({ name: 'ship_wait', input: { action: 'look' } }), true);
  assert.equal(onlyLooked({ name: 'ship_wait', input: { action: 'set' } }), false);
  assert.equal(onlyLooked({ name: 'ship_wait', input: { action: 'set', dry_run: true } }), true);
});

test('the cross of a condition is not the stop\'s remove button; a row at an edge without its parts is scrolled in', () => {
  const spot = (y: number) => ({ rect: { x: 0, y, w: 10, h: 10 }, free: true });
  const pane: SchedulePane = { automatic: spot(0), paused: spot(0), pane: { x: 0, y: 0, w: 250, h: 270 },
    stops: new Map([[0, { remove: spot(1), conditions: new Map([[1, { cross: spot(2) }], [2, { cross: spot(3), number: spot(4) }], [3, {}]]) }]]) };
  assert.deepEqual(schedulePart(pane, { stop: 0, condition: 2, part: 'cross' }), spot(3));
  assert.equal(schedulePart(pane, { stop: 0, condition: 3, part: 'number' }), 'down');
  assert.equal(schedulePart(pane, { stop: 0, condition: 1, part: 'number' }), 'up');
  assert.equal(schedulePart(pane, { stop: 0, condition: 2, part: 'time' }), null);
});

/** A hub window of two stops that does what the clicks say; each click and the thrust at it are recorded. */
function fakeWindow(o: { deaf?: boolean; eats?: 'cross' | 'add' } = {}) {
  const plan = { name: 'ship', current: 1, automatic: true, interrupts: 0, stops: [
    { planet: 'vulcanus', conditions: [item('calcite', 1000), item('tungsten-plate', 500)] },
    { planet: 'nauvis', conditions: [item('iron-plate', 200)] },
  ] };
  const clicks: string[] = [];
  let listed = '';
  const log = (what: string) => clicks.push(`${what} ${plan.automatic ? 'automatic' : 'paused'}`);
  const refuse = (why: string): never => { throw new Error(why); };
  const window: WaitWindow = {
    refuse,
    read: async () => structuredClone(plan),
    until: async (read, ok) => { const value = await read(); return { held: ok(value), value }; },
    press: async (part) => {
      if (typeof part === 'string') { log(part); plan.automatic = part === 'automatic'; return; }
      const name = part.part;
      log(name);
      if (name === o.eats) { plan.stops.pop(); return; }
      listed = name;
      if (name === 'mode') plan.stops[part.stop]!.conditions[(part as { condition: number }).condition]!.mode = 'or';
      if (name === 'cross') plan.stops[part.stop]!.conditions.splice((part as { condition: number }).condition, 1);
    },
    row: async (kind) => {
      log(`row ${kind}`);
      if (kind === 'conditions' && !o.deaf) plan.stops[0]!.conditions.push({ type: 'item_count', mode: 'and', sign: '<', count: 0 });
      if (kind === 'compare') plan.stops[0]!.conditions.at(-1)!.sign = '≥';
      listed = '';
    },
    number: async (n) => { log(`number ${listed}`); plan.stops[0]!.conditions.at(-1)!.count = n; },
    pick: async (name, press) => { await press(); log('pick'); plan.stops[0]!.conditions.at(-1)!.item = name; },
  };
  return { plan, clicks, window };
}
const run = async (f: ReturnType<typeof fakeWindow>, e: Partial<WaitEdit>) => {
  const was = structuredClone(f.plan), edit: WaitEdit = { do: 'add', stop: 1, group: 2, item: 'ice', value: 50, ...e }, state: Parameters<typeof editStop>[4] = { changed: false, held: false };
  const planned = planEdit(was.stops[0]!.conditions, edit);
  assert.ok('after' in planned);
  const error = await editStop(f.window, was, edit, planned, state).then(() => '', (x: Error) => x.message);
  return { error, state };
};

test('add pauses before the first edit click and sets automatic back after the read-back', async () => {
  const f = fakeWindow(), r = await run(f, {});
  assert.equal(r.error, '');
  assert.equal(f.clicks[0], 'paused automatic');
  assert.equal(f.clicks.at(-1), 'automatic paused');
  assert.ok(f.clicks.slice(1).every((c) => c.endsWith(' paused')), f.clicks.join(', '));
  assert.equal(f.plan.automatic, true);
  assert.equal(r.state.held, false);
});

test('a read-back that fails with the plan unchanged sets automatic back', async () => {
  const f = fakeWindow({ deaf: true }), r = await run(f, {});
  assert.match(r.error, /was not added/);
  assert.equal(f.plan.automatic, true);
  assert.deepEqual(r.state, { changed: false, held: false });
});

/** A window in which these buttons are not reached, as scheduleWindow says it. */
const unreachable = (...parts: string[]) => {
  const f = fakeWindow(), press = f.window.press;
  f.window.press = async (part) => {
    if (parts.includes(typeof part === 'string' ? part : part.part)) throw new Error('a button could not be reached');
    await press(part);
  };
  return f;
};
const REMOVE: Partial<WaitEdit> = { do: 'remove', group: 1, item: 'calcite' };

test('a button not reached after pausing: automatic is set back and the answer does not say LEFT PAUSED', async () => {
  const f = unreachable('cross'), r = await run(f, REMOVE);
  assert.equal(f.clicks.at(-1), 'automatic paused');
  assert.equal(f.plan.automatic, true);
  const res = leftPaused({ ok: false, platform: 'ship', reason: r.error }, r.state.held);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'a button could not be reached');
});

test('a restore that fails says LEFT PAUSED', async () => {
  const f = unreachable('cross', 'automatic'), r = await run(f, REMOVE);
  assert.equal(f.plan.automatic, false);
  assert.match(leftPaused({ ok: false, platform: 'ship', reason: r.error }, r.state.held).reason!, /^LEFT PAUSED: ship .*could not be reached/);
});

test('a half-made condition is not set flying', async () => {
  const f = unreachable('item'), r = await run(f, {});
  assert.match(r.error, /half changed/);
  assert.equal(f.plan.automatic, false);
  assert.equal(r.state.held, true);
});

test('a ship paused before the call stays paused, also when the edit fails', async () => {
  for (const f of [fakeWindow(), unreachable('cross')]) {
    f.plan.automatic = false;
    const r = await run(f, REMOVE);
    assert.equal(f.plan.automatic, false);
    assert.equal(r.state.held, false);
    assert.ok(f.clicks.every((c) => !c.startsWith('automatic ')), f.clicks.join(', '));
  }
});

test('a click that deletes a stop ends the call at once and names the loss', async () => {
  for (const [eats, e] of [['cross', { do: 'remove', group: 1, item: 'calcite' }], ['add', {}]] as const) {
    const f = fakeWindow({ eats }), r = await run(f, e);
    assert.match(r.error, /1 stops, before 2; lost or changed: 2\. nauvis: group 1 \[iron-plate ≥ 200\]\. It reads now: 1\. vulcanus/);
    assert.equal(f.clicks.at(-1), `${eats} paused`);
    assert.equal(r.state.held, true);
    assert.equal(r.state.plan?.length, 1);
  }
});

test('set pauses before the first edit click and sets automatic back after the read-back', async () => {
  const f = fakeWindow(), r = await run(f, { do: 'set', group: 1, item: 'tungsten-plate', value: 700 });
  assert.equal(r.error, '');
  assert.equal(f.clicks[0], 'paused automatic');
  assert.equal(f.clicks.at(-1), 'automatic paused');
  assert.ok(f.clicks.slice(1).every((c) => c.endsWith(' paused')), f.clicks.join(', '));
  assert.equal(f.plan.stops[0]!.conditions[1]!.count, 700);
  assert.equal(f.plan.automatic, true);
  assert.equal(r.state.held, false);
});

test('a pause that applies late, after the thrust still read automatic, is reported as LEFT PAUSED', async () => {
  const f = fakeWindow(), press = f.window.press;
  let late = async (): Promise<void> => {};
  f.window.press = async (part) => { if (part === 'paused') late = () => press(part); else await press(part); };
  const r = await run(f, {});
  assert.match(r.error, /did not move/);
  assert.equal(f.plan.automatic, true); // every read of the call saw automatic
  await late();
  assert.equal(f.plan.automatic, false);
  assert.equal(r.state.held, true);
  const res = leftPaused({ ok: false, platform: 'ship', reason: r.error, line: 'the plan' }, r.state.held);
  assert.match(res.reason!, /^LEFT PAUSED: ship /);
  assert.match(res.line!, /^LEFT PAUSED: ship /);
});

const SHIP = readLayout('cargo-ship') as Layout;
const fluids = (count: number): Condition[] => ['thruster-fuel', 'thruster-oxidizer'].map((n) => ({ type: 'circuit', kind: 'fluid', mode: 'and', item: n, sign: '≥', count }));
const mags = (count: number) => item('firearm-magazine', count);
const time: Condition = { type: 'time', mode: 'or', ticks: 72000 };
/** As platform_go writes a round trip of a wired cargo-ship: the latest time and the facts. */
const TRIP = [
  { planet: 'vulcanus', conditions: [{ ...time, mode: 'and' }, mags(400), ...fluids(6000), item('tungsten-plate', 500, 'or'), mags(400), ...fluids(6000)] },
  { planet: 'nauvis', conditions: [{ ...time, mode: 'and' }, mags(900), ...fluids(12000)] },
];
const floor = (e: Partial<WaitEdit>, stops = TRIP, ship: Layout | null = SHIP): string => {
  const full: WaitEdit = { do: 'set', stop: 1, group: 2, item: 'firearm-magazine', ...e }, r = planEdit(stops[full.stop - 1]!.conditions, full);
  assert.ok('after' in r, JSON.stringify(r));
  return floorFault(stops, full, r.after, ship);
};

test('floor: magazines lowered under the number of the leg are refused, at the number they are not', () => {
  assert.match(floor({ value: 399 }), /stop 1 \(vulcanus\), group 2.*firearm-magazine would fall to 399, at least 400 are needed.*ask the lead; or an order with the sentence "This once: go_anyway \.\.\." grants it$/);
  assert.equal(floor({ value: 400 }), '');
  assert.match(floor({ stop: 2, group: 1, value: 500 }), /nauvis.*fall to 500/);
});

test('floor: removing a fuel or magazine condition is refused', () => {
  assert.match(floor({ do: 'remove', item: 'thruster-fuel' }), /thruster-fuel would not be waited for, at least 6000/);
  assert.match(floor({ do: 'remove', group: 1, item: 'firearm-magazine' }), /firearm-magazine would not be waited for/);
  assert.match(floor({ item: 'thruster-oxidizer', value: 5999 }), /thruster-oxidizer would fall to 5999/);
});

test('floor: a new OR group without the floor is refused, also with magazines alone', () => {
  assert.match(floor({ do: 'add', group: 3, item: 'calcite', value: 1 }), /magazine would not be waited for.*thruster-fuel would not.*thruster-oxidizer would not/);
  assert.match(floor({ do: 'add', group: 3, value: 900 }), /thruster-fuel would not/);
});

test('floor: cargo inside a group that keeps it, and raising, are allowed; so is removing a whole group', () => {
  assert.equal(floor({ do: 'add', item: 'production-science-pack', value: 3000 }), '');
  assert.equal(floor({ value: 700 }), '');
  assert.equal(floor({ item: 'thruster-fuel', value: 9000 }), '');
  assert.equal(floor({ do: 'remove', item: 'tungsten-plate' }), '');
  // A plan already under the number can be raised towards it.
  const low = [{ planet: 'vulcanus', conditions: [mags(100), ...fluids(6000)] }, TRIP[1]!];
  assert.equal(floor({ group: 1, value: 200 }, low), '');
  assert.match(floor({ group: 1, value: 50 }, low), /fall to 50/);
});

test('floor: none where platform_go waits for none (a planet without supply); an unknown ship keeps the Vulcanus one', () => {
  const gleba = [{ planet: 'gleba', conditions: [mags(400), item('calcite', 5)] }, TRIP[1]!];
  assert.equal(floor({ group: 1, value: 1 }, gleba), '');
  assert.match(floor({ value: 399 }, TRIP, null), /fall to 399, at least 400/);
  assert.match(floor({ do: 'remove', item: 'thruster-fuel' }, TRIP, null), /thruster-fuel would not be waited for/);
  assert.equal(floor({ value: 400 }, TRIP, null), '');
});

test('the comparator forms a model writes, also escaped, map to the window signs', () => {
  const sign = (comparator: string) => (waitEdit({ action: 'add', stop: 3, group: 1, item: 'calcite', value: 600, comparator }) as { edit?: WaitEdit }).edit?.sign;
  for (const c of ['>=', '&gt;=', '&amp;gt;=', '≥', '=>', 'at_least']) assert.equal(sign(c), '≥', c);
  for (const c of ['<=', '&lt;=', '&amp;lt;=', '≤', '=<', 'at_most']) assert.equal(sign(c), '≤', c);
  for (const c of ['=', '==', 'equal']) assert.equal(sign(c), '=', c);
});

test('a refused group ends with the same call for the last group', async () => {
  const conditions: Condition[] = [1, 2, 3].map((n) => ({ type: 'item_count', mode: 'or', item: 'item-' + n, sign: '≥', count: n }));
  const planned = planEdit(conditions, { do: 'add', stop: 3, group: 1, item: 'calcite', value: 600 }) as { fault: string };
  const tool = shipWaitTool((async () => ({ ok: false, platform: 'Rex', reason: planned.fault })) as never);
  const r = await tool.run({ looks: { changed: () => {} }, self: async () => ({}) } as never, { platform: '', action: 'add', stop: 3, group: 1, item: 'calcite', comparator: '&gt;=', value: 600, dry_run: false }) as { reason: string };
  assert.ok(r.reason.endsWith('ship_wait {"platform":"Rex","action":"add","stop":3,"group":3,"item":"calcite","comparator":">=","value":600,"dry_run":false}'), r.reason);
});
