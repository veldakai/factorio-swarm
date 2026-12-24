// The ammunition duty of the turrets: between model steps, when nothing more urgent is open, one agent of the team walks a round and
// changes the plain magazines of gun turrets for piercing ones (once the team has seen medium or big enemies), or fills nearly empty
// turrets. Turrets where the team lost turrets or was attacked lately come first, then those nearest to a known nest. No model call.
// What it takes comes from the bag and the team's stocks (stocks.ts); RESERVE piercing rounds stay for the agents' own guns. The
// plain magazines that come out go into the bag and fill quiet turrets. With an enemy near, a turret is not touched. What a turret
// holds is on the board (kind); the gap and the skipped turrets live here: a new process starts fresh.
import fs from 'node:fs';
import path from 'node:path';
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import type { AmmoHands } from '../../rig/src/routines/turret-ammo.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { WALK_TILES_PER_S, type TurretFact, type TurretWork } from './board.ts';
import { recentTrouble } from './self-defence.ts';
import { OWN_MAGAZINES } from './safe-side.ts';
import type { Stock, Stocks } from './stocks.ts';
import type { UpkeepReport } from './upkeep.ts';

export const PIERCING = 'piercing-rounds-magazine', PLAIN = 'firearm-magazine';
/** Rounds one turret gets. */
export const EACH = 10;
/** Piercing rounds go into turrets when a chest or the bag holds at least this many. */
export const SOURCE_MIN = 50;
/** Piercing rounds that stay in the team's chests and this agent's bag together, for the agents' own guns. */
export const RESERVE = 100;
/** An enemy this near a turret: it is not touched. */
export const ENEMY_TILES = 40;
/** A turret lost or an attack seen in this time makes a place hot, and turrets this near it come first. */
export const HOT_MS = 3 * 3600_000;
export const HOT_TILES = 40;
/** The turrets of one round stand this near the first one. */
export const ROUND_TILES = 40;
export const MAX_TURRETS = 20;
/** One try per this many game ticks; a round that got nothing done doubles it, up to 8 times. */
export const GAP_TICKS = 2 * 3600;
const MAX_DOUBLINGS = 3;
/** The place of a round is at most this far; for an agent with an order of its own, ORDER_TILES. */
export const FAR_TILES = 400;
export const ORDER_TILES = 60;
export const ROUND_MS = 4 * 60_000;
/** A turret under this many magazines is low (team.ts LOW_TURRET), by a look no older than LOW_MS. */
export const LOW = 3;
const LOW_MS = 20 * 60_000;
export const SKIP_MS = 10 * 60_000;
/** The team's one round: the claim is renewed at every turret, and a holder that is gone lets it lapse. */
export const CLAIM_KEY = 'turret-ammo';
const CLAIM_MS = 2 * 60_000;
/** The line on piercing rounds running out is said once per this long in the team. */
export const SAY_KEY = 'turret-ammo-short';
export const SAY_MS = 10 * 60_000;
const MACHINE_TICKS = 30 * 3600;
const REACH = 6;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const nearestTo = (p: Pos, list: Pos[]) => Math.min(Infinity, ...list.map((q) => dist(p, q)));
const count = (list: { name: string; count: number }[] | undefined, item: string) => (list ?? []).filter((i) => i.name === item).reduce((n, i) => n + i.count, 0);
const at = (p: Pos) => `${p.x}, ${p.y}`;

export type Round = { changed: number; refilled: number; rounds: number; plain: number; seconds: number; left_alone: number; /** Turrets found to hold enough, or better, already. */ full?: number; reason?: string };
export type TurretAmmoOptions = {
  agent: string;
  hands: AmmoHands; memory: Memory; tick: () => Promise<number>;
  stocks: Pick<Stocks, 'sync' | 'nearest' | 'safe' | 'note'>;
  /** Takes of the item out of a stock (armer's fetch, which keeps a teammate off the chest). */
  fetch: (s: Stock, item: string, howMany: (n: number) => number, p: { signal?: AbortSignal; ms: number; have: number }) => Promise<{ taken: number; reason?: string } | undefined>;
  board: {
    turretWork(agent: string, hotMs: number): Promise<TurretWork>;
    /** dead: no turret stands there any more; the board keeps the mark, so that an older look does not bring it back. */
    turretLooks(agent: string, facts: (TurretFact & { dead?: boolean })[]): Promise<unknown>;
    claimFuel(agent: string, keys: string[], forMs: number): Promise<string[]>;
  };
  /** The team has seen medium, big or behemoth biters or spitters here. */
  medium: () => boolean | Promise<boolean>;
  nests: () => Pos[];
  /** Chests nothing is taken from (keptChests). Throws when the list cannot be read. */
  kept?: () => Pos[];
  /** What piercing rounds are made of. */
  ingredients: () => { name: string; amount: number }[];
  /** A new order or a line of the owner waits. */
  interrupt?: () => Promise<boolean>;
  log?: (r: Round) => void;
  trouble?: () => boolean;
  now?: () => number;
};

export const KEPT_FILE = 'kept-chests.json';
/** The chests the owner keeps for something else, such as a kit an order collects: a list of "x,y" in the game's board directory. No file: none. */
export function keptChests(dir: string): Pos[] {
  let text: string;
  try { text = fs.readFileSync(path.join(dir, KEPT_FILE), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const list = JSON.parse(text) as unknown;
  if (!Array.isArray(list)) throw new Error('not a list');
  return list.map((s) => {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(s));
    if (!m) throw new Error(`"${String(s).slice(0, 40)}" is not "x,y"`);
    return { x: Number(m[1]), y: Number(m[2]) };
  });
}

/** A machine for piercing rounds this agent looked at lately that does not work, and what it lacks. */
export function idleMachine(memory: Memory, tick: number, ingredients: { name: string; amount: number }[]): string | undefined {
  for (const k of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', k, { tick, wall: 0 }), h = f?.value;
    if (!h?.position || h.recipe !== PIERCING || !h.status || h.status === 'working' || tick - f!.tick > MACHINE_TICKS) continue;
    const lacks = ingredients.filter((i) => count(h.contents, i.name) < i.amount).map((i) => i.name);
    return `the ${h.name} at ${at(h.position)} that makes them stands still (${h.status.replaceAll('_', ' ')})${lacks.length ? `: it lacks ${lacks.join(', ')}` : ''}`;
  }
  return undefined;
}

type Target = Pos & { ammo?: number; kind?: string; low: boolean; hot: boolean; nest: number };

export function turretAmmoDuty(o: TurretAmmoOptions): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  const now = o.now ?? Date.now, trouble = o.trouble ?? recentTrouble;
  let last = -Infinity, fails = 0, saidAt = -Infinity;
  const skip = new Map<string, number>();
  const key = (p: Pos) => `${p.x},${p.y}`;
  const report = (line: string, ran: boolean, ok: boolean) => ({ line, ran, ok, reminder: true }) as UpkeepReport;
  const interrupted = async () => (await o.interrupt?.().catch(() => false)) === true;

  /** One round over the turrets, the claim held. */
  const round = async (work: TurretWork, medium: boolean, list: Stock[], total: number, signal?: AbortSignal): Promise<Round | undefined> => {
    const from = now(), r: Round = { changed: 0, refilled: 0, rounds: 0, plain: 0, seconds: 0, left_alone: 0 };
    const me = await o.hands.self(), nests = o.nests();
    const bag = async (item: string) => count((await o.hands.self()).inventory, item);
    const plainSpare = async () => { const c = await o.hands.combat(); return Math.min(await bag(PLAIN), c.magazines + c.spare - OWN_MAGAZINES); };
    // an attack or a loss that came up since the start ends the round too: asked before every turret
    const over = async () => !!signal?.aborted || trouble() || now() - from >= ROUND_MS || (await interrupted()) || (await o.board.turretWork(o.agent, HOT_MS)).urgent;
    /** An enemy so near the body that it is within ENEMY_TILES of t too, whichever side it is on: the look goes round the body and gives no place. */
    const surelyNear = async (here: Pos, t: Pos) => dist(here, t) < ENEMY_TILES && (await o.hands.enemyAt(here, ENEMY_TILES - dist(here, t)));
    const known: (Pos & { ammo?: number; kind?: string; at?: number })[] = [...work.turrets];
    for (const t of await o.hands.turrets()) if (nearestTo(t, known) >= 0.5) known.push(t);
    const reach = work.ordered ? ORDER_TILES : FAR_TILES;
    const targets: Target[] = known.filter((t) => (skip.get(key(t)) ?? -Infinity) <= now() && dist(t, me.position) <= reach && nearestTo(t, nests) > ENEMY_TILES)
      .map((t) => ({ x: t.x, y: t.y, ...(t.ammo === undefined ? {} : { ammo: t.ammo }), ...(t.kind ? { kind: t.kind } : {}),
        low: !work.loader && t.ammo !== undefined && t.ammo < LOW && now() - (t.at ?? 0) < LOW_MS, hot: nearestTo(t, work.hot) <= HOT_TILES, nest: nearestTo(t, nests) }))
      .sort((a, b) => Number(b.hot) - Number(a.hot) || Number(b.low) - Number(a.low) || (a.nest === b.nest ? 0 : a.nest - b.nest) || dist(a, me.position) - dist(b, me.position));
    /** The first and those near it. */
    const cluster = (l: Target[], n: number) => l.filter((t) => dist(t, l[0]!) <= ROUND_TILES).slice(0, Math.max(0, n));

    /** Magazines for the turrets into the bag; what the bag has counts. */
    const get = async (item: string, n: number, have: number): Promise<void> => {
      if (have >= n) return;
      const found = o.stocks.nearest(item === PIERCING ? list.filter((s) => s.items[PIERCING]! >= SOURCE_MIN) : list, [item], me.position, { need: n - have, within: reach });
      if (!found) return;
      // a call for the empty gun is not made here, so the chest's rules are those of a full one
      const got = await o.fetch(found.stock, item, (k) => Math.min(k, n - have), { have: Infinity, ms: walkMs(me.position, found.stock) + 20_000, ...(signal ? { signal } : {}) });
      if (got && !got.taken && got.reason) r.reason ??= `${item}: ${got.reason}`;
    };
    /** Goes from turret to turret, the nearest next. rounds: how many may go in at most. */
    const visit = async (todo: Target[], item: string, rounds: () => Promise<number>): Promise<void> => {
      const left = [...todo];
      while (left.length && !(await over())) {
        if ((await rounds()) < EACH) return;
        const here = (await o.hands.self()).position;
        const t = left.splice(left.reduce((b, x, i) => (dist(x, here) < dist(left[b]!, here) ? i : b), 0), 1)[0]!;
        if (!(await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length) return;
        if (!o.stocks.safe(here, t)) { r.left_alone++; continue; }
        if (await surelyNear(here, t)) { skip.set(key(t), now() + SKIP_MS); r.left_alone++; continue; }
        const walks = dist(here, t) > REACH;
        const w = walks ? await o.hands.walkTo(t, REACH, walkMs(here, t)) : { ok: true as const };
        if (!w.ok) { skip.set(key(t), now() + SKIP_MS); r.reason ??= `no way to the turret at ${at(t)}: ${w.reason}`; continue; }
        // read last, just before the hands touch it
        if (await o.hands.enemyAt(t, ENEMY_TILES)) {
          skip.set(key(t), now() + SKIP_MS); r.left_alone++;
          if (!walks) continue;
          // One walk to an enemy is enough: the others may be near it as well. Those that surely are rest too, the rest is for the next round.
          const me = (await o.hands.self()).position;
          for (const x of left) if (await surelyNear(me, x)) skip.set(key(x), now() + SKIP_MS);
          r.left_alone += left.length;
          return;
        }
        const put = await o.hands.load(t, item, EACH), moved = put.moved ?? 0;
        if (moved) {
          if (item === PIERCING) { r.rounds += moved; r[t.low ? 'refilled' : 'changed']++; } else { r.plain += moved; r.refilled++; }
          const s = put.turrets?.[0];
          await o.board.turretLooks(o.agent, [{ x: s?.x ?? t.x, y: s?.y ?? t.y, ammo: s?.holds ?? moved, kind: item, tick: await o.tick() }]);
        } else if (put.ok) { // it held enough of them already
          r.full = (r.full ?? 0) + 1;
          await o.board.turretLooks(o.agent, [{ x: t.x, y: t.y, ammo: put.turrets?.[0]?.holds ?? EACH, kind: item, tick: await o.tick() }]);
        } else {
          skip.set(key(t), now() + SKIP_MS);
          if (/left alone$/.test(put.reason ?? '')) { r.full = (r.full ?? 0) + 1; continue; } // it holds a better kind
          r.reason ??= put.reason;
          // the body stands beside the place: neither the hands nor the screen find a turret there
          if (put.reason === 'not found' && nearestTo(t, await o.hands.turrets()) >= 0.5) await o.board.turretLooks(o.agent, [{ x: t.x, y: t.y, ammo: 0, tick: await o.tick(), dead: true }]);
        }
      }
    };

    const done = new Set<Target>();
    const carried = await bag(PIERCING), budget = Math.max(0, total - RESERVE);
    const usable = medium && (carried >= SOURCE_MIN || list.some((s) => (s.items[PIERCING] ?? 0) >= SOURCE_MIN));
    if (usable && budget >= EACH) {
      const quietPlain = (await plainSpare()) >= EACH;
      // a quiet low turret is filled with plain ones when there are any; a kind nobody has seen is found out at the turret
      const todo = cluster(targets.filter((t) => (t.low ? t.hot || !quietPlain : t.kind !== PIERCING && t.kind !== 'uranium-rounds-magazine')), Math.min(MAX_TURRETS, Math.floor(budget / EACH)));
      if (todo.length) {
        await get(PIERCING, todo.length * EACH, carried);
        todo.forEach((t) => done.add(t));
        await visit(todo, PIERCING, async () => Math.min(budget - r.rounds, await bag(PIERCING)));
      }
    }
    const low = cluster(targets.filter((t) => t.low && !done.has(t)), MAX_TURRETS);
    if (low.length && !(await over())) {
      const spare = await plainSpare();
      if (spare < EACH) await get(PLAIN, low.length * EACH + OWN_MAGAZINES, 0);
      await visit(low, PLAIN, plainSpare);
    }
    r.seconds = Math.round((now() - from) / 1000);
    return done.size || low.length ? r : undefined;
  };

  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    let claimed = false;
    try {
      const tick = await o.tick();
      if (tick - last < GAP_TICKS * 2 ** Math.min(fails, MAX_DOUBLINGS)) return undefined;
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return undefined; // the model is using a window or its hand
      const c = await o.hands.combat();
      o.stocks.note(c);
      if (c.health === null || underAttack(c) || (await interrupted())) return undefined;
      const work = await o.board.turretWork(o.agent, HOT_MS);
      if (work.urgent) return undefined;
      last = tick;
      let kept: Pos[];
      try { kept = o.kept?.() ?? []; } catch (e) {
        fails++;
        return report(`Turret ammunition: ${KEPT_FILE} cannot be read (${(e as Error).message.slice(0, 80)}), so nothing is taken from any chest.`, false, false);
      }
      const medium = await o.medium();
      const list = (await o.stocks.sync()).filter((s) => nearestTo(s, kept) >= 1);
      const total = list.reduce((n, s) => n + (s.items[PIERCING] ?? 0), 0) + count(me.inventory, PIERCING);
      let short: string | undefined;
      if (medium && total < RESERVE && now() - saidAt >= SAY_MS) {
        const idle = idleMachine(o.memory, tick, o.ingredients());
        if (idle) saidAt = now();
        if (idle && (await o.board.claimFuel(o.agent, [SAY_KEY], SAY_MS)).length) short = `Only ${total} ${PIERCING} are left, and ${idle}.`;
      }
      claimed = (await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length > 0;
      const r = claimed ? await round(work, medium, list, total, signal) : undefined;
      if (!r) return short ? report(short, false, true) : undefined;
      o.log?.(r);
      const n = r.changed + r.refilled;
      fails = n || r.full || signal?.aborted ? 0 : fails + 1; // to learn that turrets are full is something done
      if (!n && !r.left_alone && !r.reason) return short ? report(short, false, true) : undefined; // no rounds to be had now, or cut short: nothing to tell
      const what = [r.changed ? `${r.changed} turrets changed to ${PIERCING}` : '', r.refilled ? `${r.refilled} nearly empty ones filled` : ''].filter(Boolean).join(', ') || 'no turret changed';
      const line = `Turret ammunition (done for you): ${what}, ${r.rounds} piercing and ${r.plain} plain rounds used, ${r.seconds} s${r.left_alone ? `, ${r.left_alone} left alone with an enemy near` : ''}${!n && r.reason ? ` (${r.reason})` : ''}.`;
      return report(short ? `${line} ${short}` : line, n > 0, n > 0);
    } catch {
      return undefined; // no character, or a sense that fails: a later boundary tries again
    } finally {
      if (claimed) await o.board.claimFuel(o.agent, [CLAIM_KEY], 0).catch(() => {});
    }
  };
}

const walkMs = (a: Pos, b: Pos) => (dist(a, b) / WALK_TILES_PER_S) * 2000 + 10_000;
