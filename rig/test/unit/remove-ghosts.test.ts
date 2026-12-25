// remove_ghosts against a small fake map that behaves as the game does: the planner takes every ghost under its rectangle and crosses out what stands
// there, with Shift it takes crosses off, the right button takes the ghost under the pointer. No rectangle ever goes over something that stands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inputStop, Cancelled, stoppable, type StopReason } from '../../src/cancel.ts';
import { GHOSTS_IN, MOST_SIDE, removeGhosts, removeText, type GhostHands, type RemoveOptions } from '../../src/routines/remove-ghosts.ts';

type T = { name: string; x: number; y: number; r?: number };
type Op = { op: string; x?: number; y?: number; button?: number; down?: boolean; key?: string };
const boxOf = (t: T, r = t.r ?? 1) => ({ left_top: { x: t.x - r, y: t.y - r }, right_bottom: { x: t.x + r, y: t.y + r } });
/** health null: a dead body. sly: a thing the read does not show until the planner went over it (built by a robot in that moment). onMark: in the moment a cross
 *  is made. numb: Shift takes no cross off. As the real hands: a stopped call sends nothing outside its cleanup. */
type Fake = { health?: number | null; sly?: T; stuck?: T; fails?: () => boolean; hidden?: T; onMark?: () => void; numb?: boolean };
function fake(map: { ghosts: T[]; stands?: T[]; marked?: T[] }, o: Fake = {}) {
  const st = { ghosts: [...map.ghosts], stands: [...(map.stands ?? [])], marked: [...(map.marked ?? [])], mode: 1, hand: false as string | false, mouse: { x: 0, y: 0 }, drags: 0, undone: 0, clicks: 0, held: new Set<string>() };
  const zoom = 8;
  const world = () => ({ x: (st.mouse.x - 640) / zoom, y: (st.mouse.y - 340) / zoom });
  const over = (t: T, x: number, y: number) => Math.abs(t.x - x) <= (t.r ?? 1) && Math.abs(t.y - y) <= (t.r ?? 1);
  /** The crown of a tree lies over a ghost for the pointer too. */
  const under = () => { const { x, y } = world(); if (st.stands.some((t) => t.name.startsWith('tree') && over(t, x, y))) return undefined; const g = st.ghosts.find((t) => over(t, x, y)); return g === o.hidden ? undefined : g; };
  const reply = (code: string): unknown => {
    if (code.includes('physical_position')) return { health: 'health' in o ? o.health : 300, now: 0, alerts: [] };
    if (code.includes('cursor_ghost')) { const g = under(); return { surface: 'nauvis', mode: st.mode, zoom: 1, opened: 0, ghost: null, tick: 1, ...(g ? { selected: 'entity-ghost', at: { x: g.x, y: g.y } } : {}) }; }
    if (code.includes('ghost_name')) {
      if (o.fails?.()) throw new Error('lost');
      const a = (JSON.parse(code.match(/\[==\[(.*)\]==\]/)![1]!) as { box: { left_top: T; right_bottom: T } }).box, here = (t: T) => t.x + (t.r ?? 1) >= a.left_top.x && t.x - (t.r ?? 1) <= a.right_bottom.x && t.y + (t.r ?? 1) >= a.left_top.y && t.y - (t.r ?? 1) <= a.right_bottom.y;
      const row = (t: T) => ({ name: t.name, x: t.x, y: t.y, box: boxOf(t), ...(t.name.startsWith('tree') ? { tree: true } : {}) });
      return { ghosts: st.ghosts.filter(here).map(row), stands: st.stands.filter(here).map(row), marked: st.marked.filter(here).map(({ name, x, y }) => ({ name, x, y })) };
    }
    if (code.includes('cursor_stack')) return { name: st.hand };
    return [];
  };
  let from: { x: number; y: number } | undefined;
  const gate = () => { const s = inputStop(); if (s) throw s; };
  const cross = (l: T[]) => { st.marked.push(...l); if (l.length) o.onMark?.(); };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (r: { op: string; code?: string }) => (r.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify(reply(r.code ?? '')) }) },
    openMap: async () => { st.mode = 3; return { ok: true }; }, closeMap: async () => { st.mode = 1; return { ok: true }; }, releaseAll: async () => { st.held.clear(); },
    looks: { map: async () => { st.mode = 3; return { ok: true }; } },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: st.mode === 1 ? 'game' : 'chart_zoomed_in', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * zoom, y: 340 + p.y * zoom }),
    moveMouse: async (p: { x: number; y: number }) => { gate(); st.mouse = p; }, type: async () => {}, tap: async (k: string) => { gate(); if (k === 'clear-cursor') st.hand = false; }, click: async () => {},
    seq: async (ops: Op[]) => {
      gate();
      for (const q of ops) {
        if (q.op === 'key') { if (q.down) st.held.add(q.key!); else st.held.delete(q.key!); if (q.key === 'D' && q.down && st.held.has('Left Option')) st.hand = 'deconstruction-planner'; }
        if (q.op === 'mouse_move') st.mouse = { x: q.x!, y: q.y! };
        if (q.op !== 'mouse_button') continue;
        const w = world(), left = q.button !== 3;
        if (q.down) st.held.add(`b${q.button}`); else st.held.delete(`b${q.button}`);
        if (!left) { const g = q.down ? under() : undefined; if (g && g !== o.stuck) { st.clicks++; st.ghosts = st.ghosts.filter((t) => t !== g); if (g === o.sly) { st.stands.push(g); cross([g]); } } continue; }
        if (q.down) { from = w; continue; }
        if (!from || !st.hand) continue;
        const a = from, hit = (t: T) => t.x + (t.r ?? 1) >= a.x && t.x - (t.r ?? 1) <= w.x && t.y + (t.r ?? 1) >= a.y && t.y - (t.r ?? 1) <= w.y;
        if (st.held.has('Left Shift')) { st.undone++; if (!o.numb) st.marked = st.marked.filter((t) => !hit(t)); continue; }
        st.drags++;
        if (o.sly && hit(o.sly)) { st.stands.push(o.sly); }
        st.ghosts = st.ghosts.filter((t) => !hit(t) || t === o.stuck);
        cross(st.stands.filter((t) => hit(t) && !st.marked.includes(t)));
      }
    },
  };
  return { h: h as unknown as GhostHands, st, o };
}
const AREA = { x1: -30, y1: -30, x2: 30, y2: 30 };
const run = async (map: Parameters<typeof fake>[0], o: Parameters<typeof fake>[1] = {}, more: Partial<RemoveOptions> = {}) => {
  const f = fake(map, o), r = await removeGhosts(f.h, { ...AREA, ...more });
  assert.deepEqual([f.st.mode, f.st.hand, [...f.st.held]], [1, false, []], 'the map is closed, the hand empty, nothing held');
  return { r, st: f.st };
};
const laser = (x: number, y: number): T => ({ name: 'laser-turret', x, y }), wall = (x: number, y: number): T => ({ name: 'stone-wall', x, y, r: 0.5 });

test('ghosts in the open go with one drag; the area counts to its edge, what lies outside stays', async () => {
  const out = laser(31, 0), { r, st } = await run({ ghosts: [laser(-10, 0), laser(-7, 0), laser(30, 0), out] });
  assert.deepEqual([r.ok, r.removed, st.ghosts, st.drags], [true, { 'laser-turret': 3 }, [out], 1], r.reason);
  assert.match(r.check!, /^looked again: none of the \d+ other things there has a new cross$/);
});

test('ghosts among standing turrets, walls, trees and items: no drag goes over one, those alone are right-clicked, nothing gets a cross', async () => {
  const stands = [laser(-10, 3), wall(-4, 0), { name: 'tree-01', x: 3, y: 1.5, r: 0.6 }, { name: 'item-on-ground', x: 11.5, y: 0, r: 0.2 }];
  const { r, st } = await run({ ghosts: [laser(-10, 0), laser(-7, 0), laser(-7, 3), laser(0, 0), laser(3, 4), laser(10, 0), laser(13, 0)], stands });
  assert.deepEqual([r.ok, st.ghosts, st.marked, st.stands.length], [true, [], [], 4], r.reason);
  assert.ok(st.drags >= 1 && st.clicks >= 1);
  assert.match(r.check!, /none of the 4 other/);
});

test('a robot sets one down in the moment of the drag: its cross is taken off again and the answer proves it; a cross from before stays', async () => {
  const old = wall(-20, -20), { r, st } = await run({ ghosts: [laser(-10, 0), laser(-4, 0)], stands: [old], marked: [old] }, { sly: laser(-7, 0) });
  assert.deepEqual([r.ok, st.marked], [true, [old]], r.reason);
  assert.ok(st.undone >= 1);
});

test('a ghost half under a tree is clicked beside it; one wholly under the crown goes with the planner, and the tree has no cross afterwards', async () => {
  const pole = { name: 'medium-electric-pole', x: 0, y: 0, r: 0.5 }, half = await run({ ghosts: [pole], stands: [{ name: 'tree-01', x: 0.8, y: 0, r: 0.9 }] });
  assert.deepEqual([half.r.ok, half.st.clicks, half.st.drags, half.st.marked], [true, 1, 0, []], half.r.reason);
  const tree = { name: 'tree-02', x: 0, y: 0.5, r: 1.3 }, whole = await run({ ghosts: [pole], stands: [tree] });
  assert.deepEqual([whole.r.ok, whole.st.ghosts, whole.st.marked, whole.st.clicks], [true, [], [], 0], whole.r.reason);
  const crossed = await run({ ghosts: [pole], stands: [tree], marked: [tree] });
  assert.deepEqual([crossed.r.ok, crossed.st.drags, crossed.st.marked], [false, 0, [tree]], 'a tree somebody else has marked keeps its cross: the ghost stays');
});

test('dry_run says what would go and what stands there, and sends nothing', async () => {
  const { r, st } = await run({ ghosts: [laser(0, 0), { name: 'gun-turret', x: 6, y: 0 }], stands: [wall(3, 0), wall(3, 1)] }, {}, { dryRun: true });
  assert.deepEqual([r.ok, r.would_remove, r.stands, st.ghosts.length, st.drags + st.clicks], [true, { 'laser-turret': 1, 'gun-turret': 1 }, { 'stone-wall': 2 }, 2, 0]);
  assert.equal(r.removed, undefined);
});

test('names, and what the team spares, stay with the reason; one that does not go is named', async () => {
  const gun = { name: 'gun-turret', x: 6, y: 0 }, kept = laser(-10, 0), { r, st } = await run({ ghosts: [laser(0, 0), laser(3, 0), gun, kept] }, {}, { names: ['laser-turret'], spare: async (l) => new Map(l.filter((g) => g.x === -10).map((g) => [g, 'kit has claimed it'])) });
  assert.deepEqual([r.ok, r.removed, st.ghosts], [true, { 'laser-turret': 2 }, [gun, kept]], r.reason);
  assert.deepEqual(r.left, ['1 gun-turret, the first at 6, 0: not among the names you gave', '1 laser-turret, the first at -10, 0: kit has claimed it']);
  const g = laser(0, 0), stuck = await run({ ghosts: [g, laser(6, 0)] }, { stuck: g });
  assert.deepEqual([stuck.r.ok, stuck.r.removed], [true, { 'laser-turret': 1 }]);
  assert.match(stuck.r.left![0]!, /1 laser-turret, the first at 0, 0: not taken/);
  assert.equal(stuck.r.next, 'call again for what is left');
  const none = await run({ ghosts: [g] }, { hidden: g });
  assert.deepEqual([none.r.ok, none.st.clicks, none.st.drags], [true, 0, 1], 'not clicked while the pointer does not find it: the planner takes it');
});

test('refused with a reason: no ghosts, an area too large, a dead body; a read that fails midway closes the map and lets go', async () => {
  assert.match((await run({ ghosts: [] })).r.reason!, /^no ghosts in that area/);
  const wide = (side: number) => run({ ghosts: [] }, {}, { x1: 0, x2: side, y1: 0, y2: 1 });
  assert.match((await wide(MOST_SIDE)).r.reason!, /^no ghosts/);
  assert.match((await wide(MOST_SIDE + 1)).r.reason!, /at most 200 by 200/);
  assert.match((await run({ ghosts: [laser(0, 0)] }, { health: null })).r.reason!, /character is dead/);
  let n = 0;
  const cut = await run({ ghosts: [laser(0, 0), laser(3, 0)] }, { fails: () => ++n > 2 });
  assert.equal(cut.r.ok, false);
  assert.match(cut.r.reason!, /lost/);
});

for (const why of ['alarm', 'died', 'chat', 'timeout'] as StopReason[]) test(`stopped (${why}) in the moment a cross is made: it is taken off all the same, on a turret, on a tree and after a right-click`, async () => {
  const pole = { name: 'medium-electric-pole', x: 0, y: 0, r: 0.5 }, tree = { name: 'tree-02', x: 0, y: 0.5, r: 1.3 }, built = laser(-7, 0);
  for (const [map, sly] of [[{ ghosts: [laser(-10, 0), laser(-4, 0), laser(20, 20)] }, built], [{ ghosts: [pole, laser(20, 20)], stands: [tree] }, undefined], [{ ghosts: [built, laser(20, 20)], stands: [wall(-7, 4), wall(6, 10)] }, built]] as [Parameters<typeof fake>[0], T | undefined][]) {
    const ctl = new AbortController(), f = fake(map, { ...(sly ? { sly } : {}), onMark: () => ctl.abort(new Cancelled(why)) });
    let r: Awaited<ReturnType<typeof removeGhosts>> | undefined;
    await stoppable(async () => { r = await removeGhosts(f.h, AREA); }, { hands: f.h as never, limitMs: 20_000, signals: [ctl.signal] });
    assert.ok(ctl.signal.aborted, 'the cross was made');
    assert.deepEqual([r!.ok, r!.interrupted, f.st.marked, f.st.hand, f.st.mode], [false, why, [], false, 1], r!.reason);
    assert.match(r!.check!, /none of the \d+ other things there has a new cross/);
  }
});

test('a cross that does not come off is a failure with its place, also when the call was stopped; the next call takes it for no old one', async () => {
  const f = fake({ ghosts: [laser(-10, 0), laser(-4, 0)], stands: [wall(-20, -20)], marked: [wall(-20, -20)] }, { sly: laser(-7, 0), numb: true });
  const first = await removeGhosts(f.h, AREA);
  assert.equal(first.ok, false);
  assert.match(first.reason!, /1 laser-turret has a cross that was not there before, at -7, 0/);
  const again = await removeGhosts(f.h, AREA);
  assert.equal(again.ok, false);
  assert.match(again.reason!, /laser-turret .*at -7, 0/, 'no ghosts are left, the cross is still named');
  assert.match((await removeGhosts(f.h, { ...AREA, dryRun: true })).reason!, /laser-turret .*at -7, 0/);
  f.o.numb = false;
  const third = await removeGhosts(f.h, AREA);
  assert.deepEqual([f.st.marked.map((t) => t.name), third.check], [['stone-wall'], 'the cross an earlier call left on 1 laser-turret at -7, 0 is off again']);
});

test('no look after the last stroke: the answer does not claim that nothing has a cross, and the next call makes it good', async () => {
  let cut = false;
  const f = fake({ ghosts: [laser(-10, 0), laser(-4, 0)] }, { sly: laser(-7, 0), numb: true, fails: () => cut, onMark: () => { cut = true; } });
  const r = await removeGhosts(f.h, AREA);
  assert.equal(r.ok, false);
  assert.match(r.check!, /^not looked again round -7, 0/);
  cut = f.o.numb = false;
  await removeGhosts(f.h, AREA);
  assert.deepEqual(f.st.marked, []);
});

test('the call that is named elsewhere has the area ready to copy; the read asks for no write', () => {
  assert.equal(removeText([laser(15.5, 218), laser(20, 230), wall(27, 242.5)]), 'remove_ghosts with x1 15, y1 218, x2 27, y2 243, names "laser-turret, stone-wall"');
  assert.doesNotMatch(GHOSTS_IN, /order_|cancel_|can_insert/);
});
