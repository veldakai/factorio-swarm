// gear_up against a fake body: what it crafts, where it clicks, what it says when material is missing, and the upkeep duty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gearUp, shortOf, type Gear, type GearHands, type Slot, type Stack } from '../../src/routines/gear-up.ts';
import { loadGameData } from '../../src/gamedata.ts';
import { gearDuty, GEAR_GAP_TICKS } from '../../../agent/src/gear.ts';

const recipes = loadGameData().recipes;
const PLATES: Stack[] = [{ name: 'iron-plate', count: 100 }, { name: 'copper-plate', count: 200 }, { name: 'steel-plate', count: 60 }];

/** A character with a pistol in slot 1; crafting puts the item into the bag; a click moves the hand into the slot and back. */
function body(bag: Stack[] = PLATES, over: Partial<Gear> = {}) {
  const g: Gear = { guns: ['pistol', null, null], ammo: [{ name: 'firearm-magazine', count: 10 }, null, null], armor: null, selected: 1, known: { gun: true, armor: true }, queued: [], ...over };
  const inv = bag.map((s) => ({ ...s }));
  let hand: Stack | null = null, at: { slot: Slot | 'bag'; i: number } | null = null;
  const calls: string[] = [];
  const toBag = () => { if (hand) inv.push(hand); hand = null; };
  const h = {
    gear: async () => structuredClone(g),
    self: async () => ({ inventory: inv, cursor: hand, opened: 'none' }),
    craft: async (item: string) => { calls.push(`craft ${item}`); inv.push({ name: item, count: 1 }); return { ok: true, queued: 1 }; },
    pickItem: async (item: string) => { hand = inv.splice(inv.findIndex((s) => s.name === item), 1)[0]; return { ok: true, count: hand.count }; },
    takeFromAmmoSlot: async () => ({ ok: false, reason: 'unused' }),
    clearCursor: async () => { toBag(); return { ok: true }; },
    closeGui: async () => ({ ok: true }), openInventory: async () => ({ ok: true }),
    freeBagSlot: async () => { at = { slot: 'bag', i: 0 }; return { x: 0, y: 0 }; },
    hudSlot: async (slot: Slot, i: number) => { at = { slot, i }; return { x: 1, y: 1 }; },
    click: async () => {
      const { slot, i } = at!;
      if (slot === 'bag') return toBag();
      const was = slot === 'gun' ? g.guns[i] : slot === 'armor' ? g.armor : null;
      const put = hand?.name ?? null;
      hand = was ? { name: was, count: 1 } : null;
      if (slot === 'gun') g.guns[i] = put; else if (slot === 'armor') g.armor = put;
      calls.push(`${slot} ${i} ${put}`);
    },
  } as unknown as GearHands;
  return { h, g, inv, calls };
}

test('pistol to submachine gun in the selected slot, magazines stay, armour on, pistol to the bag; a second call does nothing', async () => {
  const b = body();
  const r = await gearUp(b.h, { recipes });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.line, 'wearing submachine-gun (10 firearm-magazine), heavy-armor');
  assert.deepEqual(b.g.guns, ['submachine-gun', null, null]);
  assert.ok(b.inv.some((s) => s.name === 'pistol'));
  const again = await gearUp(b.h, { recipes });
  assert.deepEqual(again.did, []);
});

test('no steel: the gun only, and the line names what the armour lacks', async () => {
  const b = body(PLATES.filter((s) => s.name !== 'steel-plate'));
  const r = await gearUp(b.h, { recipes });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.missing, { 'heavy-armor': { 'steel-plate': 50 } });
  assert.match(r.line, /heavy-armor needs 50 more steel-plate$/);
  assert.equal(b.g.armor, null);
});

test('not researched: nothing is crafted or clicked', async () => {
  const b = body(PLATES, { known: { gun: false, armor: false } });
  await gearUp(b.h, { recipes });
  assert.deepEqual(b.calls, []);
});

test('gears are made from iron plates; a bag one plate short says so', () => {
  assert.deepEqual(shortOf('submachine-gun', [{ name: 'iron-plate', count: 30 }, { name: 'copper-plate', count: 5 }], recipes), {});
  assert.deepEqual(shortOf('submachine-gun', [{ name: 'iron-plate', count: 29 }, { name: 'copper-plate', count: 5 }], recipes), { 'iron-plate': 1 });
});

test('a sense that fails mid-run comes back as ok false', async () => {
  const b = body();
  b.h.gear = async () => { throw new Error('dead'); };
  const r = await gearUp(b.h, { recipes });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'dead');
});

test('duty: missing material is said once, and attempts are GEAR_GAP_TICKS apart', async () => {
  let tick = 1000;
  const poor = body([]);
  const said = gearDuty({ hands: poor.h, tick: async () => tick, recipes });
  assert.match((await said())!.line, /needs .* more/);
  assert.equal(await said(), undefined);
  assert.deepEqual(poor.calls, []);

  const b = body();
  const duty = gearDuty({ hands: b.h, tick: async () => tick, recipes });
  assert.equal((await duty())!.ran, true);
  b.g.armor = null; // died: the armour is gone
  tick += GEAR_GAP_TICKS - 1;
  assert.equal(await duty(), undefined);
  tick += 1;
  assert.equal((await duty())!.ran, true);
  assert.equal(b.g.armor, 'heavy-armor');
});
