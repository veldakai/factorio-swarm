// Unit: the repair duty: only a badly damaged turret near by, not while in trouble, once per gap, one agent per turret.
import test from 'node:test';
import assert from 'node:assert/strict';
import { repairDuty, withRepair, REPAIR_GAP_TICKS } from '../../src/repair.ts';
import type { Damaged, RepairHands } from '../../../rig/src/routines/repair-area.ts';

const turret = (x: number, health: number): Damaged => ({ name: 'gun-turret', type: 'ammo-turret', position: { x, y: 0 }, health, max: 400 });
function hands(list: Damaged[]) {
  const seen: string[] = [];
  const h = {
    self: async () => ({ position: { x: 0, y: 0 }, opened: 'none', cursor: null, reach: { reach: 10 }, inventory: [] }),
    damaged: async () => list,
    combat: async () => ({ tick: 0, enemies: [], alerts: [] }),
    walkTo: async () => ({ ok: true }),
    closeGui: async () => ({ ok: true }),
    craft: async () => { seen.push('craft'); return { ok: false, reason: 'missing 2 iron-plate' }; },
  } as unknown as RepairHands;
  return { h, seen };
}
let tick = 100_000;
const duty = (h: RepairHands, o: Partial<Parameters<typeof repairDuty>[0]> = {}) => repairDuty({ hands: h, tick: async () => tick, trouble: () => false, ...o });

test('a turret at 60 percent or farther than 30 tiles is left', async () => {
  assert.equal(await duty(hands([turret(5, 240), turret(31, 10)]).h)(), undefined);
});

test('a badly damaged turret near by is taken on, then not again for 3 game minutes', async () => {
  const f = hands([turret(30, 239)]), d = duty(f.h);
  const r = await d();
  assert.match(r!.line, /1 still damaged.*missing 2 iron-plate/);
  tick += REPAIR_GAP_TICKS - 1;
  assert.equal(await d(), undefined);
  tick += 1;
  assert.ok(await d());
});

test('not while in trouble, not when a teammate has every turret', async () => {
  assert.equal(await duty(hands([turret(5, 100)]).h, { trouble: () => true })(), undefined);
  const f = hands([turret(5, 100)]);
  assert.equal(await duty(f.h, { claim: async () => false })(), undefined);
  assert.deepEqual(f.seen, []);
});

test('the duty runs only after an upkeep step with nothing to do, and not inside a build', async () => {
  let ran = 0;
  const up = withRepair({ step: async () => undefined } as never, async () => { ran++; return undefined; });
  await up.step({ boundary: false });
  await up.step({ boundary: true });
  assert.equal(ran, 1);
});
