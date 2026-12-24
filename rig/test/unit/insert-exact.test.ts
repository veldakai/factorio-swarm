// insertInto with a count on a turret or lab: one press of the drop-item key per item, only with the machine under the cursor,
// stopping when presses change nothing; magazines from the own gun leave some behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { MOUSE } from '../../src/keys.ts';

type World = { held: number; cursor: boolean; inGun: number; inside: number; room: number; presses: number; stacks: number; selected: boolean; offAt?: number; selectFails?: boolean };
const lab = { name: 'lab', type: 'lab', position: { x: 1.5, y: 2.5 } };
const turret = { name: 'gun-turret', type: 'ammo-turret', position: { x: 1, y: 2 } };

function fake(e: typeof lab, over: Partial<World>) {
  const w: World = { held: 30, cursor: false, inGun: 0, inside: 0, room: 999, presses: 0, stacks: 0, selected: false, ...over };
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    bridge: { raw: async (q: { code?: string }) => ({ ok: true, result: String(q.code).includes('selected_gun_index') ? '1' : '{"fuel":false,"stack":200}' }) },
    loadGun: async () => ({ ok: true, loaded: 0 }), // hand-out.test.ts
    inReach: async () => ({ ok: true, entity: e }),
    held: async () => w.held,
    ammoSlots: async () => (w.inGun ? [[1, 'x', w.inGun]] : []),
    stackSize: async () => 200,
    unslotAll: async () => { w.held += w.inGun; w.inGun = 0; return { ok: true }; },
    unslotPart: async (_slot: unknown, keep: number) => { w.held += w.inGun - keep; w.inGun = keep; return { ok: true }; },
    openEntity: async () => ({ ok: true, opened: { name: e.name, type: e.type, inventories: {} } }),
    pickItem: async () => { w.cursor = true; return { ok: true, count: w.held }; },
    closeGui: async () => ({ ok: true }),
    clearCursor: async () => { w.cursor = false; return { ok: true }; },
    select: async () => { if (w.selectFails) return { ok: false, reason: 'not selectable' }; w.selected = true; return { ok: true, screen: { x: 0, y: 0 } }; },
    self: async () => ({ cursor: w.cursor ? { name: 'x', count: w.held } : null, selected: w.selected ? { name: e.name, position: e.position } : null }),
    tap: async (c: string) => {
      assert.equal(c, 'drop-cursor');
      assert.ok(w.selected && w.cursor, 'pressed without the machine under the cursor');
      if (w.inside < w.room) { w.inside++; w.held--; }
      if (++w.presses === w.offAt) w.selected = false;
    },
    aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }),
    ctrlClick: async (_at: unknown, button: number = MOUSE.left) => { // half of the hand by the right button, as far as there is room
      const k = Math.min(w.room - w.inside, button === MOUSE.right ? Math.max(1, Math.floor(w.held / 2)) : w.held);
      w.stacks++; w.inside += k; w.held -= k; if (!w.held) w.cursor = false;
    },
    until: async (read: () => Promise<any>, ok: (v: any) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  });
  return { w, run: (count?: number) => p.insertInto(e, 'x', count) };
}

test('exact count: one press per item, the rest stays with the player', async () => {
  const f = fake(lab, { offAt: 2 }); // the cursor slips off once: it is put back before the next press
  assert.deepEqual(await f.run(5), { ok: true, moved: 5, requested: 5 });
  assert.deepEqual([f.w.inside, f.w.held, f.w.presses, f.w.stacks, f.w.cursor], [5, 25, 5, 0, false]);
});

test('a count below what is held never moves more: above 50, 50 go by presses', async () => {
  for (const count of [50, 51]) {
    const f = fake(lab, { held: 200 });
    assert.equal((await f.run(count)).moved, 50);
    assert.equal(f.w.stacks, 0);
  }
});

test('a full machine stops the presses and reports what went in', async () => {
  const f = fake(lab, { room: 3 });
  assert.equal((await f.run(5)).moved, 3);
  assert.deepEqual([f.w.presses, f.w.stacks], [6, 0]); // one, then four in a row of which two go in, then one that tells it is full
});

test('dead presses: ok false with a reason, no whole stack', async () => {
  const f = fake(turret, { held: 0, inGun: 20, room: 0 });
  assert.deepEqual(await f.run(5), { ok: false, reason: 'nothing moved (full, or it does not take this item)', moved: 0 });
  assert.deepEqual([f.w.presses, f.w.stacks, f.w.inside, f.w.cursor], [2, 1, 0, false]); // half of the hand is tried first
});

test('a failed select: ok false with a reason, no press, no whole stack', async () => {
  const f = fake(turret, { selectFails: true });
  assert.deepEqual(await f.run(5), { ok: false, reason: 'could not put the cursor on the gun-turret: not selectable', moved: 0 });
  assert.deepEqual([f.w.presses, f.w.stacks, f.w.held, f.w.cursor], [0, 0, 30, false]);
});

test('a turret armed from the own gun of 12 gets 2: the gun keeps 10', async () => {
  const f = fake(turret, { held: 0, inGun: 12 });
  assert.deepEqual(await f.run(10), { ok: true, moved: 2, requested: 10, kept: '10 x stay in your own gun' });
});

test('60 magazines in the gun and no count: 50 go, the rest stays', async () => {
  const f = fake(turret, { held: 0, inGun: 60 });
  assert.deepEqual(await f.run(), { ok: true, moved: 50, requested: null, kept: '10 x stay in your own gun' });
  assert.deepEqual([f.w.inGun, f.w.inside, f.w.stacks], [10, 50, 1]); // from the bag now: one Ctrl+click, as any bag stack
});

test('a gun holding 11 gives 1 to a count; holding 10 or less gives none', async () => {
  const eleven = fake(turret, { held: 0, inGun: 11 });
  assert.equal((await eleven.run(5)).moved, 1);
  assert.equal(eleven.w.inGun, 10);
  for (const [inGun, count] of [[10, 5], [2, 5], [1, undefined], [10, undefined]] as const) {
    const f = fake(turret, { held: 0, inGun });
    const r = await f.run(count);
    assert.deepEqual([r.ok, r.moved], [false, 0]);
    assert.deepEqual([f.w.presses, f.w.stacks, f.w.inGun, f.w.cursor], [0, 0, inGun, false]);
  }
});

test('a fuel slot: surplus that does not go back in time goes in with the rest; elsewhere the slot is not clicked', async () => {
  for (const until of [0, undefined]) {
    let hand = 0, inside = 0;
    const p: any = Object.create(Player.prototype);
    Object.assign(p, {
      bridge: { raw: async () => ({ ok: true, result: '[[1,"coal",50]]' }) },
      self: async () => ({ cursor: hand ? { name: 'coal', count: hand } : null }),
      guiSlot: async () => ({ ok: true, at: 'bag' }),
      click: async (at: string, button?: number) => { if (at === 'slot') { inside += hand; hand = 0; } else hand = button === undefined ? 50 : 25; },
      rightClicks: async () => {}, // dead clicks: nothing goes back
      clearCursor: async () => { hand = 0; return { ok: true }; },
      until: async (read: () => Promise<any>) => ({ held: true, value: await read() }),
    });
    const r = await p.putFromBag({}, 'slot', 'coal', 20, 16, until);
    if (until === 0) assert.deepEqual([r.ok, r.count, inside], [true, 25, 25]);
    else assert.deepEqual([r.ok, r.reason, inside], [false, 'could not take exactly that many', 0]);
  }
});
