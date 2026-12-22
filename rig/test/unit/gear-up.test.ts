// gear_up against a fake body: what it crafts, where it clicks, what it says when material is missing, and the upkeep duty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gearUp, shortOf, type Gear, type GearHands, type Slot, type Stack } from '../../src/routines/gear-up.ts';
import { loadGameData } from '../../src/gamedata.ts';
import { gearDuty, GEAR_GAP_TICKS, MAX_GEAR_GAP_TICKS } from '../../../agent/src/gear.ts';
import { selfDefence, recentTrouble, QUIET_MS } from '../../../agent/src/self-defence.ts';

const recipes = loadGameData().recipes;
const PLATES: Stack[] = [{ name: 'iron-plate', count: 100 }, { name: 'copper-plate', count: 200 }, { name: 'steel-plate', count: 100 }];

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

test('duty: a call ended by the caller, an answer still crafting and a missing character are not failures', async () => {
  for (const reason of ['stopped: chat', 'x is still crafting', 'there is no character']) {
    let tick = 0, stop = new AbortController();
    const b = body();
    b.h.craft = async () => { if (reason === 'stopped: chat') stop.abort(); return { ok: false, reason } as never; };
    const duty = gearDuty({ hands: b.h, tick: async () => tick, recipes });
    // counted, the third try would be 6 minutes after the second
    for (let i = 0; i < 6; i++, tick += GEAR_GAP_TICKS) { stop = new AbortController(); assert.ok(await duty(stop.signal), `${reason}, try ${i}`); }
  }
});

test('duty: after real failures it waits 3, 6, 12, 24, then 30 game minutes, and never stops for good', async () => {
  let tick = 0;
  const b = body();
  b.h.craft = async () => ({ ok: false, reason: 'no' }) as never;
  const duty = gearDuty({ hands: b.h, tick: async () => tick, recipes });
  assert.ok(await duty());
  for (const minutes of [3, 6, 12, 24, 30, 30, 30]) {
    const wait = minutes * 3600;
    assert.ok(wait <= MAX_GEAR_GAP_TICKS);
    tick += wait - 1;
    assert.equal(await duty(), undefined, `early at ${minutes}`);
    tick += 1;
    assert.ok(await duty(), `due at ${minutes}`);
  }
});

test('duty: it crafts only with twice the raw material, the second item counted after the first; gear_up itself may use all', async () => {
  const bag = (iron: number, copper: number, steel: number): Stack[] => [{ name: 'iron-plate', count: iron }, { name: 'copper-plate', count: copper }, { name: 'steel-plate', count: steel }];
  const once = body(bag(59, 199, 99));
  const r = await gearDuty({ hands: once.h, tick: async () => 0, recipes })();
  assert.deepEqual(once.calls, []);
  assert.match(r!.line, /twice its material/);
  assert.equal((await gearUp(once.h, { recipes })).did.includes('crafted heavy-armor'), true);

  const twice = body(bag(60, 200, 100));
  await gearDuty({ hands: twice.h, tick: async () => 0, recipes })();
  assert.equal(twice.g.guns[0], 'submachine-gun');
  assert.equal(twice.g.armor, 'heavy-armor');

  const gunOnly = body(bag(60, 200, 99));
  const g = await gearDuty({ hands: gunOnly.h, tick: async () => 0, recipes })();
  assert.deepEqual(gunOnly.calls.filter((c) => c.startsWith('craft')), ['craft submachine-gun']);
  assert.match(g!.line, /heavy-armor is not crafted by itself/);
});

test('duty: both reports are reminders, so the low fuel notice stays', async () => {
  for (const b of [body(), body([])]) {
    const r = await gearDuty({ hands: b.h, tick: async () => 0, recipes })();
    assert.ok(r && 'reminder' in r && r.reminder === true);
  }
});

test('duty: a read without a character sets the time of the last try', async () => {
  let tick = 0, reads = 0;
  const b = body();
  b.h.gear = async () => { reads++; throw new Error('there is no character (dead or in remote view)'); };
  const duty = gearDuty({ hands: b.h, tick: async () => tick, recipes });
  await duty(); await duty();
  assert.equal(reads, 1);
  tick += GEAR_GAP_TICKS;
  await duty();
  assert.equal(reads, 2);
});

// last: the time of the last trouble belongs to the process
test('duty: not started for QUIET_MS after an enemy within the leash, also beyond NEAR_TILES', async () => {
  const d = selfDefence({
    read: async () => ({ health: 250, maxHealth: 250, position: { x: 0, y: 0 }, magazines: 20, spare: 0, enemies: [{ kind: 'unit', name: 'small-biter', distance: 15, count: 1, nearest: { x: 15, y: 0 } }] }) as never,
    fight: async () => { throw new Error('unused'); }, stepAway: async () => {}, hands: {} as never,
  });
  assert.equal(recentTrouble(), false);
  assert.equal(await d.alarm(), false); // 15 tiles: no attack
  assert.equal(recentTrouble(), true);
  assert.equal(recentTrouble(Date.now() + QUIET_MS), false);
  const b = body();
  assert.equal(await gearDuty({ hands: b.h, tick: async () => 0, recipes })(), undefined);
  assert.deepEqual(b.calls, []);
});
