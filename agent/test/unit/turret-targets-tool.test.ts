// turret_targets: the refusals, no click when the window already reads as asked, and what a model's call becomes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { turretTargetsTool, turretOf } from '../../src/turret-targets-tool.ts';
import { applyTargets, checkOrder, eachTurret, flightRefusal, summary, MAX_TARGETS, type TargetOptions, type TargetWindow, type Targets, type TurretResult } from '../../../rig/src/routines/turret-targets.ts';
import { Cancelled, stoppable } from '../../../rig/src/cancel.ts';
import { madeAChange } from '../../src/team.ts';

/** A turret window that behaves as measured: a pick goes into its slot, a right click empties one and the others stay. */
function fake(start: Targets) {
  const clicks: string[] = [];
  const s = { targets: [...start.targets], ignore_unprioritised: start.ignore_unprioritised };
  const w: TargetWindow = {
    read: async () => ({ targets: [...s.targets], ignore_unprioritised: s.ignore_unprioritised }),
    remove: async (i) => { clicks.push(`remove ${i}`); s.targets[i] = ''; while (s.targets.length && !s.targets.at(-1)) s.targets.pop(); },
    choose: async (i, n) => { clicks.push(`choose ${i} ${n}`); s.targets[i] = n; },
    tick: async () => { clicks.push('tick'); s.ignore_unprioritised = !s.ignore_unprioritised; },
  };
  return { w, clicks };
}
const want = { targets: ['big-metallic-asteroid', 'big-oxide-asteroid'], ignore_unprioritised: true };

test('a list that already matches takes no click', async () => {
  const f = fake(want);
  const r = await applyTargets(f.w, want);
  assert.deepEqual(f.clicks, []);
  assert.deepEqual(r, { was: want, now: want });
});

test('only what differs is clicked: right slots stay, extra ones are emptied from the end', async () => {
  const f = fake({ targets: ['big-metallic-asteroid', 'small-oxide-asteroid', 'big-oxide-asteroid'], ignore_unprioritised: false });
  const r = await applyTargets(f.w, want);
  assert.deepEqual(f.clicks, ['choose 1 big-oxide-asteroid', 'remove 2', 'tick']);
  assert.deepEqual(r.now, want);
});

test('a slot that does not take the name is a failure', async () => {
  const f = fake({ targets: [], ignore_unprioritised: false });
  f.w.choose = async () => {};
  await assert.rejects(applyTargets(f.w, want), /did not get into slot 1/);
});

test('a wrong name left by a failed choice is emptied, then the failure told', async () => {
  for (const throws of [false, true]) {
    const f = fake({ targets: [], ignore_unprioritised: false });
    const choose = f.w.choose;
    f.w.choose = async (i) => { await choose(i, 'small-metallic-asteroid'); if (throws) throw new Error('not found'); };
    await assert.rejects(applyTargets(f.w, want), /(did not get into slot 1|not found).*small-metallic-asteroid was emptied/);
    assert.deepEqual((await f.w.read()).targets, []);
  }
});

const names = (unknown: string[], type: string) => ({ bridge: { raw: async () => ({ ok: true, result: JSON.stringify({ unknown, type }) }) } }) as never;
const order = (turret: string, targets: string[], dryRun = false): TargetOptions => ({ turret, dryRun, want: { targets, ignore_unprioritised: true } });

test('too many targets are refused before anything', async () => {
  const many = Array.from({ length: MAX_TARGETS + 1 }, () => 'big-oxide-asteroid');
  assert.match((await checkOrder(names([], 'ammo-turret'), order('rocket-turret', many)))!, /at most 10/);
});

test('a change in flight is refused, a look is not', () => {
  assert.match(flightRefusal({ name: 'S', location: null }, false)!, /in flight/);
  assert.equal(flightRefusal({ name: 'S', location: null }, true), null);
  assert.equal(flightRefusal({ name: 'S', location: 'nauvis' }, false), null);
});

test('a summary names what failed and the turrets with no list', () => {
  const t = { turret: 'gun-turret', x: 1, y: 2 }, none = { targets: [], ignore_unprioritised: false };
  assert.deepEqual(summary(1, [{ ...t, was: none, now: none }], want, true).without_list, ['gun-turret at 1, 2']);
  const bad = summary(2, [{ ...t, reason: 'no window' }], want, false);
  assert.equal(bad.ok, false);
  assert.match(bad.reason!, /gun-turret at 1, 2: no window/);
});

test('after a stop the turrets not tried are not recorded', async () => {
  const stop = new AbortController(), done: TurretResult[] = [];
  const list = [1, 2, 3].map((x) => ({ name: 'gun-turret', x, y: 0 }));
  await stoppable(() => eachTurret(list, async () => true, async (t) => {
    stop.abort(new Cancelled('chat'));
    return { turret: t.name, x: t.x, y: t.y, reason: 'stopped' };
  }, done), { hands: {}, limitMs: 1000, signals: [stop.signal] });
  assert.deepEqual(done.map((t) => t.x), [1]);
});

test('the arguments of a call reach the routine; a bad one changes nothing', async () => {
  assert.deepEqual(turretOf('-9, 3.5'), { x: -9, y: 3.5 });
  assert.equal(turretOf('rocket-turret'), 'rocket-turret');
  const got: TargetOptions[] = [];
  const t = turretTargetsTool((async (_h: never, o: TargetOptions) => { got.push(o); return { ok: true }; }) as never);
  const h = { looks: { changed() {} } } as never;
  const bad = await t.run(h, { platform: 'S', turret: 'rocket-turret', targets: 'x', ignore_unprioritised: true, dry_run: false });
  assert.equal(bad.ok, false);
  assert.equal(got.length, 0);
  await t.run(h, { platform: ' S ', turret: 'rocket-turret', targets: [' big-oxide-asteroid'], ignore_unprioritised: true, dry_run: false });
  await t.run(h, { platform: '', turret: '-9,3.5', targets: [], ignore_unprioritised: false, dry_run: true });
  assert.deepEqual(got, [
    { platform: 'S', turret: 'rocket-turret', dryRun: false, want: { targets: ['big-oxide-asteroid'], ignore_unprioritised: true } },
    { turret: { x: -9, y: 3.5 }, dryRun: true, want: { targets: [], ignore_unprioritised: false } },
  ]);
});

test('turret_targets is a changing tool; its dry run is not', () => {
  const call = (dry_run: boolean) => [
    { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'turret_targets', input: { dry_run } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '{"ok":true}' }] },
  ] as never;
  assert.equal(madeAChange(call(false)), true);
  assert.equal(madeAChange(call(true)), false);
});
