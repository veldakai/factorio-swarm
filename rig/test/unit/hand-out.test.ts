// Magazines in the gun's ammunition slots are moved to the bag before they are handed out, the own gun keeping its reserve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type Slot = [number, string, number];
const M = 'firearm-magazine';

function fake(slots: Slot[], selected = 1, bag = 0) {
  const w = { slots: slots.map((s) => [...s] as Slot), bag, gestures: [] as string[] };
  const take = (slot: Slot, keep: number) => {
    const s = w.slots.find(([i]) => i === slot[0])!;
    w.bag += s[2] - keep;
    s[2] = keep;
    w.gestures.push(`${slot[0]}:${keep}`);
    return { ok: true };
  };
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    bridge: { raw: async () => ({ ok: true, result: String(selected) }) },
    ammoSlots: async () => w.slots.filter((s) => s[2] > 0),
    held: async () => w.bag,
    stackSize: async () => 100,
    unslotAll: async (slot: Slot) => take(slot, 0),
    unslotPart: async (slot: Slot, keep: number) => take(slot, keep),
  });
  return { w, out: (count?: number, targets = 1) => p.handOut(M, count, targets) };
}

test('three full slots and nothing in the bag: the other slots go first, the gun is not touched', async () => {
  const f = fake([[1, M, 70], [2, M, 50], [3, M, 50]]);
  assert.deepEqual(await f.out(10, 4), { ok: true, kept: '120 firearm-magazine stay in your own gun' });
  assert.deepEqual([f.w.bag, f.w.gestures], [50, ['3:0']]);
});

test('everything asked: all but 10 in the gun', async () => {
  const f = fake([[1, M, 70], [2, M, 100]]);
  assert.deepEqual(await f.out(160), { ok: true, kept: '10 firearm-magazine stay in your own gun' });
  assert.deepEqual([f.w.bag, f.w.gestures], [160, ['2:0', '1:10']]);
});

test('a count that needs the reserve goes down to 2; one exactly met keeps 10', async () => {
  const tight = fake([[1, M, 30]]);
  await tight.out(20);
  assert.equal(tight.w.bag, 20);
  const over = fake([[1, M, 30]]);
  await over.out(100);
  assert.equal(over.w.bag, 28);
});

test('no count: one stack, never into the 10', async () => {
  const f = fake([[2, M, 25]], 2);
  await f.out();
  assert.equal(f.w.bag, 15);
  const little = fake([[1, M, 10]]);
  assert.match((await little.out()).reason, /only 10 firearm-magazine in your own gun/);
  assert.deepEqual(little.w.gestures, []);
});

test('a gun holding another kind keeps none of this one; a bag that has enough opens nothing', async () => {
  const other = fake([[1, 'piercing-rounds-magazine', 50], [2, M, 40]]);
  assert.deepEqual(await other.out(40), { ok: true });
  assert.equal(other.w.bag, 40);
  const enough = fake([[1, M, 40]], 1, 10);
  await enough.out(10);
  assert.deepEqual(enough.w.gestures, []);
});

test('a reserve larger than the gun slot holds stays in the next one', async () => {
  const f = fake([[1, M, 4], [2, M, 50]]);
  await f.out(44);
  assert.deepEqual([f.w.bag, f.w.gestures], [44, ['2:6']]);
});
