// ship_request and silo_auto as a model calls them: loose arguments reach the routine, a wrong one changes nothing, looks are no work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onOff, shipRequestTool, siloAutoTool } from '../../src/ship-request-tool.ts';
import { planEdit } from '../../../rig/src/routines/ship-wait.ts';
import { onlyLooked } from '../../src/team.ts';
import { validateInput } from '../../src/tools.ts';

const hands = { looks: { changed: () => {} } } as any;
const got: any[] = [];
const run = (async (_h: unknown, o: unknown) => { got.push(o); return { ok: true }; }) as never;

test('a request: numbers as text pass, a missing count is never read as 0', async () => {
  const t = shipRequestTool(run), i = { platform: '', item: ' coal ', count: '1000', from: 'vulcanus', smallest_load: '0' };
  assert.equal((await t.run(hands, i, {} as never) as any).ok, true);
  assert.deepEqual(got.pop(), { platform: undefined, item: 'coal', count: 1000, from: 'vulcanus', least: 0 });
  for (const wrong of [{ count: '' }, { count: 'all' }, { count: -1 }, { smallest_load: 'few' }]) assert.match((await t.run(hands, { ...i, ...wrong }, {} as never) as any).reason, /must be a whole number.*nothing was changed/);
  assert.equal(got.length, 0);
});

test('the box: true, false and look in any spelling, nothing else', async () => {
  assert.deepEqual([true, 'ON', 'false', 'look', '', undefined, 'maybe'].map(onOff), [true, true, false, undefined, undefined, undefined, null]);
  const t = siloAutoTool(run);
  assert.match((await t.run(hands, { x: 1, y: 2, on: 'maybe' }, {} as never) as any).reason, /nothing was changed/);
  assert.equal((await t.run(hands, { x: '1', y: 2, on: 'true' }, {} as never) as any).ok, true);
  assert.deepEqual(got.pop(), { at: { x: 1, y: 2 }, on: true });
});

test('looking is no work', () => {
  const look = (name: string, input: Record<string, unknown>) => onlyLooked({ name, input });
  assert.deepEqual([look('ship_request', { item: ' ' }), look('ship_request', { item: 'coal' }), look('silo_auto', { on: 'look' }), look('silo_auto', { on: 'true' })], [true, false, true, false]);
  assert.deepEqual([{ start: true }, { start: 'true' }, { start: false }, { start: true, dry_run: true }].map((i) => look('platform_go', { stops: [], ...i })), [false, false, true, true]);
});

test('move reaches the routine only when true; a call without it is valid as before', async () => {
  const t = shipRequestTool(run), i = { platform: '', item: 'coal', count: 5, from: 'vulcanus', smallest_load: 0 };
  assert.equal(validateInput(t.input_schema, i), null);
  for (const [move, want] of [[true, true], ['true', true], [false, undefined], [undefined, undefined]] as const) {
    await t.run(hands, { ...i, move }, {} as never);
    assert.equal(got.pop().move, want);
  }
});

/** A plan whose Nauvis stop still waits for concrete; the fake ship_wait edits it as planEdit does. */
function plan(fault = '') {
  const item = (name: string, count: number) => ({ type: 'item_count', mode: 'and', item: name, sign: '≥', count });
  const stops = [{ planet: 'nauvis', conditions: [{ type: 'time', mode: 'and', ticks: 600 }, item('concrete', 1000), item('pipe', 5)] }, { planet: 'vulcanus', conditions: [item('concrete', 2)] }];
  /** The requests in the hub before the call: what the look sees. */
  const asked = [{ name: 'concrete', min: 1000, from: 'nauvis' }];
  const edits: unknown[] = [];
  const checks = { kind: async () => ({ unknown: true }), look: async () => ({ seen: { stops: structuredClone(stops), ship: { items: [], way: {}, sections: [{ on: true, manual: true, slots: asked }] } } }) } as never;
  const wait = (async (_h: unknown, o: any) => {
    if (fault) return { ok: false, reason: fault };
    edits.push(o.edit);
    const s = stops[o.edit.stop - 1]!, r = planEdit(s.conditions, o.edit) as { after: typeof s.conditions };
    s.conditions = r.after;
    return { ok: true };
  }) as never;
  return { stops, edits, checks, wait, asked };
}
const removing = (requests: unknown[]) => (async () => ({ ok: true, platform: 'Nirahiel', requests })) as never;
const gone = { platform: '', item: 'concrete', count: 0, from: 'nauvis', smallest_load: 0, move: false };

test('a removed request takes its wait out of the stop of that planet, and the answer shows the stops as they read then', async () => {
  const f = plan();
  // Still asked for from vulcanus: that stop keeps its wait.
  const r = await shipRequestTool(removing([{ item: 'concrete', count: 2, from: 'vulcanus' }]), f.checks, f.wait).run(hands, gone, {} as never) as any;
  assert.deepEqual(f.edits, [{ do: 'remove', stop: 1, group: 1, item: 'concrete', sign: '≥' }]);
  assert.deepEqual(r.waits, ['1. nauvis: group 1 [time 10 s and pipe ≥ 5]', '2. vulcanus: group 1 [concrete ≥ 2]']);
  assert.match(r.note, /no longer waits for concrete/);
});

test('a wait that could not be removed is said as still waited for, never as removed', async () => {
  const f = plan('the hub window did not open');
  const r = await shipRequestTool(removing([]), f.checks, f.wait).run(hands, gone, {} as never) as any;
  assert.match(r.note, /STILL WAITS for concrete at stop 1 group 1: the hub window did not open/);
  assert.equal(r.waits.length, 2);
});

test('setting or looking at a request leaves the plan alone', async () => {
  const f = plan(), t = shipRequestTool(removing([]), f.checks, f.wait);
  for (const i of [{ ...gone, count: 5 }, { ...gone, item: '' }]) await t.run(hands, i, {} as never);
  assert.deepEqual(f.edits, []);
});

const run_ = async (f: ReturnType<typeof plan>, i: Record<string, unknown>, requests: unknown[] = []) => await shipRequestTool(removing(requests), f.checks, f.wait).run(hands, { ...gone, ...i }, {} as never) as any;

test('a removal that left the ship paused is not ok, and LEFT PAUSED leads the answer', async () => {
  const f = plan();
  const wait = (async () => ({ ok: false, reason: 'LEFT PAUSED: Nirahiel was on automatic. x', line: 'LEFT PAUSED: Nirahiel', interrupted: 'attack' })) as never;
  const r = await shipRequestTool(removing([]), f.checks, wait).run(hands, gone, {} as never) as any;
  assert.deepEqual([r.ok, r.interrupted], [false, 'attack']);
  assert.match(r.reason, /^LEFT PAUSED/);
  assert.match(r.line, /^LEFT PAUSED/);
  const other = await shipRequestTool(removing([]), f.checks, plan('the hub window did not open').wait).run(hands, gone, {} as never) as any;
  assert.deepEqual([other.ok, other.reason], [true, 'the hub window did not open']);
});

test('magazine and thruster fluid waits are never taken out by a removed request', async () => {
  for (const name of ['firearm-magazine', 'thruster-fuel', 'thruster-oxidizer']) {
    const f = plan();
    f.stops[0]!.conditions.push({ type: 'item_count', mode: 'and', item: name, sign: '≥', count: 400 });
    f.asked[0]!.name = name;
    const r = await run_(f, { item: name });
    assert.deepEqual(f.edits, [], name);
    assert.match(r.note, new RegExp(`STILL WAITS for ${name} at stop 1 group 1: a safety wait`));
    assert.equal(r.next, undefined);
  }
});

test('only the stops of the old planet lose the wait; with no earlier request nothing is clicked', async () => {
  const f = plan();
  await run_(f, {});
  assert.deepEqual(f.edits, [{ do: 'remove', stop: 1, group: 1, item: 'concrete', sign: '≥' }]);
  const g = plan();
  g.asked.length = 0;
  const r = await run_(g, {});
  assert.deepEqual(g.edits, []);
  assert.match(r.note, /no request for concrete before, so no wait in the flight plan was touched/);
});

test('a lowered count says STILL WAITS and names the ship_wait set call', async () => {
  const f = plan(), r = await run_(f, { count: 200 }, [{ item: 'concrete', count: 200, from: 'nauvis' }]);
  assert.deepEqual(f.edits, []);
  assert.match(r.note, /STILL WAITS for 1000 concrete at stop 1 group 1/);
  assert.match(r.next, /^ship_wait .*"action":"set","stop":1,"group":1,"item":"concrete","comparator":">=","value":200/);
  assert.equal((await run_(plan(), { count: 2000 })).note, undefined);
});
