// Losses whose spot is taken or does not take them are closed; other refusals are two agents' tries, a rest and one more.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { LossRead } from '../../../rig/src/losses.ts';
import type { LossBook } from '../../src/board.ts';
import { claimGroup, noteLosses, noteRefusals, QUIET_MS, TRY_REST_MS, type Loss } from '../../src/losses.ts';

const loss = (name: string, x: number, y: number): Loss => ({ name, kind: name === 'gun-turret' ? 'ammo-turret' : 'mining-drill', x, y, tick: 100, at: 0, direction: 0 });
/** The 7 turrets and the drill of the running game. */
const eight = (): Loss[] => [loss('gun-turret', -1, -74), ...[0, 1, 2, 3, 4, 5].map((n) => loss('gun-turret', -245, n * 2)), loss('electric-mining-drill', 10.5, 10.5)];
const standing = [{ name: 'gun-turret', x: 0, y: -74 }, ...[0, 1, 2, 3, 4, 5].map((n) => ({ name: 'gun-turret', x: -244, y: n * 2 })), { name: 'electric-mining-drill', x: 11.5, y: 10.5 }];
const book = (list: Loss[]): LossBook => ({ now: QUIET_MS, list, hot: [], removals: [], turrets: [], assault: [], anchors: [], absent: () => false });
const read: LossRead = { tick: 1000, position: { x: 0, y: 0 }, lost: [], hot: [], places: [] };
const look = (entities: { name: string; x: number; y: number }[], tick: number) => {
  const m = new Memory();
  m.remember('around', 'a', { entities: entities.map(({ name, x, y }) => ({ name, position: { x, y } })) }, { tick, wall: 0 });
  return m;
};

test('a look that shows the same things a tile over closes all eight; a real loss is still offered', () => {
  const b = book([...eight(), loss('gun-turret', 50, 50)]);
  noteLosses(b, read, look([...standing, { name: 'gun-turret', x: 52, y: 50 }], 200)); // the last one is only a neighbour
  assert.deepEqual(b.list.filter((l) => l.done).length, 8);
  assert.equal(b.list[0]!.closed, 'replaced by gun-turret at 0,-74');
  assert.equal(b.list[7]!.closed, 'replaced by electric-mining-drill at 11.5,10.5');
  assert.deepEqual(claimGroup(b, 'mira', { x: 0, y: 0 })?.map((l) => [l.x, l.y]), [[50, 50]]);
});

test('a look from before the loss closes nothing', () => {
  const b = book(eight());
  noteLosses(b, read, look(standing, 100));
  assert.ok(b.list.every((l) => !l.done));
});

test('the refusal of build_plan says why: replaced, built over, not possible', () => {
  const b = book(eight());
  const reasons = ['gun-turret at 0, -74 in the way', 'stone-furnace at -244, 0 in the way', 'water in the way'];
  noteRefusals(b, 'mira', [...reasons.map((reason, i) => ({ loss: b.list[i]!, reason })), { loss: b.list[7]!, reason: 'no ore under it that this drill mines', free: true }]);
  assert.deepEqual([0, 1, 2, 7].map((i) => b.list[i]!.closed), ['replaced by gun-turret at 0,-74', 'built over by stone-furnace at -244,0', 'not possible: water in the way', 'not possible: no ore under it that this drill mines']);
});

test('two agents fail, it rests 30 minutes, one more try, then it is offered no more', () => {
  const b = book([loss('gun-turret', 0, 0)]);
  const fail = (agent: string) => noteRefusals(b, agent, [{ loss: b.list[0]!, reason: 'the game does not allow it there' }]);
  const offered = (agent: string) => !!claimGroup(b, agent, { x: 0, y: 0 });
  fail('mira'); fail('mira');
  assert.ok(offered('kit'));
  fail('kit');
  b.now += TRY_REST_MS - 1;
  assert.ok(!offered('mira'));
  b.now += 1;
  assert.ok(offered('mira'));
  fail('mira');
  b.now += TRY_REST_MS;
  assert.ok(!offered('kit') && b.list[0]!.left && !b.list[0]!.done);
});

const remnants = (name: string, x: number, y: number, type?: string) => {
  const m = new Memory();
  m.remember('around', 'a', { entities: [{ name, ...(type ? { type } : {}), position: { x, y } }] }, { tick: 200, wall: 0 });
  return m;
};

test('the wreck of the thing itself closes nothing, by name or by type; a storage tank is a building', () => {
  for (const m of [remnants('transport-belt-remnants', 0.5, 0.5, 'corpse'), remnants('transport-belt-remnants', 0.5, 0.5), remnants('wreck-of-a-mod', 0.5, 0.5, 'corpse')]) {
    const b = book([{ ...loss('transport-belt', 0.5, 0.5), kind: 'transport-belt' }]);
    noteLosses(b, read, m);
    assert.ok(!b.list[0]!.done);
  }
  const b = book([loss('gun-turret', 0, 0)]);
  noteLosses(b, read, remnants('storage-tank', 0.5, 0.5, 'storage-tank'));
  assert.match(b.list[0]!.closed!, /built over by storage-tank/);
});

test('a passing reason, known or not, is no try: the loss rests 2, 10, then 30 minutes and is never given up', () => {
  const reasons = [
    'no gun-turret left in the bag', 'no place found from which it can be clicked', 'not reached', 'stuck', 'mira stands on the spot', 'character in the way',
    'small-biter at 0, 0 in the way', 'uncharted', 'you are dead: waiting to respawn', 'recipe iron-gear-wheel is not researched',
    'stands, but its recipe was not set: not in game view', 'no ore under it that this drill mines', 'something nobody has heard of',
  ];
  for (const reason of reasons) {
    const b = book([loss('gun-turret', 0, 0)]);
    const offered = () => !!claimGroup(b, 'kit', { x: 0, y: 0 });
    for (const [n, wait] of [2, 10, 30, 30].entries()) {
      noteRefusals(b, n % 2 ? 'kit' : 'mira', [{ loss: b.list[0]!, reason }]);
      b.now += wait * 60_000 - 1;
      assert.ok(!offered(), `${reason}: ${wait} min`);
      b.now += 1;
      assert.ok(offered(), reason);
    }
    assert.ok(!b.list[0]!.tried && !b.list[0]!.left && !b.list[0]!.done, reason);
  }
});

test('a resting loss does not hold back a new one beside it', () => {
  const b = book([loss('gun-turret', 0, 0), loss('gun-turret', 3, 0)]);
  noteRefusals(b, 'mira', [{ loss: b.list[0]!, reason: 'stuck' }]);
  assert.deepEqual(claimGroup(b, 'kit', { x: 0, y: 0 })?.map((l) => l.x), [3]);
});

test('a loss given up comes back when the same place is destroyed again', () => {
  const b = book([{ ...loss('gun-turret', 0, 0), left: true, tried: ['mira', 'kit'] }]);
  const again = (tick: number) => noteLosses(b, { ...read, lost: [{ name: 'gun-turret', kind: 'ammo-turret', x: 0, y: 0, tick }] }, new Memory());
  again(100); // the same alert
  assert.ok(b.list[0]!.left);
  again(300);
  assert.ok(!b.list[0]!.left && !b.list[0]!.tried && b.list.length === 1);
});
