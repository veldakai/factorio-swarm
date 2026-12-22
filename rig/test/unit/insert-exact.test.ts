// insertInto with a count on a turret or lab: one press of the drop-item key per item, only with the machine under the cursor,
// stopping when presses change nothing; magazines from the own gun leave some behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type World = { held: number; cursor: boolean; inGun: number; inside: number; room: number; presses: number; stacks: number; selected: boolean; offAt?: number };
const lab = { name: 'lab', type: 'lab', position: { x: 1.5, y: 2.5 } };
const turret = { name: 'gun-turret', type: 'ammo-turret', position: { x: 1, y: 2 } };

function fake(e: typeof lab, over: Partial<World>) {
  const w: World = { held: 30, cursor: false, inGun: 0, inside: 0, room: 999, presses: 0, stacks: 0, selected: false, ...over };
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    bridge: { raw: async () => ({ ok: true, result: '{"fuel":false,"stack":200}' }) },
    inReach: async () => ({ ok: true, entity: e }),
    held: async () => w.held,
    takeFromAmmoSlot: async () => { w.held = w.inGun; w.inGun = 0; w.cursor = true; return { ok: true, count: w.held }; },
    openEntity: async () => ({ ok: true, opened: { name: e.name, type: e.type, inventories: {} } }),
    pickItem: async () => { w.cursor = true; return { ok: true, count: w.held }; },
    closeGui: async () => ({ ok: true }),
    clearCursor: async () => { w.cursor = false; return { ok: true }; },
    select: async () => { w.selected = true; return { ok: true, screen: { x: 0, y: 0 } }; },
    self: async () => ({ cursor: w.cursor ? { name: 'x', count: w.held } : null, selected: w.selected ? { name: e.name, position: e.position } : null }),
    tap: async (c: string) => {
      assert.equal(c, 'drop-cursor');
      assert.ok(w.selected && w.cursor, 'pressed without the machine under the cursor');
      if (w.inside < w.room) { w.inside++; w.held--; }
      if (++w.presses === w.offAt) w.selected = false;
    },
    ctrlClick: async () => { w.stacks++; w.inside += w.held; w.held = 0; w.cursor = false; },
    until: async (read: () => Promise<any>, ok: (v: any) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  });
  return { w, run: (count?: number) => p.insertInto(e, 'x', count) };
}

test('exact count: one press per item, the rest stays with the player', async () => {
  const f = fake(lab, { offAt: 2 }); // the cursor slips off once: it is put back before the next press
  assert.deepEqual(await f.run(5), { ok: true, moved: 5, requested: 5 });
  assert.deepEqual([f.w.inside, f.w.held, f.w.presses, f.w.stacks, f.w.cursor], [5, 25, 5, 0, false]);
});

test('50 goes by presses, 51 as a whole stack', async () => {
  const a = fake(lab, { held: 200 });
  assert.equal((await a.run(50)).moved, 50);
  assert.equal(a.w.stacks, 0);
  const b = fake(lab, { held: 200 });
  assert.equal((await b.run(51)).moved, 200);
  assert.equal(b.w.presses, 0);
});

test('a full machine stops the presses and reports what went in; no press working falls back to the whole stack', async () => {
  const f = fake(lab, { room: 3 });
  assert.equal((await f.run(5)).moved, 3);
  assert.deepEqual([f.w.presses, f.w.stacks], [5, 0]);
  const g = fake(lab, { room: 0 });
  await g.run(5);
  assert.deepEqual([g.w.presses, g.w.stacks], [2, 1]);
});

test('a turret armed from the own gun leaves 2 in it; with 2 or fewer the gun is reported empty', async () => {
  const f = fake(turret, { held: 0, inGun: 10 });
  assert.deepEqual(await f.run(10), { ok: true, moved: 8, requested: 10, kept: '2 x stay in your own gun' });
  const g = fake(turret, { held: 0, inGun: 2 });
  const r = await g.run(5);
  assert.deepEqual([r.moved, r.from], [2, "your weapon's ammo slot"]);
});
