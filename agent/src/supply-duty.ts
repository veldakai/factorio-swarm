// A material that runs out: on each planet one agent reads how much of every material its machines use is made and used (the production window,
// 10 minutes) and what of it lies in store (robots' store and plain chests), and tells the team early, no model call. Each planet's reading is kept
// in the team's directory (supply-PLANET.json, for one game): so a line can name the planet and the agent that has more, and what was said holds
// over a restart. The fall alarm (fall-duty.ts) speaks when a product is already less made; this speaks while the store still lasts.
import fs from 'node:fs';
import path from 'node:path';
import { loadGameData, type Recipe } from '../../rig/src/gamedata.ts';
import type { Board } from './board.ts';
import { HELD_MAX, heldText, type Held } from './held-makers.ts';
import type { ToolRegistry, ToolResult } from './tools.ts';

/** How often the team looks, on each planet, and how often one agent asks for the turn. */
export const WATCH_MS = 3 * 60_000, ASK_MS = 60_000;
/** Fewer minutes of store than this is told; fewer than URGENT_MIN once more. */
export const WARN_MIN = 20, URGENT_MIN = 8;
/** It may be told again after the store lasted more than this. */
export const CLEAR_MIN = 30;
/** The same material on the same planet is not told twice in this, but for the step below URGENT_MIN. */
export const SAME_MS = 20 * 60_000;
/** A told shortage of reactor fuel that lasts is told again after this much play (game ticks: 10 minutes). */
export const REPEAT_TICKS = 10 * 60 * 60;
/** The fuel of the nuclear reactors: without it the power goes, and with it the lasers. */
export const POWER_FUEL = 'uranium-fuel-cell';
/** Made at least this share of what is used: a matter of throughput, for the fall alarm. */
export const SWING = 0.95;
/** A store that stayed below EMPTY_MIN minutes this long is carried straight on by the robots: the same. */
export const EMPTY_MIN = 5, EMPTY_MS = 30 * 60_000;
/** The makers of the pack that science names are looked at again after this. */
export const SHORT_MS = 9 * 60_000;
/** The message waits this long for all the looks at the makers together; so long the one after it gets before it is told to stop. */
export const LOOK_MS = 8000;
/** A reading older than this says nothing of now: of another planet, and for how long a store stayed low. */
export const OLD_MS = 15 * 60_000;
const LINES = 3, ROWS = 12, FILE = /^supply-([a-z0-9-]+)\.json$/;

export type SupplyRow = { item: string; made: number; used: number; /** undefined: not to be read. */ store?: number };
type Said = { step: 0 | 1 | 2; at?: number; /** When the line below URGENT_MIN was last said. */ urgent?: number; /** Some of it was in store once. */ had?: true; /** The game tick of the last line. */ tick?: number; /** Below EMPTY_MIN since. */ low?: number };
type Page = { game: string; agent: string; at: number; rows: SupplyRow[]; said: Record<string, Said>; /** What the last look at an item's makers said. */ held?: Record<string, { at: number; text: string }> };

/** A turn's text or a traced goal without the fuel line on top of it (run.ts puts it there): the first line is the goal's own again. */
export const withoutFuelLine = (goal: string): string => goal.replace(/^The nuclear reactors on \S+ will go out or are out: [^\n]*(\n|$)/, '');

/** The science packs in store on a planet, as the team's last reading says; none when there is no reading of this game under OLD_MS old. */
export function storedPacks(dir: string, game: string, surface: string, now = Date.now()): Record<string, number> {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, `supply-${surface}.json`), 'utf8')) as Page;
    if (p.game !== game || now - p.at > OLD_MS) return {};
    return Object.fromEntries(p.rows.flatMap((r) => (r.item.endsWith('-science-pack') && r.store !== undefined ? [[r.item, r.store]] : [])));
  } catch { return {}; } // none yet
}

/** Minutes until the store is used up; undefined: it does not run down, or the store is unknown. */
export const minutesLeft = (r: SupplyRow): number | undefined => (r.store === undefined || r.used <= r.made ? undefined : r.store / (r.used - r.made));
const num = (n: number) => (Math.round(n * 10) / 10).toLocaleString('en-US');

/** The items made here that need this one, directly or through one thing in between that no window row shows (a fluid). */
export function stopsOf(recipes: Record<string, Recipe>, item: string, made: Set<string>): string[] {
  const all = Object.values(recipes).filter((r) => !r.name.endsWith('-recycling') && !r.name.endsWith('-barrel'));
  const users = (x: string) => all.filter((r) => r.ingredients.some((i) => i.name === x)).flatMap((r) => r.results.map((p) => p.name));
  return [...new Set(users(item).flatMap((p) => (made.has(p) ? [p] : users(p).filter((q) => made.has(q)))))].filter((p) => p !== item).slice(0, 3);
}

export type SupplyOptions = {
  agent: string; board: Pick<Board, 'claimFuel' | 'message'>; /** The team's directory. */ dir: string; /** Which game this is: a file of another says nothing. */ game: string;
  /** The planet the agent is on. */ surface: () => string; tick: () => Promise<number>; now?: () => number;
  /** Made and used a minute over 10 minutes, of every item; undefined: the window could not be read now. */
  rows: () => Promise<Omit<SupplyRow, 'store'>[] | undefined>;
  /** How many of these lie in store on this planet; undefined, or an item left out: not known. */
  store: (items: string[]) => Promise<Record<string, number> | undefined>;
  stops?: (item: string, made: Set<string>) => string[];
  /** The own makers of the item, looked at on the map (held-makers.ts); undefined: none here, or no look now. late: its time is up, stop. */
  held?: (item: string, late: () => boolean) => Promise<Held | undefined>;
  /** LOOK_MS, shorter in tests. */
  lookMs?: number;
  /** The pack that science names as short. */
  short?: () => Promise<string | undefined>;
  /** Every reading, as it was read: the Gleba watch goes by it (gleba-watch.ts). */
  read?: (surface: string, rows: Omit<SupplyRow, 'store'>[]) => Promise<void>;
};

/** True: it ended within ms. It runs on otherwise. */
async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((done) => { timer = setTimeout(done, ms, false); });
  try { return await Promise.race([work.then(() => true), late]); } finally { clearTimeout(timer); }
}

export function supplyDuty(o: SupplyOptions) {
  const now = o.now ?? Date.now;
  let asked = -Infinity;
  const file = (surface: string) => path.join(o.dir, `supply-${surface}.json`);
  const read = (surface: string): Page | undefined => {
    try {
      const p = JSON.parse(fs.readFileSync(file(surface), 'utf8')) as Page;
      return p.game === o.game ? p : undefined;
    } catch { return undefined; } // none yet, or half written by hand: it is written anew
  };
  const write = (surface: string, p: Page) => {
    const tmp = `${file(surface)}.${o.agent}`;
    fs.writeFileSync(tmp, JSON.stringify(p));
    fs.renameSync(tmp, file(surface));
  };
  /** The other planets that have the item, as far as their agents' readings say. */
  const elsewhere = (item: string, here: string): string => {
    let names: string[] = [];
    try { names = fs.readdirSync(o.dir); } catch { return ''; }
    const found = names.flatMap((n) => {
      const surface = n.match(FILE)?.[1];
      if (!surface || surface === here) return [];
      const p = read(surface), r = p && now() - p.at <= OLD_MS ? p.rows.find((x) => x.item === item) : undefined;
      return r && ((r.store ?? 0) > 0 || r.made > r.used) ? [{ surface, agent: p!.agent, store: r.store ?? 0, made: r.made }] : [];
    }).sort((a, b) => b.store - a.store)[0];
    if (!found) return '';
    return ` ${found.surface} ${found.store > 0 ? `has ${num(found.store)}` : `makes ${num(found.made)} a minute`} (${found.agent} is there).`;
  };

  /** One look for the team, when one is due and this agent has the turn. */
  async function watch(): Promise<void> {
    if (now() - asked < ASK_MS) return;
    asked = now();
    const last = read(o.surface()); // the claim renews for its holder, so the page says when the next look is due
    if (last && now() - last.at < WATCH_MS) return;
    if (!(await o.board.claimFuel(o.agent, ['supply-watch'], WATCH_MS)).length) return;
    const surface = o.surface(), flows = await o.rows();
    if (!flows || surface !== o.surface()) { await o.board.claimFuel(o.agent, ['supply-watch'], 0); return; } // whoever can looks next
    await o.read?.(surface, flows);
    const used = flows.filter((r) => r.used > 0);
    // told fuel stays looked at when nothing uses it any more: reactors that went out use no fuel
    const idle = (read(surface)?.said[POWER_FUEL]?.step ?? 0) > 0 && !used.some((r) => r.item === POWER_FUEL)
      ? [{ item: POWER_FUEL, made: flows.find((r) => r.item === POWER_FUEL)?.made ?? 0, used: 0 }] : [];
    // the page keeps the store of every science pack, used or not: the research duty reads it (storedPacks)
    const listed = new Set([...used, ...idle].map((r) => r.item));
    const packs = [...new Set(Object.values(loadGameData().recipes).flatMap((r) => r.results.map((p) => p.name)))].filter((n) => n.endsWith('-science-pack') && !listed.has(n));
    const store = await o.store([...listed, ...packs]);
    if (surface !== o.surface()) return;
    const tick = await o.tick();
    if (surface !== o.surface()) return;
    const had = read(surface), at = now(), said: Record<string, Said> = { ...had?.said };
    const rows: SupplyRow[] = [...used, ...idle].map((r) => (store?.[r.item] === undefined ? r : { ...r, store: store[r.item]! }));
    const due: { row: SupplyRow; min: number; step: 1 | 2 }[] = [];
    for (const row of rows) {
      if (row.store === undefined) continue; // unknown: what was said stands
      const min = minutesLeft(row), s: Said = { ...(said[row.item] ?? { step: 0 }) };
      said[row.item] = s;
      if (row.store > 0) s.had = true;
      const empty = row.used > 0 && row.store / row.used < EMPTY_MIN; // it holds less than so many minutes of use
      if (empty) { if (s.low === undefined || at - (had?.at ?? at) > OLD_MS) s.low = at; } else delete s.low;
      const stepOf = (m: number) => (m < URGENT_MIN ? 2 : m < WARN_MIN ? 1 : 0);
      // fuel told before and still short: nothing in store, or running down within WARN_MIN
      const lasts = row.item === POWER_FUEL && s.step > 0 && (row.store === 0 ? row.made <= row.used * SWING : min !== undefined && min < WARN_MIN && row.made < row.used * SWING);
      // lasted over CLEAR_MIN again; a store near zero that is made as much as used for a moment did not
      if (!lasts && (min === undefined ? !empty : min > CLEAR_MIN)) { s.step = 0; continue; }
      // a tick below the last one: an older save was loaded
      if (lasts && (s.tick === undefined || tick < s.tick || tick - s.tick >= REPEAT_TICKS)) {
        due.push({ row, min: min ?? 0, step: Math.max(s.step, stepOf(min ?? 0)) as 1 | 2 });
        continue;
      }
      // none was ever seen in store: it lies on belts or in pipes, and the store says nothing of it
      if (min === undefined || !s.had || row.made >= row.used * SWING || (row.item !== POWER_FUEL && s.low !== undefined && at - s.low >= EMPTY_MS)) continue;
      const step = stepOf(min);
      const before = step === 2 ? s.urgent : s.at; // a refill in between does not let the same step through again
      if (step > s.step && (before === undefined || at - before >= SAME_MS)) due.push({ row, min, step: step as 1 | 2 });
    }
    const told = due.sort((a, b) => Number(b.row.item === POWER_FUEL) - Number(a.row.item === POWER_FUEL) || a.min - b.min).slice(0, LINES);
    const held: NonNullable<Page['held']> = { ...had?.held };
    let room = HELD_MAX;
    let late = false;
    const ms = o.lookMs ?? LOOK_MS;
    /** Looks at the item's makers and keeps the words; no look now, or too late: nothing is kept. */
    const lookAt = async (item: string, max: number): Promise<string> => {
      const r = await o.held?.(item, () => late);
      if (late || !r || surface !== o.surface()) return '';
      held[item] = { at, text: heldText(item, r, HELD_MAX - item.length - 20) }; // the science line puts the item, or a planet, in front
      return heldText(item, r, max);
    };
    const makers = new Map<string, string>();
    // a failed look costs the words, never the message: the caller of held says what failed
    const looks = (async () => {
      for (const { row } of told) {
        if (late) return;
        const text = await lookAt(row.item, room - 2);
        if (text) { makers.set(row.item, `${text}. `); room -= text.length + 2; }
      }
    })().catch(() => undefined);
    late = !(await within(looks, ms));
    // unused packs join the page only: nothing above warns of them
    const unused = packs.flatMap((item) => (store?.[item] === undefined ? [] : [{ item, made: flows.find((r) => r.item === item)?.made ?? 0, used: 0, store: store[item]! }]));
    const keep = () => write(surface, { game: o.game, agent: o.agent, at, rows: [...rows, ...unused], said, held });
    // An overdue look still has the agent's hands (it drags and closes the map): the message goes out, then its end is awaited, also
    // when nothing is said or the message fails. late stays true: no further group is started.
    try {
      if (surface !== o.surface()) return;
      if (told.length) {
        const made = new Set(flows.filter((r) => r.made > 0).map((r) => r.item));
        const text = told.map(({ row, min }) => {
          const stops = o.stops?.(row.item, made) ?? [];
          const power = row.item === POWER_FUEL ? 'the nuclear reactors will go out or are out, then power is low, lasers too: this goes before every other order. ' : '';
          return `${row.item} on ${surface}: ${power}${makers.get(row.item) ?? ''}${num(row.store!)} in store in all nets and chests, makes ${num(row.made)}, uses ${num(row.used)} a minute, ${Math.floor(min)} min left${stops.length ? `; then ${stops.join(', ')} stop` : ''}.${elsewhere(row.item, surface)}`;
        }).join(' ');
        await o.board.message(o.agent, 'all', `${told.some((t) => t.step === 2) ? 'Running out now' : 'Running out'}: ${text}`, tick, true);
        for (const t of told) said[t.row.item] = { ...said[t.row.item]!, step: t.step, at, tick, ...(t.step === 2 ? { urgent: at } : {}) };
      }
      keep();
    } finally {
      await looks;
    }
    // then the pack that science names is looked at
    late = false;
    const pack = (async () => {
      const short = await o.short?.();
      if (!short || told.some((t) => t.row.item === short) || (held[short] && at - held[short]!.at < SHORT_MS)) return;
      await lookAt(short, HELD_MAX);
      if (!late && surface === o.surface()) keep();
    })();
    late = !(await within(pack, ms));
    await pack; // an overdue look ends before the agent goes on
  }

  /** The last reading of this planet, the shortest first; undefined: there is none. */
  function table(): Record<string, unknown> | undefined {
    const p = read(o.surface());
    if (!p) return undefined;
    const left = (r: SupplyRow) => minutesLeft(r) ?? Infinity;
    const rows = p.rows.filter((r) => r.store !== undefined && (r.used > 0 || !r.item.endsWith('-science-pack'))).sort((a, b) => left(a) - left(b)).slice(0, ROWS);
    return { read_minutes_ago: Math.round((now() - p.at) / 60_000), rows: rows.map((r) => ({ item: r.item, made: r.made, used: r.used, store: r.store, minutes_left: minutesLeft(r) === undefined ? 'not falling' : Math.floor(left(r)) })) };
  }

  /** The line at the top of each of this agent's turns while its planet is short of reactor fuel: a board line alone is not seen by its sender.
   *  A told shortage is not enough: the last reading must still show one (made below use, and nothing or under WARN_MIN minutes in store). */
  function fuel(): string | undefined {
    const surface = o.surface(), p = read(surface);
    if (!p || !((p.said[POWER_FUEL]?.step ?? 0) > 0) || now() - p.at > OLD_MS) return undefined;
    const r = p.rows.find((x) => x.item === POWER_FUEL);
    if (!r || r.store === undefined || r.made > r.used * SWING || !(r.store === 0 || (minutesLeft(r) ?? Infinity) < WARN_MIN)) return undefined;
    return `The nuclear reactors on ${surface} will go out or are out: fuel cells made ${num(r.made)} and used ${num(r.used)} a minute. This goes before the order in hand.`;
  }

  /** What the last look at the makers of the item said, this planet's before another's; undefined: nothing to add. */
  function held(item: string): string | undefined {
    const here = o.surface();
    let others: string[] = [];
    try { others = fs.readdirSync(o.dir).flatMap((n) => n.match(FILE)?.[1] ?? []).filter((s) => s !== here); } catch { /* no directory yet: this planet's page says it */ }
    for (const surface of [here, ...others]) {
      const h = read(surface)?.held?.[item];
      if (!h || now() - h.at > OLD_MS) continue;
      if (h.text) return surface === here ? h.text : `on ${surface} ${h.text}`;
      if (surface === here) return undefined; // looked at here and nothing wrong: another planet's makers are not the answer
    }
    return undefined;
  }

  /** The same tools, look_production with the table of this planet's stores. */
  function tools(reg: ToolRegistry): ToolRegistry {
    const tool = reg.get('look_production');
    if (!tool) return reg;
    return reg.replace({ ...tool, description: `${tool.description} It adds material_stores: of the materials used on this planet, made, used, in store and minutes left, the shortest first (from the team's last reading).`,
      async run(h, i, ctx): Promise<ToolResult> {
        const r = await tool.run(h, i, ctx), t = table();
        return r.ok && t ? { ...r, material_stores: t } as ToolResult : r;
      } });
  }

  return { watch, table, held, fuel, tools, /** The agent is on another surface. */ moved: () => { asked = -Infinity; } };
}
