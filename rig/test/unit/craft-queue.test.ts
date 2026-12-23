// Unit: what the crafting queue says about time (craft-queue.ts), and Player.craft / cancelCraft against a fake queue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queuedReport, queuedNote, readyIn } from '../../src/craft-queue.ts';
import { Player } from '../../src/player.ts';

const q = (...e: [string, number, number][]) => e.map(([recipe, count, ready_in]) => ({ recipe, count, ready_in }));

test('other work in front: said above 60 s, not at 60 (boundary), with what stands there', () => {
  assert.deepEqual(queuedReport('rocket-silo', q(['copper-cable', 5, 60]), q(['copper-cable', 5, 60], ['rocket-silo', 1, 90]), 0), { ready_in_seconds: 90 });
  const before = q(['copper-cable', 120, 30], ['space-platform-foundation', 60, 780]);
  const r = queuedReport('rocket-silo', before, q(...before.map((e) => [e.recipe, e.count, e.ready_in - 2] as [string, number, number]), ['rocket-silo', 1, 808]), 2);
  assert.equal(r.ready_in_seconds, 808);
  assert.match(r.note!, /^about 778 s of other work stands in front in the crafting queue \(60 space platform foundation, 240 copper cable\): rocket silo is ready in about 808 s\. Ingredients in the queue are not lost/);
});

test('own work: a note above 120 s, none at 120', () => {
  assert.equal(queuedReport('a', [], q(['a', 1, 120]), 0).note, undefined);
  assert.match(queuedReport('a', [], q(['a', 1, 121]), 0).note!, /keeps your hands crafting for about 121 s.*assembling machine/);
});

test('readyIn takes the last entry of a recipe; nothing queued gives no note', () => {
  assert.equal(readyIn(q(['a', 1, 5], ['b', 1, 8], ['a', 1, 12.2]), 'a'), 13);
  assert.equal(queuedNote(q(['b', 1, 8]), 'a'), undefined);
});

/** A queue on a fake HUD: a right click on a slot cancels 5 (one ingredient back per craft), a left click 1. */
function fake(queue: { recipe: string; count: number; ready_in?: number }[], stuck = false) {
  const clicks: [number, number][] = [];
  const inv = new Map<string, number>();
  const bridge = { raw: async (r: any) => r.op !== 'gui' ? { ok: false, error: 'no' }
    : { ok: true, fields: ['class', 'x', 'y', 'w', 'h', 'depth', 'index', 'parent', 'toggled'], widgets: [['N4agui6WindowE', 0, 0, 3000, 2000, 0, 0, -1, null], ...queue.map((_, i) => ['17CraftingQueueSlot', (100 + i * 30) * p.window.pxPerPt, 690, 25, 25, 2, i, 0, null])] } };
  const p = new Player(bridge as any, 't') as any;
  p.closeMap = p.closeGui = async () => ({ ok: true });
  p.self = async () => ({ tick: 0, inventory: [...inv].map(([name, count]) => ({ name, count })), ammo: [], crafting: queue.map((e) => ({ ...e })) });
  p.click = async (pt: { x: number }, button = 1) => {
    const at = Math.floor((pt.x - 100) / 30), n = Math.min(button === 3 ? 5 : 1, queue[at]!.count);
    clicks.push([at, n]);
    if (stuck) return;
    inv.set('copper-plate', (inv.get('copper-plate') ?? 0) + n);
    if ((queue[at]!.count -= n) === 0) queue.splice(at, 1);
  };
  return { p: p as Player, clicks, queue };
}

test('cancelCraft clicks the entry: right click for 5, left for 1, and says what came back', async () => {
  const f = fake([{ recipe: 'copper-cable', count: 12 }, { recipe: 'iron-gear-wheel', count: 3 }]);
  const r = await f.p.cancelCraft('copper-cable', 7) as any;
  assert.deepEqual([r.ok, r.cancelled, r.left, r.back], [true, 7, 5, { 'copper-plate': 7 }]);
  assert.deepEqual(f.clicks, [[0, 5], [0, 1], [0, 1]]);
  const all = await f.p.cancelCraft('copper-cable') as any;
  assert.deepEqual([all.cancelled, all.left], [5, 0]);
  assert.deepEqual(f.queue, [{ recipe: 'iron-gear-wheel', count: 3 }]);
});

test('cancelCraft: not queued is said; a click that cancels nothing is a failure', async () => {
  assert.match(((await fake([]).p.cancelCraft('lab')) as any).reason, /lab is not in the crafting queue \(empty\)/);
  const f = fake([{ recipe: 'lab', count: 2 }], true);
  const r = await f.p.cancelCraft('lab') as any;
  assert.deepEqual([r.ok, r.left, f.clicks.length], [false, 2, 1]);
});

test('intermediates: never "ready" for the bag, and cancel leaves those of another craft alone', async () => {
  const queue = [{ recipe: 'gear', count: 5, prerequisite: true }, { recipe: 'lab', count: 1 }, { recipe: 'gear', count: 2 }];
  assert.equal(queuedNote([queue[0]!, queue[1]!], 'gear'), undefined);
  const f = fake(queue);
  const r = await f.p.cancelCraft('gear') as any;
  assert.deepEqual([r.ok, r.cancelled, r.queue], [true, 2, 'lab x1']);
  assert.deepEqual(f.clicks.map((c) => c[0]), [2, 2]);
});

test('a missing-ingredients craft of an item that is already queued says so', async () => {
  const bridge = { raw: async () => ({ ok: true, result: JSON.stringify({ known: true, enabled: true, hand: true, craftable: 0, cats: ['crafting'] }) }) };
  const p = new Player(bridge as any, 't') as any;
  p.self = async () => ({ inventory: [], crafting: q(['rocket-silo', 1, 41]) });
  p.openInventory = p.closeGui = async () => ({ ok: true });
  const r = await p.craft('rocket-silo') as any;
  assert.equal(r.reason, 'missing ingredients');
  assert.match(r.why, /^1 rocket silo already in the crafting queue, ready in about 41 s: .*not lost/);
});

/** A HUD that shows `fits` entries and a button that opens the rest; `shift` finishes the front entry between the queue read and the click. */
function hud(queue: { recipe: string; count: number; ready_in?: number }[], o: { fits?: number; shift?: boolean; fail?: () => void } = {}) {
  const fits = o.fits ?? 99;
  let open = false, reads = 0, done = false;
  const cancelled: string[] = [];
  const px = () => p.window.pxPerPt;
  const bridge = { raw: async (r: any) => {
    if (r.op !== 'gui') return { ok: false, error: 'no' };
    const n = open ? queue.length : Math.min(fits, queue.length);
    const widgets = [['N4agui6WindowE', 0, 0, 3000, 2000, 0, 0, -1, null],
      ...Array.from({ length: n }, (_, i) => ['17CraftingQueueSlot', (100 + i * 30) * px(), 690, 25, 25, 2, i, 0, null]),
      ...(queue.length > fits ? [['10IconButton', 900 * px(), 690, 25, 25, 2, n, 0, null]] : [])];
    if (o.shift && !done && reads >= 2) { done = true; queue.shift(); } // the first tree read after the queue was read
    return { ok: true, fields: ['class', 'x', 'y', 'w', 'h', 'depth', 'index', 'parent', 'toggled'], widgets };
  } };
  const p = new Player(bridge as any, 't') as any;
  p.closeMap = p.closeGui = async () => ({ ok: true });
  p.self = async () => { reads++; return { tick: 0, inventory: [], ammo: [], crafting: queue.map((e) => ({ ...e })) }; };
  p.click = async (pt: { x: number }, button = 1) => {
    const c = p.stopped();
    if (c) throw c;
    if (pt.x > 800) { open = !open; return; }
    o.fail?.();
    const at = Math.floor((pt.x - 100) / 30), e = queue[at];
    if (!e) return;
    cancelled.push(e.recipe);
    if ((e.count -= Math.min(button === 3 ? 5 : 1, e.count)) === 0) queue.splice(at, 1);
  };
  return { p, cancelled, queue, isOpen: () => open };
}
const three = () => [{ recipe: 'iron-chest', count: 1 }, { recipe: 'iron-gear-wheel', count: 1 }, { recipe: 'lab', count: 1 }];

test('cancelCraft: a queue that shifts between read and click does not cancel the neighbour', async () => {
  const f = hud(three(), { shift: true });
  const r = await f.p.cancelCraft('iron-gear-wheel') as any;
  assert.deepEqual([r.ok, r.cancelled, f.cancelled], [true, 1, ['iron-gear-wheel']]);
});

test('undoWrong: a queue that shifts between read and click does not cancel the neighbour', async () => {
  const f = hud(three(), { shift: true });
  const r = await f.p.undoWrong('inserter', [{ recipe: 'iron-gear-wheel', gained: 1 }]);
  assert.match(r.why, /I cancelled it/);
  assert.deepEqual(f.cancelled, ['iron-gear-wheel']);
});

test('a front entry that finishes within 1 s is waited out (1 s itself counts)', async () => {
  const queue = [{ recipe: 'iron-chest', count: 1, ready_in: 1 }, { recipe: 'lab', count: 1, ready_in: 30 }];
  const f = hud(queue);
  setTimeout(() => queue.shift(), 200);
  const t0 = Date.now();
  const r = await f.p.cancelCraft('lab') as any;
  assert.ok(Date.now() - t0 >= 180);
  assert.deepEqual([r.ok, f.cancelled], [true, ['lab']]);
});

const long = () => ['a', 'b', 'c', 'd', 'e'].map((recipe) => ({ recipe, count: 1 }));

test('the opened list is closed again: after success, after an error, after a stop; both callers', async () => {
  const ok = hud(long(), { fits: 2 });
  assert.equal((await ok.p.cancelCraft('e') as any).ok, true);
  assert.equal(ok.isOpen(), false);
  const err = hud(long(), { fits: 2, fail: () => { throw new Error('boom'); } });
  await assert.rejects(err.p.cancelCraft('e'), /boom/);
  assert.equal(err.isOpen(), false);
  const stop: ReturnType<typeof hud> = hud(long(), { fits: 2, fail: () => { stop.p.halt(); throw stop.p.stopped(); } });
  await assert.rejects(stop.p.cancelCraft('e'), /halted/);
  assert.equal(stop.isOpen(), false);
  const undo = hud(long(), { fits: 2 });
  await undo.p.undoWrong('x', [{ recipe: 'e', gained: 1 }]);
  assert.deepEqual([undo.cancelled, undo.isOpen()], [['e'], false]);
});

test('copper cable comes in twos: the queue is told in items', () => {
  assert.match(queuedNote(q(['copper-cable', 5, 3]), 'copper-cable')!, /^10 copper cable already/);
  assert.match(queuedReport('rocket-silo', q(['copper-cable', 60, 90]), q(['copper-cable', 60, 90], ['rocket-silo', 1, 120]), 0).note!, /\(120 copper cable\)/);
});
