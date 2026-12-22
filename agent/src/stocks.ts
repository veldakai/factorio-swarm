// The team's stocks of defence items, and arming from them. A stock is a chest an agent saw inside: hovered, opened or looked
// at (the looks write them to Memory); it goes on the team board, newest look wins, an emptied chest leaves the list. An agent
// low on magazines walks to the nearest one and takes its share by itself (no model call), before a call to an attack as well,
// and the rebuilding of turrets is supplied the same way. With no stock known it hovers the chests it knows, a few per try.
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import type { Combat } from '../../rig/src/combat.ts';
import { takeStock, type ArmHands } from '../../rig/src/routines/arm.ts';
import { recentTrouble } from './self-defence.ts';
import type { Board, StockBook } from './board.ts';
import type { Upkeep, UpkeepReport } from './upkeep.ts';

export const MAGAZINES = ['piercing-rounds-magazine', 'firearm-magazine'];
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
export const URGENT_MS = 15_000;
/** A foe nearer than this is a fight at close range: it is not left to fetch. */
export const CLOSE_TILES = 8;
export const LOOKS_PER_TRY = 3;
const LOOK_AGAIN_TICKS = 10 * 3600;
const CLAIM_MS = 90_000;

export type Stock = { key: string; name: string; x: number; y: number; items: Record<string, number>; tick: number };
export type Danger = { x: number; y: number; at: number };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const CONTAINER = /chest$/;
export const stockKey = (name: string, p: Pos) => `${name}@${p.x},${p.y}`;
export const stockOf = (name: string, position: Pos, contents: { name: string; count: number }[], tick: number): Stock => {
  const items: Record<string, number> = {};
  for (const i of contents) if (STOCK_ITEMS.includes(i.name) && i.count > 0) items[i.name] = (items[i.name] ?? 0) + i.count;
  return { key: stockKey(name, position), name, x: position.x, y: position.y, items, tick };
};

/** The newest look at each chest wins. A look ahead of the game's clock is another game's. */
export function mergeStocks(list: Stock[], seen: Stock[], tick: number): Stock[] {
  const by = new Map(list.filter((s) => s.tick <= tick).map((s) => [s.key, s]));
  for (const s of seen) {
    const old = by.get(s.key);
    // a chest never seen with anything of these is no news
    if (s.tick <= tick && (old ? s.tick > old.tick : Object.keys(s.items).length > 0)) by.set(s.key, s);
  }
  return [...by.values()].slice(-100);
}

const magazinesIn = (s: Stock) => MAGAZINES.reduce((n, m) => n + (s.items[m] ?? 0), 0);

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

export type StocksOptions = {
  agent: string; memory: Memory; board?: Board; tick: () => Promise<number>;
  /** The window open now, if any: what an agent opened itself counts as seen. */
  opened?: () => Promise<{ name: string; position: Pos; inventories: Record<string, { items: { name: string; count: number }[] }> } | null>;
  now?: () => number;
};

export class Stocks {
  private list: Stock[] = [];
  private dangers: Danger[] = [];
  private readonly o: StocksOptions;
  readonly now: () => number;
  constructor(o: StocksOptions) { this.o = o; this.now = o.now ?? Date.now; }

  /** Biters this agent's own combat read showed. */
  note(c: Pick<Combat, 'enemies'>): void {
    const at = this.now();
    this.dangers = [...this.dangers.filter((d) => at - d.at < DANGER_MS),
      ...c.enemies.filter((e) => e.kind !== 'unit-spawner' && e.kind !== 'turret').map((e) => ({ x: e.nearest.x, y: e.nearest.y, at }))].slice(-100);
  }

  /** Puts what was seen into the list (the board's when there is one) and returns the stocks that hold something. */
  async sync(extra: Stock[] = []): Promise<Stock[]> {
    const tick = await this.o.tick(), zero = { tick: 0, wall: 0 };
    const seen = this.o.memory.keys('at').flatMap((k) => {
      const f = this.o.memory.recall<Hovered>('at', k, zero)!, h = f.value;
      return h?.position && CONTAINER.test(h.name) ? [stockOf(h.name, h.position, h.contents ?? [], f.tick)] : [];
    });
    const win = await this.o.opened?.().catch(() => null);
    if (win && CONTAINER.test(win.name) && win.inventories.contents) seen.push(stockOf(win.name, win.position, win.inventories.contents.items, tick));
    seen.push(...extra);
    const merge = (list: Stock[]) => mergeStocks(mergeStocks(list, seen, tick), extra, tick);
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

  /** The nearest safe stock of one of these items. */
  nearest(list: Stock[], items: string[], from: Pos, within = Infinity): { stock: Stock; item: string } | undefined {
    const found = list.filter((s) => items.some((i) => s.items[i]) && dist(from, s) <= within && this.safe(from, s))
      .sort((a, b) => dist(from, a) - dist(from, b))[0];
    return found && { stock: found, item: items.find((i) => found.items[i])! };
  }

  /** The line the model reads: its own magazines and where the team's stocks are. */
  async line(magazines: number): Promise<string> {
    const list = await this.sync();
    const parts = STOCK_ITEMS.flatMap((item) => {
      const at = list.filter((s) => s.items[item]).sort((a, b) => b.items[item]! - a.items[item]!);
      return at.length ? [`${item} ${at.slice(0, 2).map((s) => `${s.items[item]} at ${Math.round(s.x)},${Math.round(s.y)}`).join(' and ')}${at.length > 2 ? ` (+${at.length - 2} more)` : ''}`] : [];
    });
    return `You carry ${magazines} magazines. Team stocks: ${parts.length ? `${parts.join('; ')}. Take from these before crafting by hand.` : 'none seen yet.'}`;
  }
}

export type ArmOptions = {
  stocks: Stocks; hands: ArmHands; combat: () => Promise<Combat>; tick: () => Promise<number>;
  agent: string; memory: Memory; board?: Board;
  /** Hovers a chest on screen, as the model's look does (the fact lands in Memory). */
  look: (chest: { name: string; position: Pos }) => Promise<unknown>;
};

/** The share taken of a stock of n: all TAKE when there is that much, else half is left for the others. */
export const share = (n: number) => (n >= TAKE ? TAKE : Math.floor(n / 2));

export function armer(o: ArmOptions) {
  const { stocks, hands } = o;
  let last = -Infinity, failures = 0;
  const looked = new Map<string, number>();
  const report = (line: string, ran: boolean, ok: boolean): UpkeepReport => ({ line: `Arming: ${line}`, ran, ok });
  const carried = (c: Combat) => c.magazines + c.spare;

  /** Walks there and takes; the chest as the window showed it goes on the list. A claim keeps a teammate off the same chest. */
  const fetch = async (s: Stock, item: string, howMany: (n: number) => number, p: { signal?: AbortSignal; ms?: number } = {}) => {
    if (o.board && !(await o.board.claimFuel(o.agent, [`arm:${s.key}`], CLAIM_MS).catch(() => [true])).length) return undefined;
    const r = await takeStock(hands, { name: s.name, position: { x: s.x, y: s.y } }, item, howMany,
      { ...(p.signal ? { signal: p.signal } : {}), ...(p.ms ? { deadline: stocks.now() + p.ms, now: stocks.now } : {}) });
    // a window that showed none of it, and a chest that is gone, take the stock off the list
    const gone = !r.contents && /no such|not found|nothing there|no entity/i.test(r.reason ?? '');
    if (r.contents || gone) await stocks.sync([stockOf(s.name, s, r.contents ?? [], await o.tick())]);
    return r;
  };

  /** Hovers a few chests nobody has looked into: those beside machines first. */
  const search = async (from: Pos, tick: number, signal?: AbortSignal): Promise<number> => {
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
      return (at === undefined || tick - Math.max(at, looked.get(k) ?? 0) >= LOOK_AGAIN_TICKS) && stocks.safe(from, c.position);
    }).sort(([, a], [, b]) => fed(a.position) - fed(b.position) || dist(from, a.position) - dist(from, b.position)).slice(0, LOOKS_PER_TRY);
    let n = 0;
    for (const [key, chest] of due) {
      if (signal?.aborted || recentTrouble()) break;
      looked.set(key, tick);
      const w = await hands.walkTo(chest.position, 10, 30_000);
      if (!w.ok) continue;
      await o.look(chest);
      n++;
    }
    return n;
  };

  return {
    fetch,
    /** The duty at the upkeep boundary. */
    async duty(signal?: AbortSignal): Promise<UpkeepReport | undefined> {
      if (signal?.aborted || recentTrouble()) return undefined;
      try {
        const c = await o.combat();
        stocks.note(c);
        if (c.health === null || carried(c) >= ARM_BELOW) return undefined;
        const tick = await o.tick();
        if (tick - last < Math.min(ARM_GAP_TICKS * 2 ** Math.max(0, failures - 1), MAX_ARM_GAP_TICKS)) return undefined;
        const me = await hands.self();
        if (me.opened !== 'none' || me.cursor) return undefined;
        let list = await stocks.sync(), found = stocks.nearest(list, MAGAZINES, me.position);
        if (!found) {
          last = tick;
          if (list.some((s) => magazinesIn(s) > 0)) return undefined; // among biters: not now
          const n = await search(me.position, tick, signal);
          if (!n) return undefined;
          list = await stocks.sync();
          found = stocks.nearest(list, MAGAZINES, (await hands.self()).position);
          if (!found) return report(`looked into ${n} chests, no magazines in them.`, true, false);
        }
        last = tick;
        const { stock, item } = found;
        const r = await fetch(stock, item, share, { ...(signal ? { signal } : {}) });
        if (!r) return undefined; // a teammate is at that chest
        if (r.ok) failures = 0;
        else if (!signal?.aborted) failures++;
        return report(r.ok ? `took ${r.taken} ${item} from the ${stock.name} at ${stock.x},${stock.y} (you carried ${carried(c)}).` : `could not take ${item} at ${stock.x},${stock.y}: ${r.reason}.`, r.taken > 0, r.ok);
      } catch {
        return undefined; // no character, or a sense that fails: a later boundary tries again
      }
    },
    /** Before a fight or on a call to one: under URGENT_BELOW magazines and a safe stock near, fetch first. */
    async urgent(signal?: AbortSignal): Promise<string | undefined> {
      try {
        const c = await o.combat();
        stocks.note(c);
        if (c.health === null || carried(c) >= URGENT_BELOW) return undefined;
        if (c.enemies.some((e) => e.kind !== 'unit-spawner' && e.kind !== 'turret' && e.distance <= CLOSE_TILES)) return undefined;
        const found = stocks.nearest(await stocks.sync(), MAGAZINES, c.position, URGENT_TILES);
        if (!found) return undefined;
        const r = await fetch(found.stock, found.item, share, { ms: URGENT_MS, ...(signal ? { signal } : {}) });
        return r?.taken ? `Done for you first: you fetched ${r.taken} ${found.item} at ${found.stock.x},${found.stock.y}.` : undefined;
      } catch {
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
          const found = stocks.nearest(await stocks.sync(), [...items], bag.position);
          if (!found) continue;
          const r = await fetch(found.stock, found.item, (n) => Math.min(n, wanted - have), { ...(signal ? { signal } : {}) });
          if (r?.taken) got.push(`${r.taken} ${found.item}`);
        }
        return got.length ? `Fetched for this job from the team's stocks (done for you): ${got.join(', ')}. Craft only what is still missing.` : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/** Upkeep with arming behind it: it runs when a boundary step had nothing else to do. */
export const withArm = (upkeep: Upkeep, arm: (signal?: AbortSignal) => Promise<UpkeepReport | undefined>): Upkeep => ({
  ...upkeep,
  step: async (s) => (await upkeep.step(s)) ?? (s?.boundary === false ? undefined : arm(s?.signal)),
});
