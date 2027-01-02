// The coded trips: walks that agent code makes with no model call (fuel, arms, armour, repair, turret ammunition and the like). Each one leaves
// two records, coded_trip_start when its first walk begins and coded_trip when it is over: kind, reason, start, target, seconds, how it ended.
// One place decides where such a walk may go: neither to nor past an attack that runs or ran in the last minute, and over open land beyond the
// team's loaded turrets only armed, armoured and where all was quiet. A trip is leashed too: not far from the body (LEASH_TILES) and
// never into or past the reach of a known nest or worm. It goes by what the agent saw (screen, alerts) and what its team noted on
// the board. Magazines fetched for a fight are recorded only: nothing keeps an agent from arming. A new order ends a trip where the ground is
// safe. Walks the model asked for, fights and flights are not touched. What was seen lives in the process: a restart begins with nothing seen,
// and the board and the alerts fill it at the first walk (enemies this agent saw before it are forgotten).
import { AsyncLocalStorage } from 'node:async_hooks';
import { Cancelled, stoppable, STOP_WORDS, type StopHands } from '../../rig/src/cancel.ts';
import type { Combat } from '../../rig/src/combat.ts';
import { offWay } from '../../rig/src/refuge.ts';
import { pentapodWay } from './pentapod-way.ts';
import { ARMOUR } from '../../rig/src/routines/clear-nest.ts';
import { COVER_TILES, nestInWay, nestNear, label, type Nest } from './losses-nests.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { STANDS_MS } from './board.ts';
import { GROUP } from './safe-side.ts';
import type { Tracer } from './trace.ts';
import { beyondLine, beyondOnWay } from './turret-line.ts';

/** An attack counts this long after it was last seen, and this far around. */
export const CALM_MS = 60_000, ATTACK_TILES = 60;
/** A way that comes no more than this nearer to an attack still leads away from it. */
const AWAY = 2;
/** Beyond the turrets only with this many magazines of its own, where a nest is known within NEST_TILES of the way. */
export const TRIP_MAGAZINES = 60, NEST_TILES = 150;
/** And where no attack, death or enemy was seen for this long within this many tiles of the way. */
export const PAST_MS = 10 * 60_000, PAST_TILES = 40;
/** What was seen in one square of this size is one place. */
const SPOT = 8;
/** So far outside the outermost turret is still beside it. */
const BESIDE = 6;
/** A body that stands beyond the turrets may walk home though the way leads up to this much farther beyond them first. */
const HOME_RISE = 40;
/** After an attack turned a trip back the same kind of trip to within AGAIN_TILES of that target rests: this long, then twice, then four times it. */
export const REST_MS = 2 * 60_000, AGAIN_TILES = 40;
const MAX_REST_DOUBLINGS = 2;
/** The board is read at most this often. */
const BOARD_MS = 2000;
/** A trip over open land ends at most this far from a gun turret that was seen loaded lately (board.ts STANDS_MS), whatever is carried; farther places are the model's, told once in FAR_SAY_MS. */
export const BEYOND_TILES = 60, FAR_SAY_MS = 3600_000;
const FAR_OFF = /: no coded trip goes there, /;
/** A coded trip ends at most LEASH_TILES from where the body stood when it began, and this far while an open order names a nearer place. */
export const LEASH_TILES = 150, LEASH_ORDER_TILES = 60;
const anyFar = new AsyncLocalStorage<true>();
/** Runs walks that the distance limits do not refuse: the mender's to a cut line that stops machines (losses-line.ts). Nests and attacks count as ever. */
export const anyDistance = <T>(work: () => Promise<T>): Promise<T> => anyFar.run(true, work);
/** A trip to within this of a place an open order names is the owner's call: no distance limit. */
export const CALLED_TILES = 30;
const ORDER_PLACE = /(-?\d+(?:\.\d+)?)\s*,\s*(?:y\s*)?(-?\d+(?:\.\d+)?)/g;
/** What no teammate may go to is served after this long by the nearest one without an open order from the owner's side; with all under orders after ORDERED_WAIT_MS by the one whose order is oldest. */
export const WAIT_MS = 10 * 60_000, ORDERED_WAIT_MS = 20 * 60_000;
/** Waiting work nobody asked about for this long is forgotten; an asker silent that long counts no more (board.ts, tripWait). */
export const WAIT_KEEP_MS = 15 * 60_000;
/** An agent that asked for waiting work: where it stood, and when its oldest open order from the owner's side was posted. */
export type Asker = Pos & { name: string; orderAt?: number };
export type Waiting = { waited: number; askers: Asker[] };
export type Mate = Pos & { orders?: string[] };
/** A trip that may not go is told once per kind and place in this time. */
const TOLD_MS = 60_000;
const LIMIT_MS = 60 * 60_000;

/** The reason of a walk that was held back: the place is not out of reach, only not for now. */
export const HELD_BACK = /not walked to -?\d+, -?\d+: /;

/** Why a duty goes, for the records; another kind is its own reason. */
const REASONS: Record<string, string> = {
  power: 'the power or a boiler is due for a look or for fuel', fuel: 'a machine is due for fuel or for a look', armour: 'less than heavy armour is worn',
  arms: 'few magazines are carried', gear: 'better gear can be worn', repair: 'something damaged is near', belts: 'the ends of belts are looked at', 'unclaimed items': 'landed cargo pods hold items',
  'turret ammunition': 'gun turrets hold plain rounds or few', 'magazines before a fight': 'the gun is nearly empty and enemies are near',
  'magazines for an attack': 'called to an attack with few magazines', 'parts for a rebuild': 'destroyed things are to be rebuilt', 'line mender': 'a belt, pipe or pole is broken',
  arming: 'no submachine gun or no heavy armour is carried', 'arming after a respawn': 'the last body died with its gear', 'a spare gun and armour': 'no chest of the team holds a spare',
};

/** Arming: recorded, held back by nothing here. stocks.ts and rearm.ts choose the chest and keep off biters themselves. */
const ARMING = new Set(['magazines before a fight', 'magazines for an attack', 'arming', 'arming after a respawn']);
/** Trips that fetch armour or ammunition: pentapods on the way bar none of them. */
const FETCHES = new Set([...ARMING, 'armour', 'armour before a trip', 'armour from the corpse', 'arms', 'gear', 'a spare gun and armour']);

type Seen = Pos & { at: number };
/** What makes open land unsafe. what: in words. */
export type Past = Seen & { what: string };
/** anyway: work under way that no attack holds back; pressed: why there was such work; delivers: magazines in the bag that are for others. */
type Trip = { kind: string; anyway?: boolean; pressed?: string; delivers: number; from: number; start?: Pos; targets: Pos[]; walking?: Pos; orders?: Set<string>; stopped?: string; /** Where it was going when an attack turned it back. */ turned?: Pos; order: boolean; barred?: string; /** where the body stood when the trip was first judged */ origin?: Pos; /** a place no coded trip goes to, and why */ far?: Pos & { why: string }; over: boolean; /** A starved plant (Trips.long): true: it falls to this agent, however far; false: to a teammate. */ long?: boolean; /** The nests the map was looked at for, so that they could bar it. */ looked?: Set<string> };
export type TripOptions = {
  agent: string; tracer: Tracer; hands: StopHands; now?: () => number;
  /** The own combat read. */
  read?: () => Promise<Combat>;
  /** Attacks the team noted on the board, with when. */
  attacks?: () => Promise<Seen[]>;
  /** The team's loaded gun turrets. */
  turrets?: () => Promise<Pos[]>;
  /** Those of them seen loaded in the last STANDS_MS. Without it no trip is held back by BEYOND_TILES. */
  fresh?: () => Promise<Pos[]>;
  nests?: () => (Pos & Partial<Pick<Nest, 'worm' | 'name'>>)[];
  /** This agent died at that place lately (pentapod-way.ts). */
  died?: (at: Pos) => boolean;
  /** Looks on the map at the nests by these ways before they refuse one: what is gone is then no longer among nests() (walk-nests.ts). */
  recheck?: (from: Pos, targets: Pos[]) => Promise<unknown>;
  /** Default LEASH_TILES; tests of other rules lift it. */
  leash?: number;
  /** This agent holds the combat role: it may go to a target in reach of a nest. */
  onRole?: () => boolean;
  /** The living teammates and their open orders: with one that may go to a far place, nothing is said of it. */
  mates?: () => Promise<Mate[]>;
  /** Notes that this agent asked for work at a far place, and says how long it has waited and who asks for it. Without it the agent counts alone, and only while it runs. */
  waiting?: (to: Pos, me: Pos) => Promise<Waiting>;
  /** Somebody arrived there: it waits no more. */
  served?: (to: Pos) => Promise<void>;
  /** Attacks and deaths of the last PAST_MS the team noted. */
  past?: () => Promise<Past[]>;
  /** The orders that stand for this agent. */
  orders?: () => Promise<string[]>;
  /** A flight is under way: nothing ends it and no walk is held back. */
  held?: () => boolean;
};
/** order: a new order ended it. went: where it walked and how it ended, in words. */
export type TripEnd<T> = { value?: T; order: boolean; went?: string; /** A place left to the model, in words: once in FAR_SAY_MS. */ left?: string };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
/** The places open orders name. */
const placesOf = (orders: string[]): Pos[] => orders.flatMap((o) => [...o.slice(o.indexOf(':') + 1).matchAll(ORDER_PLACE)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) })));
/** How far a trip from there to here may end with these places ordered. */
const limitTo = (from: Pos, to: Pos, places: Pos[], most: number): number => {
  if (places.some((p) => dist(p, to) <= CALLED_TILES)) return Infinity;
  return places.some((p) => dist(from, p) < dist(from, to)) ? Math.min(most, LEASH_ORDER_TILES) : most;
};
/** How far off a coded walk to a place may end for a body standing at from, with these places ordered (losses-line.ts asks before it calls). */
export const tripLimit = (from: Pos, to: Pos, places: Pos[]): number => limitTo(from, to, places, LEASH_TILES);
/** Why the nests bar a coded walk; covered: a place in a nest's reach that is ours. */
export function nestBar(from: Pos, to: Pos, nests: Facts['nests'], covered: boolean): string | undefined {
  const no = `not walked to ${at(to)}: no coded trip goes there, `, near = nestNear(to, nests);
  if (near && !covered) return `${no}a ${label(near)} at ${at(near)} is ${Math.round(dist(near, to))} tiles from it`;
  const passed = nestInWay(from, to, nests);
  return passed ? `${no}no way there keeps clear of the nest at ${at(passed)}` : undefined;
}
/** What one judgement of far places goes by. waits: what was answered for places near each other. */
type Facts = { me: Pos; nests: (Pos & { worm: boolean; name?: string })[]; orders: string[]; waits: (Pos & { mine: boolean })[] };
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const said = (v: unknown): string => String((v as { line?: string } | undefined)?.line ?? v ?? 'nothing to tell').slice(0, 600);

export class Trips {
  private readonly o: TripOptions;
  private readonly now: () => number;
  private readonly here = new AsyncLocalStorage<Trip>();
  private seen: Seen[] = [];
  private past = new Map<string, Past>(); // by square and kind, the last PAST_MS
  private board: { at: number; attacks: Seen[]; turrets: Pos[]; fresh?: Pos[] } = { at: -Infinity, attacks: [], turrets: [] };
  /** Far places that wait, where no board counts them. */
  private pending: (Pos & { since: number; last: number })[] = [];
  /** Places left to the model that it was told of. */
  private left: Seen[] = [];
  /** The board's answer to what makes open land unsafe. */
  private pastBoard: { at: number; past: Past[] } = { at: -Infinity, past: [] };
  /** Targets a kind of trip was turned back from by attacks, since it last arrived there: how often, and until when it rests. */
  private turns: (Pos & { kind: string; times: number; until: number })[] = [];
  private readonly told = new Map<string, number>();
  constructor(o: TripOptions) { this.o = o; this.now = o.now ?? Date.now; }

  /** Every combat read of the agent says here where attacks are: alerts of its force, a turret that fires among them, and groups on the screen. */
  note(c: Pick<Combat, 'tick' | 'alerts' | 'enemies'> & Partial<Pick<Combat, 'health' | 'position'>>): void {
    const now = this.now(), moving = (c.enemies ?? []).filter((e) => e.kind !== 'turret' && e.kind !== 'unit-spawner');
    const fresh = [...(c.alerts ?? []).map((a) => ({ x: a.x, y: a.y, at: now - Math.max(0, ((c.tick - a.tick) * 1000) / 60) })),
      ...(moving.reduce((n, e) => n + e.count, 0) >= GROUP ? moving.map((e) => ({ ...e.nearest, at: now })) : [])];
    const was = (list: Pos[], what: string, at?: number) => { for (const p of list) { const s = { x: p.x, y: p.y, at: at ?? (p as Seen).at, what }, k = `${Math.round(p.x / SPOT)},${Math.round(p.y / SPOT)} ${what}`; if (s.at >= (this.past.get(k)?.at ?? -Infinity)) this.past.set(k, s); } };
    was(fresh.slice(0, c.alerts?.length ?? 0), 'an attack');
    was(moving.map((e) => e.nearest), 'enemies', now);
    if (c.health === null && c.position) was([c.position], 'a death', now);
    for (const [k, s] of this.past) if (now - s.at > PAST_MS) this.past.delete(k);
    const by = new Map<string, Seen>();
    for (const s of [...this.seen, ...fresh]) if (now - s.at <= CALM_MS && (by.get(`${s.x},${s.y}`)?.at ?? -Infinity) < s.at) by.set(`${s.x},${s.y}`, { x: s.x, y: s.y, at: s.at });
    this.seen = [...by.values()].slice(-200);
  }
  /** Another surface: what was seen lies elsewhere. */
  moved(): void { this.seen = []; this.past.clear(); this.board = { at: -Infinity, attacks: [], turrets: [] }; this.pastBoard = { at: -Infinity, past: [] }; this.turns = []; this.left = []; this.pending = []; }

  private async team(): Promise<{ attacks: Seen[]; turrets: Pos[] }> {
    if (this.now() - this.board.at >= BOARD_MS) {
      const [attacks, turrets, fresh] = await Promise.all([this.o.attacks, this.o.turrets, this.o.fresh].map((f) => f?.().catch(() => undefined))) as [Seen[]?, Pos[]?, Pos[]?];
      this.board = { at: this.now(), attacks: attacks ?? this.board.attacks, turrets: turrets ?? this.board.turrets, ...(this.o.fresh ? { fresh: fresh ?? this.board.fresh ?? [] } : {}) }; // a busy board: what was known serves
    }
    return this.board;
  }
  private noted?: Combat;
  /** seen: a combat read the caller has at hand; none is made then. */
  private async look(seen?: Combat): Promise<{ c?: Combat; attacks: Seen[]; turrets: Pos[] }> {
    const c = seen ?? await this.o.read?.().catch(() => undefined);
    if (c && c !== this.noted) this.note(this.noted = c); // a read handed on again tells nothing new
    const { attacks, turrets } = await this.team(), now = this.now();
    return { ...(c ? { c } : {}), attacks: [...this.seen, ...attacks].filter((s) => now - s.at <= CALM_MS), turrets };
  }

  /** What is missing for a way over open land; empty: nothing. Of the magazines carried those the trip delivers do not count. */
  private lacks(c: Combat, from: Pos, to: Pos, delivers: number, past: Past[]): string {
    const own = c.magazines + c.spare - delivers, now = this.now();
    const bad = past.filter((s) => now - s.at <= PAST_MS && offWay(from, to, s) <= PAST_TILES).sort((a, b) => b.at - a.at)[0];
    return [...(c.gun ? [] : ['a gun']), ...(own < TRIP_MAGAZINES ? [`${TRIP_MAGAZINES - own} more magazines (${own} of your own${delivers ? ` beside the ${delivers} you bring` : ''}, ${TRIP_MAGAZINES} are needed)`] : []),
      ...(ARMOUR.includes(c.armour ?? '') ? [] : [`heavy armour or better (you wear ${c.armour ?? 'none'})`]),
      ...(bad ? [`ten quiet minutes on the way (${bad.what} at ${at(bad)} ${Math.round((now - bad.at) / 60_000)} min ago)`] : [])].join(', ');
  }
  private async allPast(): Promise<Past[]> {
    if (this.o.past && this.now() - this.pastBoard.at >= BOARD_MS) {
      const was = this.pastBoard, past = await this.o.past().catch(() => undefined);
      if (this.pastBoard === was) this.pastBoard = { at: this.now(), past: past ?? was.past }; // not when the agent moved to another surface meanwhile
    }
    return [...this.past.values(), ...this.pastBoard.past];
  }
  /** For work that plans far ways: tells of each what is missing for it, by one look now. */
  async crossing(): Promise<(from: Pos, to: Pos, delivers: number) => string | undefined> {
    const { c } = await this.look(), past = await this.allPast();
    return (from, to, delivers) => (c ? this.lacks(c, from, to, delivers, past) || undefined : 'a look at the screen');
  }
  /** The work of this trip says how many of the magazines in the bag are for others. */
  delivers(n: number): void { const t = this.here.getStore(); if (t) t.delivers = n; }

  /** Why no coded walk goes to that place now; undefined: it may. A walk that leads away from the attack, or back towards the turrets, may always. */
  async barred(to: Pos, look = true, seen?: Combat): Promise<string | undefined> {
    if (this.o.held?.()) return undefined;
    const { c, attacks, turrets } = await this.look(seen), me = c?.position;
    const near = (s: Pos) => (me ? offWay(me, to, s) : dist(s, to));
    const hot = attacks.find((s) => near(s) <= ATTACK_TILES && !(me && dist(me, s) < dist(to, s) && near(s) >= dist(me, s) - AWAY));
    if (hot) return `not walked to ${at(to)}: an attack ${dist(hot, to) <= ATTACK_TILES ? `${Math.round(dist(hot, to))} tiles from it` : `${Math.round(near(hot))} tiles from the way there`}, at ${at(hot)}, ${Math.round((this.now() - hot.at) / 1000)} s ago`;
    if (!c || !me) return undefined;
    const pentapods = FETCHES.has(this.here.getStore()?.kind ?? '') ? undefined : pentapodWay(c, this.o.nests?.() ?? [], me, to, { turrets, ...(this.o.died ? { died: this.o.died } : {}) });
    if (pentapods) return `not walked to ${at(to)}: ${pentapods}`;
    const out = beyondOnWay(me, to, turrets);
    if (out === undefined) return undefined;
    const from = beyondLine(me, turrets)!, end = beyondLine(to, turrets)!, home = from > BESIDE && end <= BESIDE;
    if (out <= Math.max(BESIDE, from) + (home ? HOME_RISE : 0)) return undefined;
    // the ground beyond the noted turrets: only as far as turrets that surely stand
    const fresh = this.board.fresh, off = fresh && end > BESIDE ? Math.min(Infinity, ...fresh.map((t) => dist(t, to))) : 0;
    if (off > BEYOND_TILES) return `not walked to ${at(to)}: no coded trip goes there, ${Number.isFinite(off) ? `it lies ${Math.round(off)} tiles from the nearest gun turret seen loaded in the last ${STANDS_MS / 60_000} minutes (${BEYOND_TILES} at most)` : `no gun turret was seen loaded in the last ${STANDS_MS / 60_000} minutes`}`;
    if (!(this.o.nests?.() ?? []).some((n) => offWay(me, to, n) <= NEST_TILES)) return undefined;
    const lacks = this.lacks(c, me, to, this.here.getStore()?.delivers ?? 0, await this.allPast());
    if (lacks && look && await this.recheck(me, [to]) && !(this.o.nests?.() ?? []).some((n) => offWay(me, to, n) <= NEST_TILES)) return undefined;
    return lacks ? `not walked to ${at(to)}: ${end > BESIDE ? `it lies ${Math.round(end)} tiles beyond the outermost loaded turrets` : `the way there leads ${Math.round(out)} tiles beyond the loaded turrets`}; missing for that: ${lacks}` : undefined;
  }

  private turnsAt(kind: string, to: Pos) { return this.turns.find((r) => r.kind === kind && dist(r, to) <= AGAIN_TILES); }
  /** An attack turned this kind of trip back from there: it rests, longer every time. */
  private turnedBack(kind: string, to: Pos): void {
    const times = (this.turnsAt(kind, to)?.times ?? 0) + 1;
    this.arrived(kind, to);
    this.turns.push({ kind, x: to.x, y: to.y, times, until: this.now() + REST_MS * 2 ** Math.min(times - 1, MAX_REST_DOUBLINGS) });
  }
  private arrived(kind: string, to: Pos): void { this.turns = this.turns.filter((r) => !(r.kind === kind && dist(r, to) <= AGAIN_TILES)); }
  /** Why a trip of this kind does not set out for that place now: barred, or it rests after an attack turned it back. */
  private async heldBack(t: Trip, to: Pos): Promise<string | undefined> {
    const r = this.turnsAt(t.kind, to), left = r ? r.until - this.now() : 0;
    return left > 0 && !this.o.held?.() ? `not walked to ${at(to)}: an attack turned the last such trip back, the next one goes in ${Math.ceil(left / 1000)} s` : this.barred(to);
  }

  private async facts(t: Trip): Promise<Facts | undefined> {
    if (this.o.held?.() || ARMING.has(t.kind)) return undefined; // arming goes where the magazines are
    const me = (await this.o.read?.().catch(() => undefined))?.position;
    if (!me) return undefined;
    t.origin ??= me;
    const nests = (this.o.nests?.() ?? []).map((n) => ({ ...n, worm: !!n.worm }));
    return { me, nests, orders: (await this.o.orders?.().catch(() => undefined)) ?? [], waits: [] };
  }
  /** A look at the map before the nests refuse something: each nest once in a trip. True when one was made now. */
  private async recheck(from: Pos, targets: Pos[]): Promise<boolean> {
    const t = this.here.getStore(), spot = (n: Pos) => `${n.x},${n.y}`;
    if (!this.o.recheck || !targets.length) return false;
    const by = (this.o.nests?.() ?? []).filter((n) => targets.some((to) => offWay(from, to, n) <= NEST_TILES)).map(spot);
    if (!by.length || (t && by.every((k) => t.looked?.has(k)))) return false;
    const left = await this.o.recheck(from, targets), not = new Set(Array.isArray(left) ? (left as Pos[]).map(spot) : []);
    if (t) t.looked = new Set([...(t.looked ?? []), ...by.filter((k) => !not.has(k))]);
    return true;
  }
  /** Looks at the nests that bar any of these places, and reads the list anew. */
  private async sift(f: Facts, list: Pos[]): Promise<void> {
    const barred = list.filter((to) => nestNear(to, f.nests) || nestInWay(f.me, to, f.nests));
    if (await this.recheck(f.me, barred)) f.nests = (this.o.nests?.() ?? []).map((n) => ({ ...n, worm: !!n.worm }));
  }
  /** Why this trip never goes there: into or past a nest, or too far. Unlike an attack nothing overrides it. */
  private async leash(t: Trip, f: Facts, to: Pos): Promise<string | undefined> {
    // under own loaded turrets a place in a nest's reach is ours (walk-nests.ts, atNest); the way there still keeps clear
    const covered = !!nestNear(to, f.nests) && (!!this.o.onRole?.() || (await this.team()).turrets.some((p) => dist(p, to) <= COVER_TILES));
    const nest = nestBar(f.me, to, f.nests, covered);
    if (nest) return nest;
    const most = this.o.leash ?? LEASH_TILES, far = dist(t.origin!, to), limit = limitTo(t.origin!, to, placesOf(f.orders), most);
    if (t.long || anyFar.getStore() || far <= limit || (await this.overdue(f, to))) return undefined;
    const mate = t.long === false || (await this.o.mates?.().catch(() => undefined))?.some((p) => !nestInWay(p, to, f.nests) && dist(p, to) <= limitTo(p, to, placesOf(p.orders ?? []), most));
    return `not walked to ${at(to)}: ${mate ? 'left to a nearer teammate, ' : 'no coded trip goes there, '}it lies ${Math.round(far)} tiles off (${limit} at most)`;
  }
  /** Whether this far place has waited long enough and it falls to this agent. */
  private async overdue(f: Facts, to: Pos): Promise<boolean> {
    const had = f.waits.find((w) => dist(w, to) <= AGAIN_TILES);
    if (had) return had.mine;
    const w = this.o.waiting ? await this.o.waiting(to, f.me).catch(() => undefined) : this.ownWait(to, f);
    let mine = false;
    if (w && w.waited >= WAIT_MS) {
      const able = w.askers.filter((a) => !nestInWay(a, to, f.nests)), free = able.filter((a) => a.orderAt === undefined);
      const first = free.length ? free.sort((a, b) => dist(a, to) - dist(b, to))[0]
        : w.waited >= ORDERED_WAIT_MS ? able.sort((a, b) => a.orderAt! - b.orderAt! || dist(a, to) - dist(b, to))[0] : undefined;
      mine = first?.name === this.o.agent;
    }
    f.waits.push({ x: to.x, y: to.y, mine });
    return mine;
  }
  private ownWait(to: Pos, f: Facts): Waiting {
    const now = this.now();
    this.pending = this.pending.filter((p) => now - p.last <= WAIT_KEEP_MS);
    let p = this.pending.find((p) => dist(p, to) <= AGAIN_TILES);
    if (p) p.last = now; else this.pending.push(p = { x: to.x, y: to.y, since: now, last: now });
    return { waited: now - p.since, askers: [{ name: this.o.agent, ...f.me, ...(f.orders.length ? { orderAt: 0 } : {}) }] };
  }
  private async served(to: Pos): Promise<void> {
    this.pending = this.pending.filter((p) => dist(p, to) > AGAIN_TILES);
    await this.o.served?.(to).catch(() => {});
  }
  /** Those of these places the trip may go to as far as distance and nests tell: asked before work ranks them, so that one it may not go to holds back no other. */
  async may<P extends Pos>(list: P[]): Promise<P[]> {
    const t = this.here.getStore(), f = t && list.length ? await this.facts(t) : undefined;
    if (!f) return list;
    await this.sift(f, list);
    const yes: P[] = [];
    let refused: { to: Pos; why: string } | undefined;
    for (const to of list) {
      const why = await this.leash(t!, f, to);
      if (!why) yes.push(to); else if (!refused || (!FAR_OFF.test(refused.why) && FAR_OFF.test(why))) refused = { to, why };
    }
    // the trip is barred only when nothing is left to go to
    if (refused) { if (yes.length) this.far(t!, refused.to, refused.why); else this.refused(t!, refused.to, refused.why); }
    return yes;
  }
  /** A plant whose boilers run out of fuel (upkeep.ts), for the power trip only: mine lifts the distance limits for the walks that follow, false leaves it to the teammate it fell to. Nests and attacks count as ever. */
  long(mine?: boolean): void { const t = this.here.getStore(); if (t?.kind === 'power') t.long = mine; }
  /** Asked before a job is taken that nothing may force (see leash). */
  async beyond(to: Pos): Promise<boolean> {
    const t = this.here.getStore(), f = t ? await this.facts(t) : undefined;
    if (f) await this.sift(f, [to]);
    const no = f ? await this.leash(t!, f, to) : undefined;
    if (no) this.refused(t!, to, no);
    return !!no;
  }

  private refused(t: Trip, to: Pos, why: string): void {
    t.barred = why;
    this.far(t, to, why);
  }
  private far(t: Trip, to: Pos, why: string): void {
    if (FAR_OFF.test(why)) t.far ??= { x: to.x, y: to.y, why };
  }
  /** One line for the model on a place left to it; each place once in FAR_SAY_MS. */
  private leftLine(far: Pos & { why: string }): string | undefined {
    const now = this.now();
    this.left = this.left.filter((p) => now - p.at < FAR_SAY_MS);
    if (this.left.some((p) => dist(p, far) <= AGAIN_TILES)) return undefined;
    this.left.push({ x: far.x, y: far.y, at: now });
    return `Left to you, ${far.why.replace(/^not walked to ([^:]*): no coded trip goes there, /, 'the place $1: no coded trip goes there, ')}. Go yourself if something there needs it.`;
  }

  /** Asked by work before it takes a job: a walk there has to wait. Outside a trip nothing has to. */
  async waits(to: Pos): Promise<boolean> {
    const t = this.here.getStore(), no = t && !t.anyway ? await this.heldBack(t, to) : undefined;
    if (no) this.refused(t!, to, no);
    return !!no || this.beyond(to);
  }
  /** Runs work of a trip that no attack holds back or ends. why: for the record. */
  async anyway<T>(work: () => Promise<T>, why = 'all power is out'): Promise<T> {
    const t = this.here.getStore();
    if (!t || t.anyway) return work();
    t.anyway = true;
    t.pressed = why;
    t.barred = undefined;
    try { return await work(); } finally { t.anyway = false; }
  }

  /** No attack within ATTACK_TILES of the body, and not outside the turrets with a nest about. */
  private async safeGround(): Promise<boolean> {
    const { c, attacks, turrets } = await this.look();
    if (!c || c.health === null) return false;
    const me = c.position;
    return !attacks.some((s) => dist(s, me) <= ATTACK_TILES) && !((beyondLine(me, turrets) ?? -1) > BESIDE && (this.o.nests?.() ?? []).some((n) => dist(n, me) <= NEST_TILES));
  }

  /** The rule lies under the guard of a run's hands (hands-guard.ts), so that a routine's own walks meet it too. It uses the hands for nothing else. */
  guardRun(run: { hands: object }): void { this.guard(run.hands); }
  /** Puts the rule into the walk of these hands: only a walk made inside a trip is recorded and may be refused. */
  guard(h: object): void {
    const hands = h as { walkTo?: (to: Pos, ...rest: unknown[]) => Promise<unknown> }, plain = hands.walkTo;
    if (!plain) return;
    hands.walkTo = async (to, ...rest) => {
      const t = this.here.getStore();
      if (!t || t.over || t.walking) return plain.call(h, to, ...rest); // a walk within a walk is part of it
      t.walking = to;
      try {
        const no = (t.anyway ? undefined : await this.heldBack(t, to)) ?? (await this.facts(t).then(async (f) => { if (!f) return undefined; await this.sift(f, [to]); return this.leash(t, f, to); }));
        if (no) { this.refused(t, to, no); return { ok: false, reason: no }; }
        await this.start(t, to);
        const r = await plain.call(h, to, ...rest);
        if ((r as { ok?: boolean } | undefined)?.ok) { this.arrived(t.kind, to); t.turned = undefined; await this.served(to); }
        return r;
      } finally { t.walking = undefined; }
    };
  }

  private write(name: string, t: Trip, more: Record<string, string | number>): void {
    const target = t.targets.at(-1);
    this.o.tracer.startSpan(name, { attributes: { 'swarm.agent': this.o.agent, 'swarm.trip': t.kind, 'swarm.trip_reason': t.pressed ?? REASONS[t.kind] ?? t.kind,
      ...(t.start ? { 'swarm.trip_from': at(t.start) } : {}), ...(target ? { 'swarm.trip_target': at(target) } : {}), ...more } }).end();
  }
  private async start(t: Trip, to: Pos): Promise<void> {
    if (!t.targets.length) t.start = (await this.o.read?.().catch(() => undefined))?.position;
    t.targets.push({ x: to.x, y: to.y });
    if (t.targets.length === 1) this.write('coded_trip_start', t, {});
  }

  /** What ends a trip from outside. */
  private async watch(t: Trip): Promise<'takeover' | 'alarm' | undefined> {
    const now = await this.o.orders?.().catch(() => undefined);
    if (now && !t.orders) t.orders = new Set(now);
    if (this.o.held?.()) return undefined;
    if (now?.some((x) => !t.orders!.has(x)) && await this.safeGround()) { t.order = true; return 'takeover'; }
    const to = t.walking, no = to && !t.anyway && t.targets.length ? await this.barred(to, false) : undefined; // never the map: a walk or a fight is under way
    if (!no) return undefined;
    t.stopped = no.replace(/^not walked to/, 'turned back on the way to');
    if (t.walking === to && /^[^:]*: an attack /.test(no)) t.turned = to;
    return 'alarm';
  }

  /** Runs one trip. Errors of the work are recorded and passed on. alone: no upkeep span tells of it, so work without a walk leaves its record too. */
  async run<T>(kind: string, work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal, alone = false): Promise<TripEnd<T>> {
    const t: Trip = { kind, delivers: 0, from: this.now(), targets: [], order: false, over: false, ...(ARMING.has(kind) ? { anyway: true } : {}) };
    const c = await this.here.run(t, () => stoppable(work, { hands: this.o.hands, limitMs: LIMIT_MS, watch: () => this.watch(t), ...(signal ? { signals: [signal] } : {}) }));
    t.over = true;
    if (t.turned) this.turnedBack(kind, t.turned);
    const own = t.order || t.stopped !== undefined, seconds = Math.round((this.now() - t.from) / 1000);
    const dead = t.targets.length > 0 && (await this.o.read?.().catch(() => undefined))?.health === null;
    const ended = dead ? 'the body died' : t.order ? 'ended by a new order' : t.stopped ?? (c.why ? `stopped: ${STOP_WORDS[c.why]}`
      : c.error !== undefined ? `failed: ${(c.error instanceof Error ? c.error.message : String(c.error)).slice(0, 200)}` : t.barred ?? 'done');
    const more = { 'swarm.trip_seconds': seconds, 'swarm.trip_ended': ended, 'swarm.trip_targets': t.targets.slice(0, 12).map(at).join('; '), 'swarm.trip_result': said(c.value) };
    const told = alone && !t.barred && (c.value !== undefined || c.error !== undefined || seconds >= 2);
    if (t.targets.length || told) this.write('coded_trip', t, more);
    else if (t.barred && this.now() - (this.told.get(`${kind} ${t.barred.split(':')[0]}`) ?? -Infinity) >= TOLD_MS) {
      this.told.set(`${kind} ${t.barred.split(':')[0]}`, this.now());
      this.write('coded_trip', t, more);
    }
    if (c.error !== undefined && !(own && c.error instanceof Cancelled)) throw c.error;
    const went = t.targets.length ? `walked to ${t.targets.slice(0, 4).map(at).join('; ')}${t.targets.length > 4 ? ` and ${t.targets.length - 4} more` : ''} (${ended})` : t.barred;
    const left = t.far && !alone ? this.leftLine(t.far) : undefined;
    return { ...(c.value === undefined ? {} : { value: c.value }), order: t.order, ...(went ? { went } : {}), ...(left ? { left } : {}) };
  }
}
