// The planner against every sequence of clicks for small cases, and on the numbers agents asked for in play.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aboutRange, clickPlan, exactByNature, firstBatch, planGive, planTransfer, type Act, type Side, type Slot } from '../../src/transfer-plan.ts';

const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const halfOf = (n: number) => Math.max(1, Math.floor(n / 2)); // as measured in the game: a half sent over rounds down
const side = (total: number, stack: number, free = 40, sorts = false): Side => ({ stacks: Array.from({ length: Math.ceil(total / stack) }, (_, i) => Math.min(stack, total - i * stack)), free, sorts });

// ---------- a second, plain model of the clicks: slots one by one ----------
type Box = { slots: number[]; sorts: boolean };
const box = (s: Side, stack: number): Box => settle({ slots: [...s.stacks, ...Array<number>(s.free).fill(0)], sorts: false }, stack, !!s.sorts);
function settle(b: Box, stack: number, sorts = b.sorts): Box {
  if (!sorts) return { ...b, sorts };
  let left = sum(b.slots);
  return { sorts, slots: b.slots.map(() => { const k = Math.min(stack, left); left -= k; return k; }) };
}
function step(from: Box, to: Box, act: { way: string; at: number }, stack: number): [Box, Box, number] {
  const a = [...from.slots], b = [...to.slots];
  let moved = 0;
  for (const i of act.way === 'all' || act.way === 'halves' ? a.keys() : [act.at]) {
    let n = a[i] && (act.way === 'half' || act.way === 'halves') ? halfOf(a[i]!) : a[i]!;
    for (const empty of [false, true]) for (let k = 0; k < b.length && n; k++) {
      if ((b[k] === 0) !== empty) continue;
      const m = Math.min(n, stack - b[k]!); b[k]! += m; a[i]! -= m; n -= m; moved += m;
    }
  }
  return [settle({ ...from, slots: a }, stack), settle({ ...to, slots: b }, stack), moved];
}
/** The fewest actions to net n over all sequences of up to depth clicks, each ended by the hand or not. */
function brute(from: Side, to: Side, stack: number, n: number, depth: number): number {
  let best = Infinity;
  const seen = new Map<string, number>();
  const go = (f: Box, t: Box, net: number, used: number) => {
    if (used >= best) return;
    if (net === n) { best = used; return; }
    const r = Math.abs(n - net);
    for (const c of (net < n ? f : t).slots) if (c >= r) best = Math.min(best, used + clickPlan(c, r, r).cost);
    if (used === depth) return;
    const key = JSON.stringify([f.slots, t.slots]);
    if ((seen.get(key) ?? Infinity) <= used) return;
    seen.set(key, used);
    for (const back of [false, true]) for (const way of ['all', 'halves', 'stack', 'half']) for (const [at, c] of (back ? t : f).slots.entries()) {
      if (!c || ((way === 'all' || way === 'halves') && at !== (back ? t : f).slots.findIndex((x) => x > 0))) continue;
      const [a, b, m] = back ? step(t, f, { way, at }, stack) : step(f, t, { way, at }, stack);
      if (m) go(back ? b : a, back ? a : b, net + (back ? -m : m), used + 1);
    }
  };
  go(box(from, stack), box(to, stack), 0, 0);
  return best;
}
/** Carries a plan out on the plain model; returns the net and checks that each stack named is there. */
function run(from: Side, to: Side, stack: number, acts: Act[]): number {
  let f = box(from, stack), t = box(to, stack), net = 0;
  for (const a of acts) {
    if (a.way === 'hand') { net += a.back ? -a.n! : a.n!; continue; }
    const src = a.back ? t : f, at = src.slots.indexOf(a.count);
    assert.ok(at >= 0, `no stack of ${a.count}`);
    const [x, y, m] = step(src, a.back ? f : t, { way: a.way, at }, stack);
    [f, t] = a.back ? [y, x] : [x, y];
    net += a.back ? -m : m;
  }
  return net;
}

test('never more actions than the best of all click sequences, bag to chest and chest to bag', () => {
  let cases = 0;
  for (const stack of [4, 7, 10]) for (const total of [1, 3, stack, stack + 3, 2 * stack, 3 * stack - 2, 3 * stack]) for (const has of [0, 3]) for (const into of [true, false]) {
    const from = side(total, stack, 3, into), to = side(has, stack, 4, !into);
    for (let n = 1; n <= total; n++) {
      const p = planTransfer({ from, to, stack, n }), best = brute(from, to, stack, n, 3);
      assert.equal(run(from, to, stack, p.acts), n, JSON.stringify({ stack, total, has, n, p }));
      assert.equal(p.moves, n);
      cases++;
      assert.ok(p.actions <= best, JSON.stringify({ stack, total, has, into, n, p, best }));
    }
  }
  assert.equal(cases, 900);
});

/** n, total, stack, most actions exact. */
const PLAY: [number, number, number, number][] = [[1000, 1000, 100, 1], [614, 1000, 100, 8], [850, 2400, 100, 5], [200, 4800, 100, 2], [75, 100, 100, 2], [18, 20, 50, 4], [1, 50, 50, 2]];
test('the numbers of play, both ways, in a few actions', () => {
  for (const [n, total, stack, most] of PLAY) for (const into of [true, false]) {
    const p = planTransfer({ from: side(total, stack, 20, into), to: side(0, stack, 60, !into), stack, n });
    assert.ok(p.moves === n && p.actions <= most, JSON.stringify([n, total, p]));
  }
});

test('stacks of 1, 10, 50, 100 and 200: exact is exact, about stays in its range with at most three single items', () => {
  for (const stack of [1, 10, 50, 100, 200]) for (const [n, total] of [[1000, 1000], [614, 1000], [850, 2400], [200, 4800], [75, 100], [18, 20], [37, 100], [1, 50]] as const) for (const into of [true, false]) {
    if (total / stack > 100) continue;
    const ask = { from: side(total, stack, 20, into), to: side(0, stack, 100, !into), stack, n };
    assert.equal(planTransfer(ask).moves, n);
    const p = planTransfer({ ...ask, about: true }), { lo, hi } = aboutRange(n, stack);
    assert.ok(p.moves >= lo && p.moves <= Math.min(hi, total) && p.singles <= 3, JSON.stringify([stack, n, total, p]));
  }
});

test('about: 80 percent and half a stack more are allowed, one beyond is not', () => {
  assert.deepEqual(aboutRange(40, 100), { lo: 32, hi: 90 });
  assert.deepEqual(aboutRange(41, 1), { lo: 33, hi: 41 });
});

test('a target with little room gets what fits and no more; a full one nothing', () => {
  for (const about of [false, true]) {
    assert.equal(planTransfer({ from: side(1000, 100, 0, true), to: { stacks: [100, 30], free: 1 }, stack: 100, n: 600, about }).moves, 170);
    assert.deepEqual(planTransfer({ from: side(1000, 100, 0, true), to: { stacks: [100], free: 0 }, stack: 100, n: 600, about }).acts, []);
  }
});

test('ways that failed are left out, down to the hand; with none left there is no plan', () => {
  const ask = { from: side(400, 100, 5, true), to: side(0, 100), stack: 100, n: 400 };
  assert.deepEqual(planTransfer(ask).acts.map((a) => a.way), ['all']);
  assert.ok(!planTransfer({ ...ask, without: ['all'] }).acts.some((a) => a.way === 'all'));
  assert.deepEqual(planTransfer({ ...ask, without: ['all', 'halves', 'stack', 'half'] }).acts.map((a) => [a.way, a.n]), [['hand', 100]]);
  assert.deepEqual(planTransfer({ ...ask, without: ['all', 'halves', 'stack', 'half', 'hand'] }).acts, []);
});

test('an output slot takes nothing back: no plan has a surplus', () => {
  for (let n = 1; n <= 50; n++) assert.ok(planTransfer({ from: side(50, 50), to: side(0, 50, 5, true), stack: 50, n, oneWay: true }).acts.every((a) => !a.back));
});

test('an odd stack: half of it is the smaller part, one single item goes whole; the hand takes up the larger part', () => {
  const odd = (count: number, way: Act['way']) => firstBatch([{ way, back: false, count }], [{ role: 'character', slot: 1, count }], [], { from: true, to: false }).moves;
  assert.deepEqual([1, 3, 7, 25, 99].map((c) => odd(c, 'half')), [1, 1, 3, 12, 49]);
  assert.deepEqual([1, 3, 7, 25, 99].map((c) => odd(c, 'halves')), [1, 1, 3, 12, 49]);
  assert.deepEqual(planTransfer({ from: side(25, 100, 5, true), to: side(0, 100), stack: 100, n: 12 }).acts, [{ way: 'half', back: false, count: 25 }]);
  assert.deepEqual(planGive(25, 12).gives, ['half']);
  assert.deepEqual(clickPlan(25, 13, 13), { half: true, back: 0, singles: 0, cost: 2 });
});

test('more moved than wanted already: the surplus goes back', () => {
  const p = planTransfer({ from: side(0, 100, 10, true), to: side(1000, 100), stack: 100, n: 900, done: 1000 });
  assert.deepEqual([p.moves, p.acts], [-100, [{ way: 'stack', back: true, count: 100 }]]);
});

test('the clicks sent together hit the stacks meant whether the bag closes up after each or not', () => {
  const STACK = 10;
  for (const total of [37, 40, 43]) for (let n = 1; n <= total; n++) for (const closes of [true, false]) {
    const from = side(total, STACK, 0, true), slots: Slot[] = from.stacks.map((count, i) => ({ role: 'character', slot: i + 3, count }));
    const acts = planTransfer({ from, to: side(0, STACK), stack: STACK, n }).acts;
    if (!acts.length || acts[0]!.back) continue;
    const b = firstBatch(acts, slots, [], { from: true, to: false });
    if (b.hand || b.clicks.some((c) => c.way === 'all' || c.way === 'halves')) continue;
    // The item's stacks with another item (0 here, as it must never be clicked) behind them.
    let bag = [...from.stacks], moved = 0;
    for (const c of b.clicks) {
      const i = c.at.slot - 3, k = c.way === 'half' && bag[i] ? halfOf(bag[i]!) : bag[i] ?? 0;
      assert.ok(k > 0, 'clicked a slot that holds another item by now');
      moved += k; bag[i]! -= k;
      if (closes) { const left = sum(bag); bag = Array.from({ length: Math.ceil(left / STACK) }, (_, j) => Math.min(STACK, left - j * STACK)); }
    }
    assert.equal(moved, b.moves);
  }
});

test('from the hand into a machine: all, half, half of the rest, single items only for what is left', () => {
  assert.deepEqual(planGive(50, 50), { gives: ['all'], moves: 50, singles: 0 });
  assert.deepEqual(planGive(100, 50), { gives: ['half'], moves: 50, singles: 0 });
  assert.deepEqual([planGive(20, 18).moves, planGive(20, 18).gives.length], [18, 4]);
  assert.equal(planGive(200, 10).singles, 10); // exact: nothing else gives ten
  assert.deepEqual(planGive(100, 45, { lo: 36, hi: 70 }), { gives: ['half'], moves: 50, singles: 0 });
  for (let have = 1; have <= 60; have++) for (let n = 1; n <= have; n++) {
    let hand = have, given = 0;
    for (const g of planGive(have, n).gives) { const k = g === 'all' ? hand : g === 'half' ? halfOf(hand) : 1; hand -= k; given += k; }
    assert.equal(given, n);
  }
});

test('counts met exactly without asking: small ones, modules, robots, magazines and packs on the way in', () => {
  for (const [item, n, into] of [['stone-furnace', 9, 'iron-chest'], ['speed-module-2', 20, 'beacon'], ['productivity-module', 12, undefined], ['construction-robot', 18, 'roboport'], ['firearm-magazine', 60, 'iron-chest'], ['automation-science-pack', 40, 'lab'], ['uranium-235', 40, 'centrifuge'], ['low-density-structure', 50, 'rocket-silo']] as const) assert.ok(exactByNature(item, n, into), item);
  for (const [item, n, into] of [['stone-furnace', 10, 'iron-chest'], ['iron-plate', 200, undefined], ['firearm-magazine', 60, undefined], ['automation-science-pack', 40, 'iron-chest'], ['uranium-235', 40, 'steel-chest'], ['uranium-235', 40, undefined], ['iron-plate', 40, 'assembling-machine-2']] as const) assert.ok(!exactByNature(item, n, into), item);
});
