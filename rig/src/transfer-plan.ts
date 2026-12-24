// The fewest clicks that move a number of items between two inventories, or from the hand into a machine, out of the ways the game
// offers (core.cfg: inventory-transfer, inventory-split, stack-transfer, stack-split, cursor-split, fast-entity-transfer,
// fast-entity-split, drop-cursor). Pure: rig/src/player.ts does the clicks, reads what is true afterwards and plans again.

/**
 * all: Ctrl+left on a slot, every stack of the item. halves: Ctrl+right, half of every stack. stack: Shift+left, that stack. half:
 * Shift+right, half of it. hand: a stack (or half) taken up, single items put down or back, the rest put down. A half that is
 * sent over rounds down, but is at least 1; a half taken up into the hand rounds up (both measured on 2.1.25, from the bag, a chest and the hand).
 */
export type Way = 'all' | 'halves' | 'stack' | 'half' | 'hand';
/** One side of an open window: its stacks of the item and its empty slots. sorts: a bag, which merges its stacks after every click. */
export type Side = { stacks: number[]; free: number; sorts?: boolean };
/** back: from the target to the source, a surplus. count: the stack clicked. n: how many the hand moves. */
export type Act = { way: Way; back: boolean; count: number; n?: number };
export type Plan = { acts: Act[]; /** Net, so less than the acts carry when a surplus goes back. */ moves: number; actions: number; singles: number };
export type Ask = {
  from: Side; to: Side; stack: number;
  /** How many are wanted in all, and how many of them have moved already (more than n: the surplus goes back). */
  n: number; done?: number;
  /** An easy number near n will do (see aboutRange) when the exact one needs more than FEW_SINGLES single items or EXACT_EXTRA more actions. */
  about?: boolean;
  /** A surplus cannot be put back (the output slot of a machine). */
  oneWay?: boolean;
  /** Ways that did nothing in this client. */
  without?: Iterable<Way>;
};

export const FEW_SINGLES = 3;
const EXACT_EXTRA = 3;
const DEPTH = 3; // clicks on single stacks tried after the whole ones
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const halfOf = (n: number) => Math.max(1, Math.floor(n / 2));

/** What "about n" allows: a fifth less, half a stack more. */
export const aboutRange = (n: number, stack: number): { lo: number; hi: number } => ({ lo: Math.ceil(n * 0.8), hi: n + Math.floor(stack / 2) });

/** Machines that wait for a full count: 35 of 40 uranium-235 start no enrichment. Their input slot gets the exact number as well. */
export const waitsForAll = (into: string): boolean => /^rocket-silo$|^centrifuge$/.test(into);

/**
 * Whether a count is met exactly although nobody said so: small numbers (buildings are asked for by the piece), modules, robots, and
 * on the way in magazines (the own gun keeps its reserve) and whatever goes into a lab or a machine that waits for all of it.
 */
export const exactByNature = (item: string, count: number, into?: string): boolean =>
  count < 10 || /-module(-\d)?$|-robot$/.test(item) || (into !== undefined && (/magazine$/.test(item) || /lab$/.test(into) || waitsForAll(into)));

/**
 * How to get items from a bag stack into a slot: take all or half of it, put `back` items back, then one left click, or `singles`
 * right clicks into the slot.
 */
export type ClickPlan = { half: boolean; back: number; singles: number; cost: number };

/**
 * The fewest clicks that put min to n of a bag stack of `have` into a slot, without ever more than n in it. A right click on a
 * stack takes half, rounded up, and leaves the rest rounded down (measured on 2.1.25). It cannot be halved twice: the bag sorts
 * and merges the stacks again. When the hand is below min, the cost counts the second trip for the rest.
 */
export function clickPlan(have: number, n: number, min: number): ClickPlan {
  let best: ClickPlan | undefined;
  const take = (p: ClickPlan) => { if (!best || p.cost < best.cost) best = p; };
  for (const half of [false, true]) {
    const h = half ? Math.ceil(have / 2) : have;
    if (h > n) take({ half, back: h - n, singles: 0, cost: 1 + h - n + 1 });
    else take({ half, back: 0, singles: 0, cost: 2 + (h < min ? 1 + min - h : 0) });
    if (h > min) take({ half, back: 0, singles: min, cost: 1 + min });
  }
  return best!;
}

const roomOf = (s: Side, stack: number) => s.free * stack + sum(s.stacks.map((c) => Math.max(0, stack - c)));

/** The side as the game shows it after a click: a bag has full stacks and one partial, a chest keeps what each slot holds. */
function tidy(s: Side, stack: number): Side {
  const stacks = s.stacks.filter((c) => c > 0).sort((a, b) => b - a);
  const slots = s.stacks.length + s.free;
  if (!s.sorts) return { ...s, stacks, free: slots - stacks.length };
  const total = sum(stacks), merged = Array.from({ length: Math.ceil(total / stack) }, (_, i) => Math.min(stack, total - i * stack));
  return { ...s, stacks: merged, free: slots - merged.length };
}

/** n more items in a side: partial stacks first, then empty slots. */
function put(s: Side, n: number, stack: number): Side {
  const stacks = s.stacks.map((c) => { const k = Math.min(n, Math.max(0, stack - c)); n -= k; return c + k; });
  let free = s.free;
  for (; n > 0 && free > 0; free--) { const k = Math.min(n, stack); stacks.push(k); n -= k; }
  return tidy({ ...s, stacks, free }, stack);
}

type State = { from: Side; to: Side; net: number; acts: Act[] };

/** One click of the game on the two sides; undefined when it would move nothing or a single stack has no room. */
function click(s: State, act: Act, stack: number): State | undefined {
  const [src, dst] = act.back ? [s.to, s.from] : [s.from, s.to];
  const part = (c: number) => (act.way === 'halves' || act.way === 'half' ? halfOf(c) : c);
  const every = act.way === 'all' || act.way === 'halves', at = every ? -1 : src.stacks.indexOf(act.count);
  if (!every && at < 0) return undefined;
  const wanted = every ? sum(src.stacks.map(part)) : part(act.count), n = Math.min(wanted, roomOf(dst, stack));
  if (n <= 0 || (!every && n < wanted)) return undefined;
  let left = n;
  const stacks = src.stacks.map((c, i) => { if (!every && i !== at) return c; const k = Math.min(left, part(c)); left -= k; return c - k; });
  const from = tidy({ ...src, stacks }, stack), to = put(dst, n, stack);
  return { from: act.back ? to : from, to: act.back ? from : to, net: s.net + (act.back ? -n : n), acts: [...s.acts, act] };
}

/** Few copies of each size are enough for the last clicks, and keep the search small. */
function few(s: Side): Side {
  const seen = new Map<number, number>();
  const stacks = s.stacks.filter((c) => { const k = (seen.get(c) ?? 0) + 1; seen.set(c, k); return k <= DEPTH; });
  const sizes = [...new Set(stacks)];
  const kept = new Set([...sizes.slice(0, 3), ...sizes.slice(-3)]);
  return { ...s, stacks: stacks.filter((c) => kept.has(c)) };
}

/** The shortest list of actions; no acts when nothing (more) is to do or nothing can be done. */
export function planTransfer(q: Ask): Plan {
  const { stack } = q, done = q.done ?? 0, no = new Set(q.without ?? []);
  const most = done + Math.min(sum(q.from.stacks), roomOf(q.to, stack));
  const n = Math.min(q.n, most);
  const range = aboutRange(q.n, stack), lo = Math.min(range.lo, n), hi = Math.min(range.hi, most);
  const start: State = { from: tidy({ ...q.from, sorts: false }, stack), to: tidy({ ...q.to, sorts: false }, stack), net: done, acts: [] };
  let exact: (Plan & { score: number }) | undefined, near: (Plan & { score: number }) | undefined;
  const plan = (s: State, more: Act[] = [], cost = 0, singles = 0, moved = 0): Plan & { score: number } => {
    const actions = s.acts.length + cost;
    return { acts: [...s.acts, ...more], moves: s.net + moved - done, actions, singles, score: actions };
  };
  const judge = (s: State) => {
    if (s.net === n) { const p = plan(s); if (!exact || p.score < exact.score) exact = p; return; }
    if (q.about && s.net >= lo && s.net <= hi) { // ten more clicks are worth a whole stack nearer
      const p = plan(s); p.score += (10 * Math.abs(s.net - n)) / stack;
      if (!near || p.score < near.score) near = p;
    }
    const back = s.net > n, r = Math.abs(n - s.net);
    if (no.has('hand') || (back && q.oneWay)) return;
    for (const c of new Set((back ? s.to : s.from).stacks)) {
      if (c < r) continue;
      const h = clickPlan(c, r, r), singles = h.back + h.singles;
      if (exact && s.acts.length + h.cost >= exact.score) continue;
      exact = plan(s, [{ way: 'hand', back, count: c, n: r }], h.cost, singles, back ? -r : r);
    }
  };
  /** all: nothing was left out of s, so the clicks on every stack are known too. */
  const last = (s: State, depth: number, all: boolean) => {
    judge(s);
    if (depth === 0 || (exact && exact.singles <= FEW_SINGLES && s.acts.length + 1 >= exact.score)) return;
    for (const back of q.oneWay ? [false] : [false, true]) {
      const stacks = (back ? s.to : s.from).stacks;
      const acts: Act[] = [...new Set(stacks)].flatMap((count) => [{ way: 'stack' as const, back, count }, ...(count > 1 ? [{ way: 'half' as const, back, count }] : [])]);
      if (all && stacks.length > 1) acts.push({ way: 'halves', back, count: stacks[0]! }, { way: 'all', back, count: stacks[0]! });
      for (const act of acts) {
        const next = no.has(act.way) ? undefined : click(s, act, stack);
        if (next) last(next, depth - 1, all);
      }
    }
  };
  const firsts: [Way, boolean][][] = [[], [['all', false]], [['halves', false]], [['halves', false], ['halves', false]], [['halves', false], ['halves', true]]];
  if (done > n) firsts.push([['all', true]], [['halves', true]]);
  for (const first of firsts) {
    if (first.some(([w, back]) => no.has(w) || (back && q.oneWay))) continue;
    let s: State | undefined = { ...start, from: { ...start.from, sorts: q.from.sorts }, to: { ...start.to, sorts: q.to.sorts } };
    for (const [way, back] of first) s = s && click(s, { way, back, count: (back ? s.to : s.from).stacks[0] ?? 0 }, stack);
    if (!s || (q.oneWay && s.net > hi)) continue;
    judge(s);
    // Whole stacks, the biggest first, while they fit; one fewer and one more are tried too.
    const back = s.net > n;
    if (back && q.oneWay) continue;
    const src = back ? s.to : s.from;
    let k = 0, total = 0;
    while (!no.has('stack') && k < src.stacks.length && total + src.stacks[k]! <= Math.abs(n - s.net)) total += src.stacks[k++]!;
    for (const take of [k, k - 1, k + 1]) {
      if (take < 0 || take > src.stacks.length || (take > 0 && no.has('stack'))) continue;
      let t: State | undefined = s;
      for (const count of src.stacks.slice(0, take)) t = t && click(t, { way: 'stack', back, count }, stack);
      if (!t) continue;
      const cut = { ...t, from: few(t.from), to: few(t.to) };
      last(cut, DEPTH, cut.from.stacks.length === t.from.stacks.length && cut.to.stacks.length === t.to.stacks.length);
    }
  }
  const nothing: Plan = { acts: [], moves: 0, actions: 0, singles: 0 };
  const best = near && !(exact && exact.singles <= FEW_SINGLES && exact.score <= near.score + EXACT_EXTRA) ? near : exact;
  if (best) return { acts: best.acts, moves: best.moves, actions: best.actions, singles: best.singles };
  // No way in one go (ways that failed are left out): one trip by the hand, then it is planned again.
  const r = Math.abs(n - done), over = done > n, stacks = (over ? start.to : start.from).stacks;
  if (no.has('hand') || !r || !stacks.length || (over && q.oneWay)) return nothing;
  const count = stacks.find((c) => c <= r) ?? stacks.at(-1)!, k = Math.min(count, r);
  return { acts: [{ way: 'hand', back: over, count, n: k }], moves: over ? -k : k, actions: clickPlan(count, k, k).cost, singles: 0 };
}

export type Slot = { role: string; slot: number; count: number };
export type Batch = { back: boolean; /** In the order to click; way says the key and the button. */ clicks: { way: Exclude<Way, 'hand'>; at: Slot }[]; hand?: { at: Slot; n: number }; /** Net. */ moves: number };

/**
 * The first clicks of a plan that can be sent in one go without a look between: they are on one side, and whether the bag closes up
 * after each click or not, the next one hits the stack meant. That holds from the last slot to the first, as a stack that leaves only
 * moves those behind it. A second half of the same stack in a bag is only certain when no other part stack can merge with it.
 */
export function firstBatch(acts: Act[], from: Slot[], to: Slot[], sorts: { from: boolean; to: boolean }): Batch {
  const back = acts[0]?.back ?? false, slots = back ? to : from, bag = back ? sorts.to : sorts.from;
  const batch: Batch = { back, clicks: [], moves: 0 }, sign = back ? -1 : 1;
  const last = Math.max(...slots.map((s) => s.slot));
  const used = new Map<Slot, { left: number; ways: ('stack' | 'half')[] }>();
  for (const [i, act] of acts.entries()) {
    if (act.back !== back) break;
    if (act.way === 'all' || act.way === 'halves' || act.way === 'hand') {
      if (i) break; // what the slots hold after it is read first
      const at = slots.find((s) => s.count === act.count) ?? slots[0]!;
      if (act.way === 'hand') return { ...batch, hand: { at, n: act.n! }, moves: sign * act.n! };
      return { ...batch, clicks: [{ way: act.way, at }], moves: sign * sum(slots.map((s) => (act.way === 'all' ? s.count : halfOf(s.count)))) };
    }
    const again = [...used].find(([s, u]) => u.left === act.count && u.left > 0 && (!bag || s.slot === last));
    // Halves of the last such stack, so that a bag's part stack stays at the end.
    const free = slots.filter((s) => !used.has(s) && s.count === act.count).sort((a, b) => b.slot - a.slot)[0];
    const at = again?.[0] ?? free;
    if (!at) break;
    const u = used.get(at) ?? { left: at.count, ways: [] };
    const k = act.way === 'half' ? halfOf(u.left) : u.left;
    u.left -= k; u.ways.push(act.way); used.set(at, u);
    batch.moves += sign * k;
  }
  for (const [at, u] of [...used].sort((a, b) => b[0].slot - a[0].slot)) for (const way of u.ways) batch.clicks.push({ way, at });
  return batch;
}

// ---------- from the hand into a machine, no window open ----------

/** all: Ctrl+left on the entity. half: Ctrl+right, half of what the hand holds. one: the drop-item key. */
export type Give = 'all' | 'half' | 'one';
export type GivePlan = { gives: Give[]; moves: number; singles: number };

/** The fewest gives of exactly n out of a hand of have. */
function giveExact(have: number, n: number, without: Set<Give>): GivePlan {
  if (n >= have && !without.has('all')) return { gives: ['all'], moves: have, singles: 0 };
  const stays = have - n; // the same at every step
  const best: GivePlan[] = [{ gives: [], moves: 0, singles: 0 }];
  for (let r = 1; r <= n; r++) {
    let b: GivePlan = { gives: ['one', ...best[r - 1]!.gives], moves: r, singles: best[r - 1]!.singles + 1 };
    const k = halfOf(r + stays);
    if (!without.has('half') && k <= r && best[r - k]!.gives.length + 1 < b.gives.length) b = { gives: ['half', ...best[r - k]!.gives], moves: r, singles: best[r - k]!.singles };
    best[r] = b;
  }
  return best[n]!;
}

/** The gives that put n of a hand of have into a machine; with a range an easy number in it when n itself needs more than FEW_SINGLES presses. */
export function planGive(have: number, n: number, o: { lo?: number; hi?: number; stack?: number; without?: Iterable<Give> } = {}): GivePlan {
  const without = new Set(o.without ?? []);
  if (n <= 0 || have <= 0) return { gives: [], moves: 0, singles: 0 };
  const exact = giveExact(have, Math.min(n, have), without);
  if (exact.singles <= FEW_SINGLES || o.lo === undefined) return exact;
  let near: { plan: GivePlan; score: number } | undefined;
  for (let x = Math.max(1, o.lo); x <= Math.min(o.hi ?? n, have); x++) {
    const plan = giveExact(have, x, without), score = plan.gives.length + (10 * Math.abs(x - n)) / (o.stack ?? have);
    if (plan.singles <= FEW_SINGLES && (!near || score < near.score)) near = { plan, score };
  }
  return near?.plan ?? exact;
}
