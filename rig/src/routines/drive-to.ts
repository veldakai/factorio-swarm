// drive_to: get into the own car (or put one down from the bag), fuel it, drive to a place over the known map, get out.
// The way is drive-path.ts, the driving drive.ts. An attack on the way does not stop it: a car outruns biters. A call ends
// with the player beside the car, or still in it when enemies are close by. Teammates are driven round, never at.
import { ENEMY_CLOSE, noteFailedDrive, OUT_TILES, type Player, type Result } from '../player.ts';
import { Cancelled, cleanup, endWanted, inputStop, type StopReason } from '../cancel.ts';
import { backOff, besides, bodyOf, driveWay, enter, leave, parkedNear, peopleNear, readTrunk, readVehicle, restingPlace, standStill, VEHICLES, type Parked, type Vehicle } from '../drive.ts';
import { FARTHEST, planDrive, readGround, type Drive, type Way } from '../drive-path.ts';
import { noteWorms } from '../refuge.ts';
import { routeArea, type Danger } from '../safe-route.ts';
import { query, type Pos } from '../senses.ts';
import { knownTo, readThreats, seenSoFar } from '../threats.ts';
import { BLOCK } from '../wayfind.ts';

export const DRIVE_TO = { name: 'drive_to', version: 1 } as const;
/** A parked car this near is fetched. */
export const FETCH_TILES = 50;
/** Nearer than this one walks. */
export const LEAST_TILES = 40;
export const DRIVE_SECONDS = 240;
/** What goes into the tank when it is nearly empty, the best first. */
export const FUELS: [item: string, count: number][] = [['rocket-fuel', 5], ['solid-fuel', 10], ['coal', 20], ['wood', 40]];
const FUEL_LOW = 3; // items
const MOST_CRASHES = 8, SAME_PLACE = 3, SAME_TILES = 6;
const LEAVE_MS = 1500;
const ROOM_AHEAD = 10;
const MOST_MOBS = 12;
const MOB_TILES = 10;
/** With an enemy this near the player stays in the car, and a new order waits. */
export { OUT_TILES };
const CLEAR_TILES = 35, CLEAR_MS = 20_000; // away from enemies after a failure: until none is this near, at most so long
const PEOPLE_PLAN = 200, PEOPLE_DRIVE = 60; // tiles in which people are looked for: for a new way, and under way
const MOST_YIELDS = 12, MOST_WAITS = 10, WAIT_MS = 500; // for somebody on the way
const ENTER_TILES = 4; // entering worked from 4 tiles and failed from 5
/** A drive may grow to this many times its first length while new land comes on the map. */
const LONGER = 1.5;
const WALK_SPEED = 8.9; // tiles/s, for the comparison in a dry run

export type DriveToHands = Pick<Player, 'bridge' | 'name' | 'seq' | 'key' | 'tap' | 'releaseAll' | 'until' | 'self' | 'walkTo' | 'place' | 'putInSlot' | 'clearCursor' | 'closeGui' | 'closeMap' | 'nearby'>;
export type DriveToOptions = {
  dryRun?: boolean; maxSeconds?: number;
  /** Whether this standing car may be taken. Default: any. */ mine?: (c: Parked & CarUser) => boolean;
  /** Told of every new start on the way and why (live tests print it). */ log?: (line: string) => void;
  /** The car stands somewhere else now. loose: it was last seen there, rolling or with the player in it. */ moved?: (name: string, from: Pos, to: Pos, loose?: boolean, seen?: Rolling) => void;
  /** Told once a second where the car is under way, so that a killed call does not lose it. */ underWay?: (name: string, from: Pos, to: Pos, seen: Rolling) => void;
  /** Where this agent's own cars stand by its record. within: last seen rolling there, it stands at most so many tiles from it. */ where?: () => { name: string; position: Pos; within?: number }[];
  /** This car is not there any more. */ gone?: (name: string, at: Pos) => void;
};
/** How a car moved when it was last seen: tiles/s, and the game tick. */
export type Rolling = { speed: number; tick: number };
/** Who used a standing car last, as its description on the screen names them ("Last user"), and the tick of the look. No by: the game does not say. */
export type CarUser = { by?: 'you' | 'other'; tick?: number };
type Car = { name: string; x: number; y: number };
export type DriveToResult = Result<{ position: Pos; from_target: number; tiles: number; seconds: number; car: Car & { health: string }; crashes?: number; note?: string; next?: string }>;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const r1 = (n: number) => Math.round(n * 10) / 10;
const place = (p: Pos) => `${Math.round(p.x)},${Math.round(p.y)}`;
const carAt = (name: string, p: Pos): Car => ({ name, x: r1(p.x), y: r1(p.y) });

/** A free spot of 5 x 5 tiles without belts to put a car down, near but not under the player. It is put down facing north: a spot with room ahead first. */
async function spotsFor(h: DriveToHands, at: Pos): Promise<Pos[]> {
  const read = readGround(h.bridge, h.name), blocks = new Map<string, string>();
  const cell = async (x: number, y: number) => {
    const bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK), k = `${bx},${by}`;
    if (!blocks.has(k)) blocks.set(k, await read(bx, by));
    return blocks.get(k)![(y - by * BLOCK) * BLOCK + x - bx * BLOCK];
  };
  const spots: Pos[] = [];
  for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) {
    const p = { x: Math.floor(at.x) + dx + 0.5, y: Math.floor(at.y) + dy + 0.5 }, d = dist(p, at);
    if (d >= 2.5 && d <= 7) spots.push(p);
  }
  spots.sort((a, b) => dist(a, at) - dist(b, at));
  const out: Pos[] = []; // a few, apart from one another: the game may still refuse one
  for (const ahead of [ROOM_AHEAD, 2]) for (const p of spots) {
    if (out.length >= 4 || out.some((q) => dist(p, q) < 2.5)) continue;
    let free = true;
    for (let j = -ahead; j <= 2 && free; j++) for (let i = -2; i <= 2 && free; i++) free = (await cell(Math.floor(p.x) + i, Math.floor(p.y) + j)) === '0';
    if (free) out.push(p);
  }
  return out;
}

const CAR_USERS = `local P = game.get_player(A.player)
local out = {}
for i, q in ipairs(A.at) do
  for _, e in ipairs(P.surface.find_entities_filtered{position = q, radius = 0.3, type = 'car', force = P.force}) do
    local u = e.last_user
    if u then out[#out + 1] = {i = i, by = u.index == P.index and 'you' or 'other'} end
  end
end
return helpers.table_to_json{tick = game.tick, users = out}`;
/** Who used the cars standing at these places last, in their order. */
export async function carUsers(b: Player['bridge'], player: string, at: Pos[]): Promise<CarUser[]> {
  if (!at.length) return [];
  const r = await query(b, CAR_USERS, { player, at: at.map((p) => ({ x: p.x, y: p.y })) }) as { tick: number; users: { i: number; by: 'you' | 'other' }[] };
  const users = Array.isArray(r.users) ? r.users : []; // an empty Lua table arrives as {}
  return at.map((_, k) => { const by = users.find((u) => u.i === k + 1)?.by; return { tick: r.tick, ...(by ? { by } : {}) }; });
}

const AWAY = 'drive_to a place away from the enemies: a walk does not get out among them';
const AWAY_ON_FOOT = 'drive_to another place away from the enemies; when the car cannot drive, walk_to gets out now';
const ASK = 'ask them in chat to step aside, then drive_to again';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Open ground for some 7 tiles behind the vehicle. */
async function freeBehind(h: DriveToHands, v: Vehicle): Promise<boolean> {
  const read = readGround(h.bridge, h.name, v.position), f = { x: Math.sin(v.heading), y: -Math.cos(v.heading) };
  for (let a = 1; a <= 8; a++) for (const s of [-1, 0, 1]) {
    const x = Math.floor(v.position.x - f.x * a - f.y * s), y = Math.floor(v.position.y - f.y * a + f.x * s), bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK);
    if (!'0b'.includes((await read(bx, by))[(y - by * BLOCK) * BLOCK + x - bx * BLOCK]!)) return false;
  }
  return true;
}

const secondsFor = (way: Way[]) => 5 + 1.2 * way.reduce((s, p, i) => s + (i ? dist(way[i - 1]!, p) / Math.max(4, p.v) : 0), 0);

const enemyNear = async (h: DriveToHands, tiles = MOB_TILES): Promise<boolean> => ((await query(h.bridge, ENEMY_CLOSE, { player: h.name, tiles })) as { close: number }).close > 0;

const nearestOf = (way: Way[], p: Pos) => way.reduce((b, q, i) => (dist(q, p) < dist(way[b]!, p) ? i : b), 0);

export async function driveTo(h: DriveToHands, target: Pos, o: DriveToOptions = {}): Promise<DriveToResult> {
  const could = { drive: false }, r = await driveThere(h, target, o, could);
  if (r.ok || o.dryRun || could.drive || r.interrupted || r.ended) return r;
  const v = await readVehicle(h.bridge, h.name).catch(() => null);
  if (v) noteFailedDrive(h.bridge, v.position); // from here a walk gets out, also among enemies
  return r;
}

/** could.drive: set when a call that failed says nothing against the car. */
async function driveThere(h: DriveToHands, target: Pos, o: DriveToOptions, could: { drive: boolean }): Promise<DriveToResult> {
  const t0 = Date.now(), maxMs = (o.maxSeconds ?? DRIVE_SECONDS) * 1000, left = () => maxMs - (Date.now() - t0);
  let car: Car | undefined, seated = false, tiles = 0, crashes = 0;
  let took: { name: string; from: Pos } | undefined; // the car it sits in or sat in, and where the record has it
  let stays = ''; // why it stays in the car
  /** Out of the car, and the car recorded where it stands now. False: still in it, by choice (stays) with an enemy close by. */
  const getOut = async (at: Pos | undefined): Promise<boolean> => {
    let out = false;
    const sits = await readVehicle(h.bridge, h.name).catch(() => null);
    if (sits && await enemyNear(h, OUT_TILES).catch(() => false)) { // a look that fails says nothing: out, as on foot it can at least walk
      await h.releaseAll();
      seated = true;
      stays = `enemies within ${OUT_TILES} tiles: you still sit in the ${sits.name}`;
      if (took) { car = carAt(sits.name, sits.position); o.moved?.(took.name, took.from, sits.position, true, { speed: sits.speed, tick: sits.tick }); }
      return false;
    }
    for (let i = 0; i < 3 && !out; i++) out = await leave(h).catch((e) => { if (e instanceof Cancelled) throw e; return false; });
    seated = !out;
    if (!took) return out;
    const { name, from } = took;
    const stands = out ? await restingPlace(h, name).catch(() => undefined) : undefined;
    const p = stands ?? (await readVehicle(h.bridge, h.name).catch(() => null))?.position ?? at;
    if (p) { car = carAt(name, p); if (stands) o.moved?.(name, from, p); else o.moved?.(name, from, p, true); }
    return out;
  };
  const seconds = () => Math.round((Date.now() - t0) / 1000);
  const fail = (reason: string, more: Record<string, unknown> = {}): DriveToResult => ({ ok: false, reason, ...(car ? { car } : {}), ...(tiles > 1 ? { tiles: Math.round(tiles), seconds: seconds() } : {}), ...(crashes ? { crashes } : {}), ...more });
  try {
    const me = await h.self();
    if (!me.reach) return fail('you have no character now');
    const far = dist(me.position, target);
    let v = await readVehicle(h.bridge, h.name);
    if (!v && far < LEAST_TILES) return fail(`only ${Math.round(far)} tiles: walk_to`);
    if (far > FARTHEST) { could.drive = true; return fail(`${Math.round(far)} tiles is too far for one drive (at most ${FARTHEST}): drive to a place between first`); }
    // ----- which car
    let parked: Parked | undefined, item: string | undefined, spots: Pos[] = [];
    if (!v) {
      const near = await parkedNear(h.bridge, h.name, FETCH_TILES);
      const users = o.mine ? await carUsers(h.bridge, h.name, near.map((c) => c.position)) : [];
      parked = near.find((c, i) => o.mine?.({ ...c, ...users[i] }) ?? true);
      item = parked ? undefined : VEHICLES.find((n) => me.inventory.some((i) => i.name === n));
      if (!parked && !item) {
        const other = near[0] ? `. The ${near[0].name} at ${place(near[0].position)} is somebody else's: ask for it` : '';
        const own = (o.where?.() ?? []).sort((a, b) => dist(a.position, me.position) - dist(b.position, me.position));
        const lost = own.filter((c) => dist(c.position, me.position) + (c.within ?? 0) < FETCH_TILES), stands = own.find((c) => !lost.includes(c));
        if (!o.dryRun) for (const c of lost) o.gone?.(c.name, c.position);
        const mine = [...(lost[0] ? [`Your ${lost[0].name} is not at ${place(lost[0].position)} any more: destroyed, or somebody took it`] : []),
          ...(stands ? [stands.within ? `Your ${stands.name} was last seen rolling at ${place(stands.position)}: it stands within ${Math.ceil(stands.within)} tiles of there`
            : `Your ${stands.name} stands at ${place(stands.position)}, ${Math.round(dist(stands.position, me.position))} tiles from you`] : [])].map((s) => `. ${s}`).join('');
        return fail(`no car: none of yours stands within ${FETCH_TILES} tiles and none is in your bag${mine}${other}`, { next: stands ? `walk_to ${place(stands.position)}, then drive_to again; or craft a car` : 'craft a car, or walk_to' });
      }
      if (item && !(spots = await spotsFor(h, me.position)).length) return fail(`no free ground of 5 x 5 tiles beside you to put the ${item} down`, { next: 'walk_to open ground, then drive_to again' });
    }
    const name = v?.name ?? parked?.name ?? item!, start = v?.position ?? parked?.position ?? spots[0]!;
    const fuelIn = v?.fuel ?? parked?.fuel ?? 0;
    const fuel = FUELS.map(([i, n]) => ({ item: i, count: Math.min(n, me.inventory.reduce((s, x) => s + (x.name === i ? x.count : 0), 0)) })).find((f) => f.count > 0);
    if (fuelIn < FUEL_LOW && !fuel && !fuelIn) return fail(`no fuel for the ${name}: bring coal, wood or solid-fuel in your bag (10 are enough)`, { next: `${v ? 'walk_to gets out; ' : ''}take coal from a chest, then drive_to again` });
    // ----- the way
    let unread = '', deaths = '', known: Danger[] = [];
    /** What the way keeps off, as a walk does (player.ts foes): nests and worms on the map, those only the team knows, and the places where one of the team died. */
    const nests = async (from: Pos): Promise<Danger[]> => {
      const a = routeArea(from, target);
      let told: Danger[] = [];
      unread = '';
      try { told = (await knownTo(h.bridge)?.dangers()) ?? []; } catch (e) {
        if (e instanceof Cancelled) throw e;
        unread = `what the team knows of nests could not be read (${(e as Error).message})`;
      }
      const died = told.filter((n) => n.died);
      try { return known = [...(await readThreats(h.bridge, h.name, { left_top: { x: a.x0, y: a.y0 }, right_bottom: { x: a.x1, y: a.y1 } }, told.filter((n) => !n.died))).nests, ...noteWorms(h.bridge, []), ...died]; } catch (e) {
        if (e instanceof Cancelled) throw e;
        unread = `nests could not be read (${(e as Error).message}): the way may pass them`;
        return known = [...seenSoFar(h.bridge), ...told]; // those remembered still count
      }
    };
    const people = (radius: number) => peopleNear(h.bridge, h.name, radius);
    const plan = async (from: Pos): Promise<Drive> => {
      const foes = await nests(from), near = await people(PEOPLE_PLAN);
      const search = (off: Danger[]) => planDrive(readGround(h.bridge, h.name, from), from, target, bodyOf(name), off, undefined, near);
      deaths = '';
      const d = await search(foes);
      if (d.ok || d.person || !foes.some((n) => n.died)) return d;
      // A place where somebody died is passed when nothing else is left; a nest is not.
      const past = await search(foes.filter((n) => !n.died));
      if (past.ok) deaths = 'no way keeps off the places where one of the team died: it may pass one';
      return past.ok || past.person ? past : d;
    };
    let drive = await plan(start);
    const noWay = (d: Extract<Drive, { ok: false }>) => fail(d.reason, { next: d.person ? ASK : 'walk_to' });
    if (!drive.ok) return noWay(drive);
    const notes = () => [drive.ok && drive.keeps ? `the way passes ${drive.keeps} tiles from a nest` : '', drive.ok && drive.narrow ? 'the way is narrow in places' : '', deaths, unread].filter(Boolean);
    if (o.dryRun) {
      const note = [v ? `you sit in the ${name}` : parked ? `takes your ${name} at ${place(parked.position)}` : `puts down the ${name} from your bag`,
        fuelIn < FUEL_LOW ? (fuel ? `puts in ${fuel.count} ${fuel.item}` : 'little fuel') : '', drive.gap > 12 ? `the car comes no nearer than ${Math.round(drive.gap)} tiles` : '', `on foot about ${Math.round(far / WALK_SPEED)} s`, ...notes()].filter(Boolean).join('; ');
      return { ok: true, position: me.position, from_target: r1(drive.gap), tiles: Math.round(drive.tiles), seconds: Math.round(secondsFor(drive.way)), car: { ...carAt(name, start), health: v ? `${Math.round(v.health)}/${v.maxHealth}` : '' }, note };
    }
    // ----- into the car
    let stood = start;
    if (!v) {
      await h.closeMap(); await h.closeGui(); await h.clearCursor();
      if (item) {
        let p = await h.place(item, spots[0]!);
        for (const s of spots.slice(1)) { if (p.ok || inputStop()) break; o.log?.(`not put down: ${p.reason}`); await h.clearCursor(); p = await h.place(item, s); }
        if (!p.ok) return fail(`could not put the ${item} down: ${p.reason}`, { next: 'walk_to open ground, then drive_to again' });
        stood = p.entity.position;
        if (dist(stood, start) > 2) { drive = await plan(stood); if (!drive.ok) { car = carAt(name, stood); return noWay(drive); } }
      }
      car = carAt(name, stood);
      const at = stood;
      const w = await h.walkTo(at, 2.6, Math.min(30_000, left()));
      if (!w.ok && dist(w.position as Pos ?? me.position, at) > 4) return fail(`could not get to the ${name}: ${w.reason}`, w.interrupted ? { interrupted: w.interrupted as StopReason } : {});
      if (fuelIn < FUEL_LOW && fuel) {
        const [e] = await h.nearby(1, { center: at, names: [name], limit: 1 });
        const f = e ? await h.putInSlot({ name, position: e.position }, 'fuel', 1, { item: fuel.item, n: fuel.count }) : { ok: false as const, reason: 'it is gone' };
        await h.clearCursor(); await h.closeGui();
        if (!f.ok && !fuelIn) return fail(`could not fuel the ${name}: ${f.reason}`);
      }
      if (endWanted()) return fail('a new order came before you got into the car', { ended: true });
      seated = true; // from here on the way out is through leave()
      if (!(await enter(h, name))) {
        if (!(await getOut(undefined))) return fail(`could not get into your ${name}`, { note: stays || 'you still sit in another vehicle', next: AWAY_ON_FOOT });
        const p = (await h.self()).position, now = (await parkedNear(h.bridge, h.name, FETCH_TILES)).filter((c) => c.name === name).sort((a, b) => dist(a.position, at) - dist(b.position, at))[0];
        if (!now) return fail(`could not get into the ${name}: no empty one stands at ${place(at)} any more, somebody may sit in it`, { next: 'look_around, or ask in chat who took it' });
        const d = dist(now.position, p), rolled = dist(now.position, at) > 0.5;
        if (rolled) o.moved?.(name, at, now.position);
        car = carAt(name, now.position);
        return fail(`could not get into the ${name}: it ${rolled ? 'rolled to' : 'stands at'} ${place(now.position)}, ${r1(d)} tiles from you, and one gets in from ${ENTER_TILES} tiles at the most`,
          { next: d > ENTER_TILES ? `walk_to ${place(now.position)}, then drive_to again` : 'walk round it to a free side, then drive_to again' });
      }
      v = await readVehicle(h.bridge, h.name);
      if (v && dist(v.position, at) > 1.5) { // another one of that name stood nearer
        const other = v.position;
        await getOut(undefined);
        return fail(`got into another ${name}, at ${place(other)}: two stand close together`, { ...(stays ? { note: stays } : {}), next: 'walk_to the free side of your car, then drive_to again' });
      }
    }
    seated = true;
    took = { name, from: stood };
    let told = -Infinity;
    const seen = (x: Vehicle) => {
      if (x.tick - told < 60) return;
      told = x.tick;
      o.underWay?.(name, took!.from, x.position, { speed: x.speed, tick: x.tick });
      took!.from = x.position;
    };
    seen(v!);
    let cargo = '';
    try {
      const t = await readTrunk(h.bridge, h.name);
      if (t.length) cargo = `the trunk holds ${t.slice(0, 5).map((i) => `${i.count} ${i.name}`).join(', ')}${t.length > 5 ? ` and ${t.length - 5} things more` : ''}`;
    } catch (e) { if (e instanceof Cancelled) throw e; cargo = `the trunk could not be read (${(e as Error).message})`; }
    const health0 = v!.health;
    // ----- the drive
    const hits: Pos[] = [];
    let end = v!, why: string | undefined, interrupted: StopReason | undefined, lost = false, back = false, asks = false;
    const first = drive.tiles;
    const news = async () => { const before = known; return (await nests(end.position)).filter((n) => !before.some((k) => dist(k, n) < 1)); };
    let mobs = 0, yields = 0, waits = 0, ended = false, on: Way[] | undefined;
    /** Backwards only where nobody stands. */
    const back5 = async (ms?: number) => { const now = await readVehicle(h.bridge, h.name); if (now && !besides(now, await people(PEOPLE_DRIVE)).behind) await backOff(h, ms); };
    const looks = { read: readGround(h.bridge, h.name), people: () => people(PEOPLE_DRIVE), enemy: () => enemyNear(h), seen };
    for (let leg = 0; ; leg++) {
      if (on) drive = { ...drive, way: on } as typeof drive;
      else if (leg) {
        await standStill(h);
        const now = await readVehicle(h.bridge, h.name);
        if (!now) { lost = true; why = 'the vehicle was destroyed'; break; }
        end = now;
        drive = await plan(end.position);
        if (!drive.ok && drive.person && waits++ < MOST_WAITS) { await pause(WAIT_MS); const c = inputStop(); if (c) { interrupted = c.why; why = c.message; break; } continue; }
        if (!drive.ok) { why = drive.reason; asks = !!drive.person; break; }
        if (tiles + drive.tiles > LONGER * first + 150) { why = `the way through land not on the map grows too long (${Math.round(drive.tiles)} tiles more)`; back = true; break; }
      }
      on = undefined;
      if (!drive.ok || !drive.way.length) break;
      const now = await readVehicle(h.bridge, h.name);
      if (now) {
        const by = besides(now, await people(PEOPLE_DRIVE));
        if (by.front) { // it cannot start without touching them
          const c = inputStop();
          if (c) { interrupted = c.why; why = c.message; break; }
          if (waits++ >= MOST_WAITS) { why = `somebody stands right before the ${name}`; asks = true; break; }
          if (!by.behind && waits % 3 === 1 && await freeBehind(h, now)) await backOff(h); else await pause(WAIT_MS);
          continue;
        }
      }
      const r = await driveWay(h, drive.way, { ...looks, maxMs: left(), news, until: async () => endWanted() && !(await enemyNear(h, OUT_TILES)) });
      tiles += r.tiles; crashes += r.crashes;
      end = { ...end, position: r.position, health: r.health };
      if (r.ok) break;
      interrupted = r.interrupted; lost = !!r.lost;
      o.log?.(`${r.reason} at ${r1(r.position.x)},${r1(r.position.y)} after ${Math.round(r.tiles)} tiles, health ${Math.round(r.health)}${r.keys ? ` (${r.keys})` : ''}`);
      if (r.ended) { // a new order; enemies that came near while it braked: on, and it ends later
        if (!(await enemyNear(h, OUT_TILES))) { why = 'a new order came'; ended = true; break; }
        on = drive.way.slice(nearestOf(drive.way, r.position));
        if (leg >= 40) { why = 'too many new starts'; break; }
        continue;
      }
      if (!r.again) { why = r.reason; could.drive = why === 'out of time'; break; }
      if (r.person && ++yields > MOST_YIELDS) { why = `somebody stood on the way ${yields} times`; asks = true; break; }
      if (r.mob && ++mobs <= MOST_MOBS && drive.way.length > 2) { // no time for a new way among biters: a run-up, then on
        await back5(350);
        on = drive.way.slice(nearestOf(drive.way, r.position));
      } else if (r.crashes) {
        hits.push(r.position);
        if (crashes >= MOST_CRASHES || hits.filter((p) => dist(p, r.position) < SAME_TILES).length >= SAME_PLACE) { why = `stuck: it ${r.reason} again and again`; break; }
        await back5();
      }
      const c = inputStop();
      if (c) { interrupted = c.why; why = c.message; break; }
      if (leg >= 40) { why = 'too many new starts'; break; }
    }
    if (lost) { seated = false; car = undefined; o.gone?.(name, took.from); }
    const failedAt = end.position;
    let fled = '';
    // Its own failure among enemies: back over the land it came on until none is near. Where that does not work it stays in the car.
    if (why && !lost && !interrupted && !ended && dist(end.position, stood) > LEAST_TILES && await enemyNear(h, OUT_TILES)) {
      if (crashes) await back5();
      await standStill(h);
      const now = await readVehicle(h.bridge, h.name), d = now && now.fuel ? await planDrive(readGround(h.bridge, h.name, now.position), now.position, stood, bodyOf(name), known, undefined, await people(PEOPLE_PLAN)) : undefined;
      if (now && d?.ok && d.way.length && !besides(now, await people(PEOPLE_DRIVE)).front) {
        const r = await driveWay(h, d.way, { ...looks, maxMs: CLEAR_MS, until: async () => !(await enemyNear(h, CLEAR_TILES)) });
        tiles += r.tiles; crashes += r.crashes; interrupted = r.interrupted; lost = !!r.lost;
        end = { ...end, position: r.position, health: r.health };
        if (lost) { seated = false; car = undefined; o.gone?.(name, took.from); }
        else fled = `drove back from the enemies there, to ${place(end.position)}`;
      }
    }
    const out = lost || await (interrupted ? cleanup(() => getOut(end.position), LEAVE_MS) : getOut(end.position)); // a stopped call may still get out
    const me2 = lost ? end.position : (await h.self()).position;
    const gap = dist(me2, target), hurt = Math.round(health0 - end.health);
    const note = [fled, hurt > 0 ? `the ${name} took ${hurt} damage` : '', ...(end.health < end.maxHealth * 0.4 && !lost ? ['repair it with repair_area'] : []), out ? '' : stays || 'you still sit in it', cargo && lost ? cargo.replace('holds', 'held') : cargo, ...notes()].filter(Boolean).join('; ');
    if (why) {
      const next = lost ? 'walk_to' : stays ? (interrupted || ended || could.drive ? AWAY : AWAY_ON_FOOT) : asks ? ASK : ended ? 'the new order; the same call goes on from here' : interrupted ? 'the same call goes on from here' : back ? `drive_to ${place(stood)} goes back over known land; or drive_to a nearer place` : `look_around, then drive_to again or walk_to (${Math.round(gap)} tiles left)`;
      return fail(`${why} at ${place(failedAt)}`, { position: me2, from_target: r1(gap), ...(interrupted ? { interrupted } : {}), ...(ended ? { ended } : {}), ...(note ? { note } : {}), next });
    }
    return { ok: true, position: { x: r1(me2.x), y: r1(me2.y) }, from_target: r1(gap), tiles: Math.round(tiles), seconds: seconds(), car: { ...car!, health: `${Math.round(end.health)}/${end.maxHealth}` },
      ...(crashes ? { crashes } : {}), ...(note ? { note } : {}), ...(stays ? { next: AWAY } : gap > 12 ? { next: `the car comes no nearer: walk_to ${place(target)}, ${Math.round(gap)} tiles` } : {}) };
  } catch (e) {
    // Stopped, or a read or key that failed: out of the car first.
    if (seated) await cleanup(async () => { await h.releaseAll(); await getOut(undefined); }, LEAVE_MS).catch(() => {});
    return fail((e as Error).message, { ...(seated ? { note: stays || 'you still sit in the car', next: e instanceof Cancelled ? AWAY : AWAY_ON_FOOT } : {}), ...(e instanceof Cancelled ? { interrupted: e.why } : {}) });
  }
}
