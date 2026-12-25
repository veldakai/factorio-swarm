// Robots keep the bag: a small set of personal requests that every agent gets by itself in a robot network (BAG_SET), without a model call,
// and the same requests used when a tool lacks something the network holds (robotsBring). What agents ask for and the network never has goes
// on the board for the mall (Board.mallLacks). Requests stand in the game and outlive a restart and a death; what was changed for a while,
// ended by the agent or missed in the network is in its memory (kinds 'bag' and 'baglack'), which is saved too.
import { bagRequest, readBag, requestsOf, type Bag, type BagHands, type Want } from '../../rig/src/routines/bag-request.ts';
import { loadGameData, type GameData } from '../../rig/src/gamedata.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Player } from '../../rig/src/player.ts';
import { lackingIn } from './chest-hint.ts';
import { namedItems } from './chests.ts';
import { powerHands } from './hands-guard.ts';
import { recentTrouble } from './self-defence.ts';
import { ToolRegistry, type Hands, type ToolResult } from './tools.ts';
import type { UpkeepReport } from './upkeep.ts';

/** What robots keep in every bag: enough for a small job, no stock. No armour, weapon, magazine or module, ever: what is over max is taken away. */
export const BAG_SET: readonly Want[] = [
  { item: 'medium-electric-pole', min: 20, max: 50 }, { item: 'repair-pack', min: 20, max: 100 },
  { item: 'inserter', min: 20, max: 50 }, { item: 'fast-inserter', min: 10, max: 50 },
  { item: 'transport-belt', min: 100, max: 200 }, { item: 'underground-belt', min: 10, max: 50 }, { item: 'pipe', min: 20, max: 100 },
  { item: 'iron-plate', min: 100, max: 400 }, { item: 'copper-plate', min: 100, max: 400 }, { item: 'steel-plate', min: 50, max: 200 },
  { item: 'electronic-circuit', min: 50, max: 200 }, { item: 'iron-gear-wheel', min: 50, max: 200 },
  { item: 'assembling-machine-2', min: 5, max: 20 }, { item: 'steel-chest', min: 5, max: 20 },
  { item: 'requester-chest', min: 2, max: 10 }, { item: 'passive-provider-chest', min: 2, max: 10 },
];
/** Slots of the bag the set leaves free. */
export const KEEP_FREE = 20;
/** Requests set in one turn: about 3 s each with the window open. The next turn goes on, 2 to 3 minutes later in a long task. */
export const PER_TURN = 8;
/** A request changed for a job goes back to what it was after this many game ticks (20 min). */
export const LOAN_TICKS = 20 * 3600;
/** One that could not be set is left this long (30 min). */
const REST_TICKS = 30 * 3600;
/** An item counts as never had when the network lacked it at every look for this long (10 min). */
export const LACK_TICKS = 10 * 3600;
/** A tool waits this long for what robots bring. */
export const BRING_MS = 40_000;
/** More kinds or pieces than this are no trifle: the tool only says that robots bring them. */
export const BRING_KINDS = 3;
export const BRING_PIECES = 200;

type Was = { min: number; max: number | null } | null;
/** was: the request before the change; null: there was none. */
type Loan = { was: Was; until: number };
const clock = (tick: number) => ({ tick, wall: Date.now() });
const get = <T>(m: Memory, kind: string, key: string): T | undefined => m.recall<T>(kind, key, { tick: 0, wall: 0 })?.value;
const loanOf = (m: Memory, item: string) => get<Loan>(m, 'bag', `loan:${item}`);
const loans = (m: Memory): [string, Loan][] => m.keys('bag').filter((k) => k.startsWith('loan:')).map((k) => [k.slice(5), get<Loan>(m, 'bag', k)!]);
/** A second change keeps what was before the first. */
const lend = (m: Memory, item: string, was: Was, tick: number): void => m.remember('bag', `loan:${item}`, { was: loanOf(m, item)?.was ?? was, until: tick + LOAN_TICKS }, clock(tick));

/** The agent set (or ended) a request itself: that stands, and the set does not bring back what it ended. */
export function noteAsked(m: Memory, item: string, stands: boolean): void {
  m.forget('bag', `loan:${item}`);
  if (stands) m.forget('bag', `ended:${item}`); else m.remember('bag', `ended:${item}`, true, clock(0));
}

/** Notes which wanted items the network here has none of, since when; one it has is forgotten. A network without robots says nothing. */
export function noteLacks(m: Memory, b: Bag, wanted: string[], tick: number): void {
  if (!b.net?.all) return;
  for (const item of wanted) {
    if (b.net.has[item] || b.locked.includes(item)) m.forget('baglack', item);
    else if (get(m, 'baglack', item) === undefined) m.remember('baglack', item, tick, clock(tick));
  }
}
/** The items missing for LACK_TICKS. */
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
    if (tick < l.until) continue;
    if (named.has(item)) lend(m, item, l.was, tick); else out.push({ item, min: l.was?.min ?? 0, max: l.was?.max ?? null });
  }
  let free = b.free - Object.entries(now).reduce((n, [i, r]) => n + slots(b, i, r.min), 0);
  for (const w of BAG_SET) {
    if (out.some((x) => x.item === w.item)) continue;
    const r = now[w.item];
    if (r) { if (named.has(w.item) && r.max !== null) out.push({ item: w.item, min: r.min, max: null }); continue; }
    if (stands.has(w.item) || b.locked.includes(w.item) || get(m, 'bag', `ended:${w.item}`)) continue;
    const takes = slots(b, w.item, w.min);
    if (free - takes < KEEP_FREE) continue;
    free -= takes;
    out.push(named.has(w.item) ? { ...w, max: null } : w);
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
  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    try {
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return undefined; // the model is using a window or its hand
      const lacked = o.memory.keys('baglack'); // looked for again at each turn: the network may have it by now
      const b = await read(o.hands, [...names, ...lacked]);
      if (!b?.unlocked || !b.net?.all) return undefined;
      const tick = await o.tick(), now = requestsOf(b);
      noteLacks(o.memory, b, [...lacked, ...Object.keys(now).filter((i) => now[i]!.min > (b.bag[i] ?? 0))], tick);
      const never = neverHad(o.memory, tick).filter((i) => mallMakes(i));
      if (never.length && never.join() !== told) { await o.lacks?.(never); told = never.join(); }
      const named = new Set(namedItems((await o.orders?.() ?? []).join(' | '), names).keys());
      const all = dueRequests(b, o.memory, named, tick, (i) => tick < (rests.get(i) ?? 0)), due = all.slice(0, PER_TURN);
      if (!due.length && (b.on || !Object.keys(now).length || tick - off < REST_TICKS)) return undefined;
      const r = await request(o.hands, due, true), set = new Set(r.set ?? []);
      o.changed?.();
      if (!due.length && !r.ok) off = tick;
      noteLacks(o.memory, b, due.filter((w) => set.has(w.item) && w.min > (b.bag[w.item] ?? 0)).map((w) => w.item), tick);
      for (const w of due) {
        if (!set.has(w.item)) { if (!signal?.aborted) rests.set(w.item, tick + REST_TICKS); continue; }
        const loan = loanOf(o.memory, w.item), usual = BAG_SET.find((x) => x.item === w.item);
        if (loan && tick >= loan.until) o.memory.forget('bag', `loan:${w.item}`);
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

/** The answer when robots of the network here have what the bag lacks: a few pieces are asked for and awaited, else it says how to ask. undefined: they have none. */
async function bring(p: BagHands & Pick<Player, 'until'>, m: Memory, r: ToolResult, lacking: Record<string, number>, o: { act: boolean; tick: number }): Promise<ToolResult | undefined> {
  const b = await readBag(p, Object.keys(lacking));
  if (!b?.unlocked || !b.net?.all) return undefined;
  noteLacks(m, b, Object.keys(lacking), o.tick);
  const has = Object.fromEntries(Object.entries(lacking).filter(([i, n]) => (b.net!.has[i] ?? 0) >= n)), kinds = Object.keys(has).length;
  if (!kinds) return undefined;
  const hint = `Robots bring ${list(has)}: ${Object.entries(has).slice(0, 3).map(([i, n]) => `bag_request ${i} ${(b.bag[i] ?? 0) + n}`).join(', ')}`;
  const say = (text: string): ToolResult => (r.ok ? { ...r, by_robots: text } : { ...r, reason: `${r.reason}. ${text}` });
  const pieces = Object.values(has).reduce((a, n) => a + n, 0), room = Object.entries(has).reduce((n, [i, k]) => n + slots(b, i, (b.bag[i] ?? 0) + k), 0) <= b.free;
  if (!o.act || r.ok || kinds < Object.keys(lacking).length || kinds > BRING_KINDS || pieces > BRING_PIECES || !b.net.free || !room) return say(hint);
  const before = requestsOf(b), want = Object.entries(has).map(([item, n]) => ({ item, min: (b.bag[item] ?? 0) + n, max: null }));
  // noted first: what a stop leaves standing goes back by the duty
  for (const w of want) lend(m, w.item, before[w.item] ?? null, o.tick);
  const asked = await bagRequest(p, want);
  if (!asked.ok) return say(hint);
  const here = await p.until(() => readBag(p, Object.keys(has)), (x) => !!x && want.every((w) => (x.bag[w.item] ?? 0) >= w.min), BRING_MS, 500);
  if (!here.held) return say(`Robots are bringing ${list(has)} into your bag: do other work and call again`);
  // what had no request before gets none; a raised one goes back later, when what it was raised for is used
  const once = want.filter((w) => !before[w.item]);
  if (once.length && (await bagRequest(p, once.map((w) => ({ item: w.item, min: 0, max: null })))).ok) for (const w of once) m.forget('bag', `loan:${w.item}`);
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
        return (await bring(powerHands(h) as unknown as BagHands & Pick<Player, 'until'>, memory, r, lacking, { act, tick: (await h.self()).tick })) ?? r;
      } catch { return r; } finally { h.looks.changed('inventory'); } // the tool's own answer stands
    } });
  }
  return out;
}
