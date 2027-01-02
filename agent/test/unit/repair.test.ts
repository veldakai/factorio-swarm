// Unit: the repair duty: only a badly damaged turret near by, not while in trouble, once per gap, one agent per turret.
import test from 'node:test';
import assert from 'node:assert/strict';
import { repairDuty, REPAIR_GAP_TICKS, SKIP_TICKS } from '../../src/repair.ts';
import { DutyBook, dutyChain, type Duty } from '../../src/duties.ts';
import { createTracer } from '../../src/trace.ts';
import type { Damaged, RepairHands } from '../../../rig/src/routines/repair-area.ts';

const turret = (x: number, health: number): Damaged => ({ name: 'gun-turret', type: 'ammo-turret', position: { x, y: 0 }, health, max: 400 });
const parts = (n: number) => [{ name: 'iron-gear-wheel', count: n }, { name: 'electronic-circuit', count: n }];
function hands(list: Damaged[], o: { inventory?: { name: string; count: number }[]; full?: boolean; noStand?: number } = {}) {
  const seen: string[] = [];
  const h = {
    self: async () => ({ position: { x: 0, y: 0 }, opened: 'none', cursor: null, reach: { reach: 10 }, inventory: o.inventory ?? parts(100) }),
    room: async () => !o.full,
    standForClick: async (p: { x: number }) => { seen.push(`stand ${p.x}`); return p.x === o.noStand ? { ok: false, reason: 'no side was reachable' } : { ok: true }; },
    pickItem: async () => ({ ok: false, reason: 'test ends here' }),
    damaged: async () => list,
    combat: async () => ({ tick: 0, enemies: [], alerts: [] }),
    walkTo: async () => ({ ok: true }),
    closeGui: async () => ({ ok: true }),
    craft: async () => { seen.push('craft'); return { ok: false, reason: 'missing 2 iron-plate' }; },
  } as unknown as RepairHands;
  return { h, seen };
}
/** The chain of the duties with this one alone behind the fuel step. */
const behind = (fuel: () => Promise<unknown>, run: Duty['run']) => dutyChain({ book: new DutyBook({ agent: 'a1', tracer: createTracer({ sink: () => {} }) }), fuel: { step: fuel } as never, turns: [{ name: 'repair', run }], ordered: async () => false });
let tick = 100_000;
const duty = (h: RepairHands, o: Partial<Parameters<typeof repairDuty>[0]> = {}) => repairDuty({ hands: h, tick: async () => tick, trouble: () => false, ...o });

test('a turret at 60 percent or farther than 30 tiles is left', async () => {
  assert.equal(await duty(hands([turret(5, 240), turret(31, 10)]).h)(), undefined);
});

test('a failure waits longer each time', async () => {
  const f = hands([turret(30, 239)]), d = duty(f.h);
  assert.match((await d())!.line, /1 still damaged.*missing 2 iron-plate/);
  for (const gap of [2, 4, 8, 16, 16]) {
    tick += gap * REPAIR_GAP_TICKS - 1;
    assert.equal(await d(), undefined, `${gap}`);
    tick += 1;
    assert.ok(await d(), `${gap}`);
  }
});

test('no walk and no craft without materials: a full bag, or too few parts to spare', async () => {
  for (const [o, why] of [[{ full: true }, /no free slot/], [{ inventory: parts(3) }, /half is kept/]] as const) {
    const f = hands([turret(30, 100)], o);
    assert.match((await duty(f.h)())!.line, why);
    assert.deepEqual(f.seen, []);
  }
});

test('a turret that cannot be reached is left for a while and the next is taken', async () => {
  const f = hands([turret(-20, 40), turret(5, 100)], { noStand: -20, inventory: [{ name: 'repair-pack', count: 5 }] }), d = duty(f.h);
  await d();
  assert.deepEqual(f.seen, ['stand -20']);
  tick += REPAIR_GAP_TICKS; // the turret's fault: no longer gap, so the next is taken at once
  await d();
  assert.deepEqual(f.seen, ['stand -20', 'stand 5']);
  tick += SKIP_TICKS;
  await d();
  assert.equal(f.seen[2], 'stand -20');
});

test('a reminder does not hold the duty back and is kept', async () => {
  const waiting = { line: 'waiting.', ran: false, ok: true, reminder: true };
  const step = (first: unknown) => behind(async () => first, async () => ({ line: 'mended.', ran: true, ok: true, reminder: true }) as never).step({ boundary: true });
  assert.equal((await step(waiting))!.line, 'waiting. mended.');
  assert.equal((await step({ line: 'fuelled.', ran: true, ok: true }))!.line, 'fuelled.');
});

test('a merged report ran if either did', async () => {
  for (const [a, b] of [[true, false], [false, true], [false, false]] as const) {
    const up = behind(async () => ({ line: 'a.', ran: a, ok: true, reminder: true }), async () => ({ line: 'b.', ran: b, ok: true, reminder: true }) as never);
    assert.equal((await up.step({ boundary: true }))!.ran, a || b, `${a} ${b}`);
  }
});

test('no craft when the area needs more packs than the check before the walk saw', async () => {
  const inventory = parts(4); // twice the parts of one pack
  const f = hands([], { inventory });
  let looks = 0;
  f.h.damaged = async () => (looks++ ? [turret(5, 100), turret(7, 100)] : [turret(5, 100)]);
  const d = duty(f.h);
  assert.match((await d())!.line, /no parts to spare.*needs 8 /);
  assert.deepEqual(f.seen, []);
  inventory.splice(0, 2, ...parts(8)); // the parts arrive: no doubled wait
  tick += REPAIR_GAP_TICKS;
  assert.ok(await d());
  assert.deepEqual(f.seen, ['craft', 'craft']); // all of them, then one
});

test('a backoff for want of material ends when the material is there, after the shortest gap', async () => {
  for (const arrival of [parts(4), [{ name: 'repair-pack', count: 1 }]]) {
    const inventory: { name: string; count: number }[] = [];
    const d = duty(hands([turret(5, 100)], { inventory }).h);
    await d();
    tick += 2 * REPAIR_GAP_TICKS;
    await d(); // failed twice: 12 minutes now
    tick += REPAIR_GAP_TICKS;
    assert.equal(await d(), undefined, 'still nothing in the bag');
    inventory.push(...arrival);
    tick -= 1;
    assert.equal(await d(), undefined, 'one tick before the shortest gap');
    tick += 1;
    assert.ok(await d());
  }
});

test('not while in trouble, not when a teammate has every turret', async () => {
  assert.equal(await duty(hands([turret(5, 100)]).h, { trouble: () => true })(), undefined);
  const f = hands([turret(5, 100)]);
  assert.equal(await duty(f.h, { claim: async () => false })(), undefined);
  assert.deepEqual(f.seen, []);
});

test('the duty runs after an upkeep step with nothing to do, and inside a build not again at once', async () => {
  let ran = 0;
  const up = behind(async () => undefined, async () => { ran++; return undefined; });
  await up.step({ boundary: true });
  await up.step({ boundary: false });
  assert.equal(ran, 1);
});

test('an alert far from the body and the turret does not stop the duty; one near either does', async () => {
  const run = async (x: number) => {
    const f = hands([turret(30, 100)], { inventory: [{ name: 'repair-pack', count: 5 }] });
    f.h.combat = async () => ({ tick: 0, position: { x: 0, y: 0 }, enemies: [], alerts: [{ type: 'entity_destroyed', name: 'pipe', x, y: 0, tick: 0 }] }) as never;
    await duty(f.h)();
    return f.seen;
  };
  assert.deepEqual(await run(900), ['stand 30']);
  assert.deepEqual(await run(-90), []); // near the body
  assert.deepEqual(await run(125), []); // near the turret only
});
