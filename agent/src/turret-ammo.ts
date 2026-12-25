// The ammunition duty of the turrets: between model steps, when nothing more urgent is open, one agent of the team walks a round and
// changes the plain magazines of gun turrets for piercing ones (once the team has seen medium or big enemies), or fills nearly empty
// turrets. Turrets of the places attacked most and latest come first, then those nearest to a known nest. No model call.
// What it takes comes from the bag and the team's stocks (stocks.ts); RESERVE piercing rounds stay for the agents' own guns. A chest
// nobody has looked into for LOOK_TICKS is walked to and counted there: a machine fills it. The plain magazines that come out go into
// the bag and fill quiet turrets. Turrets nobody of the team saw lately are looked at on the map before anybody goes. With an enemy near, a turret is not touched, and nobody walks into the reach of a known worm; a fight
// elsewhere stops nothing. Nobody hurt or without a gun goes, nobody goes farther than ALONE_TILES where no loaded turret of the team
// stands (but over open land where the coded trips allow it: armed, armoured, all quiet on the way), and more than a handful of enemies on the way end it: away from them, to loaded turrets on the other side. What a turret holds is on the board (kind); the gap, the skipped turrets and how long a chest that does not
// fill is left alone live here: a new process starts fresh.
import fs from 'node:fs';
import path from 'node:path';
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import type { AmmoHands } from '../../rig/src/routines/turret-ammo.ts';
import { SIGHT_TILES, type Combat } from '../../rig/src/combat.ts';
import { wormRange } from '../../rig/src/routines/clear-nest.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { Cancelled, rest, stoppable, type StopHands } from '../../rig/src/cancel.ts';
import { moves } from '../../rig/src/refuge.ts';
import type { AttackLook } from '../../rig/src/attack-look.ts';
import { lastSeen, standsLoaded, STANDS_MS, WALK_TILES_PER_S, type TurretFact, type TurretWork } from './board.ts';
import { afterAct } from './after-act.ts';
import { BEYOND_TILES } from './trips.ts';
import { recentTrouble } from './self-defence.ts';
import { loadsOf, type CarryLoad } from './carry.ts';
import { enemySide, OWN_MAGAZINES } from './safe-side.ts';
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
/** An attack counts half as much after this time. */
export const HEAT_HALF_MS = 3600_000;
/** A fight this near a turret, the body or the way: not there now. One farther off stops nothing. */
export const FIGHT_TILES = 60;
/** What a chest held is not known any more after this time: it is looked into again. */
export const LOOK_TICKS = 5 * 3600;
/** A look that finds no more than was known doubles that time, up to this many times (40 minutes). */
const MAX_LOOK_DOUBLINGS = 3;
/** With rounds in the bag for this many turrets no chest is visited first. */
const ENOUGH = 5;
/** The turrets of one round stand this near the first one. */
export const ROUND_TILES = 40;
export const MAX_TURRETS = 20;
/** One try per this many game ticks; a round that failed (a full bag, no way) doubles it, up to 4 times. */
export const GAP_TICKS = 2 * 3600;
const MAX_DOUBLINGS = 2;
/** The place of a round is at most this far; for an agent with an order of its own, ORDER_TILES. */
export const FAR_TILES = 400;
/** Farther than this the body goes only where a loaded turret of the team stands within GUARD_TILES all along the straight way. */
export const ALONE_TILES = 80;
export const GUARD_TILES = 40;
/** A turret farther than this from every one seen loaded lately (STANDS_MS), or not seen at all for OLD_MS, is looked at on the map before anybody goes there. */
export const LOOK_BEYOND_TILES = 40, OLD_MS = 3 * 3600_000;
/** Looks at the map in one round, and how far from its middle one shows a missing turret for sure (combat.ts SIGHT_TILES, less the edge). */
export const MAP_LOOKS = 3;
const MAP_SHOWS = SIGHT_TILES - 1, MAP_LISTS = 24;
const WAY_STEP = 8;
/** More moving enemies than this on the screen, or on the minimap within CROWD_TILES, or a big one on the screen, end a walk. */
export const HANDFUL = 5;
/** One stretch of a flight takes at most this long, all of it twice that, in at most MAX_LEGS stretches. */
/** The minimap is watched this far round a walking body: a group runs these tiles in about 5 s. */
export const CROWD_TILES = 60;
const FLIGHT_MS = 15_000, MAX_LEGS = 12;
/** Tiles per second: this body, and a medium biter that follows it (data/base, 2.1.25). */
const BODY_SPEED = 9, BITER_SPEED = 14.4;
/** Turrets farther than this are no goal of a flight; without any it runs this far at a time. */
const REFUGE_TILES = 80, AWAY_TILES = 40;
/** So far from straight away it turns to come nearer to loaded turrets that are too far for now. */
const AWAY_TURN = Math.PI / 3 + 0.01;
/** Where the body stands at the turrets, seen from the crowd. */
const COVER_BEHIND = 8;
export const ORDER_TILES = 60;
/** A round that has done something ends after ROUND_MS, any other after MAX_ROUND_MS. */
export const ROUND_MS = 60_000;
export const MAX_ROUND_MS = 4 * 60_000;
/** For how many turrets a round has time: the pace of an agent on the way, and the time at one turret. */
const PACE = 15, TURRET_MS = 2500;
/** A turret under this many magazines is low (team.ts LOW_TURRET), by a look no older than LOW_MS. */
export const LOW = 3;
const LOW_MS = 20 * 60_000;
/** No round with fewer magazines for the own gun than this, in it and in the bag. */
export const FIT_MAGAZINES = 10;
export const SKIP_MS = 10 * 60_000;
/** The team's one round: the claim is renewed at every turret, and a holder that is gone lets it lapse. */
export const CLAIM_KEY = 'turret-ammo';
const CLAIM_MS = 2 * 60_000;
/** The line on piercing rounds running out is said once per this long in the team. */
export const SAY_KEY = 'turret-ammo-short';
export const SAY_MS = 10 * 60_000;
/** Turrets nearly empty behind open land nobody may cross: said once per place and this long in the team. */
export const OPEN_KEY = 'turret-ammo-open';
export const OPEN_SAY_MS = 3600_000;
/** Turrets left to the model for lying too far beyond the others: said once per place and this long too. */
export const FAR_KEY = 'turret-ammo-far';
const MACHINE_TICKS = 30 * 3600;
const REACH = 6;
/** Beside a turret near a nest the body stands this far behind it. */
const BEHIND = 4;
/** The body keeps this much more than a known worm reaches, where it stands and on the way. */
export const WORM_CLEAR = 4;
/** Why no round starts is told when it changes, and again after this time. */
export const WHY_MS = 5 * 60_000;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const nearestTo = (p: Pos, list: Pos[]) => Math.min(Infinity, ...list.map((q) => dist(p, q)));
const count = (list: { name: string; count: number }[] | undefined, item: string) => (list ?? []).filter((i) => i.name === item).reduce((n, i) => n + i.count, 0);
const at = (p: Pos) => `${p.x}, ${p.y}`;

export type Round = { changed: number; refilled: number; rounds: number; plain: number; seconds: number; left_alone: number; /** Turrets found to hold enough, or better, already. */ full?: number; /** Of those left alone, the ones no trip went to: the map showed nothing of the place or enemies there, or they lie too far out. */ no_trip?: number; reason?: string };
/** worm: a worm, not a spawner; name: its kind, known once it was on a screen. */
export type KnownNest = Pos & { worm?: boolean; name?: string };
export type TurretAmmoOptions = {
  agent: string;
  hands: AmmoHands; memory: Memory; tick: () => Promise<number>;
  stocks: Pick<Stocks, 'sync' | 'nearest' | 'safe' | 'note'>;
  /** Takes of the item out of a stock (armer's fetch, which keeps a teammate off the chest). */
  fetch: (s: Stock, item: string, howMany: (n: number) => number, p: { signal?: AbortSignal; ms: number; have: number }) => Promise<{ taken: number; reason?: string } | undefined>;
  board: {
    turretWork(agent: string, hotMs: number): Promise<TurretWork>;
    /** dead: no turret stands there any more; the board keeps the mark, so that an older look does not bring it back. */
    turretLooks(agent: string, facts: TurretFact[]): Promise<unknown>;
    claimFuel(agent: string, keys: string[], forMs: number): Promise<string[]>;
    /** The ledger of what is carried by hand (carry.ts). */
    carried?(agent: string, loads: CarryLoad[]): Promise<unknown>;
    message(from: string, to: string, text: string, tick?: number | null, quiet?: boolean): Promise<unknown>;
  };
  /** The team has seen medium, big or behemoth biters or spitters here. */
  medium: () => boolean | Promise<boolean>;
  nests: () => KnownNest[];
  /** Chests nothing is taken from (keptChests). Throws when the list cannot be read. */
  kept?: () => Pos[];
  /** What piercing rounds are made of. */
  ingredients: () => { name: string; amount: number }[];
  /** For a way no turret covers: what is missing to go it with so many magazines for others in the bag; undefined: nothing (trips.ts). One look per call. */
  crossing?: () => Promise<(from: Pos, to: Pos, delivers: number) => string | undefined>;
  /** Those a coded trip may go to by distance and nests (trips.ts): only these are ranked. */
  may?: <P extends Pos>(list: P[]) => Promise<P[]>;
  /** Opens the map at a place and says what stands there (lookAtAttack); undefined: it does not show it. Without it nothing is looked at first and no turret is too far out (BEYOND_TILES). */
  look?: (place: Pos) => Promise<AttackLook | undefined>;
  /** So many of the magazines in the bag are for turrets. */
  delivers?: (n: number) => void;
  /** A flight begins: until the returned call no time limit ends it (duties.ts, hold). */
  flight?: () => () => void;
  /** Lets the keys go when a walk is ended. */
  stop?: StopHands;
  /** How often the screen is looked at for enemies on a walk. */
  watchMs?: number;
  /** A new order or a line of the owner waits. */
  interrupt?: () => Promise<boolean>;
  /** detail: the place, what was known of the rounds, and why turrets were left alone. */
  log?: (r: Round, detail: Record<string, string | number>) => void;
  /** Why no round started. */
  waits?: (why: string) => void;
  trouble?: () => boolean;
  /** An error the duty does not pass on (duties.ts tells it). */
  failed?: (e: unknown) => void;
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

type Target = Pos & { ammo?: number; kind?: string; /** nobody has seen it for OLD_MS */ old: boolean; low: boolean; hot: boolean; heat: number; nest: number };

/** A nearly empty turret behind open land, and what is missing for the way. */
type ShutOut = Pos & { ammo: number; lacks: string };
/** The squares of a place, ROUND_TILES wide: two turrets within ROUND_TILES of each other share one, two farther apart than twice that never do. */
export const squaresOf = (list: Pos[]): string[] => [...new Set(list.flatMap((t) => [-1, 1].flatMap((i) => [-1, 1].map((j) => `${Math.floor((t.x + (i * ROUND_TILES) / 2) / ROUND_TILES)},${Math.floor((t.y + (j * ROUND_TILES) / 2) / ROUND_TILES)}`))))];

/** How much a place is attacked: every attack or loss within HOT_TILES, a late one more than an old one. */
export const heatOf = (p: Pos, hot: TurretWork['hot'], now: number) => hot.filter((h) => dist(h, p) <= HOT_TILES).flatMap((h) => h.times).reduce((n, t) => n + 0.5 ** (Math.max(0, now - t) / HEAT_HALF_MS), 0);
/** How near q is to the straight way from a to b. */
const offWay = (q: Pos, a: Pos, b: Pos) => {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy, t = len ? Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len)) : 0;
  return dist(q, { x: a.x + t * dx, y: a.y + t * dy });
};
/** Enemies on the screen nobody walks on towards alone: the nearest of them. */
export function tooMany(c: Combat): Pos | undefined {
  const all = c.enemies.filter(moves);
  if (c.health === null || (all.reduce((n, e) => n + e.count, 0) <= HANDFUL && !all.some((e) => /^(big|behemoth)-/.test(e.name)))) return undefined;
  return all.reduce((a, b) => (dist(b.nearest, c.position) < dist(a.nearest, c.position) ? b : a)).nearest;
}
/** Whether the body may go the straight way from a to b by itself. loaded: the team's turrets with rounds in them. */
export function wayKept(a: Pos, b: Pos, loaded: Pos[]): boolean {
  const d = dist(a, b), n = Math.ceil(d / WAY_STEP);
  if (d <= ALONE_TILES) return true;
  for (let i = 0; i <= n; i++) { const p = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }; if (!loaded.some((s) => dist(s, p) <= GUARD_TILES)) return false; }
  return true;
}
/** The angle at p between the ways to a and to b. */
const turn = (p: Pos, a: Pos, b: Pos) => { const d = Math.abs(Math.atan2(a.y - p.y, a.x - p.x) - Math.atan2(b.y - p.y, b.x - p.x)); return Math.min(d, 2 * Math.PI - d); };
/**
 * Where a body at `here` flees to from a crowd whose nearest is at `enemy`: behind the nearest loaded turrets that are not on the crowd's
 * side and that it reaches before the crowd does; without any it goes back the way it came unless that leads to the crowd, else it runs away, at most
 * AWAY_TURN aside where the free ways allow, towards turrets it may reach later. may: whether a place can be gone to.
 */
export function flightTo(here: Pos, enemy: Pos, loaded: Pos[], may: (p: Pos) => boolean = () => true, came?: Pos): { to: Pos; turrets: boolean } {
  const gap = dist(here, enemy);
  const goals = loaded.filter((t) => dist(here, t) <= REFUGE_TILES).map((t) => {
    const d = dist(t, enemy) || 1;
    return { t, to: { x: t.x + ((t.x - enemy.x) / d) * COVER_BEHIND, y: t.y + ((t.y - enemy.y) / d) * COVER_BEHIND } };
  }).filter(({ t, to }) => (turn(here, t, enemy) >= Math.PI / 2 || dist(here, t) <= COVER_BEHIND) && dist(here, to) / BODY_SPEED < dist(enemy, to) / BITER_SPEED && may(to))
    .sort((a, b) => dist(here, a.t) - dist(here, b.t));
  if (goals[0]) return { to: goals[0].to, turrets: true };
  if (came && dist(here, came) > COVER_BEHIND && turn(here, came, enemy) >= Math.PI / 2) {
    const k = Math.min(1, AWAY_TILES / dist(here, came)), to = { x: here.x + (came.x - here.x) * k, y: here.y + (came.y - here.y) * k };
    if (may(to)) return { to, turrets: false };
  }
  const straight = gap ? Math.atan2(here.y - enemy.y, here.x - enemy.x) : 0;
  const ways = [0, 30, -30, 60, -60, 90, -90].map((a) => straight + (a * Math.PI) / 180).map((a) => ({ x: here.x + Math.cos(a) * AWAY_TILES, y: here.y + Math.sin(a) * AWAY_TILES }));
  const free = ways.filter(may), near = free.filter((p) => turn(here, p, ways[0]!) <= AWAY_TURN);
  return { to: [...(near.length ? near : free)].sort((a, b) => nearestTo(a, loaded) - nearestTo(b, loaded))[0] ?? ways[0]!, turrets: false };
}
/** What the body keeps from a worm; one of a kind nobody has seen counts as a big one. */
const keepOff = (w: KnownNest) => wormRange({ x: w.x, y: w.y, worm: true, name: w.name ?? 'big-worm-turret' }) + WORM_CLEAR;
const fightOn = (fights: Pos[], a: Pos, b: Pos) => fights.some((f) => offWay(f, a, b) <= FIGHT_TILES);
/** The places of fresh damage among the alerts, wherever they are. */
const alertsOf = (c: Combat): Pos[] => c.alerts.filter((a) => underAttack({ ...c, enemies: [], alerts: [a] })).map(({ x, y }) => ({ x, y }));

export function turretAmmoDuty(o: TurretAmmoOptions): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  const now = o.now ?? Date.now, trouble = o.trouble ?? recentTrouble;
  let last = -Infinity, fails = 0, saidAt = -Infinity;
  const skip = new Map<string, number>();
  /** Per chest: the last look at its piercing rounds, how many turrets held some then, and how often in a row it had not filled. */
  const looks = new Map<string, { tick: number; n: number; loaded: number; doublings: number }>();
  const lookGap = (key: string) => LOOK_TICKS * 2 ** (looks.get(key)?.doublings ?? 0);
  const more = (doublings: number) => Math.min(doublings + 1, MAX_LOOK_DOUBLINGS);
  /** Where a crowd was met on a walk: for SKIP_MS as good as a fight. */
  let met: (Pos & { until: number })[] = [];
  const crowds = () => (met = met.filter((m) => m.until > now()));
  /** Takes in the looks of teammates since the last round. */
  const heed = (list: Stock[], loaded: number) => {
    for (const s of list) {
      const was = looks.get(s.key), n = s.items[PIERCING] ?? 0;
      if (was?.tick === s.tick) continue;
      let doublings = was?.doublings ?? 0;
      if (was && n > was.n) doublings = 0;
      // more went into turrets since than is missing: it may have filled and been emptied again, which says nothing
      else if (was && n + (loaded - was.loaded) * EACH <= was.n && (n < was.n || s.tick - was.tick >= lookGap(s.key))) doublings = more(doublings);
      looks.set(s.key, { tick: s.tick, n, loaded, doublings });
    }
  };
  const key = (p: Pos) => `${p.x},${p.y}`;
  const report = (line: string, ran: boolean, ok: boolean) => ({ line, ran, ok, reminder: true }) as UpkeepReport;
  const interrupted = async () => (await o.interrupt?.().catch(() => false)) === true;

  /**
   * One message to the team per place and OPEN_SAY_MS on nearly empty turrets that no coded trip may go to. The team's claim on the squares of
   * the place keeps teammates from saying it again, the agent's own notes (kept over a restart) itself. Returns what was said, for its own model.
   */
  const tellPlaces = async <T extends Pos>(list: T[], tick: number, OLD: string, claim: string, textOf: (place: T[]) => string, post: boolean): Promise<string | undefined> => {
    const said: string[] = [], left = [...list];
    const mine = (k: string) => { const f = o.memory.recall<number>(OLD, k, { tick, wall: now() }); return !!f && now() - f.value < OPEN_SAY_MS; };
    while (left.length) {
      const place = [left.shift()!];
      for (const p of place) for (const t of left.filter((t) => dist(t, p) <= ROUND_TILES)) { left.splice(left.indexOf(t), 1); place.push(t); } // the list grows while it is walked
      const keys = squaresOf(place);
      if (keys.some(mine)) continue;
      const got = await o.board.claimFuel(o.agent, keys.map((k) => `${claim} ${k}`), OPEN_SAY_MS);
      if (got.length < keys.length) { if (got.length) await o.board.claimFuel(o.agent, got, 0); continue; } // a teammate has said it
      const text = textOf(place);
      if (post) try { await o.board.message(o.agent, 'all', text, tick, true); } catch (e) { await o.board.claimFuel(o.agent, got, 0); throw e; } // not said: free for the next try
      for (const k of keys) o.memory.remember(OLD, k, now(), { tick, wall: now() });
      said.push(text);
    }
    return said.length ? said.join(' ') : undefined;
  };
  const tellShut = (list: ShutOut[], tick: number) => tellPlaces(list, tick, 'turret-ammo-told', OPEN_KEY, (place) => {
    const empty = place.filter((t) => !t.ammo).length, first = place[0]!;
    return `${place.length} gun turret${place.length > 1 ? 's' : ''} near ${Math.round(first.x)}, ${Math.round(first.y)} ${place.length > 1 ? 'have' : 'has'} few or no magazines left (${empty} empty when last looked at). I cannot bring any over the open land there; missing: ${first.lacks.replaceAll('you wear', 'I wear').replaceAll('of your own', 'of my own').replaceAll('you bring', 'I bring')}.`;
  }, true);
  /** The same for turrets that no trip goes to for lying too far out: a line for the own model only. */
  const tellFar = (list: Pos[], tick: number) => tellPlaces(list, tick, 'turret-ammo-far-told', FAR_KEY, (place) =>
    `Left to you: ${place.length} gun turret${place.length > 1 ? 's' : ''} near ${Math.round(place[0]!.x)}, ${Math.round(place[0]!.y)}, over ${BEYOND_TILES} tiles from every turret seen loaded in the last ${STANDS_MS / 60_000} minutes. No coded trip takes magazines there: look at the place on the map, and go yourself if it is to hold.`, false);

  let told = '', toldAt = -Infinity;
  const waits = (why: string): undefined => { if (why !== told || now() - toldAt >= WHY_MS) { told = why; toldAt = now(); o.waits?.(why); } return undefined; };

  /** One round over the turrets, the claim held. shutDry: takes the nearly empty turrets left out for open land; farOut: those too far beyond the others. */
  const round = async (work: TurretWork, alerts: Pos[], medium: boolean, stocked: () => Promise<Stock[]>, list: Stock[], tick: number, shutDry: ShutOut[], farOut: Pos[], signal?: AbortSignal): Promise<{ r: Round; failed: boolean; detail: Record<string, string | number> } | string> => {
    const from = now(), r: Round = { changed: 0, refilled: 0, rounds: 0, plain: 0, seconds: 0, left_alone: 0 };
    const me = await o.hands.self(), nests = o.nests(), worms = nests.filter((n) => n.worm);
    /** The straight way from a to b, or either end, lies in reach of a known worm. */
    const reached = (a: Pos, b: Pos) => worms.some((w) => offWay(w, a, b) <= keepOff(w));
    const loaded = work.turrets.filter((t) => t.kind === PIERCING).length;
    heed(list, loaded);
    const bag = async (item: string) => count((await o.hands.self()).inventory, item);
    const plainSpare = async () => { const c = await o.hands.combat(); return Math.min(await bag(PLAIN), c.magazines + c.spare - OWN_MAGAZINES); };
    let fights = [...work.fights, ...alerts, ...crowds()], failed = false, turned = false;
    const why: string[] = [], detail: Record<string, string | number> = {};
    const leave = (t: Pos, reason: string, n = 1) => { r.left_alone += n; why.push(`${reason} ${at(t)}${n > 1 ? ` and ${n - 1} more` : ''}`); };
    /** For the span only: no fault, nothing to tell the model. */
    const note = (reason: string) => { detail.note ??= reason; };
    const fail = (reason: string | undefined) => { failed = true; r.reason ??= reason; };
    // what calls this agent since the start ends the round too, and where fights are is read anew: asked before every turret
    const over = async () => {
      const spent = now() - from;
      if (turned || signal?.aborted || trouble() || spent >= MAX_ROUND_MS || (spent >= ROUND_MS && r.changed + r.refilled > 0) || (await interrupted())) return true;
      const w = await o.board.turretWork(o.agent, HOT_MS);
      fights = [...w.fights, ...alerts, ...crowds()];
      return w.urgent;
    };
    /** An enemy so near the body that it is within ENEMY_TILES of t too, whichever side it is on: the look goes round the body and gives no place. */
    const surelyNear = async (here: Pos, t: Pos) => dist(here, t) < ENEMY_TILES && (await o.hands.enemyAt(here, ENEMY_TILES - dist(here, t)));
    const known: (Pos & { ammo?: number; kind?: string; at?: number; seen?: number; refused?: string })[] = [...work.turrets], onScreen = await o.hands.turrets();
    for (const t of onScreen) if (nearestTo(t, known) >= 0.5) known.push(t);
    /** Loaded turrets the map showed in this round. */
    const mapped: Pos[] = [];
    /** Where a loaded turret surely stands: seen so lately, by whom ever. */
    const guns = (): Pos[] => [...known.filter((t) => standsLoaded(t, now())), ...mapped];
    const reach = work.ordered ? ORDER_TILES : FAR_TILES;
    /** What covers a long way: a pole, a belt or an empty turret shoots at nothing. */
    const cover: Pos[] = known.filter((t) => (t.ammo ?? 0) > 0);
    const crosses = await o.crossing?.(), inHand = Math.min(await bag(PIERCING), MAX_TURRETS * EACH);
    /** Covered by turrets, or the coded trips allow it as it is. */
    const open = (a: Pos, b: Pos) => wayKept(a, b, cover) || (!!crosses && !crosses(a, b, inHand));
    let shut: string | undefined; // a turret left out for open land alone, and what is missing for the way
    /** Nearly empty, however long ago it was looked at: whoever fills one notes it. */
    const dry = (t: { ammo?: number }) => t.ammo !== undefined && t.ammo < LOW;
    const shutOut = (t: Pos & { ammo?: number; kind?: string }, lacks: string) => {
      if (t.kind === PIERCING && !dry(t)) return;
      const said = `open land to ${at(t)}, missing for the way: ${lacks}`;
      if (dry(t)) { if (!shutDry.length) shut = said; shutDry.push({ x: t.x, y: t.y, ammo: t.ammo!, lacks }); } else shut ??= said;
      detail.open_land = shut!;
    };
    const walkable = (t: Pos & { ammo?: number; kind?: string }) => { const yes = open(me.position, t); if (!yes && crosses) shutOut(t, crosses(me.position, t, inHand)!); return yes; };
    /** Whether something of a crowd is near, and where: from the screen, else from the minimap. */
    const sight = async (): Promise<{ c: Combat; enemy?: Pos }> => {
      const c = await o.hands.combat(), enemy = tooMany(c);
      if (enemy || c.health === null) return { c, ...(enemy ? { enemy } : {}) };
      const map = await o.hands.crowd(CROWD_TILES), nestsHere = nests.filter((n) => dist(n, c.position) <= CROWD_TILES).length;
      return { c, ...(map.nearest && map.count - nestsHere > HANDFUL ? { enemy: map.nearest } : {}) };
    };
    /** Runs a walk and looks meanwhile: what look returns ends it. */
    const watched = async <T, S>(work_: (signal: AbortSignal) => Promise<T>, look: () => Promise<S | undefined>): Promise<{ out: T; seen?: S }> => {
      const own = new AbortController(), over = new AbortController();
      let seen: S | undefined;
      const eye = (async () => {
        while (!over.signal.aborted) {
          const s = await look().catch(() => undefined);
          if (s && !over.signal.aborted) { seen = s; own.abort(new Cancelled('alarm')); return; }
          await rest(o.watchMs ?? 500, over.signal);
        }
      })();
      let out: T;
      try { out = await work_(AbortSignal.any([own.signal, ...(signal ? [signal] : [])])); } finally { over.abort(); await eye; }
      return { out, ...(seen ? { seen } : {}) };
    };
    /**
     * Away from a crowd, looking all the way: where it goes is chosen again when the crowd is nearer than the turrets it runs to. No time limit ends
     * a run to turrets. stands: where the body is at the end; there: it is the place it ran to.
     */
    const flee = async (c: Combat, enemy: Pos, came: Pos): Promise<{ stands: Pos; there: boolean }> => {
      const until = now() + FLIGHT_MS * 2, bad: Pos[] = [];
      let to = c.position, atGuns = false;
      for (let leg = 0; leg < MAX_LEGS && (atGuns || now() < until) && !signal?.aborted && !trouble(); leg++) {
        const choose = (c: Combat, enemy: Pos) => {
          const screen = c.turrets ?? [], stand = [...guns().filter((t) => !screen.some((s) => s.loaded === false && dist(s, t) < 0.5)), ...screen.filter((t) => t.loaded)];
          return flightTo(c.position, enemy, stand, (p) => nearestTo(p, bad) > 4 && nearestTo(p, nests) > ENEMY_TILES && !reached(c.position, p), came);
        };
        const goal = choose(c, enemy);
        ({ to, turrets: atGuns } = goal);
        // the straight way, no search of the map for a long one (self-defence.ts flightStep)
        const { out, seen } = await watched((own) => stoppable(() => o.hands.walkTo(to, 2, FLIGHT_MS, 4, false), { hands: o.stop ?? {}, limitMs: FLIGHT_MS, signals: [own] }), async () => {
          const s = await sight(), me = s.c.position;
          if (!s.enemy || (goal.turrets && dist(me, s.enemy) >= dist(me, to))) return undefined;
          const next = choose(s.c, s.enemy);
          return next.turrets !== goal.turrets || (goal.turrets ? dist(next.to, to) > REACH : turn(me, to, next.to) > Math.PI / 4) ? s : undefined;
        });
        if (out.error !== undefined && !out.why) break; // no body to walk with
        if (!seen && !out.value?.ok) bad.push(to);
        const s = seen ?? (await sight());
        c = s.c;
        enemy = s.enemy ?? enemy;
        if (c.health === null || (!seen && out.value?.ok && (goal.turrets || !s.enemy))) break;
      }
      const stands = (await o.hands.self().catch(() => undefined))?.position ?? c.position;
      return { stands, there: dist(stands, to) <= REACH };
    };
    /** Runs a walk of the round with an eye on the screen and the minimap: a crowd ends it, and the body flees. An attack on the body itself is still self-defence's, which ends this too. */
    const onGuard = async <T>(work_: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      let landed: (() => void) | undefined;
      const came = (await o.hands.self()).position;
      try {
        const { out, seen } = await watched(work_, async () => { const s = await sight(); if (!s.enemy) return undefined; landed ??= o.flight?.(); return { c: s.c, enemy: s.enemy }; });
        if (!seen) return out;
        turned = true;
        const s = await sight().catch(() => seen), enemy = s.enemy ?? seen.enemy;
        met.push({ ...enemy, until: now() + SKIP_MS });
        o.stocks.note(s.c);
        const { stands, there } = await flee(s.c, enemy, dist(came, s.c.position) > COVER_BEHIND ? came : me.position), round = (p: Pos) => at({ x: Math.round(p.x), y: Math.round(p.y) });
        fail(`enemies in sight near ${round(enemy)}: ${there ? 'went back to' : 'the way back was broken off at'} ${round(stands)}`);
        detail.turned_back = at(stands);
        return out;
      } finally { landed?.(); }
    };
    // one that refused rounds since it last fired is left alone, whoever was there; full of plain ones it can still be changed
    const may = o.may ?? (async <P extends Pos>(list: P[]) => list);
    // one a trip is refused to is out before the ranking: on top of it, it would hold back every other. Full of piercing rounds it needs no trip
    const targets: Target[] = (await may(known.filter((t) => (!t.refused || (t.refused !== PIERCING && t.kind === PLAIN)) && (skip.get(key(t)) ?? -Infinity) <= now() && dist(t, me.position) <= reach && nearestTo(t, nests) > ENEMY_TILES && nearestTo(t, fights) > FIGHT_TILES
      && !worms.some((w) => dist(w, t) + BEHIND <= keepOff(w)) // not even from behind it
      && walkable(t)).filter((t) => (!t.kind || (t.kind !== PIERCING && t.kind !== 'uranium-rounds-magazine')) || dry(t))))
      .map((t) => ({ ...t, heat: heatOf(t, work.hot, now()) }))
      .map((t) => ({ x: t.x, y: t.y, ...(t.ammo === undefined ? {} : { ammo: t.ammo }), ...(t.kind ? { kind: t.kind } : {}), old: !!lastSeen(t) && now() - lastSeen(t) > OLD_MS,
        low: !work.loader && !t.refused && t.ammo !== undefined && t.ammo < LOW && now() - (t.at ?? 0) < LOW_MS, hot: t.heat > 0, heat: t.heat, nest: nearestTo(t, nests) }))
      .sort((a, b) => Number(b.hot) - Number(a.hot) || Number(b.low) - Number(a.low) || b.heat - a.heat || (a.nest === b.nest ? 0 : a.nest - b.nest) || dist(a, me.position) - dist(b, me.position));
    /** The first and those near it. */
    const cluster = (l: Target[], n: number) => l.filter((t) => dist(t, l[0]!) <= ROUND_TILES).slice(0, Math.max(0, n));

    const stands = new Set(onScreen.map(key)), out = new Set<string>();
    let mapLooks = 0;
    const far = (t: Pos) => nearestTo(t, guns()) > LOOK_BEYOND_TILES;
    /** No trip to these now: they rest like one with an enemy near. */
    const noTrip = (list: Target[], reason: string) => {
      for (const t of list) { out.add(key(t)); skip.set(key(t), now() + SKIP_MS); }
      r.no_trip = (r.no_trip ?? 0) + list.length;
      leave(list[0]!, reason, list.length);
      const beyond = list.filter((t) => nearestTo(t, guns()) > BEYOND_TILES);
      farOut.push(...beyond);
    };
    /** Opens the map at the first of these: what is not there goes off the team's notes, what stands loaded is noted as seen. */
    const lookOver = async (near: Target[]): Promise<void> => {
      const first = near[0]!, tick = await o.tick(), seen = await o.look!(first).catch((e) => { o.failed?.(e); return undefined; });
      if (!seen || seen.enemies) {
        if (seen || far(first)) noTrip(near.filter((t) => seen || far(t)), seen ? 'enemies on the map at' : 'the map does not show the place of'); else stands.add(key(first)); // an old note beside turrets that stand
        return;
      }
      const there = seen.listed ?? [...seen.loaded, ...seen.weak], full = seen.full ?? there.length >= MAP_LISTS, shows = (p: Pos) => Math.max(Math.abs(p.x - first.x), Math.abs(p.y - first.y)) <= MAP_SHOWS, facts: TurretFact[] = seen.loaded.map((t) => ({ x: t.x, y: t.y, ammo: 0, tick, shown: true }));
      mapped.push(...seen.loaded);
      for (const t of known.filter(shows)) {
        if (nearestTo(t, there) < 0.5 || full) { stands.add(key(t)); continue; } // a full list says nothing of one that is not in it
        out.add(key(t));
        facts.push({ x: t.x, y: t.y, ammo: 0, tick, dead: true });
      }
      for (let i = known.length - 1; i >= 0; i--) if (shows(known[i]!) && out.has(key(known[i]!))) known.splice(i, 1);
      if (facts.length) await o.board.turretLooks(o.agent, facts);
    };
    /** The first of these a trip may go to and those near it, at most n: places nobody saw lately are looked at on the map first, and none lies more than BEYOND_TILES from a turret that surely stands loaded. */
    const pick = async (list: Target[], n: number): Promise<Target[]> => {
      if (!o.look) return cluster(list, n);
      for (;;) {
        const left = list.filter((t) => !out.has(key(t))), near = cluster(left, left.length), first = near[0], sure = (t: Target) => stands.has(key(t)) || !(t.old || far(t));
        if (!first || n <= 0 || signal?.aborted) return [];
        if (!sure(first)) {
          if (mapLooks++ >= MAP_LOOKS) { note('more places to look at on the map than one round has time for'); return []; }
          await lookOver(near);
          continue;
        }
        const beyond = near.filter((t) => sure(t) && nearestTo(t, guns()) > BEYOND_TILES);
        if (beyond.length) { noTrip(beyond, `over ${BEYOND_TILES} tiles beyond every turret seen loaded lately:`); continue; }
        return near.filter(sure).slice(0, n);
      }
    };

    /** Magazines for the turrets into the bag; what the bag has counts. from: the chests; free: how many of the k in the chest may go. */
    const get = async (item: string, n: number, have: number, from: Stock[], free = (k: number, _: Stock) => k): Promise<void> => {
      if (have >= n) return;
      const found = o.stocks.nearest(from.filter((s) => !fightOn(fights, me.position, s) && open(me.position, s)), [item], me.position, { need: n - have, within: reach });
      if (!found) { note('no chest to take from: none with a safe way, or its share is given'); return; }
      // a call for the empty gun is not made here, so the chest's rules are those of a full one
      let held: number | undefined;
      const got = await onGuard((signal) => o.fetch(found.stock, item, (k) => { held ??= k; return Math.min(k, n - have, Math.max(0, free(k, found.stock))); }, { have: Infinity, ms: walkMs(me.position, found.stock) + 20_000, signal }));
      if (item === PIERCING && held !== undefined) {
        const s = (await stocked()).find((x) => x.key === found.stock.key), doublings = looks.get(found.stock.key)?.doublings ?? 0;
        looks.set(found.stock.key, { tick: s?.tick ?? tick, n: s?.items[PIERCING] ?? 0, loaded, doublings: held > (found.stock.items[PIERCING] ?? 0) ? 0 : more(doublings) });
      }
      if (turned) return;
      if (!got) note('a teammate is at the chest, or the walk was ended');
      else if (!got.taken && got.reason) {
        const reason = `${item}: ${got.reason}`;
        if (/nothing to take/.test(got.reason)) note(reason); else if (signal?.aborted || /^stopped/.test(got.reason)) r.reason ??= reason; else fail(reason);
      }
    };
    /** What the hands met at a turret, for the team. */
    const loadedNote = (facts: TurretFact[]) => afterAct(o.board, 'turret loaded', () => o.board.turretLooks(o.agent, facts));
    /** Goes from turret to turret, the nearest next. rounds: how many may go in at most. */
    const handed: { name: string; x: number; y: number; item: string; count: number }[] = [];
    const visit = async (todo: Target[], item: string, rounds: () => Promise<number>): Promise<void> => {
      const left = [...todo];
      while (left.length && !(await over())) {
        if ((await rounds()) < EACH) return;
        const here = (await o.hands.self()).position;
        const t = left.splice(left.reduce((b, x, i) => (dist(x, here) < dist(left[b]!, here) ? i : b), 0), 1)[0]!;
        if (!(await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length) return;
        if (fightOn(fights, here, t)) { leave(t, 'fight near'); continue; }
        if (!o.stocks.safe(here, t)) { leave(t, 'biters on the way to'); continue; }
        // The look for enemies goes round the body as far as the turret and ENEMY_TILES more: from the wrong side it shows a nest that
        // stands farther off than that, today and for good. So the body stands behind the turret, seen from the nest.
        // The same keeps it out of a worm's reach; a turret whose place or way lies in one is left alone.
        const room = (n: KnownNest) => dist(n, t) - REACH - (n.worm ? Math.max(ENEMY_TILES, keepOff(n)) : ENEMY_TILES);
        const nest = nests.filter((n) => room(n) <= 0).sort((a, b) => room(a) - room(b))[0], gap = nest ? dist(nest, t) : 0;
        const blind = (p: Pos) => nearestTo(p, nests) <= Math.ceil(ENEMY_TILES + dist(p, t));
        // no nest that near: behind it all the same, seen from where attacks came or from the nearest nest farther off
        const seen = nest ? undefined : enemySide(o.memory, t, nests, now()), side = seen === 'all round' ? undefined : seen;
        const before = !!side && (here.x - t.x) * side.x + (here.y - t.y) * side.y > 0; // it stands on the enemy's side of the turret
        const spot = nest ? (dist(here, t) > REACH || blind(here) ? { x: t.x + ((t.x - nest.x) / gap) * BEHIND, y: t.y + ((t.y - nest.y) / gap) * BEHIND } : undefined)
          : side && (dist(here, t) > REACH || before) ? { x: t.x - side.x * BEHIND, y: t.y - side.y * BEHIND } : undefined;
        const walks = !!spot || dist(here, t) > REACH;
        if (reached(here, walks ? spot ?? t : here) || (side && spot && reached(here, t))) { skip.set(key(t), now() + SKIP_MS); leave(t, 'worm near'); continue; }
        if (!(nest && spot) && (await surelyNear(here, t))) { skip.set(key(t), now() + SKIP_MS); leave(t, 'enemy near'); continue; }
        if (nest && spot && blind(spot)) { skip.set(key(t), now() + SKIP_MS); leave(t, 'nest near'); continue; }
        const brings = Math.min(await bag(item), (left.length + 1) * EACH), lacks = wayKept(here, spot ?? t, cover) ? undefined : o.crossing ? (await o.crossing())(here, spot ?? t, brings) : 'turrets on the way';
        if (lacks) { detail.lacks = lacks; if (o.crossing) shutOut(t, lacks); leave(t, 'open land to'); continue; }
        o.delivers?.(brings);
        const ms = walkMs(here, t), s = walks ? await onGuard((signal) => stoppable(() => o.hands.walkTo(spot ?? t, spot ? REACH - BEHIND : REACH, ms), { hands: o.stop ?? {}, limitMs: ms + 5000, signals: [signal] })) : undefined;
        if (turned) { for (const x of [t, ...left]) skip.set(key(x), now() + SKIP_MS); leave(t, 'enemies on the way to', 1 + left.length); return; }
        if (s?.error !== undefined && !s.why) throw s.error;
        const w = !s ? { ok: true as const } : s.value ?? { ok: false as const, reason: `stopped: ${s.why}` };
        if (!w.ok) { skip.set(key(t), now() + SKIP_MS); fail(`no way to the turret at ${at(t)}: ${w.reason}`); continue; }
        const stand = walks ? (await o.hands.self()).position : here; // the walk goes round things and may end elsewhere
        if ((nest && blind(stand)) || reached(stand, stand)) { skip.set(key(t), now() + SKIP_MS); leave(t, 'nest near'); continue; }
        // read last, just before the hands touch it
        if (await o.hands.enemyAt(t, ENEMY_TILES)) {
          skip.set(key(t), now() + SKIP_MS);
          if (!walks) { leave(t, 'enemy near'); continue; }
          // One walk to an enemy is enough: the others may be near it as well. Those that surely are rest too, the rest is for the next round.
          const me = (await o.hands.self()).position;
          for (const x of left) if (await surelyNear(me, x)) skip.set(key(x), now() + SKIP_MS);
          leave(t, 'enemy near', 1 + left.length);
          return;
        }
        const put = await o.hands.load(t, item, EACH), moved = put.moved ?? 0;
        if (moved) {
          handed.push({ name: 'gun-turret', x: t.x, y: t.y, item, count: moved });
          if (item === PIERCING) { r.rounds += moved; r[t.low ? 'refilled' : 'changed']++; } else { r.plain += moved; r.refilled++; }
          const s = put.turrets?.[0];
          await loadedNote([{ x: s?.x ?? t.x, y: s?.y ?? t.y, ammo: s?.holds ?? moved, kind: item, tick: await o.tick() }]);
        } else if (put.ok) { // it held enough of them already
          r.full = (r.full ?? 0) + 1;
          await loadedNote([{ x: t.x, y: t.y, ammo: put.turrets?.[0]?.holds ?? EACH, kind: item, tick: await o.tick() }]);
        } else {
          skip.set(key(t), now() + SKIP_MS);
          if (/full, or it does not take|left alone$/.test(put.reason ?? '')) await loadedNote([{ x: t.x, y: t.y, ammo: put.turrets?.[0]?.holds ?? 0, tick: await o.tick(), refused: item }]);
          if (/left alone$/.test(put.reason ?? '')) { r.full = (r.full ?? 0) + 1; continue; } // it holds a better kind
          fail(put.reason);
          // the body stands beside the place: neither the hands nor the screen find a turret there
          if (put.reason === 'not found' && nearestTo(t, await o.hands.turrets()) >= 0.5) await loadedNote([{ x: t.x, y: t.y, ammo: 0, tick: await o.tick(), dead: true }]);
        }
      }
    };

    const done = new Set<Target>();
    const carried = await bag(PIERCING), total = (l: Stock[]) => l.reduce((n, s) => n + (s.items[PIERCING] ?? 0), 0);
    // A chest of piercing rounds nobody has looked into lately may hold more, or less, than is known: it is counted there.
    const unsure = (s: Stock) => (s.items[PIERCING] ?? 0) > 0 && tick - s.tick >= lookGap(s.key);
    const counted = total(list) + carried;
    // with nothing to give by what is known only a chest that is due is gone to
    const sources = list.filter((s) => open(me.position, s) && (unsure(s) || ((s.items[PIERCING] ?? 0) >= SOURCE_MIN && counted - RESERVE >= EACH)));
    let budget = Math.max(0, counted - RESERVE);
    const inBag = Math.floor(Math.min(budget, carried >= SOURCE_MIN ? carried : 0) / EACH), look = inBag < ENOUGH && sources.some(unsure);
    const most = look ? MAX_TURRETS : inBag >= ENOUGH ? inBag : carried >= SOURCE_MIN || sources.length ? Math.floor(budget / EACH) : 0;
    Object.assign(detail, { known: counted, carried, targets: targets.length });
    if (medium && most) {
      const quietPlain = (await plainSpare()) >= EACH;
      // a quiet low turret is filled with plain ones when there are any; a kind nobody has seen is found out at the turret
      const todo = await pick(targets.filter((t) => (t.low ? t.hot || !quietPlain : t.kind !== PIERCING && t.kind !== 'uranium-rounds-magazine')), Math.min(MAX_TURRETS, most));
      if (todo.length) {
        // no more is fetched than a round has time for: what is left in the bag serves nobody else
        const chest = todo.length * EACH > carried ? o.stocks.nearest(sources, [PIERCING], me.position, { within: reach })?.stock : undefined, first = todo[0]!;
        if (chest) todo.splice(0, todo.length, ...todo.filter((t) => open(chest, t)));
        if (chest) todo.splice(Math.max(ENOUGH, Math.floor((ROUND_MS - ((dist(me.position, chest) + dist(chest, first)) / PACE) * 1000) / TURRET_MS)));
        Object.assign(detail, { place: at(first), heat: Number(first.heat.toFixed(2)) });
        if (todo.length) await get(PIERCING, todo.length * EACH, carried, sources, (k, s) => k + counted - (s.items[PIERCING] ?? 0) - RESERVE);
        const held = await bag(PIERCING);
        budget = Math.max(0, total(await stocked()) + held - RESERVE);
        todo.splice(Math.floor(Math.min(budget, held) / EACH));
        if (!todo.length) note('too few rounds after the look, or open land from the chest to the turrets');
        todo.forEach((t) => done.add(t));
        await visit(todo, PIERCING, async () => Math.min(budget - r.rounds, await bag(PIERCING)));
      }
    }
    const low = await pick(targets.filter((t) => t.low && !done.has(t)), MAX_TURRETS);
    if (low.length && !(await over())) {
      const spare = await plainSpare();
      if (spare < EACH) await get(PLAIN, low.length * EACH + OWN_MAGAZINES, 0, list);
      await visit(low, PLAIN, plainSpare);
    }
    r.seconds = Math.round((now() - from) / 1000);
    if (handed.length) await o.board.carried?.(o.agent, loadsOf(handed, (now() - from) / 1000, now())).catch(() => {});
    if (why.length) detail.left_why = why.join('; ').slice(0, 300);
    if (done.size || low.length || detail.place || r.no_trip) return { r, failed, detail };
    return !targets.length && !shut ? 'no turret to change in reach' : shutDry.length ? shut! : !medium ? 'no medium enemy seen' : most && shut ? shut : `${counted} piercing rounds known, ${RESERVE} stay`;
  };

  return async (signal) => {
    if (signal?.aborted) return undefined;
    if (trouble()) return waits('a fight of its own');
    let claimed = false;
    try {
      const tick = await o.tick();
      if (tick - last < GAP_TICKS * 2 ** Math.min(fails, MAX_DOUBLINGS)) return undefined;
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return waits('a window is open or the hand is full'); // the model is using a window or its hand
      const c = await o.hands.combat();
      o.stocks.note(c);
      if (c.health === null) return waits('no character');
      if (c.health < c.maxHealth / 2) return waits('under half health');
      if (!c.gun && !c.loadedSlot) return waits('no gun');
      if (c.magazines + c.spare < FIT_MAGAZINES) return waits('too few magazines for the gun');
      if (await interrupted()) return waits('an order or a chat line');
      const work = await o.board.turretWork(o.agent, HOT_MS);
      if (work.urgent) return waits('an attack, a loss or an urgent order for this agent');
      const alerts = alertsOf(c);
      if (underAttack({ ...c, alerts: [] }) || fightOn([...work.fights, ...alerts, ...crowds()], me.position, me.position)) return waits('a fight near the body');
      last = tick;
      let kept: Pos[];
      try { kept = o.kept?.() ?? []; } catch (e) {
        fails++;
        return report(`Turret ammunition: ${KEPT_FILE} cannot be read (${(e as Error).message.slice(0, 80)}), so nothing is taken from any chest.`, false, false);
      }
      const medium = await o.medium();
      const stocked = async () => (await o.stocks.sync()).filter((s) => nearestTo(s, kept) >= 1), list = await stocked();
      const total = list.reduce((n, s) => n + (s.items[PIERCING] ?? 0), 0) + count(me.inventory, PIERCING);
      let short: string | undefined;
      if (medium && total < RESERVE && now() - saidAt >= SAY_MS) {
        const idle = idleMachine(o.memory, tick, o.ingredients());
        if (idle) saidAt = now();
        if (idle && (await o.board.claimFuel(o.agent, [SAY_KEY], SAY_MS)).length) short = `Only ${total} ${PIERCING} are left, and ${idle}.`;
      }
      claimed = (await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length > 0;
      const shutDry: ShutOut[] = [], farOut: Pos[] = [];
      const out = claimed ? await round(work, alerts, medium, stocked, list, tick, shutDry, farOut, signal) : 'a teammate is on the round';
      const dry = await tellShut(shutDry, tick).catch((e) => { o.failed?.(e); return undefined; });
      const beyond = await tellFar(farOut, tick).catch((e) => { o.failed?.(e); return undefined; });
      short = [short, dry, beyond].filter(Boolean).join(' ') || undefined;
      if (typeof out === 'string') { waits(out); return short ? report(short, false, true) : undefined; }
      const { r, detail } = out, n = r.changed + r.refilled;
      told = '';
      o.log?.(r, detail);
      // Only what failed waits longer: turrets with an enemy near rest by themselves, and others may be free.
      fails = !n && !r.full && out.failed && !signal?.aborted ? fails + 1 : 0;
      const by = r.left_alone - (r.no_trip ?? 0); // for an enemy near
      if (!n && !by && !r.reason) return short ? report(short, false, true) : undefined; // no rounds to be had now, or cut short: nothing to tell
      const what = [r.changed ? `${r.changed} turrets changed to ${PIERCING}` : '', r.refilled ? `${r.refilled} nearly empty ones filled` : ''].filter(Boolean).join(', ') || 'no turret changed';
      const line = `Turret ammunition (done for you): ${what}, ${r.rounds} piercing and ${r.plain} plain rounds used, ${r.seconds} s${by ? `, ${by} left alone with an enemy near` : ''}${!n && r.reason ? ` (${r.reason})` : ''}.`;
      return report(short ? `${line} ${short}` : line, n > 0, n > 0);
    } catch (e) {
      o.failed?.(e);
      return undefined; // no character, or a sense that fails: a later step tries again
    } finally {
      if (claimed) await o.board.claimFuel(o.agent, [CLAIM_KEY], 0).catch(() => {});
    }
  };
}

const walkMs = (a: Pos, b: Pos) => (dist(a, b) / WALK_TILES_PER_S) * 2000 + 10_000;
