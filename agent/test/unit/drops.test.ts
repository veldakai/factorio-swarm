// The open step of a drop into pods: recorded, kept over a restart, shorter after a partial take, gone after a full one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { closeDrop, dropLines, podTaken, recordDrop } from '../../src/drops.ts';
import { orbitalTool } from '../../src/orbital-tool.ts';

const restarted = (m: Memory, surface: string): Memory => {
  const next = new Memory();
  next.restore(JSON.parse(JSON.stringify(m.snapshot())));
  next.moveTo(surface);
  return next;
};

test('recorded by the tool, merged, shown after a restart, reduced by a take, gone when all is taken', async () => {
  const m = new Memory();
  m.moveTo('gleba');
  const results = [{ substation: 50 }, { substation: 10, 'gun-turret': 5 }].map((sent) => ({ ok: true, planet: 'gleba', pods_near: { x: 0, y: 0 }, sent }));
  const t = orbitalTool(undefined, (async () => results.shift()) as never);
  const hands = { looks: { memory: m, changed: () => {} } } as never;
  await t.run(hands, { item: 'substation', count: 0 });
  await t.run(hands, { item: 'substation', count: 0 });
  const after = restarted(m, 'gleba');
  const [line] = dropLines(after);
  assert.match(line!, /^Open step of yours: your drop landed in pods near 0, 0 on gleba \(0 min ago\): 60 substation, 5 gun-turret\. Walk there and take_from cargo-pod-container;/);
  podTaken(after, 'iron-chest', { substation: 60 });
  podTaken(after, 'cargo-pod-container', { substation: 20, coal: 3 });
  assert.match(dropLines(after)[0]!, /: 40 substation, 5 gun-turret\./);
  podTaken(restarted(after, 'nauvis'), 'cargo-pod-container', { substation: 40 }); // a pod of another planet
  assert.equal(dropLines(after).length, 1);
  podTaken(after, 'cargo-pod-container', { substation: 40, 'gun-turret': 5 });
  assert.deepEqual(dropLines(restarted(after, 'gleba')), []);
});

test('a drop to a landing pad, a refused or a dry call records nothing; close by hand needs a reason', async () => {
  const m = new Memory();
  const results = [{ ok: true, planet: 'gleba', landing_pad: { x: 1, y: 1 }, sent: { coal: 1 } }, { ok: false, planet: 'gleba', sent: { coal: 1 } }, { ok: true, planet: 'gleba' }];
  const t = orbitalTool(undefined, (async () => results.shift()) as never);
  const hands = { looks: { memory: m, changed: () => {} } } as never;
  for (let i = 0; i < 3; i++) await t.run(hands, { item: 'coal', count: 0 });
  assert.deepEqual(dropLines(m), []);
  recordDrop(m, 'gleba', null, { coal: 1 });
  assert.equal((await t.run(hands, { close: 'gleba' })).ok, false);
  assert.equal(dropLines(m).length, 1);
  assert.equal((await t.run(hands, { close: 'gleba: a teammate took them' })).ok, true);
  assert.deepEqual(dropLines(m), []);
  assert.equal(closeDrop(m, 'gleba'), false);
});

const hands = (m: Memory) => ({ looks: { memory: m, changed: () => {} } }) as never;
const dropping = (r: object) => orbitalTool(undefined, (async () => r) as never);

test('recorded only on the planet of the drop or on a platform', async () => {
  const t = dropping({ ok: true, planet: 'gleba', sent: { coal: 1 } });
  for (const [surface, open] of [['nauvis', 0], ['gleba', 1], ['platform-2', 1]] as const) {
    const m = new Memory();
    m.moveTo(surface);
    await t.run(hands(m), { item: 'coal', count: 0 });
    assert.equal(dropLines(m).length, open, surface);
  }
});

test('a partly failed drop records what left the drop slots', async () => {
  const run = async (r: object) => {
    const m = new Memory();
    m.moveTo('gleba');
    await dropping({ ok: false, planet: 'gleba', sent: { coal: 100 }, ...r }).run(hands(m), { item: 'coal', count: 0 });
    return dropLines(m);
  };
  assert.match((await run({ reason: 'not done: 100 coal moved', drop_slots: { coal: 40 } }))[0]!, /: 60 coal\./);
  assert.deepEqual(await run({ reason: 'not done: 100 coal moved', drop_slots: { coal: 100 } }), []);
  assert.match((await run({ reason: 'you died (100 coal went into the drop slots before that and goes down)', drop_slots: { coal: 40 } }))[0]!, /: 100 coal\./);
});

test('at most 6 kinds are shown, then how many more', () => {
  const m = new Memory();
  const items = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((k) => [k, 1]));
  recordDrop(m, 'gleba', null, items);
  assert.match(dropLines(m)[0]!, /: 1 a, 1 b, 1 c, 1 d, 1 e, 1 f\. Walk/);
  recordDrop(m, 'gleba', null, { g: 1, h: 1 });
  assert.match(dropLines(m)[0]!, /1 f and 2 more kinds\. Walk/);
});
