// Defend a place: walk there, hold the game's shoot-enemy control (with the mouse by the body, see aim.ts) while enemies are on screen,
// step back when hurt. The key is released on every exit.
import type { Bridge } from '../bridge.ts';
import { Cancelled, cleanup, rest, stoppable } from '../cancel.ts';
import { MAX_HALF, readCombat, type Combat, type Enemy } from '../combat.ts';
import { hovered, type Pos } from '../senses.ts';
import { KEEP_TILES, planRoute, routeArea, SHORT_TILES, withKeep, type Area } from '../safe-route.ts';
import { readThreats } from '../threats.ts';
import { roundAcid, inWay, acidAt, cover, reaching, wayOut, WORM_CLEAR, type Worm } from '../danger.ts';
import { MAX_NOTCHES, readScreen, SEE_HALF, type Screen } from './clear-nest.ts';
import { capacity, closeCount, giveUpBelow, isWorm, moves, noteSeen, noteWorms, offWay, pickRefuge, retreatBelow, spot, TURRET_WORTH, weigh, without, type FellBack, type Memo, type Refuge } from '../refuge.ts';
import { aimShot, type AimHands } from './aim.ts';

export const FIGHT = { name: 'fight', version: 6 };
export const MAX_FIGHT_SECONDS = 150;
export const ARRIVE_TILES = 15;
export const CLOSE_TILES = 13; // a pistol reaches 15
export const QUIET_MS = 3000;
/** A fight starts by loading a gun that holds fewer magazines than this, when the bag has some. */
export const LOAD_BELOW = 10;
const LOAD_MS = 10_000;
/** The fight zooms out until the screen shows this far up and down: a crowd is seen well before a spitter (13 tiles) reaches. */
export const FIGHT_SEE = 28;
/** Out of reach of a crowd with nowhere to go: no enemy nearer than this. */
export const STAND_OFF = 32;
/** A gun turret shoots this far. An enemy farther from the turrets that has not come nearer for IGNORE_MS is left alone. */
export const TURRET_RANGE = 18, IGNORE_MS = 10_000;
/** Behind turrets: one with fewer magazines than this, within reach of where the body stands, is filled up to FILL_TO. */
export const FILL_BELOW = 5, FILL_TO = 10, FILL_REACH = 9;
/** A turret's ammunition is looked at again no sooner than this. */
const TURRET_LOOK_MS = 5000;
/** Behind turrets a crowd may still be on its way: this long with none on screen ends it. */
export const HOLD_QUIET_MS = 8000;
/** Turrets that cannot hold what comes: stand this far behind them, out of sight of what fights them. */
export const DEEP_BEHIND = 70;
/** Health lost this near to the end: something still hits, so the fight does not report success. */
export const STILL_LOSING_MS = 2000;
const ZOOM_WAIT_MS = 100, ZOOM_WAITS = 10;
/** On the way out of a crowd the gun is silent (shooting slows the walk) until they are this near. */
export const BITING_TILES = 3;
/** Running with nowhere to go, it shoots once they are this near. */
const CHASED_TILES = 8;
/** Worms and nests nearer than this keep the fight going; further ones are left alone. */
export const NEST_TILES = 18;
const HOP_MS = 1500;
/** At its post: this near to it. */
const POST_TILES = 3;
/** Not moved and nothing hurt for this long with an enemy there: another side of it is tried. */
export const STALL_MS = 3000;
/** A walk long enough for the walker to get stuck (1.5 s) and plan a way round what is in the way. */
const ROUND_MS = 6000;
/** The long way to the place the fight was asked for. */
const FAR_MS = 30_000;
/** A place over SHORT_TILES off is first walked to as any long walk (round known nests, safe-route.ts), until this near. */
export const APPROACH_TILES = 40;
/** Time for that walk, on top of the fight's own: all of one call's far legs together. */
export const APPROACH_MS = 110_000;
/** Said to the walk, which takes the straight way when the way round does not fit: never for time. APPROACH_MS cuts it. */
const JOURNEY_MS = 600_000;
/** The notes of a journey that the result repeats. */
const PASSED = /there was no other way: it passes within \d+ tiles of a nest or worm, keeping \d+|(?:found no way round, walked the plain way: )?the way passes a nest at -?\d+,-?\d+(?: \(\d+ tiles off\))?(?:: no time to go round)?|nests could not be read \(.*?\): the way may pass them/g;
/** A journey that stopped before a nest it cannot go round (player.ts travel). */
const REFUSED = /^no way round .* was found, and the walk does not pass it/;
/** On a far walk the place is looked at again this often; a look stops the walk for some seconds. */
export const WAY_LOOK_MS = 10_000;
/** The nests on the map are read again for the next far leg when the last read is older than this. */
const NESTS_MS = 10_000;
/** Stepping back in or after a far fight goes no farther than this from where it began. */
export const STEP_BACK_TILES = 40;
/** What stands this near a known nest off the way, and not near the body, is at home there: a far walk going round does not weigh it. */
const HOME_TILES = 20;
/** The way walked to a far place is kept as points this far apart. */
const TRAIL_TILES = 4;
const SIDE_TILES = 7;
const SIDES = [{ name: 'east', x: 1, y: 0 }, { name: 'south', x: 0, y: 1 }, { name: 'west', x: -1, y: 0 }, { name: 'north', x: 0, y: -1 }];
/** A lone small enemy this near at the end of the time is reported as what could not be hit. */
const LONE_TILES = 20;
/** Below this share of health, and falling, the body goes behind own turrets; it stays until HEALED or quiet. */
export const HURT_BELOW = 0.45, HEALED = 0.8;
/** No fall back for low health this soon after any fall back, over all fights of a player: it does not walk to and fro. */
export const FALL_BACK_EVERY_MS = 15_000;
/** Health lost this recently counts as falling. */
const FALLING_MS = 3000;
/** On the way to the place, this share of health, and falling, turns the body back. */
export const TURN_BACK_BELOW = 0.5;
/** This near the turret or start it turned back to, it is there. */
const BACK_TILES = 4;
/** Back there, only an enemy this near, or one coming nearer, keeps the fight from ending. */
export const HUNTED_TILES = 25;
/** An enemy this much nearer than at the last look, the body standing, is coming. */
const COMING_TILES = 0.7;
/** Back there, an enemy out of the gun's reach that has not come nearer for this long no longer keeps the fight from ending. */
export const IDLE_MS = 5000;
const gunReach = (gun: string | null) => gun === 'submachine-gun' ? 18 : 15;
/** Legs at most to get out of a worm's reach or off acid, per fight. */
const WAY_OUT_LEGS = 12;
const fellAt = new WeakMap<object, number>();
/** While falling back the screen is read at least this often, also in the middle of a long walk around something. */
const CHECK_MS = 500;
/** A badly hurt body keeps shooting while it backs off from anything that moves and is this near. */
export const FOLLOW_TILES = 15;
/** The game's shoot-enemy control: Space (measured on 2.1.28; C is shoot-selected, which fires only at the entity under the mouse). */
export const SHOOT_KEY = 'Space';
export const MAGAZINE_HINT = 'firearm-magazine is 4 iron plates, crafted by hand (craft)';

export type FightHands = AimHands & {
  bridge: Bridge; name: string;
  key(control: string, down: boolean): Promise<void>;
  tap(key: string): Promise<void>;
  walkTo(target: Pos, tolerance?: number, timeoutMs?: number, detours?: number, round?: boolean): Promise<{ ok: boolean; interrupted?: string; reason?: string; note?: string }>;
  closeMap(): Promise<unknown>;
  closeGui(): Promise<unknown>;
  releaseAll(): Promise<void>;
  /** Mouse wheel: negative zooms out. */
  wheel(notches: number): Promise<unknown>;
  /** For filling turrets from behind them; without these none is filled. */
  hover?(world: Pos): Promise<unknown>;
  insertInto?(e: { name: string; position: Pos }, item: string, count?: number): Promise<unknown>;
  /** Fills the gun in hand from the bag; without it the fight starts with what the gun holds. */
  loadGun?(item?: string): Promise<unknown>;
};
export type FightOptions = {
  target: Pos; maxSeconds: number; signal?: AbortSignal;
  /** Loaded gun turrets this player saw earlier (kept over restarts by the caller), with the game tick of the sight. */
  known?: (Pos & { tick: number })[];
  /** Worms the team knows, also off this screen: with them it stands and walks nowhere within WORM_CLEAR tiles of their reach. */
  worms?: Worm[];
  /** Only enemies within this many tiles of where the fight began count: self-defence does not chase. */
  leash?: number;
  /** Where to fight from (behind loaded turrets): it goes there and closes in on nothing from it. */
  post?: Pos;
  read?: () => Promise<Combat>; now?: () => number; sleep?: (ms: number) => Promise<void>;
  /** Every read of the screen, with the acid seen: for what is told of a death. */
  onLook?: (c: Combat, acid: Pos[]) => void;
  /** What is under the mouse: for a turret's magazines. */
  hovered?: () => Promise<{ name: string; ammo?: { count: number }[] } | null | undefined>;
  /** Worms and acid on screen; the default is the turret creep's read. */
  screen?: () => Promise<Screen>;
  /** Before the walk to a place off the screen and every WAY_LOOK_MS of it, the hands free: a look at the place on the map. A text: no need to go, and why. */
  needless?: () => Promise<string | undefined>;
  /** Asked before such a look and all the time on the way: false, and the walk goes on without one (damage arrives there, or the map shows nothing of it). */
  mayLook?: () => boolean;
  /** Nests and worms the map shows in this area, for a far fight; the default is the read of any long walk. */
  nests?: (area: Area) => Promise<Pos[]>;
};
export type FightResult = {
  ok: boolean; reason: string;
  /** Most of each kind on screen at once. */
  enemies_seen: Record<string, number>;
  enemies_left: number; health: number | null; max_health: number; magazines_left: number;
  /** Put into turrets from behind them. */
  magazines_given?: number;
  /** From the alerts since a minute before the start. */
  destroyed: { name: string; x: number; y: number }[];
  /** Too many came for one gun: where the body went. */
  fell_back?: FellBack;
  /** Hurt on the way: it went back to this turret or to where it started, and did not reach the place. */
  turned_back?: Pos;
  /** The body was in this worm's reach, or the place to go to is. */
  worm?: Worm;
  /** It stood on acid and left it. */
  acid?: boolean;
  /** What kept the gun from an enemy, or the body from walking, before another side was tried. */
  blocked?: string;
  /** Why worms and acid on screen could not be read. */
  unread?: string;
};

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const round = (n: number) => Math.round(n * 10) / 10;
/** What counts as an enemy to fight: anything that moves, and worms or nests close enough to hit. */
export const threatening = (e: Enemy[]): Enemy[] => e.filter((x) => (x.kind !== 'turret' && x.kind !== 'unit-spawner') || x.distance <= NEST_TILES);

/** Where to step when hurt: to an own turret that lies away from the enemy, else straight away from it. */
export function retreatPoint(at: Pos, enemy: Pos, turrets: Pos[], step = 6): Pos {
  const safe = turrets.filter((t) => dist(t, enemy) > dist(at, enemy) + 1 && dist(t, at) > 2).sort((a, b) => dist(a, at) - dist(b, at))[0];
  const to = safe ?? { x: 2 * at.x - enemy.x, y: 2 * at.y - enemy.y };
  const d = dist(at, to) || 1;
  return { x: round(at.x + (to.x - at.x) / d * step), y: round(at.y + (to.y - at.y) / d * step) };
}

/** Does the straight way keep out of the KEEP_TILES of every nest? Out of one that already holds the start: it goes no nearer. */
export const keepsOff = (from: Pos, to: Pos, nests: Pos[]): boolean => nests.every((n) => offWay(from, to, n) >= Math.min(KEEP_TILES, dist(from, n)) - 0.5);

/** Where a far fight steps back to, at most `most` tiles off: away from every enemy, off the nests, out of reach of worms, and
 *  rather to where it came from. undefined: there is no such place. */
export function stepBack(at: Pos, most: number, o: { came?: Pos; enemies: Pos[]; nests: Pos[]; worms: Worm[]; allowed?: (p: Pos) => boolean }): Pos | undefined {
  const near = [...o.enemies].sort((a, b) => dist(a, at) - dist(b, at))[0];
  const good = (p: Pos) => keepsOff(at, p, o.nests) && (o.allowed?.(p) ?? true) && !inWay(at, p, o.worms.filter((w) => !reaching(at, [w])))
    && o.enemies.every((e) => offWay(at, p, e) >= KEEP_TILES || (dist(p, e) > dist(at, e) && offWay(at, p, e) >= dist(at, e) - 1));
  if (o.came && dist(at, o.came) > 1 && dist(at, o.came) <= most && good(o.came)) return { x: round(o.came.x), y: round(o.came.y) };
  const lead = o.came && dist(at, o.came) > 1 ? o.came : near ? { x: 2 * at.x - near.x, y: 2 * at.y - near.y } : undefined;
  if (!lead) return undefined;
  const first = Math.atan2(lead.y - at.y, lead.x - at.x), foe = near && Math.atan2(at.y - near.y, at.x - near.x);
  for (const tiles of [1, 0.75, 0.5, 0.25].map((k) => most * k)) {
    const best = Array.from({ length: 24 }, (_, i) => first + (i * Math.PI) / 12).map((a) => {
      const to = { x: round(at.x + Math.cos(a) * tiles), y: round(at.y + Math.sin(a) * tiles) };
      const nearer = Math.max(0, ...o.nests.filter((n) => dist(n, at) <= KEEP_TILES + STEP_BACK_TILES).map((n) => dist(n, at) - dist(n, to)));
      return { to, score: Math.cos(a - first) + (foe === undefined ? 0 : Math.cos(a - foe)) - nearer / tiles };
    }).filter((p) => good(p.to)).sort((a, b) => b.score - a.score)[0];
    if (best) return best.to;
  }
  return undefined;
}

/** Why the character cannot shoot; undefined when it can. */
export function unarmed(c: Combat): string | undefined {
  if (c.health === null) return 'you have no character (dead or not in the game yet)';
  if (c.loadedSlot !== null) return undefined;
  if (!c.gun) return `no gun in your weapon slot: you need a gun (a pistol or submachine gun) with magazines; ${MAGAZINE_HINT}`;
  return `your ${c.gun} has no ammunition${c.spare ? ` (${c.spare} magazines are in your bag, not in the ammunition slot: one crafted now lands in the slot)` : ''}: ${MAGAZINE_HINT}`;
}

/** How many wheel notches the screen is zoomed out by us. */
type Zoom = { notches: number };

/** Zooms out, a notch at a time, until enemies FIGHT_SEE tiles up and down are on the screen. A sent notch counts until a read
 *  shows that it changed nothing: after a failed read it is undone too. */
async function zoomOut(h: FightHands, c: Combat, read: () => Promise<Combat>, sleep: (ms: number) => Promise<void>, z: Zoom, aiming = false, seen?: (c: Combat) => Promise<void>): Promise<Combat> {
  if (!c.half || c.half.y >= FIGHT_SEE) return c;
  if (!aiming) { // over the world: over the minimap the wheel zooms that. An aiming mouse is over the world already.
    const v = await h.view();
    await h.moveMouse(h.toScreen(v.position, v));
  }
  for (let n = 0; n < MAX_NOTCHES && c.half && c.half.y < FIGHT_SEE; n++) {
    const was: number = c.half.y;
    await h.wheel(-1);
    z.notches++;
    for (let i = 0; i < ZOOM_WAITS && c.half && c.half.y <= was; i++) { await sleep(ZOOM_WAIT_MS); c = await read(); await seen?.(c); }
    if (c.half && c.half.y <= was) { z.notches--; break; } // the zoom does not move
  }
  return c;
}

/** Puts the player's zoom back; returns why it could not. */
async function zoomBack(h: FightHands, z: Zoom, sleep: (ms: number) => Promise<void>): Promise<string | undefined> {
  if (!z.notches) return undefined;
  let why: string | undefined;
  await cleanup(async () => {
    await h.closeMap().catch(() => {}); // an open window would take the wheel
    await h.closeGui().catch(() => {});
    try { await h.wheel(z.notches); await sleep(ZOOM_WAIT_MS); } catch (e) { why = `the screen is still zoomed out: ${(e as Error).message}`; }
  });
  return why;
}

/** A far look that found something to shoot leaves its zoom to the fight that follows at once: one zoom, not out, in, out.
 *  If no fight has taken it after HAND_ON_MS (a stop came between), it is put back. */
const handedOn = new WeakMap<object, Zoom>();
export const HAND_ON_MS = 1000;

/** One look with the screen zoomed out as in a fight: what hurts from off the screen. The zoom is put back, unless the gun is
 *  loaded and something that moves is there: the caller then fights at once, and that fight puts it back. Throws when it cannot
 *  look or cannot put the zoom back. */
export async function farLook(h: FightHands, read: () => Promise<Combat> = () => readCombat(h.bridge, h.name), sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<Combat> {
  const z: Zoom = { notches: 0 };
  let c: Combat, stillOut: string | undefined, keep = false;
  try {
    await h.closeMap();
    await h.closeGui();
    c = await zoomOut(h, await read(), read, sleep, z);
    keep = !unarmed(c) && c.enemies.some(moves);
  } finally {
    if (keep) {
      const key = h.bridge ?? h;
      handedOn.set(key, z);
      setTimeout(() => { if (handedOn.get(key) === z) { handedOn.delete(key); void zoomBack(h, z, sleep); } }, HAND_ON_MS);
    } else stillOut = await zoomBack(h, z, sleep);
  }
  if (stillOut) throw new Error(stillOut);
  return c;
}

export async function fight(h: FightHands, o: FightOptions): Promise<FightResult> {
  const read = o.read ?? (() => readCombat(h.bridge, h.name));
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const seen: Record<string, number> = {};
  let last: Combat | undefined, startTick = 0, held = false, reason = '', ok = false;
  let aimed: string | undefined;
  /** `at`: the enemy to shoot; the mouse follows it. */
  const hold = async (down: boolean, at?: Pos) => {
    if (down) aimed = await aimShot(h, last?.position, at, held ? aimed : undefined);
    if (down === held) return;
    held = true; // until the release has gone through
    await h.key(SHOOT_KEY, down);
    held = down;
  };
  const lookedAt = new Map<string, number>(); // turrets whose magazines were looked at
  let given = 0;
  /** Looks at the nearest turret in reach that is due, and fills it when low. It never walks, so never in front of them. */
  const fill = async (c: Combat): Promise<boolean> => {
    if (!h.hover || !h.insertInto || c.magazines + c.spare <= 1) return false;
    const t = c.turrets.filter((t) => !t.laser && dist(t, c.position) <= FILL_REACH && now() - (lookedAt.get(spot(t)) ?? -Infinity) >= TURRET_LOOK_MS)
      .sort((a, b) => dist(a, c.position) - dist(b, c.position))[0];
    if (!t) return false;
    lookedAt.set(spot(t), now());
    await hold(false);
    aimed = undefined; // the mouse leaves the body
    let count = 0;
    if (t.loaded !== false) {
      await h.hover(t);
      const seen = await (o.hovered ?? (() => hovered(h.bridge, h.name)))();
      if (seen?.name !== 'gun-turret') return true;
      count = seen.ammo?.[0]?.count ?? 0;
    }
    if (count < FILL_BELOW) {
      const r = await stoppable(() => h.insertInto!({ name: 'gun-turret', position: { x: t.x, y: t.y } }, c.ammo ?? 'firearm-magazine', FILL_TO - count),
        { hands: { releaseAll: () => h.releaseAll() }, limitMs: 10_000, signals: o.signal ? [o.signal] : [] });
      if (r.error && !(r.error instanceof Cancelled)) throw r.error;
      given += Number((r.value as { moved?: number } | undefined)?.moved) || 0;
    }
    return true;
  };
  let fell: FellBack | undefined, refuge: Refuge | undefined;
  const bad = new Set<string>(); // turrets and places given up in this fight
  const memo = {}; // for a read that is not readCombat (which remembers by the bridge itself)
  let inSight: ((p: Pos) => boolean) | undefined; // whether a place was on the screen at the last read
  const known = () => noteSeen(h.bridge ?? memo, last!, inSight);
  const owner: object = h.bridge ?? memo;
  const screen = o.screen ?? (() => readScreen(h.bridge, h.name));
  let worms: Worm[] = [], acid: Pos[] = [], fallingUntil = -Infinity, lostAt = -Infinity, before: number | null = null;
  let wormHit: Worm | undefined, acidHit = false, unread: string | undefined;
  let inReach = false; // of the movers last seen
  const allDead = (x: Combat) => inReach && !threatening(x.enemies).length;
  const won = (x: Combat) => `every enemy is dead${x.health !== null && x.health < HURT_BELOW * x.maxHealth ? `; your health is low (${Math.round(x.health)} of ${x.maxHealth}), it comes back by itself` : ''}`;
  const clear = o.worms ? WORM_CLEAR : 1; // tiles kept beyond a worm's range
  /** The same, but one that stands inside that margin already may walk out of it. */
  const clearFrom = (at: Pos) => (reaching(at, worms, clear) ? 1 : clear);
  const look = async () => {
    last = await read();
    inSight = undefined;
    if (known().turrets.size) { // only a remembered turret can be missed
      const v = await h.view();
      if (v.render_mode === 'game') {
        const mid = h.toScreen(v.position, v), tile = h.toScreen({ x: v.position.x + 1, y: v.position.y }, v).x - mid.x;
        inSight = (p) => {
          const q = h.toScreen(p, v); // a tile inside the edge, and no further than the read looks
          return Math.abs(q.x - mid.x) <= mid.x - tile && Math.abs(q.y - mid.y) <= mid.y - tile && Math.abs(p.x - v.position.x) < MAX_HALF.x - 1 && Math.abs(p.y - v.position.y) < MAX_HALF.y - 1;
        };
        known();
      }
    }
    if (before !== null && last.health !== null && last.health < before - 0.5) { lostAt = now(); fallingUntil = lostAt + FALLING_MS; }
    before = last.health;
    // All that moved was in the gun's reach and on the screen at its last sight: gone from there, it is dead, not left behind.
    const movers = last.enemies.filter(moves), reach = Math.min(gunReach(last.gun), last.half?.y ?? Infinity);
    if (movers.length) inReach = movers.every((e) => e.distance <= reach);
    for (const e of last.enemies) seen[e.name] = Math.max(seen[e.name] ?? 0, e.count);
    const sighted = last.enemies.filter(isWorm).map((e) => ({ ...e.nearest, name: e.name }));
    worms = noteWorms(owner, sighted);
    // Acid does not show in the combat read: looked for while health falls, a worm is in sight or acid was there.
    // A remembered worm near enough to be on screen is looked for: it may be dead.
    if (sighted.length || acid.length || now() < fallingUntil || last.enemies.some((e) => e.name.includes('spitter')) || worms.some((w) => dist(w, last!.position) < SEE_HALF)) {
      try {
        const s = await screen();
        worms = noteWorms(owner, s.nests.filter((n) => n.worm), s.box);
        acid = s.acid;
      } catch (e) { unread = (e as Error).message; acid = []; }
    }
    o.onLook?.(last, acid);
    return last;
  };
  const passed = new Set<string>(); // what the far walks said about nests on the way
  /** One leg of the way back. A walk around something takes many seconds, so the screen is read and the gun handled meanwhile;
   *  death, the end of the time or a stop of the call end the walk. */
  const walk = async (to: Pos, shootWithin: number, end: number, tolerance = 1, ms = HOP_MS, long: boolean | 'journey' = false, until?: (x: Combat) => boolean) => {
    let why: string | undefined;
    const stop = new AbortController();
    let done = false;
    const walking = stoppable(() => long === 'journey' ? h.walkTo(to, tolerance, ms) : h.walkTo(to, tolerance, ms, 4, long), { hands: { releaseAll: () => h.releaseAll() }, limitMs: MAX_FIGHT_SECONDS * 1000, signals: o.signal ? [stop.signal, o.signal] : [stop.signal] })
      .then((r) => { done = true; return r; });
    try {
      for (;;) {
        const wait = new AbortController();
        await Promise.race([walking, rest(CHECK_MS, wait.signal)]);
        wait.abort();
        if (done) break;
        const x = await look();
        if (x.health === null || now() >= end || o.signal?.aborted || until?.(x)) break;
        const m = x.enemies.find(moves);
        await hold(!!m && m.distance <= shootWithin, m?.nearest);
      }
    } finally {
      const cut = !done;
      if (cut) stop.abort(new Cancelled('takeover'));
      const r = await walking;
      if (cut) await hold(false); // the stopped walk may have let go of every key
      if (r.error && !(r.error instanceof Cancelled)) throw r.error;
      if (r.value && !r.value.ok && !r.value.interrupted) why = r.value.reason;
      // A journey says which nest it passed (player.ts travel), also when it was cut short here.
      const said = long === 'journey' && r.value ? (r.value.ok ? r.value.note : r.value.reason) : undefined;
      for (const m of said?.match(PASSED) ?? []) passed.add(m);
    }
    return why;
  };
  const zoomed: Zoom = handedOn.get(h.bridge ?? h) ?? { notches: 0 };
  handedOn.delete(h.bridge ?? h);
  let ended = 0;
  const trail: Pos[] = [];
  let anchor: Pos | undefined; // of a far fight: the way it walked there, and where it began to step back
  let farFight = false, said = false; // said: the end already tells how to go on, or nothing is known of where the body is
  let blocked: string | undefined, sides = 0;
  let stall: { at: Pos; hp: number; since: number } | undefined;
  let back: Pos | undefined, backStuck = 0;
  let escape: Pos | undefined, escapeFrom: Pos | undefined, legs = 0, still = 0;
  try {
    await h.closeMap(); // with the map open neither the health nor the enemies can be read
    for (const t of o.known ?? []) noteSeen(owner, { tick: t.tick, turrets: [{ x: t.x, y: t.y, loaded: true }] });
    if (o.worms?.length) noteWorms(owner, o.worms);
    let c = await look();
    startTick = c.tick;
    const start = c.position;
    // A fight that began far off leaves alone what stands about on the way: only what is by the place, or comes at the body.
    const wasFar = o.leash === undefined && dist(start, o.target) > SHORT_TILES;
    farFight = wasFar;
    let onMap: Pos[] = [], readAt = -Infinity;
    const spawners = new Map<string, Pos>(); // seen on the screen
    const nests = (): Pos[] => {
      for (const e of last!.enemies) if (e.kind === 'unit-spawner') spawners.set(spot(e.nearest), e.nearest);
      return [...onMap, ...spawners.values(), ...worms];
    };
    const readNests = async () => {
      if (now() - readAt < NESTS_MS) return;
      const a = routeArea(c.position, o.target);
      try {
        onMap = await (o.nests ? o.nests(a) : readThreats(h.bridge, h.name, { left_top: { x: a.x0, y: a.y0 }, right_bottom: { x: a.x1, y: a.y1 } }).then((r) => r.nests));
      } catch (e) { passed.add(`nests could not be read (${(e as Error).message}): the way may pass them`); } // those read before still count
      readAt = now();
    };
    /** In a far fight: less what is at home at a nest off the way. The walk goes round that nest. */
    const weighed = (x: Combat) => {
      if (!wasFar) return weigh(x, o.target);
      const homes = nests();
      return weigh({ position: x.position, enemies: x.enemies.filter((e) => e.distance <= HUNTED_TILES || dist(e.nearest, o.target) <= KEEP_TILES || !homes.some((n) => dist(n, e.nearest) <= HOME_TILES)) }, o.target);
    };
    const outweighed = (x: Combat) => weighed(x).worth > capacity(x);
    /** May a step back end there? In a far fight: not far from where it began, and off the nests. */
    const okTo = (p: Pos) => !wasFar || (dist(anchor ??= c.position, p) <= STEP_BACK_TILES && keepsOff(c.position, p, nests()));
    /** May it go behind this turret? The 40 tiles count to the turret, and turrets by the place it defends are good also near a nest. */
    const okTurret = (t: Pos) => okTo(t) || dist(t, o.target) <= KEEP_TILES;
    const backOff = (tiles: number) => {
      anchor ??= c.position;
      const came = trail.findLast((p) => dist(p, c.position) >= tiles) ?? trail[0];
      return stepBack(c.position, tiles, { came, nests: nests(), worms, allowed: okTo, enemies: c.enemies.filter(moves).flatMap((e) => [e.nearest, ...(e.groups ?? []).map((g) => ({ x: g.x, y: g.y }))]) });
    };
    /** One step of a hurt body; undefined: there is nowhere better than here. */
    const retreat = (enemy: Pos, step = 6): Pos | undefined => {
      const plain = retreatPoint(c.position, enemy, c.turrets, step);
      return !wasFar || (c.turrets.length && okTo(plain)) ? plain : backOff(step);
    };
    const refugeFrom = (enemy: Pos, m: Memo | undefined, attacked?: Pos): Refuge => {
      if (!wasFar) return pickRefuge(c, enemy, m, attacked);
      const only = <T extends Pos>(all: Map<string, T>, ok: (p: Pos) => boolean) => new Map([...all].filter(([, p]) => ok(p)));
      const r = pickRefuge(c, enemy, m && { turrets: only(m.turrets, okTurret), friends: only(m.friends, okTo) }, attacked);
      return r.kind !== 'away' ? r : { kind: 'away', to: backOff(15) ?? c.position, turrets: [] };
    };
    const foesOf = (x: Combat) => threatening(x.enemies).filter((e) => !isWorm(e)).filter((e) => o.leash === undefined || (e.kind !== 'turret' && e.kind !== 'unit-spawner' && dist(e.nearest, start) <= o.leash))
      .filter((e) => !wasFar || dist(e.nearest, o.target) <= KEEP_TILES || (moves(e) && e.distance <= HUNTED_TILES));
    const lowGun = (x: Combat) => !!h.loadGun && x.health !== null && !!x.gun && x.magazines < LOAD_BELOW && x.spare > 0;
    const inRange = (x: Combat) => foesOf(x).some((e) => e.distance <= gunReach(x.gun));
    const load = async () => {
      owed = false;
      await hold(false);
      aimed = undefined; // the mouse goes to the ammunition slot
      await h.closeGui();
      const r = await stoppable(() => h.loadGun!(c.ammo ?? undefined), { hands: { releaseAll: () => h.releaseAll() }, limitMs: LOAD_MS, signals: o.signal ? [o.signal] : [] });
      if (r.error && !(r.error instanceof Cancelled)) blocked = `your gun was not loaded: ${(r.error as Error).message}`;
      c = await look();
    };
    // A low gun is loaded from the bag: at once when it is empty or no enemy is in range, else at the next pause (loading under
    // attack costs more health than it saves). A gun that runs dry is loaded then.
    let owed = false, unfillable = false;
    if (lowGun(c)) {
      if (c.loadedSlot !== null && inRange(c)) owed = true;
      else await load();
    }
    const why = unarmed(c);
    if (why) reason = why;
    else {
      await h.closeGui();
      for (let i = 0; i < 2 && c.selectedSlot !== c.loadedSlot && !(c.gun && c.magazines); i++) { await h.tap('Tab'); await sleep(200); c = await look(); }
      // What is there now is shot at once: the zoom takes a second, and they bite meanwhile. The aim follows each step of it.
      const first = foesOf(c)[0];
      if (first) await hold(true, first.nearest);
      c = await zoomOut(h, c, look, sleep, zoomed, held, async (x) => {
        const foe = foesOf(x)[0]; // also one that only now comes onto the screen
        if (!held && !foe) return;
        aimed = undefined; // the zoom moved what is under the mouse
        await hold(true, foe?.nearest);
      });
      if (wasFar) await readNests();
      let end = now() + Math.min(o.maxSeconds, MAX_FIGHT_SECONDS) * 1000;
      let approached = 0; // time spent on the far walk: not the fight's
      let placeAt = -Infinity; // when the place was last looked at
      const lookDue = () => !!o.needless && now() - placeAt >= WAY_LOOK_MS && (o.mayLook?.() ?? true);
      const far = (p: Pos) => wasFar && dist(p, o.target) > SHORT_TILES;
      const stillAway = (p: Pos) => `the place at ${round(o.target.x)}, ${round(o.target.y)} is still ${Math.round(dist(p, o.target))} tiles away: call fight again to go on`;
      let quiet: number | undefined, stuck = 0, from: Pos | undefined;
      let seenAt: { at: Pos; distance: number } | undefined; // the nearest mover at the last look
      let closing: { distance: number; since: number } | undefined; // back there: how near a mover has come, and since when no nearer
      let came: { distance: number; since: number } | undefined; // the same, to the turrets it stands behind
      for (;;) {
        if (o.signal?.aborted) { const s = o.signal.reason as Error | undefined; reason = s instanceof Cancelled ? s.message : `stopped: ${s?.message ?? 'interrupted'}`; break; }
        c = await look();
        if (c.health === null) { reason = 'you died'; break; }
        const dry = c.loadedSlot === null;
        if (lowGun(c) && (dry ? !unfillable : owed && !inRange(c))) {
          await load();
          if (dry && c.loadedSlot === null) unfillable = true; // it did not go in: not tried over and over
          continue;
        }
        if (c.loadedSlot === null && !fell) { reason = `out of ammunition: ${MAGAZINE_HINT}`; break; }
        if (now() >= end) {
          const left = foesOf(c), one = left[0];
          reason = one && left.length === 1 && one.count === 1 && one.name.startsWith('small-') && one.distance <= LONE_TILES
            ? `could not hit the lone ${one.name} at ${round(one.nearest.x)}, ${round(one.nearest.y)}${blocked ? `: ${blocked}` : ''}`
            : far(c.position) && !back && !fell ? `the time is over; ${stillAway(c.position)}` : 'the time is over';
          said = reason.endsWith('call fight again to go on');
          break;
        }
        const foes = foesOf(c), near = foes[0], hurt = c.health / c.maxHealth, crowd = closeCount(c);
        const mover = c.enemies.find(moves);
        const coming = !!mover && !!seenAt && dist(seenAt.at, c.position) < 0.5 && mover.distance < seenAt.distance - COMING_TILES;
        seenAt = mover ? { at: c.position, distance: mover.distance } : undefined;
        const hunter = mover && (mover.distance <= HUNTED_TILES || coming) ? mover : undefined;
        // First out of a worm's reach and off acid.
        const worm = reaching(c.position, worms), puddle = acidAt(c.position, acid);
        if (worm) wormHit = worm;
        if (puddle) acidHit = true;
        if (!escape && (worm || puddle) && legs < WAY_OUT_LEGS) { escape = wayOut(c, worm ?? puddle!, worm, cover(known(), c.position, worms)); escapeFrom = undefined; still = 0; anchor ??= c.position; }
        if (escape) {
          still = escapeFrom && dist(escapeFrom, c.position) < 0.5 ? still + 1 : 0;
          if ((!worm && !puddle && dist(c.position, escape) <= 1.5) || still >= 3 || legs++ >= WAY_OUT_LEGS) escape = undefined;
          else {
            quiet = undefined; escapeFrom = c.position;
            await hold(!!mover && mover.distance <= BITING_TILES, mover?.nearest);
            await walk(escape, BITING_TILES, end);
            continue;
          }
        }
        // Hurt on the way there: back to the nearest own turrets that are not ahead, else to where it started.
        if (!back && !fell && o.leash === undefined && dist(c.position, o.target) > ARRIVE_TILES && hurt < TURN_BACK_BELOW && now() < fallingUntil) {
          const t = [...cover(known(), c.position, worms).turrets.values()].filter((x) => dist(x, o.target) >= dist(c.position, o.target) && okTurret(x))
            .sort((a, b) => dist(a, c.position) - dist(b, c.position))[0];
          back = t ? { x: t.x, y: t.y } : wasFar ? backOff(STEP_BACK_TILES) ?? c.position : start;
          from = undefined; quiet = undefined;
        }
        const low = hurt < HURT_BELOW && now() < fallingUntil;
        const crowded = outweighed(c);
        if (!fell && mover && (crowded || (low && now() - (fellAt.get(owner) ?? -Infinity) >= FALL_BACK_EVERY_MS))) {
          fellAt.set(owner, now());
          refuge = refugeFrom(mover.nearest, low && !crowded ? cover(known(), c.position, worms) : known(), o.target);
          const w = weighed(c);
          fell = { ...(crowded ? { need: Math.min(16, Math.max(4, Math.ceil(w.worth / TURRET_WORTH))) } : { why: 'hurt' as const }), enemies: crowded ? w.count : c.enemies.filter(moves).reduce((n, e) => n + e.count, 0), limit: Math.round(capacity(c)), gun: c.gun, toward: refuge.kind, at: refuge.to, turrets: refuge.turrets.length, reached: false };
          quiet = undefined; stuck = 0; from = undefined;
        }
        if (fell) {
          let r: Refuge = refuge!;
          const m = known();
          const at = (p: Refuge) => dist(c.position, p.to) <= (p.kind === 'teammate' ? 5 : 1.5);
          stuck = r.kind !== 'away' && !at(r) && from && dist(from, c.position) < 0.5 ? stuck + 1 : 0;
          // What it was going to (or stands behind) is no good: emptied, destroyed, gone, or the way to it is blocked.
          // More than these turrets and this player hold: far behind them, where the turrets are what gets attacked.
          if (r.kind === 'turrets' && !fell.why && !fell.short && mover) {
            const holds = r.turrets.length * TURRET_WORTH + capacity(c), worth = weighed(c).worth;
            if (worth > holds) {
              const mid = { x: r.turrets.reduce((n, t) => n + t.x, 0) / r.turrets.length, y: r.turrets.reduce((n, t) => n + t.y, 0) / r.turrets.length };
              const d = dist(mid, mover.nearest) || 1;
              const deep = (tiles: number) => ({ x: round(mid.x + (mid.x - mover.nearest.x) / d * tiles), y: round(mid.y + (mid.y - mover.nearest.y) / d * tiles) });
              r = refuge = { ...r, to: [DEEP_BEHIND, STEP_BACK_TILES, STEP_BACK_TILES / 2].map(deep).find(okTo) ?? r.to };
              fell.short = Math.ceil((worth - holds) / TURRET_WORTH);
              Object.assign(fell, { at: r.to, reached: false });
              stuck = 0; from = undefined;
            }
          }
          const gone = stuck >= 3 || (r.kind === 'turrets'
            ? !r.turrets.some((t) => m.turrets.has(spot(t))) || (at(r) && !fell.short && !c.turrets.some((x) => x.loaded && r.turrets.some((t) => spot(t) === spot(x))))
            : r.kind === 'teammate' && at(r) && !c.friends?.some((f) => dist(f, c.position) <= 10));
          if (gone) for (const t of r.kind === 'turrets' ? r.turrets : [r.to]) bad.add(spot(t));
          if (gone || (r.kind === 'away' && mover)) { // while running, a turret that comes into sight is taken
            const next = refugeFrom(mover?.nearest ?? o.target, without(fell.why ? cover(m, c.position, worms) : m, bad), o.target);
            if (gone || next.kind !== 'away') {
              r = refuge = next;
              Object.assign(fell, { toward: r.kind, at: r.to, turrets: r.turrets.length, reached: false });
              stuck = 0; from = undefined;
            }
          }
          fell.reached ||= r.kind !== 'away' && at(r);
          // Kept out of a crowd with nowhere to go: one far enough off is as good as none.
          const standOff = !fell.why && r.kind === 'away', clear = fell.short ? DEEP_BEHIND : STAND_OFF;
          // One that stands about out of the turrets' reach does not hold the body here.
          let idle = false;
          if (!back && r.kind === 'turrets' && mover) {
            const off = Math.min(...c.enemies.filter(moves).flatMap((e) => r.turrets.map((t) => dist(e.nearest, t))));
            if (!came || off < came.distance - COMING_TILES || off > came.distance + 4) came = { distance: off, since: now() }; // much farther: others
            idle = fell.reached && off > TURRET_RANGE && now() - came.since >= IGNORE_MS;
          } else came = undefined;
          const foe = idle ? undefined : mover;
          if (!(back ? hunter : foe) || (standOff && mover!.distance > clear)) {
            await hold(false);
            quiet ??= now();
            if (now() - quiet >= (!fell.why && r.kind === 'turrets' ? HOLD_QUIET_MS : QUIET_MS)) {
              if (allDead(c)) { ok = true; reason = won(c); break; }
              ok = fell.reached && !fell.short;
              reason = fell.short ? 'the turrets cannot hold them: stayed far behind' : standOff ? 'did not go in: too many for the open and no loaded gun turret known; stayed out of reach' : idle ? 'fell back from a crowd; what is left stays far off' : 'fell back from a crowd; no enemy on screen any more';
              break;
            }
            if (standOff) { await sleep(250); continue; } // far enough: no further
          } else quiet = undefined;
          if (fell.why && fell.reached && hurt >= HEALED) { ok = true; reason = 'fell back when hurt; health is back'; break; }
          if (fell.reached) {
            // Stand behind the turrets (or beside the teammate) and shoot from there, however hurt: there is nowhere better.
            if (r.kind === 'turrets' && !(foe && foe.distance <= BITING_TILES) && await fill(c)) continue;
            if (foe) await hold(true, foe.nearest);
            else await hold(false);
            await sleep(250);
          } else if (r.kind === 'away') {
            if (!mover) { await sleep(250); continue; }
            // The crowd is gone and a few came after: they are faster than the player, so they are shot here.
            if (!fell.why && !outweighed(c) && mover.distance <= gunReach(c.gun)) { await hold(true, mover.nearest); await sleep(250); continue; }
            await hold(mover.distance <= CHASED_TILES, mover.nearest);
            const out = refugeFrom(mover.nearest, undefined).to;
            if (wasFar && dist(out, c.position) < 1) { await hold(true, mover.nearest); await sleep(250); continue; } // nowhere farther: it stands and shoots
            await walk(roundAcid(c.position, out, acid) ?? out, CHASED_TILES, end);
          } else {
            from = c.position;
            await hold(!!mover && mover.distance <= BITING_TILES, mover?.nearest);
            await walk(roundAcid(c.position, r.to, acid) ?? r.to, BITING_TILES, end);
          }
          continue;
        }
        if (hurt < giveUpBelow(crowd)) {
          const follows = c.enemies.find((e) => e.kind !== 'turret' && e.kind !== 'unit-spawner' && e.distance <= FOLLOW_TILES);
          if (follows) { await hold(true, follows.nearest); const to = retreat(follows.nearest, 10); if (to) await h.walkTo(to, 1, HOP_MS, 4, false); else await sleep(250); continue; }
          if (allDead(c)) { ok = true; reason = won(c); break; }
          reason = 'too hurt: gave up and stepped back; health comes back by itself, or come again with turrets or help';
          break;
        }
        if (back) {
          const why = `turned back on the way, hurt: the place at ${round(o.target.x)}, ${round(o.target.y)} was not reached`;
          const turrets = [...without(cover(known(), c.position, worms), bad).turrets.values()].filter(okTurret).sort((a, b) => dist(a, c.position) - dist(b, c.position));
          if (dist(c.position, back) <= BACK_TILES) {
            // Back and still hunted: on to the nearest own turrets, if it is not at some already.
            const on = hunter && turrets[0] && dist(turrets[0], c.position) > BACK_TILES ? turrets[0] : undefined;
            if (on) { back = { x: on.x, y: on.y }; from = undefined; backStuck = 0; continue; }
            if (hunter && (!closing || hunter.distance < closing.distance - COMING_TILES)) closing = { distance: hunter.distance, since: now() };
            const idle = !!hunter && hunter.distance > gunReach(c.gun) && now() - closing!.since >= IDLE_MS;
            if (hunter && !idle) { quiet = undefined; await hold(true, hunter.nearest); await sleep(250); continue; }
            await hold(false);
            quiet ??= now();
            if (now() - quiet >= QUIET_MS) { reason = why; break; }
            await sleep(250);
            continue;
          }
          quiet = undefined; closing = undefined;
          backStuck = from && dist(from, c.position) < 0.5 ? backStuck + 1 : 0;
          if (backStuck >= 3) {
            if (!hunter) { reason = `${why}; the way back is blocked`; break; }
            bad.add(spot(back)); back = c.position; backStuck = 0; // stand here and shoot
            continue;
          }
          from = c.position;
          await hold(!!mover && mover.distance <= CHASED_TILES, mover?.nearest);
          await walk(back, CHASED_TILES, end, BACK_TILES - 1);
          continue;
        }
        if (near) {
          quiet = undefined; stuck = 0; from = undefined;
          await hold(true, near.nearest);
          const short = Math.max(0, 1 - (CLOSE_TILES - 1) / near.distance); // where the step towards it would end
          const into = reaching({ x: c.position.x + (near.nearest.x - c.position.x) * short, y: c.position.y + (near.nearest.y - c.position.y) * short }, worms, clear);
          if (into) wormHit = into;
          const hp = foes.reduce((n, e) => n + (e.hp ?? 0), 0);
          if (!stall || dist(stall.at, c.position) >= 0.5 || hp < stall.hp) stall = { at: c.position, hp, since: now() };
          else stall.hp = hp;
          if (hurt < retreatBelow(crowd)) {
            const to = retreat(near.nearest);
            if (to) await h.walkTo(to, 1, HOP_MS, 4, false); else await sleep(250);
          } else if (o.post) {
            if (near.distance > CLOSE_TILES && dist(c.position, o.post) > POST_TILES) await walk(o.post, POST_TILES, end, POST_TILES - 1, ROUND_MS, false, (x) => (foesOf(x)[0]?.distance ?? 0) <= CLOSE_TILES || outweighed(x));
            else await sleep(250);
          } else if (now() - stall.since >= STALL_MS && !into) {
            // Nothing happens from here: go to another side of it, by a way round if there is one.
            const side = SIDES[sides++ % SIDES.length];
            const to = { x: round(near.nearest.x + side.x * SIDE_TILES), y: round(near.nearest.y + side.y * SIDE_TILES) };
            const why = reaching(to, worms) ? 'a worm reaches it' : await walk(to, CLOSE_TILES, end, 1, ROUND_MS, false, outweighed);
            blocked = `no hit on the ${near.name} from ${round(stall.at.x)}, ${round(stall.at.y)}; tried its ${side.name} side${why ? ` (${why})` : ''}`;
            stall = undefined;
          } else if (near.distance > CLOSE_TILES && !into) {
            anchor = undefined;
            await walk(near.nearest, CLOSE_TILES, end, CLOSE_TILES - 1, ROUND_MS, false, (x) => (foesOf(x)[0]?.distance ?? 0) <= CLOSE_TILES || outweighed(x));
          } else await sleep(250);
          continue;
        }
        stall = undefined;
        await hold(false);
        const there = reaching(o.target, worms, clear);
        if (there && !legs && dist(c.position, o.target) > ARRIVE_TILES) { wormHit = there; reason = 'not walking there: a worm reaches that place'; break; }
        if (!there && dist(c.position, o.target) > ARRIVE_TILES && stuck < 3) {
          const long = far(c.position);
          if (long && approached >= APPROACH_MS) { reason = stillAway(c.position); said = true; break; }
          if (long && lookDue()) {
            const since = now(), no = await o.needless!();
            placeAt = now();
            end += placeAt - since;
            if (no) { ok = true; reason = no; break; }
            from = undefined;
            continue; // the screen is read anew: the map hid it
          }
          if (long) await readNests();
          // The far walk goes round the nests and worms the map and the screen showed; with no way round all of them it is not made.
          const route = long ? planRoute(c.position, o.target, nests()) : undefined;
          const across = route && route.kind !== 'blocked' ? undefined : inWay(c.position, o.target, worms, clearFrom(c.position));
          if (across) { wormHit = across; reason = `not walking there: the way passes in reach of a ${across.name?.replace(/-turret$/, '') ?? 'worm'} at ${Math.round(across.x)}, ${Math.round(across.y)}`; said = true; break; }
          if (route?.kind === 'blocked') { reason = `not walking there: no way round the nest at ${Math.round(route.nest.x)}, ${Math.round(route.nest.y)} keeps ${Math.round(withKeep([route.nest])[0]!.keep)} tiles off the nests`; said = true; break; }
          stuck = from && dist(from, c.position) < 0.5 ? stuck + 1 : 0;
          from = c.position;
          // The screen is read all the way: a walk is left as soon as an enemy shows or health falls, also in the middle of a
          // way round something. A hop that does not move is followed by the long way over the map.
          const hp = c.health;
          const met = (x: Combat) => foesOf(x).length > 0 || (x.health ?? hp) < hp - 0.5;
          // On the way to a far place also by all else the loop above acts on between two hops of a near one.
          const halts = (x: Combat) => {
            if (dist(trail.at(-1) ?? start, x.position) >= TRAIL_TILES) trail.push(x.position);
            return met(x) || outweighed(x) || x.loadedSlot === null || (owed && lowGun(x) && !inRange(x))
              || (legs < WAY_OUT_LEGS && (!!reaching(x.position, worms) || !!acidAt(x.position, acid)));
          };
          anchor = undefined;
          if (wasFar && !trail.length) trail.push(c.position);
          if (long) {
            const since = now();
            const why = await walk(o.target, CLOSE_TILES, since + APPROACH_MS - approached, ARRIVE_TILES - 1, JOURNEY_MS, 'journey', (x) => dist(x.position, o.target) <= APPROACH_TILES || halts(x) || (lookDue() && far(x.position)));
            approached += now() - since;
            end += now() - since;
            if (why && REFUSED.test(why)) { reason = `not walking there: ${why}`; said = true; break; }
          } else await walk(o.target, CLOSE_TILES, end, ARRIVE_TILES - 1, stuck ? FAR_MS : HOP_MS, stuck > 0, wasFar ? halts : met);
          continue;
        }
        quiet ??= now();
        if (now() - quiet >= QUIET_MS) {
          ok = stuck < 3;
          reason = ok ? 'no enemy on screen any more' : 'could not walk to the place; no enemy on screen from here';
          break;
        }
        await sleep(250);
      }
    }
  } catch (e) {
    reason = (e as Error).message;
    said = true;
  } finally {
    if (held) {
      try { await h.key(SHOOT_KEY, false); } catch { await h.releaseAll().catch(() => {}); }
    }
    try { await look(); } catch { /* keep the last read */ } // while still zoomed out
    ended = now();
    // The zoom goes back, also after a stop or a death: other work is done at the player's own zoom.
    const stillOut = await zoomBack(h, zoomed, sleep);
    if (stillOut) reason += `; ${stillOut}`;
  }
  if (ok && ended - lostAt <= STILL_LOSING_MS) {
    ok = false;
    reason += ', but your health is still dropping: something off the screen or on the ground hurts you';
  }
  if (passed.size) reason += `; ${[...passed].join('; ')}`;
  const c = last;
  if (farFight && !said && c && c.health !== null && (trail.length || anchor)) reason += `; you stand at ${Math.round(c.position.x)}, ${Math.round(c.position.y)}, a walk_to from here goes round known nests by itself`;
  const standing = (c?.enemies ?? []).filter((e) => !moves(e));
  if (standing.length) {
    const what = standing.map((e) => `${e.count > 1 ? `${e.count} ${e.name}, nearest` : e.name} at ${Math.round(e.nearest.x)}, ${Math.round(e.nearest.y)}`).join('; ');
    const moving = reason.replace('every enemy is dead', 'every enemy that moves is dead').replace('no enemy on screen', 'nothing that moves on screen');
    reason = `${moving}; still standing: ${what}`;
  }
  return {
    ok, reason, enemies_seen: seen,
    enemies_left: c ? threatening(c.enemies).reduce((n, e) => n + e.count, 0) : 0,
    health: c?.health == null ? null : Math.round(c.health), max_health: c?.maxHealth ?? 250,
    magazines_left: c ? c.magazines + c.spare : 0,
    ...(given ? { magazines_given: given } : {}), ...(fell ? { fell_back: fell } : {}), ...(back ? { turned_back: back } : {}),
    ...(blocked ? { blocked } : {}), ...(wormHit ? { worm: wormHit } : {}), ...(acidHit ? { acid: true } : {}), ...(unread ? { unread } : {}),
    destroyed: (c?.alerts ?? []).filter((a) => a.type === 'entity_destroyed' && a.tick >= startTick - 3600)
      .map((a) => ({ name: a.name, x: round(a.x), y: round(a.y) })),
  };
}
