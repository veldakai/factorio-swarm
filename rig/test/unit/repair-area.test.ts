// Unit: repair_area with fake hands: order, crafting, the button let go on every exit, attack, missing packs, claims.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALERT_TILES } from '../../src/combat.ts';
import { repairArea, byNeed, underAttack, shortReserve, HIT_TICKS, HIT_TILES, MAX_DAMAGED, type Damaged, type RepairHands } from '../../src/routines/repair-area.ts';

const thing = (name: string, type: string, x: number, health: number, max = 400): Damaged => ({ name, type, position: { x, y: 0 }, health, max });
const calm = { tick: 10_000, position: { x: 0, y: 0 }, enemies: [], alerts: [] };

function fake(list: Damaged[], o: { packs?: number; craftFails?: string; attackAfter?: number; sensesThrow?: number; full?: boolean; noWalk?: string } = {}) {
  const world = new Map(list.map((d) => [d.position.x, { ...d }]));
  const log: string[] = [];
  let packs = o.packs ?? 0, cursor: string | null = null, down = false, holding: number | undefined, reads = 0, aimed = 0;
  const h = {
    self: async () => ({ position: { x: 0, y: o.noWalk ? 100 : 0 }, opened: 'none', reach: { reach: 10 }, inventory: cursor ? [] : [{ name: 'repair-pack', count: packs }], cursor: cursor ? { name: cursor, count: packs } : null }),
    craft: async (_r: string, n: number) => { log.push(`craft ${n}`); if (o.craftFails) return { ok: false, reason: o.craftFails }; packs += n; return { ok: true, queued: n }; },
    pickItem: async () => { cursor = 'repair-pack'; return { ok: true, count: packs }; },
    clearCursor: async () => { cursor = null; log.push('clear'); return { ok: true }; },
    closeGui: async () => ({ ok: true }), walkTo: async () => (o.noWalk ? { ok: false, reason: o.noWalk } : { ok: true }), room: async () => !o.full, standForClick: async () => ({ ok: true, moved: false }),
    select: async (e: Damaged) => { aimed = e.position.x; return { ok: true, screen: { x: 0, y: 0 }, at: e.position }; },
    aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }), moveMouse: async () => {},
    button: async (d: boolean) => { down = d; holding = d ? aimed : undefined; log.push(d ? `down ${aimed}` : 'up'); },
    damaged: async () => {
      reads++;
      if (o.sensesThrow === reads) throw new Error('sense broke');
      const w = holding === undefined ? undefined : world.get(holding);
      if (w) w.health = Math.min(w.max, w.health + 200);
      return [...world.values()].filter((d) => d.health < d.max).map((d) => ({ ...d }));
    },
    stands: async () => true,
    combat: async () => (o.attackAfter !== undefined && log.filter((l) => l.startsWith('down')).length >= o.attackAfter ? { ...calm, enemies: [{ name: 'small-biter', kind: 'unit', distance: 5 }] } : calm),
  } as unknown as RepairHands;
  return { h, log, held: () => down, cursor: () => cursor };
}
const area = { x: 0, y: 0, radius: 20 };

test('turrets first, the worst first, then belts; packs are crafted and the hand ends empty', async () => {
  const f = fake([thing('transport-belt', 'transport-belt', 1, 10, 150), thing('gun-turret', 'ammo-turret', 2, 200), thing('gun-turret', 'ammo-turret', 3, 20)]);
  const r = await repairArea(f.h, area);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.log.filter((l) => l.startsWith('down')), ['down 3', 'down 2', 'down 1']);
  assert.equal(f.log[0], 'craft 3'); // 380 + 200 + 140 missing over 300 a pack
  assert.equal(f.held(), false);
  assert.equal(f.cursor(), null);
});

test('no pack and none craftable: says what is missing and what is still damaged', async () => {
  const f = fake([thing('gun-turret', 'ammo-turret', 2, 100)], { craftFails: 'missing 2 iron-plate' });
  const r = await repairArea(f.h, area);
  assert.equal(r.ok, false);
  assert.equal(r.missing, 'missing 2 iron-plate');
  assert.equal(r.still_damaged.length, 1);
  assert.equal(f.log.some((l) => l.startsWith('down')), false);
});

test('an attack in the middle lets the button go, empties the hand and stops', async () => {
  const f = fake([thing('gun-turret', 'ammo-turret', 2, 10, 4000), thing('gun-turret', 'ammo-turret', 3, 200)], { packs: 5, attackAfter: 1 });
  const r = await repairArea(f.h, area);
  assert.match(r.reason!, /^attack/);
  assert.equal(f.log.filter((l) => l.startsWith('down')).length, 1);
  assert.equal(f.held(), false);
  assert.equal(f.cursor(), null);
  assert.equal(r.still_damaged.length, 2);
});

test('a sense that throws while the button is held: released, ok false', async () => {
  const f = fake([thing('gun-turret', 'ammo-turret', 2, 10, 4000)], { packs: 5, sensesThrow: 4 });
  const r = await repairArea(f.h, area);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /sense broke/);
  assert.equal(f.held(), false);
});

test('a claimed turret is left to the teammate', async () => {
  const f = fake([thing('gun-turret', 'ammo-turret', 2, 100), thing('gun-turret', 'ammo-turret', 3, 100)], { packs: 5 });
  const r = await repairArea(f.h, { ...area, claim: async (d) => d.position.x !== 2 });
  assert.deepEqual(f.log.filter((l) => l.startsWith('down')), ['down 3']);
  assert.match(r.skipped![0]!, /teammate/);
});

test('attack is an enemy within reach or a fresh alert', () => {
  assert.equal(underAttack(calm as never), undefined);
  const alert = { type: 'entity_under_attack', name: 'gun-turret', x: 0, y: 0 };
  assert.ok(underAttack({ ...calm, alerts: [{ ...alert, tick: 10_000 - 3600 }] } as never));
  assert.equal(underAttack({ ...calm, alerts: [{ ...alert, tick: 10_000 - 3601 }] } as never), undefined);
  assert.equal(underAttack({ ...calm, enemies: [{ name: 'worm', kind: 'turret', distance: 3 }] } as never), undefined);
  assert.ok(byNeed(thing('a', 'ammo-turret', 1, 390), thing('b', 'inserter', 2, 1)) < 0);
});

test('the round after a fight: a loss still listed and a hit far off do not stop it, a hit there now does', async () => {
  const alert = { type: 'entity_destroyed', name: 'gun-turret', x: 5, y: 0, tick: calm.tick - HIT_TICKS - 1 };
  for (const [a, ok] of [[alert, true], [{ ...alert, tick: calm.tick - HIT_TICKS }, false], [{ ...alert, tick: calm.tick, x: HIT_TILES + 1 }, true], [{ ...alert, tick: calm.tick, x: HIT_TILES }, false]] as const) {
    const f = fake([thing('gun-turret', 'ammo-turret', 2, 300)], { packs: 5 });
    f.h.combat = async () => ({ ...calm, alerts: [a] }) as never;
    const r = await repairArea(f.h, area);
    assert.deepEqual([r.ok, r.repaired.length], [ok, ok ? 1 : 0], JSON.stringify(a));
  }
});

test('a full bag and no pack: nothing is crafted and it says what to do', async () => {
  const f = fake([thing('gun-turret', 'ammo-turret', 2, 100)], { full: true });
  const r = await repairArea(f.h, area);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /no free slot.*into a chest/);
  assert.equal(f.log.some((l) => l.startsWith('craft')), false);
});

test('parts are spare only when twice what the packs take is in the bag', () => {
  const bag = (n: number) => [{ name: 'iron-gear-wheel', count: n }, { name: 'electronic-circuit', count: n }];
  assert.equal(shortReserve(bag(8), 2), undefined);
  assert.match(shortReserve(bag(7), 2)!, /8 iron-gear-wheel and electronic-circuit/);
});

test('a walk that fails with nothing known there is not ok', async () => {
  const f = fake([], { noWalk: 'no way' });
  const r = await repairArea(f.h, area);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /could not get there: no way/);
});

test('more damaged things than one read holds: said', async () => {
  const run = (n: number) => repairArea(fake(Array.from({ length: n }, (_, i) => thing('gun-turret', 'ammo-turret', i / 10, 399)), { packs: 1 }).h, { ...area, claim: async () => false });
  assert.equal((await run(MAX_DAMAGED)).reason, undefined);
  assert.match((await run(MAX_DAMAGED + 1)).reason!, /only 100 damaged/);
});

test('an alert counts near the body or near the place worked at, not farther', () => {
  const c = (x: number) => ({ tick: 100, position: { x: 0, y: 0 }, enemies: [], alerts: [{ type: 'entity_destroyed', name: 'pipe', x, y: 0, tick: 100 }] }) as never;
  assert.equal(underAttack(c(900)), undefined); // far: the duty runs
  assert.ok(underAttack(c(ALERT_TILES))); // near the body
  assert.equal(underAttack(c(ALERT_TILES + 1)), undefined);
  assert.ok(underAttack(c(900), [{ x: 880, y: 0 }])); // near the place it would work at
  assert.equal(underAttack(c(900), [{ x: 500, y: 0 }]), undefined);
});
