// A dead player's body: where its slots are, also in a window that scrolls, and the real Player emptying it against a fake that follows
// the game (measured, 2.1.28): Ctrl+click moves one kind, on an empty slot all the rest that fits; an empty body and its window are gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodySlots, parseTree } from '../../src/layout.ts';
import { bodyHolds } from '../../src/machines.ts';
import { Player } from '../../src/player.ts';

/** The window as the bridge lists it at one pixel a point: the bag's table, then the body's with only the rows in sight. */
function gui(size: number, scrolled = 0, inSight = 18) {
  const rows = Math.ceil(size / 10), w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['12ContainerGui', 360, 20, 550, 620, 1, 0, 0]];
  const table = (x: number, y: number, n: number, from: number, to: number) => {
    const inv = w.push(['12InventoryGui', x, 160, 250, 450, 2, 0, 1]) - 1;
    const t = w.push(['N4agui5TableE', x, y - from * 25, 250, Math.ceil(n / 10) * 25, 3, 0, inv]) - 1;
    for (let i = from * 10; i < Math.min(n, to * 10); i++) w.push(['16InventoryGuiSlot', x + 25 * (i % 10), y + 25 * (Math.floor(i / 10) - from), 25, 25, 4, 0, t]);
  };
  table(378, 60, 80, 0, 8);
  table(651, 160, size, scrolled, Math.min(rows, scrolled + inSight));
  return parseTree({ widgets: w }, 1);
}

test('slots of a body are numbered by their place, also when the window scrolls; another size is not taken for it', () => {
  assert.deepEqual([...bodySlots(gui(1), 1)!.keys()], [1]);
  assert.deepEqual(bodySlots(gui(40), 40)!.get(12)!.rect, { x: 676, y: 185, w: 25, h: 25 });
  const s = bodySlots(gui(246, 7), 246)!;
  assert.deepEqual([s.get(70), s.get(71)!.rect, s.get(246)!.rect], [undefined, { x: 651, y: 160, w: 25, h: 25 }, { x: 776, y: 585, w: 25, h: 25 }]);
  assert.equal(bodySlots(gui(40), 60), null);
});

test('what a body holds is told short: the five largest amounts and how many kinds more', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((name, i) => ({ name, count: i + 1 }));
  assert.deepEqual(bodyHolds([...items, { name: 'a', count: 9 }], 7), { slots: 7, holds: { a: 10, f: 6, e: 5, d: 4, c: 3 }, more_kinds: 1 });
  assert.deepEqual(bodyHolds(items.slice(0, 5), 5).more_kinds, undefined);
});

type S = [string, number] | null;
/** stack size 100 for everything. dead: the clicks do nothing. closes: the window goes although the body stays. */
function fake(o: { body: S[]; bag?: S[]; size?: number; dead?: true; closes?: true }) {
  const body = o.body.map((s) => s && [...s] as S), bag: S[] = Array.from({ length: o.size ?? 80 }, (_, i) => (o.bag ?? [])[i] ?? null);
  const w = { body, bag, clicks: [] as number[], open: true, closed: 0 };
  const put = (s: [string, number]) => {
    for (const part of [true, false]) for (let i = 0; i < bag.length && s[1]; i++) {
      const b = bag[i];
      if (part ? b?.[0] !== s[0] : b) continue;
      const k = Math.min(s[1], 100 - (b?.[1] ?? 0)); bag[i] = [s[0], (b?.[1] ?? 0) + k]; s[1] -= k;
    }
  };
  const listed = (l: S[]) => l.flatMap((s, i) => (s ? [{ slot: i + 1, name: s[0], count: s[1] }] : []));
  const opened = () => (w.open ? { name: 'character-corpse', type: 'character-corpse', position: { x: 1, y: 1 }, inventories: { contents: { size: body.length, items: listed(body) } } } : null);
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    name: 'a', bridge: { raw: async (q: { code: string }) => ({ ok: true, result: q.code.includes('character_ammo') ? '[]' : q.code.includes('prototypes.item') ? '100' : q.code.includes('tostring(#') ? String(bag.length) : JSON.stringify(listed(bag).map((s) => [s.slot, s.name, s.count])) }) },
    self: async () => ({ inventory: listed(bag), cursor: null }), inReach: async () => ({ ok: true, entity: {} }), clearCursor: async () => ({ ok: true }),
    openEntity: async () => ({ ok: true, opened: opened() }), opened: async () => opened(), closeGui: async () => { w.closed++; return { ok: true }; },
    nearby: async () => (body.some((s) => s) ? [{ name: 'character-corpse' }] : []),
    guiSlot: async (_o: unknown, _r: string, slot: number) => ({ ok: true, at: { x: 0, y: slot } }),
    ctrlClick: async (q: { y: number }) => {
      w.clicks.push(q.y);
      if (o.closes) w.open = false;
      if (o.dead || o.closes) return;
      const kind = body[q.y - 1]?.[0];
      body.forEach((s, i) => { if (s && (!kind || s[0] === kind)) { put(s); if (!s[1]) body[i] = null; } });
      if (!body.some((s) => s)) w.open = false;
    },
    until: async (read: () => Promise<any>, ok: (v: any) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  });
  return { w, take: () => p.takeFrom({ name: 'character-corpse', position: { x: 1, y: 1 } }) };
}
const BODY: S[] = [['belt', 100], ['belt', 100], ['turret', 50], ['pipe', 100], ['pipe', 20]];

test('a body is emptied by two clicks, one kind of one slot or forty', async () => {
  const f = fake({ body: BODY }), r = await f.take();
  assert.deepEqual([r.ok, r.taken, r.left, r.why], [true, { belt: 200, turret: 50, pipe: 120 }, undefined, undefined]);
  assert.deepEqual(f.w.clicks, [3, 3]);
  const one = fake({ body: [['belt', 5]] });
  assert.deepEqual([(await one.take()).taken, one.w.clicks], [{ belt: 5 }, [1]]);
  const many = fake({ body: Array.from({ length: 40 }, (_, i) => [`i${i}`, 1]) });
  assert.deepEqual([Object.keys((await many.take()).taken).length, many.w.clicks], [40, [1, 1]]);
});

test('a bag too full: what stays is named; with no slot free only part stacks are filled', async () => {
  const f = fake({ body: BODY, size: 2 }), r = await f.take();
  assert.equal(r.ok, true);
  assert.deepEqual(r.taken, { turret: 50, belt: 100 });
  assert.deepEqual(r.left, { slots: 3, holds: { pipe: 120, belt: 100 } });
  assert.match(r.why, /^your bag is full and left says/);
  const part = fake({ body: BODY, size: 1, bag: [['pipe', 70]] }), q = await part.take();
  assert.deepEqual([q.ok, q.taken, q.left.holds], [true, { pipe: 30 }, { belt: 200, pipe: 90, turret: 50 }]);
  const full = fake({ body: BODY, size: 1, bag: [['wood', 100]] }), n = await full.take();
  assert.deepEqual([n.ok, n.left.slots, full.w.clicks], [false, 5, []]);
  assert.match(n.reason, /^your bag is full/);
});

test('clicks that do nothing and a window that closes early are said, and the window is closed on every way out', async () => {
  for (const [o, why] of [[{ dead: true }, /^nothing taken: call again/], [{ closes: true }, /^the window of the body closed/], [{ body: [] }, /^the body is empty/]] as const) {
    const f = fake({ body: BODY, ...(o as object) }), r = await f.take();
    assert.equal(r.ok, false);
    assert.match(r.reason, why);
    assert.equal(f.w.closed, 1);
  }
});
