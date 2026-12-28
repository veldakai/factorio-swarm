// ship_wait: how a stop's conditions read in words, what an edit makes of them, and what the tool refuses before any click.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupsOf, planEdit, sameConditions, stopText, type WaitEdit } from '../../src/routines/ship-wait.ts';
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
