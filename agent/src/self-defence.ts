// Self-defence: plain code, no model call. Whatever the agent is doing (a tool, a fuel round, waiting for the model), biters that come close or
// bite end it and the body shoots back at once. The model is told afterwards in one line, before its next step. In a car, or beside one when
// a group comes, it drives away instead; a tank stays until it is bitten or a crowd comes, and
// among loaded turrets of its own it stays also then and shoots, down to 40 percent of its health and while its gun fires.
import type { Combat, Enemy } from '../../rig/src/combat.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { rest, stoppable, type StopHands, type StopReason } from '../../rig/src/cancel.ts';
import { acidAt, cover, reaching, wayOut, wormText, type Worm } from '../../rig/src/danger.ts';
import { capacity, fallBackText, isWorm, noteSeen, noteWorms, spot, weigh } from '../../rig/src/refuge.ts';
import type { Screen } from '../../rig/src/routines/clear-nest.ts';
import type { DriveAwayResult } from '../../rig/src/routines/drive-away.ts';
import { CHASE_NEAR, CHASE_TICKS, chasing, LATE_MS } from '../../rig/src/routines/drive-to.ts';
import { TURRET_TILES } from '../../rig/src/safe-route.ts';
import { unarmed, type FightResult } from '../../rig/src/routines/fight.ts';

/** An enemy that moves and is this near is an attack, bitten or not. */
export const NEAR_TILES = 12;
export const ASK_EVERY_MS = 600;
export const FIGHT_SECONDS = 45;
/** After a fight that did not end well the body is left to the work (or the model) for this long. */
const PAUSE_MS = 5000;
/** Self-defence shoots what comes this near to where it began; it does not run after anything. */
export const LEASH_TILES = 20;
/** Without a loaded gun nothing can be done here: the model hears it at most this often. */
const UNARMED_MS = 30_000;
/** Health lost this recently with nothing on the screen: what hurts may be just off it (a spitter reaches 13 tiles). */
const UNSEEN_MS = 2000;
export const LOOK_EVERY_MS = 10_000;
/** With nothing to see even zoomed out, the body steps this far from the spot; a second time while the damage goes on it
 *  leaves the area, at most LEAVE_TILES towards own turrets, and is not interrupted for it again. */
export const UNSEEN_STEP = 8;
export const LEAVE_TILES = 30;
const SIDES = [{ x: -1, y: 0 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }];
export const LOW_MAGAZINES = 5;
/** In peace the model hears that ammunition is low this often. */
const LOW_SAID_MS = 600_000;

/** A drive away takes at most the time a drive has for a safe place, and what getting in and braking take. */
const DRIVE_OFF_MS = LATE_MS + 30_000;
const SECOND_LOOK_MS = 400;
const BESIDE_MS = 2000; // between two looks whether the own vehicle stands beside the body
/** So often one alarm ends a fight for the vehicle: after that it is fought out. */
const MOST_BREAKS = 3;
/** After one that failed (no fuel, no way, the car gone) none is tried for this long. */
export const DRIVE_AGAIN_MS = 10_000;

/** On foot beside the own vehicle: more than so many that come, or a big one, are left by driving; fewer are fought there. */
export const GROUP = 5;
/** Seated in a tank (2000 health): more than so many that come are left, or what bites it. */
export const TANK_CROWD = 30;
/** The health of the vehicle seen longer ago than this says nothing of a bite now: a long tool ran between. */
export const CAR_LOOK_MS = 3000;
/** A bitten tank with loaded own turrets this near stays among them and shoots. */
export const TANK_HOME = 20;
/** Under this share of its health a tank does not stay, among turrets or not: it drives away. */
export const TANK_LEAST = 0.4;
/** One bout of shooting from the tank at the most. */
export const TANK_SHOOT_MS = 15_000;
/** For this long after an enemy that moves was within LEASH_TILES, or a fight, nothing optional is started (the gear duty). */
export const QUIET_MS = 30_000;
let troubleAt = -Infinity; // of the process, which plays one agent
const trouble = () => { troubleAt = Date.now(); };
export const recentTrouble = (now = Date.now()): boolean => now - troubleAt < QUIET_MS;

export type Defence = {
  /** Asked by a running call: true ends it, because the body must defend itself now. */
  /** 'far': a call to a place far away, which lets a short tool end first. */
  alarm(): Promise<boolean | 'far'>;
  /** What else calls than an attack (a broken line), in the words a cut call shows. */
  words?: () => string | undefined;
  /** Fights when there is an alarm; nothing else. */
  defend(): Promise<void>;
  /** Keeps watch while nothing else uses the hands (the model is thinking). The returned function ends it, after a fight in progress. */
  whileIdle(): () => Promise<void>;
  /** What happened since the last call, for the model. */
  lines(): string | undefined;
};
/** A step out of harm: the straight way round what is near, never a search of the map for a long way. */
export const flightStep = (hands: { walkTo(to: Pos, tolerance: number, timeoutMs: number, detours: number, round: boolean): Promise<unknown> }) =>
  (to: Pos) => hands.walkTo(to, 2, 8000, 4, false);

export type DefenceOptions = {
  read: () => Promise<Combat>;
  fight: (target: Pos, seconds: number, signal: AbortSignal) => Promise<FightResult>;
  stepAway: (to: Pos) => Promise<unknown>;
  hands: StopHands;
  /** Fills the gun in hand from the bag (Player.loadGun): for an attack found with an empty gun. */
  loadGun?: (item?: string) => Promise<unknown>;
  /** The team's loaded gun turrets: where to go from a crowd, also after a restart, when this process has seen none. */
  turrets?: () => Promise<(Pos & { /** ms since somebody saw it loaded */ age?: number })[]>;
  /** One look with the screen zoomed out (fight.ts farLook), for damage from something off the screen. */
  farLook?: () => Promise<Combat>;
  now?: () => number;
  /** Worms and acid on screen, looked at when health falls with nothing to shoot at. */
  screen?: () => Promise<Screen>;
  /** Whether laser turrets are researched: then no text sends ammunition to a gun turret. */
  lasers?: () => boolean;
  /** Whose memory of worms and turrets (the bridge); default: its own. */
  owner?: () => object;
  /** Sits in a vehicle: a fight would get out of it among the enemies, so there is none and the model is told. */
  /** A number is the health of the vehicle: what bites a seated body bites that. Its name too: a tank stays where a car leaves. */
  seated?: () => Promise<boolean | number | { name: string; health: number; maxHealth?: number }>;
  /** Drives away from the enemies: in the car it sits in, or else the own one beside it. Without it a seated body does nothing. */
  driveAway?: (signal: AbortSignal) => Promise<DriveAwayResult>;
  /** Shoots from the tank it sits in, where it stands, until nothing is in reach or over holds (asked with the health at every look). */
  tankShoot?: (signal: AbortSignal, over: (s: { health: number; maxHealth: number }) => boolean) => Promise<{ ok: boolean; reason?: string; rounds: Record<string, number>; health: number; maxHealth: number; /** The gun does not fire (reason: why). */ mute?: boolean }>;
  /** Told of a look that shows own turrets empty or gone: they are no refuge any more (threats.ts Known.turretsSeen). */
  turretsSeen?: (c: Combat) => Promise<void>;
  /** The red dots on the map in the land in sight (threats.ts enemiesInSight): the screen shows 20 by 11 tiles, which a biter runs in a second. */
  sight?: () => Promise<{ tick: number; units: Pos[] }>;
  /** An own car with fuel stands beside the body. */
  carBeside?: () => Promise<boolean>;
  /** Fetches ammunition first when the fight can wait (stocks.ts decides: low, near, not at close range). The line says what was done. */
  rearm?: (signal: AbortSignal) => Promise<string | undefined>;
  /** For the trace. */
  onFight?: (attributes: Record<string, string | number | boolean>) => void;
  /** What the defence's own looks showed, and the acid: for what is told of a death. */
  onLook?: (c: Combat, acid: Pos[]) => void;
};

const moves = (e: Enemy) => e.kind !== 'turret' && e.kind !== 'unit-spawner';
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
/** What attacks this body: the nearest enemy that moves within NEAR_TILES, or, when health is falling, the nearest that moves or
 *  else a worm that reaches the body. A spawner never is: it does not hit from afar. */
export function attacker(c: Combat, hurt: boolean): Enemy | undefined {
  if (c.health === null) return undefined;
  const mover = c.enemies.find(moves);
  if (mover && (hurt || mover.distance <= NEAR_TILES)) return mover;
  return hurt ? c.enemies.find((e) => isWorm(e) && !!reaching(c.position, [{ ...e.nearest, name: e.name }])) : undefined;
}

/** Two looks this far apart: the body walks. */
const WALKS_TILES = 2;
/** The board may be held by a teammate: the turrets are not waited for longer. */
const TURRETS_WAIT_MS = 300;
/** A group met on a walk is turned back from within this time. */
const AHEAD_MS = 3000;
const tooStrong = (c: Pick<Combat, 'enemies' | 'position' | 'gun' | 'armour' | 'health' | 'maxHealth' | 'friends'>): boolean => weigh(c, c.position).worth > capacity(c);
const away = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
/** What moves and does not stand within reach of a loaded turret on the screen: that is the turret's to shoot. Of a kind, the lots elsewhere stay. */
function uncovered(c: Combat): Enemy[] {
  const guns = c.turrets.filter((t) => t.loaded);
  return c.enemies.filter(moves).flatMap((e): Enemy[] => {
    const lots = e.groups?.length ? e.groups : [{ ...e.nearest, count: e.count }];
    const left = lots.filter((l) => !guns.some((t) => away(t, l) <= TURRET_TILES));
    if (left.length === lots.length) return [e];
    if (!left.length) return [];
    const near = left.reduce((a, b) => (away(b, c.position) < away(a, c.position) ? b : a));
    return [{ name: e.name, kind: e.kind, count: left.reduce((n, l) => n + l.count, 0), nearest: { x: near.x, y: near.y }, distance: away(near, c.position) }];
  }).sort((a, b) => a.distance - b.distance);
}
/** Those out in the open, when they are too many to meet there: the nearest of them. */
const openGroup = (c: Combat): Enemy | undefined => { const enemies = uncovered(c); return tooStrong({ ...c, enemies }) ? enemies[0] : undefined; };
/** A body that walks towards a group stronger than it can beat in the open, neither it nor they under a loaded turret: the nearest of them. */
export function groupAhead(before: Combat | undefined, c: Combat): Enemy | undefined {
  if (!before || c.health === null) return undefined;
  const e = openGroup(c);
  if (!e) return undefined;
  const dx = c.position.x - before.position.x, dy = c.position.y - before.position.y;
  if (Math.hypot(dx, dy) < WALKS_TILES || dx * (e.nearest.x - c.position.x) + dy * (e.nearest.y - c.position.y) <= 0) return undefined;
  if (c.turrets.some((t) => t.loaded && Math.hypot(t.x - c.position.x, t.y - c.position.y) <= TURRET_TILES)) return undefined;
  return e;
}

const isTank = (v: unknown): boolean => typeof v === 'object' && v !== null && (v as { name?: string }).name === 'tank';
const underTurret = (c: Combat): boolean => c.turrets.some((t) => t.loaded && away(t, c.position) <= TURRET_TILES);
/** What a standing car leaves, seen on the screen: an enemy that moves within CHASE_NEAR and is not some turret's to shoot, or whatever attacks. Under loaded turrets only what hurts. */
export function nearCar(c: Combat, hurt: boolean): Enemy | undefined {
  if (c.health === null) return undefined;
  return (underTurret(c) ? undefined : uncovered(c).find((e) => e.distance <= CHASE_NEAR)) ?? (hurt || !underTurret(c) ? attacker(c, hurt) : undefined);
}
/** On foot this body has nothing to shoot with. */
const helpless = (c: Combat): boolean => c.spare === 0 && !!unarmed(c);
/** Enemies on the screen to get into the own vehicle for: more than GROUP that move, or a big one. */
export function groupHere(c: Combat): Enemy | undefined {
  const here = uncovered(c);
  return here.find((e) => /^(big|behemoth)-/.test(e.name)) ?? (here.reduce((n, e) => n + e.count, 0) > GROUP ? here[0] : undefined);
}

export function selfDefence(o: DefenceOptions): Defence {
  const now = o.now ?? Date.now;
  let readAt = -Infinity, last: Combat | undefined, hurt = false, notBefore = -Infinity, busy = false, lowSaid = -Infinity, seatedSaid = -Infinity, driveFrom = -Infinity;
  const said: string[] = [];
  /** Where to step when acid or a worm hurts and nothing is there to shoot. */
  let out: { to: Pos; worm?: Worm } | undefined;
  const own = {};
  /** A group too strong, ahead on the walk and not at the body yet. */
  let ahead: Enemy | undefined, aheadAt = -Infinity;
  const learnTurrets = async (c: Combat) => {
    const known: (Pos & { age?: number })[] = await Promise.race([o.turrets?.().catch(() => []) ?? [], rest(TURRETS_WAIT_MS).then((): Pos[] => [])]);
    if (!known.length) return;
    const m = noteSeen(o.owner?.() ?? own, { tick: c.tick, turrets: [], friends: [] }).turrets;
    for (const t of known) { const tick = c.tick - Math.round((t.age ?? 0) * 0.06); if ((m.get(spot(t))?.tick ?? -Infinity) < tick) m.set(spot(t), { x: t.x, y: t.y, tick }); } // seen then, not now
  };
  let lostAt = -Infinity, lossAt = -Infinity, lookedAt = -Infinity, fruitless = 0, steps = 0;
  /** Hurt a moment ago, nothing on the screen, and no far look for a while. */
  const unseen = () => !!o.farLook && !out && fruitless < 2 && last?.health != null && !attacker(last, true) && now() - lostAt <= UNSEEN_MS && now() - lookedAt >= LOOK_EVERY_MS;
  /** True only when the body got there. */
  const step = async (to: Pos): Promise<boolean> =>
    ((await stoppable(() => o.stepAway(to), { hands: o.hands, limitMs: 10_000 })).value as { ok?: boolean } | undefined)?.ok === true;
  let gap = Infinity; // between the last two looks
  const look = async () => {
    if (now() - readAt < ASK_EVERY_MS) return;
    gap = now() - readAt;
    readAt = now();
    const c = await o.read().catch(() => undefined);
    hurt = c?.health != null && last?.health != null && c.health < last.health - 1;
    const met = c && groupAhead(last, c);
    if (met) aheadAt = now();
    // the walk that met it is being stopped: the body stands by the next look, and the group is as strong as before
    ahead = met ?? (c && c.health !== null && now() - aheadAt <= AHEAD_MS ? openGroup(c) : undefined);
    last = c ?? last;
    if (hurt) {
      if (now() - lossAt > LOOK_EVERY_MS) fruitless = 0; // it had stopped: this is something new
      lostAt = lossAt = now();
    }
    out = undefined;
    if (c) o.onLook?.(c, []);
    if (o.screen && c && hurt && !attacker(c, hurt)) {
      const s = await o.screen().catch(() => undefined);
      if (s) {
        const memo = o.owner?.() ?? own, worms = noteWorms(memo, s.nests.filter((n) => n.worm), s.box), worm = reaching(c.position, worms), from = worm ?? acidAt(c.position, s.acid);
        if (from) o.onLook?.(worm ? { ...c, enemies: [{ name: worm.name ?? 'worm', kind: 'turret', count: 1, nearest: worm, distance: Math.hypot(worm.x - c.position.x, worm.y - c.position.y) }] } : c, s.acid);
        if (from) out = { to: wayOut(c, from, worm, cover(noteSeen(memo, c), c.position, worms)), ...(worm ? { worm } : {}) };
      }
    }
    if (c && c.health !== null && (hurt || c.enemies.some((e) => moves(e) && e.distance <= LEASH_TILES))) trouble();
    if (c && c.health !== null && !attacker(c, hurt) && c.magazines + c.spare < LOW_MAGAZINES && now() - lowSaid >= LOW_SAID_MS) {
      lowSaid = now();
      said.push(`You carry only ${c.magazines + c.spare} magazines: take some from a team stock, else craft 10 firearm-magazine soon (4 iron plates each; piercing-rounds-magazine is better), before biters come.`);
    }
  };
  const alarm = async (): Promise<boolean> => {
    if (busy || now() < notBefore) return false;
    await look();
    if (!last) return false;
    if (!(attacker(last, hurt) || ahead || out || unseen())) return groupComes(last); // work beside the own vehicle ends in time to get in
    const car = await o.seated?.().catch(() => false) ?? false;
    if (car === false) return true; // asked every time: the body may have left the car since the last look
    if (isTank(car) && !hurt) return false; // it need not leave: byCar sees to it when it is bitten
    if (now() - seatedSaid >= UNARMED_MS) {
      seatedSaid = now();
      said.push(`Enemies are at your car at ${at(last.position)} and you sit in it, which is safer than on foot: drive_to a place away from them. A walk stays in the car while they are near; when drive_to fails there, walk_to gets out.`);
    }
    return false;
  };
  /** Loaded turrets of the team stand this near, also off the screen: the body fights towards them. */
  const atHome = async (c: Combat, tiles = CHASE_NEAR, counts: (t: Pos) => boolean = () => true): Promise<boolean> => (await Promise.race([o.turrets?.().catch(() => []) ?? [], rest(TURRETS_WAIT_MS).then((): Pos[] => [])])).some((t) => away(t, c.position) <= tiles && counts(t));
  /** Enemies on the map that are nearer than this or come nearer; none with loaded turrets of the team as near as CHASE_NEAR: those shoot them (home false: then also). */
  let carHealth: number | undefined, carSeenAt = -Infinity; // at the last look; undefined on foot
  let dots: { tick: number; units: Pos[] } | undefined;
  const comes = async (c: Combat, near: number, twice = true, home = true): Promise<Enemy | undefined> => {
    let s = await o.sight?.().catch(() => undefined), was = dots;
    if (twice && s?.units.length && !(was && s.tick - was.tick >= CHASE_TICKS[0] && s.tick - was.tick <= CHASE_TICKS[1])) { // whether they come shows in two looks: the second at once
      was = s;
      await rest(SECOND_LOOK_MS);
      s = await o.sight!().catch(() => undefined);
    }
    dots = s;
    if (!s) return undefined;
    const ticks = was ? s.tick - was.tick : 0, on = ticks >= CHASE_TICKS[0] && ticks <= CHASE_TICKS[1];
    const units = chasing(s.units, c.position, on ? was!.units : [], ticks / 60, near);
    if (!units.length) return undefined;
    if (home && await atHome(c)) return undefined;
    const first = units.reduce((a, u) => (away(u, c.position) < away(a, c.position) ? u : a));
    return { name: 'enemies on the map', kind: 'unit', count: units.length, nearest: first, distance: away(first, c.position) };
  };
  let besideAt = -Infinity, beside = false, groupAt = -Infinity;
  /** While a tool works on foot beside the own vehicle, or the body fights there (fights: looked at anew each time): a group comes, over the map or on the screen. */
  const groupComes = async (c: Combat, fights = false): Promise<boolean> => {
    if (!o.driveAway || !o.carBeside || c.health === null || now() < driveFrom || (!fights && now() - groupAt < ASK_EVERY_MS)) return false;
    groupAt = now();
    if (fights || now() - besideAt >= BESIDE_MS) { besideAt = now(); beside = await o.carBeside().catch(() => false); }
    if (!beside || (await o.seated?.().catch(() => false) ?? false) !== false || c.turrets.some((t) => t.loaded)) return false;
    return (!!groupHere(c) && !(await atHome(c))) || ((await comes(c, 0, false))?.count ?? 0) > (helpless(c) ? 0 : GROUP);
  };
  /** True: the car took the body away. */
  const driveOff = async (c: Combat, foe: Enemy, sits: boolean): Promise<boolean> => {
    busy = true;
    trouble();
    try {
      const count = Math.max(foe.count, c.enemies.filter(moves).reduce((n, e) => n + e.count, 0)), r = await stoppable((signal) => o.driveAway!(signal), { hands: o.hands, limitMs: DRIVE_OFF_MS });
      const v = r.value, reason = v?.ok ? 'drove away' : v?.reason ?? (r.error as Error | undefined)?.message ?? 'it did not settle';
      const came = `${count} enemies came near ${sits ? 'your car' : 'you, with your car beside you'} at ${at(c.position)}`;
      if (v?.ok) said.push(`${came}: you ${sits ? '' : 'got in and '}drove ${v.tiles} tiles${v.toward === 'turrets' ? ' towards your turrets' : ''}, to ${at(v.position)} (done for you). You sit in the car: drive_to goes on from there.`);
      else {
        driveFrom = now() + DRIVE_AGAIN_MS;
        said.push(`${came}, and the car did not take you away: ${reason}.`);
      }
      o.onFight?.({ ok: !!v?.ok, reason, enemy: foe.name, left: count, seated: sits, ...(v?.ok ? { drove: v.tiles } : {}) });
      return !!v?.ok;
    } finally {
      trouble();
      busy = false; readAt = -Infinity; last = undefined; hurt = false; ahead = undefined; aheadAt = -Infinity; lostAt = -Infinity; dots = undefined; carHealth = undefined;
    }
  };
  let holdFrom = -Infinity, holdSaid = -Infinity;
  /** A bout ended because the turrets were empty, the tank badly hurt or its gun silent: the next look drives, bitten again or not. */
  let leave = false;
  /** Loaded turrets stand by the tank. Of those on the screen only what it shows counts; a note counts for a place off the screen alone. */
  const guarded = async (c: Combat): Promise<boolean> => {
    const here = c.turrets.filter((t) => away(t, c.position) <= TANK_HOME);
    if (here.length) return here.some((t) => t.loaded);
    const shown = (t: Pos) => !!c.half && Math.abs(t.x - c.position.x) <= c.half.x && Math.abs(t.y - c.position.y) <= c.half.y;
    return atHome(c, TANK_HOME, (t) => !shown(t));
  };
  /** A bitten tank among loaded turrets: it stays there and shoots, while one of them is loaded and its health is not too low. */
  const hold = async (c: Combat): Promise<void> => {
    if (!o.tankShoot || now() < holdFrom) return;
    busy = true;
    trouble();
    let health: number | undefined, end: 'empty' | 'hurt' | 'mute' | undefined;
    const ended = new AbortController();
    const looks = (async () => {
      while (!ended.signal.aborted && !end) {
        const s = await o.read().catch(() => undefined); // a look that fails says nothing of the turrets: the next one does
        if (s && s.health !== null && !ended.signal.aborted && !(await guarded(s))) { end ??= 'empty'; await o.turretsSeen?.(s).catch(() => {}); } // not told: the drive away looks again
        await rest(ASK_EVERY_MS, ended.signal);
      }
    })().catch(() => {});
    try {
      const over = (s: { health: number; maxHealth: number }) => { if (s.health < s.maxHealth * TANK_LEAST) end = 'hurt'; return !!end; };
      const r = await stoppable((signal) => o.tankShoot!(signal, over), { hands: o.hands, limitMs: TANK_SHOOT_MS + 10_000 }), v = r.value;
      ended.abort();
      const shots = Object.values(v?.rounds ?? {}).reduce((n, k) => n + k, 0), reason = v?.reason ?? (r.error as Error | undefined)?.message ?? (v ? 'done' : 'it did not settle');
      if (v?.maxHealth) health = v.health;
      if (v?.mute) end ??= 'mute';
      if (end) leave = true;
      else if (!shots) holdFrom = now() + DRIVE_AGAIN_MS; // nothing in reach: the turrets shoot
      if (shots || end || now() - holdSaid >= UNARMED_MS) {
        holdSaid = now();
        said.push(`Your tank was bitten at ${at(c.position)} beside your loaded turrets: it stayed there and ${shots ? `shot back, ${shots} rounds` : `did not shoot (${reason})`} (done for you)${v?.maxHealth ? `; tank health ${Math.round(v.health)} of ${v.maxHealth}` : ''}. ${end === 'empty' ? 'No turret there has ammunition any more: do not stay there.' : end === 'hurt' ? `Under ${TANK_LEAST * 100} percent of its health it does not stay.` : end === 'mute' ? `Its gun does not fire${shots ? ` any more (${reason})` : ''}: it does not stay.` : 'Stay between the turrets until nothing is near.'}`);
      }
      o.onFight?.({ ok: shots > 0, reason: `tank stayed at its turrets: ${end === 'empty' ? 'they are empty' : end === 'hurt' ? 'its health is low' : end === 'mute' ? `its gun does not fire: ${reason}` : reason}`, enemy: c.enemies.find(moves)?.name ?? 'unseen', seated: true });
    } finally {
      ended.abort();
      await looks;
      trouble();
      busy = false; readAt = -Infinity; last = undefined; hurt = false; ahead = undefined; aheadAt = -Infinity; lostAt = -Infinity; dots = undefined;
      carHealth = health; carSeenAt = now();
    }
  };
  /** By car, before anything else is thought of: in the car, or on foot with one beside and a group against it, or nothing to shoot with. A tank stays until it is bitten or a crowd comes, and beside loaded turrets also then, down to TANK_LEAST of its health. */
  const byCar = async (): Promise<boolean> => {
    if (!o.driveAway || busy || now() < driveFrom) return false;
    await look();
    const c = last;
    if (!c || c.health === null) return false;
    const car = await o.seated?.().catch(() => false) ?? false, sits = car !== false;
    const health = typeof car === 'object' ? car.health : typeof car === 'number' ? car : undefined, bitten = health !== undefined && carHealth !== undefined && now() - carSeenAt <= CAR_LOOK_MS && health < carHealth - 1;
    carHealth = health; carSeenAt = now();
    let foe: Enemy | undefined;
    if (sits) {
      const stung = bitten || (hurt && gap <= CAR_LOOK_MS) || leave, stays = isTank(car) && !stung;
      const weak = typeof car === 'object' && car.maxHealth !== undefined && car.health < car.maxHealth * TANK_LEAST;
      if (isTank(car) && stung && !leave && !weak && await guarded(c)) { await hold(c); return true; }
      leave = false;
      const must = isTank(car) && stung; // bitten where it may not stay: also by what is off the screen, whatever turrets stand there
      foe = (stays ? undefined : nearCar(c, stung)) ?? (underTurret(c) && !must ? undefined : await comes(c, CHASE_NEAR, true, !must));
      if (stays && foe && foe.count <= TANK_CROWD) foe = undefined;
    } else if (helpless(c)) foe = attacker(c, hurt) ?? ahead ?? await comes(c, 0);
    else if (!c.turrets.some((t) => t.loaded)) {
      const here = groupHere(c), strong = tooStrong(c);
      if ((here || strong) && await atHome(c)) foe = strong ? attacker(c, hurt) ?? ahead : undefined; // up to what it can shoot it fights
      else foe = here;
      if (!foe && await o.carBeside?.().catch(() => false)) { const on = await comes(c, 0); if (on && on.count > GROUP) foe = on; }
    }
    if (!foe) return false;
    if (!sits && !(await o.carBeside?.().catch(() => false))) { beside = false; besideAt = now(); return false; }
    return driveOff(c, foe, sits);
  };
  const defend = async (breaks = 0): Promise<void> => {
    if (await byCar() || !(await alarm())) return; // where the car did not help: on foot as before, or seated and told
    if (!ahead && !out && !attacker(last!, hurt) && !unseen()) return; // a group comes and the vehicle is no way out: nothing to fight yet
    if (out && !ahead && !attacker(last!, hurt)) {
      const { to, worm } = out;
      busy = true;
      try {
        const ok = await step(to);
        said.push(`You were being hurt where you stood and ${ok ? 'stepped out of it (done for you)' : 'the step out of it failed'}. ${worm ? wormText(worm) : 'Acid lies there.'}`);
        o.onFight?.({ ok, reason: ok ? 'left a worm or acid' : 'could not leave a worm or acid', enemy: worm?.name ?? 'acid' });
      } finally { busy = false; readAt = -Infinity; last = undefined; hurt = false; out = undefined; lostAt = -Infinity; }
      return;
    }
    if (!ahead && !attacker(last!, hurt) && unseen()) {
      busy = true;
      lookedAt = now();
      try {
        const spot = last!.position, far = await stoppable(() => o.farLook!(), { hands: o.hands, limitMs: 10_000 });
        const failed = far.value ? undefined : (far.error as Error | undefined)?.message ?? 'it did not settle';
        if (far.value) o.onLook?.(far.value, []);
        if (far.value && attacker(far.value, true)) { last = far.value; hurt = true; fruitless = 0; }
        else {
          const why = failed ? `the look with the screen zoomed out failed (${failed})` : 'nothing to shoot even with the screen zoomed out';
          let ok: boolean, what: string;
          if (++fruitless === 1) {
            const side = SIDES[steps++ % SIDES.length]!;
            ok = await step({ x: spot.x + side.x * UNSEEN_STEP, y: spot.y + side.y * UNSEEN_STEP });
            what = ok ? `, so you stepped ${UNSEEN_STEP} tiles away (done for you)` : ', and a step away from there failed';
          } else {
            const turret = [...noteSeen(o.owner?.() ?? own, last!).turrets.values()]
              .map((t) => ({ t, d: Math.hypot(t.x - spot.x, t.y - spot.y) })).filter((x) => x.d > UNSEEN_STEP).sort((a, b) => a.d - b.d)[0];
            const side = SIDES[steps++ % SIDES.length]!, far = turret ? Math.min(1, LEAVE_TILES / turret.d) : 0;
            const to = turret ? { x: spot.x + (turret.t.x - spot.x) * far, y: spot.y + (turret.t.y - spot.y) * far } : { x: spot.x + side.x * LEAVE_TILES, y: spot.y + side.y * LEAVE_TILES };
            ok = await step(to);
            const where = turret ? `towards your turrets at ${at(turret.t)}` : 'away (you know of no turret of yours)';
            what = `. It goes on, so ${ok ? `you left the area, ${where} (done for you)` : `leave the area: the walk ${where} failed`}. You will not be stopped for it again while it lasts`;
          }
          said.push(`Something you could not see hurt you at ${at(spot)}: ${why}${what}.`);
          o.onFight?.({ ok: !failed && ok, reason: failed ?? (fruitless === 1 ? (ok ? 'unseen damage: stepped away' : 'unseen damage: step failed') : (ok ? 'unseen damage: left the area' : 'unseen damage: could not leave')), enemy: 'unseen' });
          readAt = -Infinity; last = undefined; hurt = false; lostAt = -Infinity; lossAt = now();
          return;
        }
      } finally { busy = false; }
    }
    if (o.rearm && !hurt) {
      busy = true;
      try {
        const got = (await stoppable((signal) => o.rearm!(signal), { hands: o.hands, limitMs: 17_000 })).value;
        if (got) { said.push(got); readAt = -Infinity; }
      } finally { busy = false; }
      if (!(await alarm())) return;
      // No attacker in sight any more (only unseen damage, or acid): the ways above, never a fight.
      if (!ahead && !attacker(last!, hurt)) return defend(breaks);
    }
    let c = last!, more = false;
    const foe = attacker(c, hurt) ?? ahead!, count = c.enemies.filter(moves).reduce((n, e) => n + e.count, 0);
    busy = true;
    try {
      // An empty gun with magazines in the bag is loaded first; a load that fails leaves the report below.
      if (o.loadGun && c.health !== null && c.gun && c.spare > 0 && unarmed(c)) {
        await stoppable(() => o.loadGun!(c.ammo ?? undefined), { hands: o.hands, limitMs: 10_000 });
        c = (await o.read().catch(() => undefined)) ?? c;
      }
      const why = unarmed(c);
      if (why) {
        notBefore = now() + UNARMED_MS;
        said.push(`ATTACKED at ${at(c.position)} by ${count || foe.count} ${foe.name}, health ${Math.round(c.health ?? 0)} of ${c.maxHealth}, and you cannot shoot: ${why}. Craft magazines now, or get behind turrets or a teammate, and say so in chat.`);
        o.onFight?.({ ok: false, reason: why, enemy: foe.name });
        return;
      }
      if (!moves(foe)) { // a worm: out of its reach, behind own turrets if there are some
        const memo = o.owner?.() ?? own, shot = { ...foe.nearest, name: foe.name }, worms = noteWorms(memo, [shot]);
        const ok = await step(wayOut(c, shot, shot, cover(noteSeen(memo, c), c.position, worms)));
        said.push(`A ${foe.name} at ${at(foe.nearest)} hit you: ${ok ? 'you stepped away from it (done for you)' : 'the step away from it failed'}. ${wormText(shot)}`);
        o.onFight?.({ ok, reason: ok ? 'stepped away' : 'could not step away', enemy: foe.name });
        return;
      }
      // Against a crowd the fight goes back behind turrets while it shoots: also those only the team knows (this process forgets its own on a restart).
      if (tooStrong(c)) await learnTurrets(c);
      // More that come while it shoots: into the vehicle beside it at once, not when the fight is over.
      const watch = async (): Promise<StopReason | undefined> => (await groupComes(await o.read(), true) ? 'takeover' : undefined);
      const f = await stoppable((signal) => o.fight(foe.nearest, FIGHT_SECONDS, signal), { hands: o.hands, limitMs: (FIGHT_SECONDS + 15) * 1000, ...(breaks < MOST_BREAKS ? { watch } : {}) });
      const r = f.value;
      if (f.why === 'takeover') {
        more = true;
        o.onFight?.({ ok: false, reason: 'more came: to the vehicle beside it', enemy: foe.name, health: r?.health ?? -1 });
        return;
      }
      if (!r || /time is over/.test(r.reason)) notBefore = now() + PAUSE_MS; // still not over after all that time: the model gets a turn. Otherwise the next bite is answered at once
      const seen = Object.entries(r?.enemies_seen ?? {}).map(([n, k]) => `${k} ${n}`).join(', ') || `${count} ${foe.name}`;
      const ammo = r && r.magazines_left < LOW_MAGAZINES ? `; only ${r.magazines_left} magazines left: craft 10 firearm-magazine (4 iron plates each; piercing-rounds-magazine is better)` : '';
      const danger = [r?.worm ? `You left or kept out of a worm's reach. ${wormText(r.worm)}` : '', r?.acid ? 'You stood on acid and left it.' : ''].filter(Boolean).join(' ');
      if (danger) said.push(danger);
      if (r?.fell_back) said.push(`You were attacked at ${at(c.position)} (done for you): ${fallBackText(r.fell_back, !!o.lasers?.())} ${r.ok ? '' : `It ended: ${r.reason}. `}Health ${r.health ?? 'unknown'} of ${c.maxHealth}, ${r.enemies_left} enemies on screen${ammo}. What you were doing was stopped.`);
      else said.push(`You were attacked at ${at(c.position)} by ${seen} and shot back (done for you): ${r?.reason ?? 'the fight did not end by itself'}; ${r?.enemies_left ?? 'some'} left, health ${r?.health ?? 'unknown'} of ${c.maxHealth}` +
        `${ammo}. What you were doing was stopped: look what is done. Repair what was hit here, and put ${o.lasers?.() ? 'laser-turrets on power' : 'gun turrets'} on this side.`);
      o.onFight?.({ ok: r?.ok ?? false, reason: r?.reason ?? 'not settled', enemy: foe.name, left: r?.enemies_left ?? -1, fell_back: r?.fell_back?.toward ?? 'no', health: r?.health ?? -1, magazines: r?.magazines_left ?? -1 });
    } finally {
      trouble(); // also a fight that was given up
      busy = false; readAt = -Infinity;
      lostAt = -Infinity;
      last = undefined; hurt = false; ahead = undefined; aheadAt = -Infinity; // the next look starts afresh: health lost in the fight is no new bite
      if (more) await defend(breaks + 1);
    }
  };
  return {
    alarm, defend: () => defend(),
    whileIdle() {
      const over = new AbortController();
      const run = (async () => { while (!over.signal.aborted) { await defend().catch(() => {}); await rest(ASK_EVERY_MS, over.signal); } })();
      return async () => { over.abort(); await run; };
    },
    lines: () => said.splice(0).join('\n') || undefined,
  };
}
