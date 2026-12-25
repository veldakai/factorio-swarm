// Robots keep the bag: a small set of personal requests that every agent gets by itself in a robot network (BAG_SET), without a model call,
// and the same requests used once when a job lacks something the network holds (robotsBring, askOnce). The set asks only while the network has
// plenty, so that the bags never drain it and the mall's own requests come first. What the network has too little of goes on the board for the mall
// (Board.mallLacks). Requests stand in the game and outlive a restart and a death; what was changed for a while,
// ended by the agent or missed in the network is in its memory (kinds 'bag' and 'baglack'), which is saved too.
import { bagRequest, readBag, requestsOf, type Bag, type BagHands, type BagResult, type Want } from '../../rig/src/routines/bag-request.ts';
import { loadGameData, type GameData } from '../../rig/src/gamedata.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Player } from '../../rig/src/player.ts';
import { lackingIn } from './chest-hint.ts';
import { namedItems } from './chests.ts';
import { powerHands } from './hands-guard.ts';
import { recentTrouble } from './self-defence.ts';
import { ToolRegistry, type Hands, type ToolResult } from './tools.ts';
import type { UpkeepReport } from './upkeep.ts';

/** The most is this many times the least. */
const MOST = 4;
/** What robots keep in every bag: a few pieces, no stock. No armour, weapon, magazine or module, ever: what is over max is taken away. */
export const BAG_SET: readonly Want[] = Object.entries({
  'medium-electric-pole': 10, 'repair-pack': 10, inserter: 5, 'fast-inserter': 5, 'transport-belt': 50, 'underground-belt': 4, pipe: 10,
  'iron-plate': 50, 'copper-plate': 50, 'steel-plate': 20, 'electronic-circuit': 20, 'iron-gear-wheel': 20,
  'assembling-machine-2': 1, 'steel-chest': 2, 'requester-chest': 1, 'passive-provider-chest': 1,
}).map(([item, min]) => ({ item, min, max: min * MOST }));
/** With less than this many times the least in the network an item of the set rests: least 0, robots only take the surplus. */
export const REST_BELOW = 5;
/** One that rests is asked for again with more than this many times the least. */
export const ASK_ABOVE = 8;
/** Slots of the bag the set leaves free. */
export const KEEP_FREE = 20;
/** Requests set in one turn: about 3 s each with the window open. The next turn goes on, 2 to 3 minutes later in a long task. */
export const PER_TURN = 8;
/** A request changed for a job goes back to what it was after this many game ticks (20 min). */
export const LOAN_TICKS = 20 * 3600;
/** One that could not be set is left this long (30 min). */
const REST_TICKS = 30 * 3600;
/** An item goes on the board when the network lacked it at every look for this long (10 min). */
export const LACK_TICKS = 10 * 3600;
/** A tool waits this long for what robots bring. */
export const BRING_MS = 40_000;
/** More kinds or pieces than this are no trifle: the tool only says that robots bring them. */
export const BRING_KINDS = 3;
export const BRING_PIECES = 200;

type Was = { min: number; max: number | null } | null;
/** was: the request before the change; null: there was none. job: raised for one job, over once the bag has it. */
type Loan = { was: Was; until: number; job?: boolean };
const clock = (tick: number) => ({ tick, wall: Date.now() });
const get = <T>(m: Memory, kind: string, key: string): T | undefined => m.recall<T>(kind, key, { tick: 0, wall: 0 })?.value;
const loanOf = (m: Memory, item: string) => get<Loan>(m, 'bag', `loan:${item}`);
const loans = (m: Memory): [string, Loan][] => m.keys('bag').filter((k) => k.startsWith('loan:')).map((k) => [k.slice(5), get<Loan>(m, 'bag', k)!]);
/** A second change keeps what was before the first. */
function lend(m: Memory, item: string, was: Was, tick: number, job = false): void {
  const had = loanOf(m, item);
  m.remember('bag', `loan:${item}`, { was: had ? had.was : was, until: tick + LOAN_TICKS, ...(job ? { job } : {}) }, clock(tick));
}
const leastOf = (item: string): number | undefined => BAG_SET.find((w) => w.item === item)?.min;
/** The network has too little of an item of the set to share. */
const scarce = (b: Bag, item: string): boolean => (b.net?.has[item] ?? 0) < REST_BELOW * (leastOf(item) ?? 0);

/** The agent set (or ended) a request itself: that stands, and the set does not bring back what it ended. */
export function noteAsked(m: Memory, item: string, stands: boolean): void {
  m.forget('bag', `loan:${item}`);
  m.forget('bag', `${stands ? 'ended' : 'own'}:${item}`);
  m.remember('bag', `${stands ? 'own' : 'ended'}:${item}`, true, clock(0));
}

/** Notes which wanted items the network here has none of (of the set: too little to share), since when; one it has is forgotten. A network without robots says nothing. */
export function noteLacks(m: Memory, b: Bag, wanted: string[], tick: number): void {
  if (!b.net?.all) return;
  for (const item of wanted) {
    if ((leastOf(item) ? !scarce(b, item) : b.net.has[item]) || b.locked.includes(item)) m.forget('baglack', item);
    else if (get(m, 'baglack', item) === undefined) m.remember('baglack', item, tick, clock(tick));
  }
}
/** The items lacking for LACK_TICKS. */
export const neverHad = (m: Memory, tick: number): string[] => m.keys('baglack').filter((i) => tick - get<number>(m, 'baglack', i)! >= LACK_TICKS).sort();

/** What one cell of the mall can make: an assembling machine's recipe without a fluid. Plates and wood are nobody's mall job. */
export function mallMakes(item: string, data: Pick<GameData, 'recipes' | 'machines'> = loadGameData()): boolean {
  const r = data.recipes[item], can = data.machines['assembling-machine-2']?.categories ?? [];
  return !!r && r.categories.some((c) => can.includes(c)) && !r.ingredients.some((i) => i.fluid);
}

const over = (b: Bag, item: string, n = 0): boolean => { const r = requestsOf(b)[item]; return b.on && r?.max != null && (b.bag[item] ?? 0) + n > r.max; };
const slots = (b: Bag, item: string, min: number): number => Math.ceil(Math.max(0, min - (b.bag[item] ?? 0)) / (b.stack[item] ?? 50));

/** What is to be set now. named: the items the present orders speak of, which get no limit while they do. rests: left alone for now. */
export function dueRequests(b: Bag, m: Memory, named: Set<string>, tick: number, rests: (item: string) => boolean = () => false): Want[] {
  const out: Want[] = [], now = requestsOf(b), stands = new Set(b.sections.flatMap((s) => s.slots.map((x) => x.name)));
  for (const [item, l] of loans(m)) {
    const r = now[item], have = b.bag[item] ?? 0, met = !!l.job && (!r || have >= r.min);
    if (tick < l.until && !met) continue;
    if (named.has(item) && !met) { lend(m, item, l.was, tick); continue; }
    const min = l.was && l.was.min === leastOf(item) && scarce(b, item) && !get(m, 'bag', `own:${item}`) ? 0 : l.was?.min ?? 0, max = l.was?.max ?? null;
    out.push({ item, min, max: met && max !== null && (have > max || named.has(item)) ? null : max }); // what was brought for the job stays a while
  }
  const fits = (item: string, min: number): boolean => { const takes = slots(b, item, min); if (takes && free - takes < KEEP_FREE) return false; free -= takes; return true; };
  let free = b.free - Object.entries(now).reduce((n, [i, r]) => n + slots(b, i, r.min), 0);
  for (const w of BAG_SET) {
    const { item } = w, r = now[item], low = scarce(b, item);
    if (out.some((x) => x.item === item) || get(m, 'bag', `own:${item}`) || get(m, 'bag', `ended:${item}`) || loanOf(m, item)?.job) continue;
    const ours = r?.min === w.min, min = ours && low ? 0 : r?.min;
    if (r && named.has(item) && r.max !== null) out.push({ item, min: min!, max: null });
    else if (r && ours && low) out.push({ item, min: 0, max: r.max });
    else if (r && !r.min && (b.net?.has[item] ?? 0) > ASK_ABOVE * w.min) { if (fits(item, w.min)) out.push({ item, min: w.min, max: r.max }); }
    if (r || loanOf(m, item) || stands.has(item) || b.locked.includes(item) || (named.has(item) && low)) continue;
    if (fits(item, low ? 0 : w.min)) out.push({ item, min: low ? 0 : w.min, max: named.has(item) ? null : w.max });
  }
  return out.filter((x) => !rests(x.item));
}

export type BagDutyOptions = {
  hands: BagHands & Pick<Player, 'self'>; memory: Memory; tick: () => Promise<number>;
  /** The texts of the orders this agent has. */ orders?: () => Promise<string[]>;
  /** Puts what the network never has on the board. */ lacks?: (items: string[]) => Promise<void>;
  /** The bag changed. */ changed?: () => void;
  trouble?: () => boolean; failed?: (e: unknown) => void;
  request?: typeof bagRequest; read?: typeof readBag;
};
/** The coded duty. It costs one read while nothing is to do; outside a network with robots it does nothing. */
export function bagDuty(o: BagDutyOptions): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  const request = o.request ?? bagRequest, read = o.read ?? readBag, trouble = o.trouble ?? recentTrouble, names = BAG_SET.map((w) => w.item);
  const rests = new Map<string, number>(); // in this process: a restart tries again
  let told = '', off = -Infinity; // the switch did not go on
  let last: number | undefined; // the network of the look before: who only passes through one changes nothing
  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    try {
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return undefined; // the model is using a window or its hand
      const lacked = o.memory.keys('baglack'); // looked for again at each turn: the network may have it by now
      const b = await read(o.hands, [...names, ...lacked]);
      if (!b?.unlocked || !b.net?.all) return undefined;
      const tick = await o.tick(), now = requestsOf(b);
      const steady = b.net.id === last, ended = (i: string) => !!get(o.memory, 'bag', `ended:${i}`);
      last = b.net.id;
      if (steady) noteLacks(o.memory, b, [...lacked, ...names.filter((i) => !ended(i)), ...Object.keys(now).filter((i) => now[i]!.min > (b.bag[i] ?? 0))], tick);
      const never = neverHad(o.memory, tick).filter((i) => mallMakes(i));
      if (never.length && never.join() !== told) { await o.lacks?.(never); told = never.join(); }
      const named = new Set(namedItems((await o.orders?.() ?? []).join(' | '), names).keys());
      const all = steady ? dueRequests(b, o.memory, named, tick, (i) => tick < (rests.get(i) ?? 0)) : [], due = all.slice(0, PER_TURN);
      if (!due.length && (b.on || !Object.keys(now).length || tick - off < REST_TICKS)) return undefined;
      const r = await request(o.hands, due, true), set = new Set(r.set ?? []);
      o.changed?.();
      if (!due.length && !r.ok) off = tick;
      for (const w of due) {
        if (!set.has(w.item)) { if (!signal?.aborted) rests.set(w.item, tick + REST_TICKS); continue; }
        const loan = loanOf(o.memory, w.item), usual = BAG_SET.find((x) => x.item === w.item);
        if (loan && (tick >= loan.until || loan.job)) { if (w.max === (loan.was?.max ?? null)) o.memory.forget('bag', `loan:${w.item}`); else lend(o.memory, w.item, null, tick); }
        else if (named.has(w.item) && usual?.max !== w.max) lend(o.memory, w.item, now[w.item] ?? usual!, tick);
      }
      // the model hears of it once, when the set stands; the rest is for the trace
      const stands = r.ok && all.length <= PER_TURN && due.some((w) => !now[w.item]);
      const line = stands ? 'Robots now keep a few building parts in your bag and take the surplus, wherever you stand in a robot network: bag_request shows and changes them.'
        : `Bag requests: ${r.set?.join(', ') || (r.ok ? 'switched on' : r.reason)}.`;
      return { line, ran: true, ok: r.ok, ...(stands ? { reminder: true } : { quiet: true }) } as UpkeepReport;
    } catch (e) { o.failed?.(e); return undefined; }
  };
}

/** These bring items into the bag in a number the call names. */
const BRINGS: Record<string, 'item' | 'recipe'> = { take_from: 'item', craft: 'recipe' };
const list = (o: Record<string, number>) => Object.entries(o).map(([i, n]) => `${n} ${i}`).join(', ');

/** Lifts the limit of an item the agent is about to bring more of, or robots would take it out of the bag at once. */
async function lift(p: BagHands, m: Memory, item: string, n: number, tick: number): Promise<void> {
  const b = await readBag(p, [item]);
  if (!b || !over(b, item, n)) return;
  const was = requestsOf(b)[item]!;
  const r = await bagRequest(p, [{ item, min: was.min, max: null }]);
  if (r.ok) lend(m, item, was, tick);
}

type Fetcher = BagHands & Pick<Player, 'until'>;
/**
 * Has robots bring these items once: raises each request until the bag holds that many, then puts it back as it was, so what the job uses up is
 * not brought again. wait false: it is only asked. What is not here in time is put back by the duty (loans).
 */
async function fetchOnce(p: Fetcher, m: Memory, b: Bag, want: Record<string, number>, tick: number, wait = true): Promise<{ here: boolean; asked: BagResult }> {
  const before = requestsOf(b), items = Object.entries(want).map(([item, min]) => ({ item, min, was: before[item] ?? null, had: loanOf(m, item) }));
  /** Under a limit it holds the number too. */
  const kept = (x: { min: number; was: Was }) => (x.was && x.was.max !== null && x.min <= x.was.max ? x.was.max : null);
  for (const x of items) lend(m, x.item, x.was, tick, true); // noted first: a stop may end this anywhere
  const asked = await bagRequest(p, items.map((x) => ({ item: x.item, min: x.min, max: kept(x) })));
  if (!asked.ok || !wait) return { here: false, asked };
  const names = items.map((x) => x.item);
  const came = await p.until(() => readBag(p, names), (x) => !!x && items.every((w) => (x.bag[w.item] ?? 0) >= w.min), BRING_MS, 500);
  if (!came.held) return { here: false, asked };
  const back = await bagRequest(p, items.map((x) => ({ item: x.item, min: x.was?.min ?? 0, max: kept(x) })));
  for (const x of items) {
    if (!back.set?.includes(x.item)) continue; // the duty does it
    if (x.had) m.remember('bag', `loan:${x.item}`, x.had, clock(tick));
    else if (x.was && kept(x) !== x.was.max) lend(m, x.item, x.was, tick); else m.forget('bag', `loan:${x.item}`);
  }
  return { here: true, asked };
}

/** bag_request without a most: count pieces for the job at hand, brought once. */
export async function askOnce(p: Fetcher, m: Memory, item: string, count: number, tick: number): Promise<ToolResult> {
  const b = await readBag(p, [item]);
  if (!b?.unlocked) return await bagRequest(p, [{ item, min: count, max: null }]) as unknown as ToolResult; // it says why not
  const have = b.bag[item] ?? 0, held = b.net?.has[item] ?? 0;
  if (have >= count) return { ok: true, line: `your bag holds ${have} ${item} already` };
  if (slots(b, item, count) > b.free) return { ok: false, reason: `the bag has no room for ${count} ${item}: ${b.free} slots are free; nothing was changed` };
  noteLacks(m, b, [item], tick);
  const r = await fetchOnce(p, m, b, { [item]: count }, tick, !!b.net?.free && held >= count - have);
  if (r.here) return { ok: true, line: `robots brought it: your bag holds ${count} ${item}` };
  return { ...r.asked, ...(r.asked.ok ? { line: `asked for ${count} ${item} once: you have ${have}, the network here ${held}. Robots bring it while you do other work` } : {}) } as unknown as ToolResult;
}

/** The answer when robots of the network here have what the bag lacks: a few pieces are asked for and awaited, else it says how to ask. undefined: they have none. */
async function bring(p: Fetcher, m: Memory, r: ToolResult, lacking: Record<string, number>, o: { act: boolean; tick: number }): Promise<ToolResult | undefined> {
  const b = await readBag(p, Object.keys(lacking));
  if (!b?.unlocked || !b.net?.all) return undefined;
  noteLacks(m, b, Object.keys(lacking), o.tick);
  const act = o.act && !r.ok, has = Object.fromEntries(Object.entries(lacking).filter(([i, n]) => (b.net!.has[i] ?? 0) >= n)), kinds = Object.keys(has).length;
  const say = (text: string): ToolResult => (r.ok ? { ...r, by_robots: text } : { ...r, reason: `${r.reason}. ${text}` });
  if (!kinds) { // what the job needs may be more than the bag keeps: then it would be taken away again each time
    const tight = Object.entries(lacking).filter(([i, n]) => over(b, i, n));
    if (!act || !tight.length) return undefined;
    for (const [i, n] of tight) await lift(p, m, i, n, o.tick);
    return say(`Robots no longer take ${tight.map(([i]) => i).join(', ')} out of your bag for 20 minutes`);
  }
  const want = Object.fromEntries(Object.entries(has).map(([i, n]) => [i, (b.bag[i] ?? 0) + n]));
  const hint = `Robots bring ${list(has)}: ${Object.entries(want).slice(0, 3).map(([i, n]) => `bag_request ${i} ${n}`).join(', ')}`;
  const pieces = Object.values(has).reduce((x, n) => x + n, 0), room = Object.entries(want).reduce((n, [i, k]) => n + slots(b, i, k), 0) <= b.free;
  if (!act || kinds < Object.keys(lacking).length || kinds > BRING_KINDS || pieces > BRING_PIECES || !b.net.free || !room) return say(hint);
  const got = await fetchOnce(p, m, b, want, o.tick);
  if (!got.here) return say(got.asked.ok ? `Robots are bringing ${list(has)} into your bag: do other work and call again` : hint);
  const { missing: _, short_of: __, ...rest } = r as Record<string, unknown>;
  return { ...rest, ok: false, reason: `robots brought ${list(has)}, it is in your bag now: make the same call again (it had failed: ${String(r.reason).slice(0, 160)})` };
}

/** The same tools; what a failed call lacked and the network here holds is brought by robots, and what a call brings in is not taken away by them. */
export function robotsBring(reg: ToolRegistry): ToolRegistry {
  const out = new ToolRegistry();
  for (const { name } of reg.specs()) {
    const tool = reg.get(name)!;
    out.add(name === 'bag_request' ? tool : { ...tool, async run(h: Hands, i, ctx): Promise<ToolResult> {
      const memory = h.looks?.memory as Memory | undefined, item = BRINGS[name] && String(i[BRINGS[name]!] ?? ''), n = Number(i.count ?? (name === 'craft' ? 1 : 0));
      if (memory && item && n > 0) await lift(powerHands(h) as unknown as BagHands, memory, item, n, (await h.self()).tick).catch(() => undefined);
      const r = await tool.run(h, i, ctx), lacking = lackingIn(i, r);
      if (!memory || !Object.keys(lacking).length || ctx?.signal.aborted) return r;
      try {
        const act = i.dry_run !== true && !recentTrouble();
        return (await bring(powerHands(h) as unknown as Fetcher, memory, r, lacking, { act, tick: (await h.self()).tick })) ?? r;
      } catch { return r; } finally { h.looks.changed('inventory'); } // the tool's own answer stands
    } });
  }
  return out;
}
