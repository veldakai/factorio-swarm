// The team's stocks of defence items, and arming from them. A stock is a chest an agent saw inside: hovered, opened or looked
// at (the looks write them to Memory); it goes on the team board, newest look wins, an emptied chest leaves the list. An agent
// low on magazines walks to the nearest one and takes its share by itself (no model call), before a call to an attack as well,
// and the rebuilding of turrets is supplied the same way. With no stock known it hovers the chests it knows, a few per try.
// A stock that can bring the agent to ARM_BELOW goes before a nearer one that cannot; one that failed is left alone for a while;
// a chest an inserter empties (it feeds a machine or a belt) comes last and gives at most a quarter in ten minutes (an empty gun is still served); a new order or a chat line ends a walk. What this agent skips is kept in the process only (the mark for the team is on the board).
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import type { Combat } from '../../rig/src/combat.ts';
import { spare, takeStock, MAGAZINES, type ArmHands } from '../../rig/src/routines/arm.ts';
import { emptiedByInserter } from '../../rig/src/fed.ts';
import { recentTrouble } from './self-defence.ts';
import { HELD_BACK } from './trips.ts';
import { ATTACK_TILES, WALK_TILES_PER_S, type Board, type StockBook } from './board.ts';
import type { UpkeepReport } from './upkeep.ts';
import { stoppable, type StopHands } from '../../rig/src/cancel.ts';

export { MAGAZINES };
export const STOCK_ITEMS = [...MAGAZINES, 'gun-turret', 'repair-pack', 'stone-wall'];
/** Below this many magazines an agent arms itself when it is quiet. */
export const ARM_BELOW = 60;
/** Below this many, a call to an attack or a fight fetches first. */
export const URGENT_BELOW = 20;
export const TAKE = 200;
export const ARM_GAP_TICKS = 2 * 3600;
export const MAX_ARM_GAP_TICKS = 30 * 3600;
export const DANGER_MS = 60_000;
/** A stock, or the way to it, this near a biter seen lately is among them. */
export const DANGER_TILES = 20;
export const URGENT_TILES = 80;
/** Unasked arming and rebuild parts walk no further than this to a chest. */
export const ARM_TILES = 150;
export const URGENT_MS = 15_000;
export const QUIET_WALK_MS = 30_000;
export const SKIP_MS = 10 * 60_000;
export const URGENT_GAP_MS = 2 * 60_000;
/** An attack this old no longer counts. */
const ALERT_TICKS = 60 * 60;
/** A foe nearer than this is a fight at close range: it is not left to fetch. */
export const CLOSE_TILES = 8;
export const LOOKS_PER_TRY = 3;
const LOOK_AGAIN_TICKS = 10 * 3600;
/** A chest an inserter empties gives one quarter in this time, to the whole team. */
export const GAVE_TICKS = 10 * 3600;
const CLAIM_MS = 90_000;

export type Stock = { key: string; name: string; x: number; y: number; items: Record<string, number>; tick: number; failed?: { by: string; at: number }; /** An inserter takes from it: true or false as seen, absent when not known. */ feeds?: boolean; /** What agents took of each item within GAVE_TICKS of the first take, while an inserter emptied it. */ gave?: Record<string, { n: number; tick: number }> };
export type Danger = { x: number; y: number; at: number };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const CONTAINER = /chest$/;
export const stockKey = (name: string, p: Pos) => `${name}@${p.x},${p.y}`;
export const stockOf = (name: string, position: Pos, contents: { name: string; count: number }[], tick: number, feeds?: boolean): Stock => {
  const items: Record<string, number> = {};
  for (const i of contents) if (STOCK_ITEMS.includes(i.name) && i.count > 0) items[i.name] = (items[i.name] ?? 0) + i.count;
  return { key: stockKey(name, position), name, x: position.x, y: position.y, items, tick, ...(feeds === undefined ? {} : { feeds }) };
};

/** The later record of each item: an agent may look at a chest before it has read what a teammate took there. */
function laterGave(a: Stock['gave'], b: Stock['gave']): Pick<Stock, 'gave'> {
  if (!a || !b) return a ?? b ? { gave: a ?? b } : {};
  const gave = { ...a };
  for (const [k, g] of Object.entries(b)) if (!gave[k] || g.tick > gave[k].tick || (g.tick === gave[k].tick && g.n > gave[k].n)) gave[k] = g;
  return { gave };
}

/** The newest look at each chest wins; what it gave stays, and what was known of an inserter at it until a newer look says otherwise. A look ahead of the game's clock is another game's. */
export function mergeStocks(list: Stock[], seen: Stock[], tick: number): Stock[] {
  const by = new Map(list.filter((s) => s.tick <= tick).map((s) => [s.key, s]));
  for (const s of seen) {
    const old = by.get(s.key), gave = laterGave(old?.gave, s.gave);
    // a chest never seen with anything of these is no news
    if (s.tick <= tick && (old ? s.tick > old.tick : Object.keys(s.items).length > 0)) by.set(s.key, { ...(old?.feeds === undefined ? {} : { feeds: old.feeds }), ...s, ...gave });
    else if (old && old.feeds === undefined && s.feeds !== undefined) by.set(s.key, { ...old, feeds: s.feeds, ...gave });
  }
  return [...by.values()].slice(-100);
}

/** Taken of the item lately, as far as it counts still. */
const gaveOf = (s: Stock, item: string, tick: number) => { const g = s.gave?.[item]; return g && tick - g.tick < GAVE_TICKS ? g.n : 0; };
/** What of the item an agent may take from the stock now. */
const freeOf = (s: Stock, item: string, tick: number) => spare(s.items[item] ?? 0, s.feeds, gaveOf(s, item, tick));
const emptyGun = (item: string, have?: number): have is number => have !== undefined && have < URGENT_BELOW && MAGAZINES.some((m) => m === item);
/**
 * What an empty gun may have of n in a feeding chest although the quarter is given: up to ARM_BELOW, at most a quarter of n, and
 * half of what was there (n and what was given) stays. Nothing when that would leave the agent under URGENT_BELOW.
 */
const owed = (item: string, n: number, gave: number, have?: number) => {
  if (!emptyGun(item, have)) return 0;
  const k = Math.max(0, Math.min(ARM_BELOW - have, spare(n, true), Math.floor((n + gave) / 2) - gave));
  return have + k < URGENT_BELOW ? 0 : k;
};
/** freeOf for this agent. */
const freeFor = (s: Stock, item: string, tick: number, have?: number) => Math.max(freeOf(s, item, tick), owed(item, s.items[item] ?? 0, gaveOf(s, item, tick), have));

/** Whether a biter seen in the last minute is at the stock or on the straight way to it. */
export function amongBiters(dangers: Danger[], from: Pos, to: Pos, now: number): boolean {
  const dx = to.x - from.x, dy = to.y - from.y, len = dx * dx + dy * dy;
  return dangers.some((d) => {
    if (now - d.at >= DANGER_MS) return false;
    const raw = len ? ((d.x - from.x) * dx + (d.y - from.y) * dy) / len : 1;
    if (raw <= 0) return false; // behind the walker: walking to the stock leads away from it
    const t = Math.min(1, raw);
    return dist(d, { x: from.x + t * dx, y: from.y + t * dy }) <= DANGER_TILES;
  });
}

/** Whether the stock is at the attack, or lies from here in its direction (short of it or beyond). */
export function towardAttack(attack: Pos, from: Pos, to: Pos): boolean {
  if (dist(to, attack) <= DANGER_TILES) return true;
  const a = dist(from, attack), s = dist(from, to);
  if (a <= DANGER_TILES || !s) return false;
  return ((to.x - from.x) * (attack.x - from.x) + (to.y - from.y) * (attack.y - from.y)) / (a * s) > 0.5;
}

export type StocksOptions = {
  agent: string; memory: Memory; board?: Board; tick: () => Promise<number>;
  /** The window open now, if any: what an agent opened itself counts as seen. */
  opened?: () => Promise<{ name: string; position: Pos; inventories: Record<string, { items: { name: string; count: number }[] }> } | null>;
  now?: () => number;
};

export class Stocks {
  private list: Stock[] = [];
  private dangers: Danger[] = [];
  private tick = 0; // of the last sync
  private readonly skip = new Map<string, number>();
  private readonly o: StocksOptions;
  readonly now: () => number;
  constructor(o: StocksOptions) { this.o = o; this.now = o.now ?? Date.now; }

  /** Biters this agent's own combat read showed, and where its attack alerts of the last minute are. */
  note(c: Pick<Combat, 'enemies'> & Partial<Pick<Combat, 'alerts' | 'tick'>>): void {
    const at = this.now();
    for (const a of c.alerts ?? []) {
      const age = ((c.tick ?? 0) - a.tick) * 1000 / 60;
      if (age < DANGER_MS && !this.dangers.some((d) => d.x === a.x && d.y === a.y && d.at >= at - age)) this.dangers.push({ x: a.x, y: a.y, at: at - Math.max(0, age) });
    }
    this.dangers = [...this.dangers.filter((d) => at - d.at < DANGER_MS),
      ...c.enemies.filter((e) => e.kind !== 'unit-spawner' && e.kind !== 'turret').map((e) => ({ x: e.nearest.x, y: e.nearest.y, at }))].slice(-100);
  }

  /** Puts what was seen into the list (the board's when there is one) and returns the stocks that hold something. */
  async sync(extra: Stock[] = []): Promise<Stock[]> {
    const tick = this.tick = await this.o.tick(), zero = { tick: 0, wall: 0 };
    const seen = this.o.memory.keys('at').flatMap((k) => {
      const f = this.o.memory.recall<Hovered>('at', k, zero)!, h = f.value;
      return h?.position && CONTAINER.test(h.name) ? [stockOf(h.name, h.position, h.contents ?? [], f.tick)] : [];
    });
    const win = await this.o.opened?.().catch(() => null);
    if (win && CONTAINER.test(win.name) && win.inventories.contents) seen.push(stockOf(win.name, win.position, win.inventories.contents.items, tick));
    seen.push(...extra);
    // an inserter beside the chest may be seen after the chest itself was looked into
    const merge = (list: Stock[]) => mergeStocks(mergeStocks(list, seen, tick), extra, tick).map((s) => (s.feeds === undefined && emptiedByInserter(this.o.memory, s) ? { ...s, feeds: true } : s));
    this.list = merge(this.list);
    if (this.o.board) {
      try {
        const at = this.now();
        await this.o.board.stocks(this.o.agent, (b: StockBook) => {
          b.list = mergeStocks(b.list, this.list, tick);
          this.list = b.list;
          this.dangers = [...this.dangers, ...b.hot.filter((h) => at - h.at < DANGER_MS)].slice(-200);
        });
      } catch { /* a busy board: this agent's own list serves */ }
    }
    return this.list.filter((s) => Object.keys(s.items).length > 0);
  }

  safe(from: Pos, to: Pos): boolean { return !amongBiters(this.dangers, from, to, this.now()); }

  /** Leaves the stock alone for SKIP_MS, and says on the board that it failed. */
  async fail(key: string): Promise<void> {
    const at = this.now(), failed = { by: this.o.agent, at };
    this.skip.set(key, at + SKIP_MS);
    const mark = (list: Stock[]) => list.map((s) => (s.key === key ? { ...s, failed } : s));
    this.list = mark(this.list);
    await this.o.board?.stocks(this.o.agent, (b: StockBook) => { b.list = mark(b.list); }).catch(() => {});
  }

  /**
   * The safe stock to go to for one of these items: the nearest that holds at least `need`, else the nearest with any. A chest an
   * inserter empties only when there is no other, counted at what may be taken of it. attack: where
   * the called attack is, no stock that way.
   */
  nearest(list: Stock[], items: string[], from: Pos, o: { need?: number; within?: number; attacks?: Pos[]; /** The fight the agent goes to: chests little off the way. */ to?: Pos; /** Magazines the agent carries. */ have?: number } = {}): { stock: Stock; item: string } | undefined {
    const need = o.need ?? 1;
    return list.flatMap((stock) => {
      const free = (i: string) => freeFor(stock, i, this.tick, o.have);
      const held = items.filter((i) => free(i) > 0);
      if (!held.length || dist(from, stock) > (o.within ?? Infinity) || (this.skip.get(stock.key) ?? -Infinity) > this.now() || !this.safe(from, stock)) return [];
      const to = o.to;
      if (to && (dist(stock, to) <= DANGER_TILES || dist(from, stock) + dist(stock, to) - dist(from, to) > DETOUR_TILES)) return [];
      // the way to the fight itself is no reason to pass a chest by
      if (o.attacks?.some((a) => (!to || dist(a, to) > ATTACK_TILES) && towardAttack(a, from, stock))) return [];
      const enough = held.find((i) => free(i) >= need);
      return [{ stock, item: enough ?? held.sort((a, b) => stock.items[b]! - stock.items[a]!)[0]!, full: !!enough }];
    }).sort((a, b) => Number(!!a.stock.feeds) - Number(!!b.stock.feeds) || Number(b.full) - Number(a.full) || dist(from, a.stock) - dist(from, b.stock))[0];
  }

  /** The line the model reads: its own magazines and where the team's stocks are. */
  async line(magazines: number): Promise<string> {
    const list = await this.sync();
    const parts = STOCK_ITEMS.flatMap((item) => {
      const at = list.filter((s) => s.items[item]).sort((a, b) => b.items[item]! - a.items[item]!);
      return at.length ? [`${item} ${at.slice(0, 2).map((s) => `${s.items[item]} at ${Math.round(s.x)},${Math.round(s.y)}${s.failed && this.now() - s.failed.at < SKIP_MS ? ` (${s.failed.by} could not get it)` : ''}`).join(' and ')}${at.length > 2 ? ` (+${at.length - 2} more)` : ''}`] : [];
    });
    return `You carry ${magazines} magazines. Team stocks: ${parts.length ? `${parts.join('; ')}. Take from these before crafting by hand.` : 'none seen yet.'}`;
  }
}

export type ArmOptions = {
  stocks: Stocks; hands: ArmHands; combat: () => Promise<Combat>; tick: () => Promise<number>;
  agent: string; memory: Memory; board?: Board;
  /** Hovers a chest on screen, as the model's look does (the fact lands in Memory). */
  look: (chest: { name: string; position: Pos }) => Promise<unknown>;
  /** A new order or a line of the owner waits: no walk starts, and one under way ends. */
  interrupt?: () => Promise<boolean>;
  /** What lets a walk under way be ended. */
  stop?: StopHands;
  /** An error the duty does not pass on (duties.ts tells it). */
  failed?: (e: unknown) => void;
};

/** A chest this far off the way to a fight is still fetched from. */
export const DETOUR_TILES = 60;
/** The share taken of a stock of n: all TAKE when there is that much, else half is left for the others, but never less than is needed. */
export const share = (n: number, need = 0) => (n >= TAKE ? TAKE : Math.max(Math.floor(n / 2), Math.min(n, need)));

export function armer(o: ArmOptions) {
  const { stocks, hands } = o;
  let last = -Infinity, failures = 0, searched = -Infinity, empty = 0, urgentAfter = -Infinity;
  const interrupted = async () => (await o.interrupt?.().catch(() => false)) === true;
  const gap = (n: number) => Math.min(ARM_GAP_TICKS * 2 ** Math.max(0, n - 1), MAX_ARM_GAP_TICKS);
  /** Runs one walk so that an order or a chat line ends it. cut: it was ended. */
  const cuttable = async <T>(work: (signal?: AbortSignal) => Promise<T>, ms: number, signal?: AbortSignal): Promise<{ value?: T; cut: boolean }> => {
    if (!o.stop) return { value: await work(signal), cut: false };
    const r = await stoppable(work, { hands: o.stop, limitMs: ms + 5000, ...(signal ? { signals: [signal] } : {}), watch: async () => ((await interrupted()) ? 'takeover' : undefined) });
    if (r.error !== undefined && !r.why) throw r.error;
    return { ...(r.value === undefined ? {} : { value: r.value }), cut: !!r.why };
  };
  const looked = new Map<string, number>();
  const report = (line: string, ran: boolean, ok: boolean): UpkeepReport => ({ line: `Arming: ${line}`, ran, ok });
  const carried = (c: Combat) => c.magazines + c.spare;

  /** Walks there and takes; the chest as the window showed it goes on the list. A claim keeps a teammate off the same chest. */
  const fetch = async (s: Stock, item: string, howMany: (n: number) => number, p: { signal?: AbortSignal; ms: number; have: number }) => {
    if (o.board && !(await o.board.claimFuel(o.agent, [`arm:${s.key}`], CLAIM_MS).catch(() => [true])).length) return undefined;
    const given = gaveOf(s, item, await o.tick());
    // an empty gun past the team's quarter takes only what it is owed of what the window shows
    const past = s.feeds !== false && given > 0 && emptyGun(item, p.have);
    const wish = past ? (n: number) => Math.min(howMany(n), Math.max(spare(n, true, given), owed(item, n, given, p.have))) : howMany;
    const { value: r, cut } = await cuttable((signal) => takeStock(hands, { name: s.name, position: { x: s.x, y: s.y } }, item, wish,
      { ...(signal ? { signal } : {}), ...(s.feeds === undefined ? {} : { emptied: s.feeds }), gave: past ? 0 : given, deadline: stocks.now() + p.ms, now: stocks.now }), p.ms, p.signal);
    if (!r) return undefined;
    // a window that showed none of it, and a chest that is gone, take the stock off the list
    const gone = !r.contents && /no such|not found|nothing there|no entity/i.test(r.reason ?? '');
    if (r.contents || gone) {
      const tick = await o.tick();
      const gave = r.taken && (r.emptied ?? s.feeds) ? { gave: { [item]: { n: given + r.taken, tick: given ? s.gave![item]!.tick : tick } } } : {};
      await stocks.sync([{ ...stockOf(s.name, s, r.contents ?? [], tick, r.emptied), ...gave }]);
    }
    // a full bag is no fault of the stock, nor is a walk that was ended
    if (!r.taken && !r.ok && !gone && !cut && !p.signal?.aborted && !/bag has no room|nothing to take/.test(r.reason ?? '') && !HELD_BACK.test(r.reason ?? '')) await stocks.fail(s.key);
    return { ...r, cut };
  };

  /** Hovers a few chests nobody has looked into: those beside machines first. */
  const search = async (from: Pos, tick: number, signal?: AbortSignal): Promise<{ n: number; cut: boolean }> => {
    const zero = { tick: 0, wall: 0 }, chests = new Map<string, { name: string; position: Pos }>(), machines: Pos[] = [];
    for (const kind of ['placed', 'told', 'at', 'around']) for (const k of o.memory.keys(kind)) {
      const v = o.memory.recall<any>(kind, k, zero)?.value;
      for (const e of (kind === 'around' ? v?.entities ?? [] : [v]) as { name?: string; position?: Pos }[]) {
        if (!e?.name || !e.position) continue;
        if (/assembling-machine/.test(e.name)) machines.push(e.position);
        if (CONTAINER.test(e.name)) chests.set(stockKey(e.name, e.position), { name: e.name, position: e.position });
      }
    }
    const fed = (p: Pos) => (machines.some((m) => dist(m, p) <= 4) ? 0 : 1);
    const due = [...chests].filter(([k, c]) => {
      const at = o.memory.recall('at', k, zero)?.tick ?? looked.get(k);
      return (at === undefined || tick - Math.max(at, looked.get(k) ?? 0) >= LOOK_AGAIN_TICKS) && dist(from, c.position) <= ARM_TILES && stocks.safe(from, c.position);
    }).sort(([, a], [, b]) => fed(a.position) - fed(b.position) || dist(from, a.position) - dist(from, b.position)).slice(0, LOOKS_PER_TRY);
    let n = 0, ended = false;
    for (const [key, chest] of due) {
      if (signal?.aborted || recentTrouble()) break;
      looked.set(key, tick);
      const { value: w, cut } = await cuttable(() => hands.walkTo(chest.position, 10, QUIET_WALK_MS), QUIET_WALK_MS, signal);
      if (cut) { ended = true; break; }
      if (!w?.ok) continue;
      await o.look(chest);
      n++;
    }
    return { n, cut: ended };
  };

  return {
    fetch,
    /** The duty between model steps (duties.ts). */
    async duty(signal?: AbortSignal): Promise<UpkeepReport | undefined> {
      if (signal?.aborted || recentTrouble()) return undefined;
      try {
        const c = await o.combat();
        stocks.note(c);
        if (c.health === null || carried(c) >= ARM_BELOW) return undefined;
        const tick = await o.tick();
        if (tick - last < gap(failures) || await interrupted()) return undefined;
        const me = await hands.self();
        if (me.opened !== 'none' || me.cursor) return undefined;
        const have = carried(c), need = ARM_BELOW - have;
        let list = await stocks.sync(), found = stocks.nearest(list, MAGAZINES, me.position, { need, have, within: ARM_TILES });
        if (!found) {
          last = tick;
          if (list.some((s) => MAGAZINES.some((m) => freeFor(s, m, tick, have) > 0))) return undefined; // among biters, or failed lately: not now
          if (tick - searched < gap(empty)) return undefined;
          searched = tick;
          const { n, cut } = await search(me.position, tick, signal);
          list = await stocks.sync();
          found = stocks.nearest(list, MAGAZINES, (await hands.self()).position, { need, have, within: ARM_TILES });
          if (!found) {
            if (!cut) empty++; // a search that was cut short says nothing about what is out there
            return n ? report(`looked into ${n} chests, no magazines in them.`, true, false) : undefined;
          }
        }
        empty = 0;
        last = tick;
        const { stock, item } = found;
        const r = await fetch(stock, item, (n) => share(n, need), { have, ms: QUIET_WALK_MS, ...(signal ? { signal } : {}) });
        if (!r || (r.cut && !r.taken)) return undefined; // a teammate is at that chest, or something came first
        if (r.ok) failures = 0;
        else if (!signal?.aborted && /bag has no room/.test(r.reason ?? '')) failures++;
        return report(r.ok ? `took ${r.taken} ${item} from the ${stock.name} at ${stock.x},${stock.y} (you carried ${carried(c)}).` : `could not take ${item} at ${stock.x},${stock.y}: ${r.reason}.`, r.taken > 0, r.ok);
      } catch (e) {
        o.failed?.(e);
        return undefined; // no character, or a sense that fails: a later step tries again
      }
    },
    /** Before a fight or on a call to one: under URGENT_BELOW magazines and a safe stock near, fetch first. */
    async urgent(signal?: AbortSignal, attack?: Pos): Promise<string | undefined> {
      try {
        const c = await o.combat();
        stocks.note(c);
        if (c.health === null || carried(c) >= URGENT_BELOW) return undefined;
        if (c.enemies.some((e) => e.kind !== 'unit-spawner' && e.kind !== 'turret' && e.distance <= CLOSE_TILES)) return undefined;
        if (stocks.now() < urgentAfter || await interrupted()) return undefined;
        const need = ARM_BELOW - carried(c);
        const attacks = (c.alerts ?? []).filter((a) => c.tick - a.tick < ALERT_TICKS);
        const found = stocks.nearest(await stocks.sync(), MAGAZINES, c.position, { need, have: carried(c), attacks, ...(attack ? { to: attack } : { within: URGENT_TILES }) });
        if (!found) return undefined;
        const r = await fetch(found.stock, found.item, (n) => share(n, need), { have: carried(c), ms: Math.max(URGENT_MS, dist(c.position, found.stock) / WALK_TILES_PER_S * 1000 + 10_000), ...(signal ? { signal } : {}) });
        if (r && !r.taken && !r.cut) urgentAfter = stocks.now() + URGENT_GAP_MS;
        return r?.taken ? `Done for you first: you fetched ${r.taken} ${found.item} at ${found.stock.x},${found.stock.y}.` : undefined;
      } catch (e) {
        o.failed?.(e);
        return undefined;
      }
    },
    /** Parts for a rebuild job: turrets and magazines from the stocks, before anything is crafted. */
    async supply(need: { turrets: number; magazines: number }, signal?: AbortSignal): Promise<string | undefined> {
      try {
        const got: string[] = [];
        for (const [items, wanted] of [[['gun-turret'], need.turrets], [MAGAZINES, need.magazines]] as const) {
          const c = await o.combat();
          stocks.note(c);
          if (c.health === null || recentTrouble()) break;
          const bag = await hands.self();
          if (bag.opened !== 'none' || bag.cursor) break;
          const have = items[0] === 'gun-turret' ? bag.inventory.filter((i) => i.name === 'gun-turret').reduce((s, i) => s + i.count, 0) : carried(c);
          if (have >= wanted) continue;
          if (await interrupted()) break;
          const found = stocks.nearest(await stocks.sync(), [...items], bag.position, { need: wanted - have, have: carried(c), within: ARM_TILES });
          if (!found) continue;
          const r = await fetch(found.stock, found.item, (n) => Math.min(n, wanted - have), { have: carried(c), ms: QUIET_WALK_MS, ...(signal ? { signal } : {}) });
          if (r?.taken) got.push(`${r.taken} ${found.item}`);
        }
        return got.length ? `Fetched for this job from the team's stocks (done for you): ${got.join(', ')}. Craft only what is still missing.` : undefined;
      } catch (e) {
        o.failed?.(e);
        return undefined;
      }
    },
  };
}

/** Without a call to an attack the stocks line is said at most this often. */
export const STOCKS_EVERY_MS = 60_000;

/**
 * What arming says before a model step. called: the attack watch's line, if there is one now; news: what the owner's side and chat
 * brought for this step. They come before a walk: the fetch for that attack is then owed, and made at the next step without news.
 */
export function armTalk(o: { urgent: (signal?: AbortSignal, attack?: Pos) => Promise<string | undefined>; place: () => Pos | undefined; line: () => Promise<string | undefined>; now?: () => number }) {
  const now = o.now ?? Date.now;
  let owed = false, said = -Infinity;
  return async (called: string | undefined, news: (string | undefined)[], signal?: AbortSignal): Promise<string | undefined> => {
    if (called) owed = /go and fight \(fight tool\)/i.test(called); // only the line that asks for a fight
    let got: string | undefined;
    if (owed && !news.some(Boolean)) { owed = false; got = await o.urgent(signal, o.place()); }
    // The stocks line reads the screen and writes the board, and the last one stands in the history: only when due.
    if (!called && !got && now() - said < STOCKS_EVERY_MS) return undefined;
    said = now();
    return [got, await o.line()].filter(Boolean).join('\n') || undefined;
  };
}
