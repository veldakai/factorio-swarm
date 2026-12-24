// A full bag is named: pick_up_entity and mine say it, and the next pick_up_entity says it before walking or mining.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { Looks } from '../../src/looks.ts';

const at = { x: 0, y: 0 };

/** pick_up_entity on a furnace that stays, with `free` empty bag slots. */
function furnace(free: number, mined: any = { ok: true, gained: {} }) {
  const calls: string[] = [];
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    nearby: async () => [{ name: 'stone-furnace', position: at, minable: true }],
    mine: async () => { calls.push('mine'); return mined; },
    until: async () => ({ held: false }),
    freeSlots: async () => free,
    roomInBag: async () => free * 50,
  });
  return { p, calls, set: (n: number) => { free = n; } };
}
const pick = (p: any) => p.pickUpEntity({ name: 'stone-furnace', position: at });

test('pick_up_entity says the bag is full, and the next call says it without mining', async () => {
  const f = furnace(0);
  assert.equal((await pick(f.p)).reason, 'stone-furnace is still there: your bag is full (0 free slots), no room for it or what it holds; put things into a chest (insert_into), then the same call again');
  assert.match((await pick(f.p)).reason, /^stone-furnace not tried: your bag is full \(0 free slots\)/);
  assert.deepEqual(f.calls, ['mine']);
  f.set(3);
  await pick(f.p); // room again: it is tried
  assert.deepEqual(f.calls, ['mine', 'mine']);
});

test('pick_up_entity counts the few free slots; with 5 the reason stays plain', async () => {
  assert.match((await pick(furnace(4).p)).reason, /only 4 free slots in your bag/);
  assert.equal((await pick(furnace(5).p)).reason, 'stone-furnace is still there');
});

test('a mine that timed out with a full bag is named by pick_up_entity', async () => {
  assert.match((await pick(furnace(0, { ok: false, reason: 'timeout' }).p)).reason, /your bag is full \(0 free slots\)/);
});

/** mine that never gets anything. */
function miner(type: string, free: number, room: number, over: object = {}) {
  const p: any = Object.create(Player.prototype);
  const e = { name: type === 'resource' ? 'iron-ore' : 'stone-furnace', type, position: at, reachable: true, box: { left_top: at, right_bottom: at } };
  Object.assign(p, {
    self: async () => ({ reach: {}, opened: 'none', inventory: [] }),
    nearby: async () => [e], select: async () => ({ ok: true, at }), aim: async () => ({ ok: true, screen: at }),
    moveMouse: async () => {}, view: async () => ({}), call: async () => {}, letGo: async () => {},
    until: async () => ({ held: false, value: { inv: [] } }),
    freeSlots: async () => free, roomInBag: async () => room,
  }, over);
  return p.mine({ name: e.name, position: at });
}

test('mine says the bag is full only when nothing of it fits', async () => {
  assert.match((await miner('resource', 0, 0)).reason, /^your bag is full \(0 free slots\)/);
  assert.equal((await miner('resource', 0, 7)).reason, 'timeout'); // a stack of it has room
  assert.equal((await miner('resource', 1, 50)).reason, 'timeout');
});

/** A full bag after a stone furnace stayed for it; stacks hold `room` more of each item named. */
function afterStay(name: string, room: Record<string, number>, type?: string) {
  const f = furnace(0);
  Object.assign(f.p, {
    stayedFull: 'stone-furnace',
    nearby: async () => [{ name, type, position: at, minable: true }],
    roomInBag: async (item: string) => room[item] ?? 0,
  });
  return { ...f, run: () => f.p.pickUpEntity({ name, position: at }) };
}

test('pick_up_entity tries the same name again when a stack has room for it', async () => {
  const f = afterStay('stone-furnace', { 'stone-furnace': 10 });
  await f.run();
  assert.deepEqual(f.calls, ['mine']);
});

test('pick_up_entity tries another name', async () => {
  const f = afterStay('tree-01', {}, 'tree');
  await f.run();
  assert.deepEqual(f.calls, ['mine']);
});

test('pick_up_entity tries a ghost, which needs no room', async () => {
  const f = afterStay('entity-ghost', {});
  f.p.stayedFull = 'entity-ghost';
  await f.run();
  assert.deepEqual(f.calls, ['mine']);
});

test('out of reach stays out of reach with a full bag, and is not remembered', async () => {
  for (const reason of ['out of reach', 'not selectable']) {
    const f = furnace(0, { ok: false, reason });
    assert.equal((await pick(f.p)).reason, reason);
    await pick(f.p);
    assert.deepEqual(f.calls, ['mine', 'mine']);
  }
});

test('a tree is not blamed on the bag while a stack of wood has room', async () => {
  const room = async (item: string) => (item === 'wood' ? 7 : 0);
  assert.equal((await miner('tree', 0, 0, { roomInBag: room })).reason, 'timeout');
  assert.match((await miner('tree', 0, 0)).reason, /^your bag is full/);
});

test('the inventory look keeps the free slots it read with the screen open', async () => {
  const kept: Record<string, any> = {};
  const l: any = Object.create(Looks.prototype);
  Object.assign(l, {
    p: { self: async () => ({ opened: 'controller', inventory: [], guns: [], ammo: [], tick: 1 }), openInventory: async () => ({ ok: true }), freeSlots: async () => 2 },
    recalled: async () => ({ now: { wall: 0 } }), gameView: async () => ({ ok: true }),
    fresh: (kind: string, _k: string, v: unknown) => { kept[kind] = v; return { ok: true, value: v }; },
  });
  await l.inventory();
  assert.equal(kept.weapons.free, 2);
});
