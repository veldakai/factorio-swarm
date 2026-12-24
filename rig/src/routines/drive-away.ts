// Away from enemies by car, for an agent that sits in one or stands beside one while nobody drives (agent/src/self-defence.ts): in if
// need be, then towards the nearest loaded turrets of the team (none it has seen empty since they were loaded), else to open land away from the enemies, until the place is safe
// (drive-to.ts, away). The player stays in the car. No model call, and nothing is put down first; an empty tank is fuelled from trunk or bag.
import { Cancelled } from '../cancel.ts';
import { readCombat } from '../combat.ts';
import { enter, parkedNear, readVehicle, type Parked } from '../drive.ts';
import { FARTHEST } from '../drive-path.ts';
import { placeNow } from '../place.ts';
import { seenKinds } from '../refuge.ts';
import { TURRET_TILES } from '../safe-route.ts';
import { query, type Pos } from '../senses.ts';
import { enemiesInSight, knownTo } from '../threats.ts';
import { anyFuel, carUsers, driveTo, SCREEN_TILES, type DriveToHands, type DriveToOptions } from './drive-to.ts';

/** A car this near is got into, some 2 s on foot: a group shows on the map 64 tiles off or more, over 4 s for a medium biter. Mining by hand moves the body some way from it. */
export const CAR_BESIDE = 20;
/** An enemy this near bites the body wherever it goes: it has no part in the race to the vehicle. */
export const AT_BODY = 5;
const GET_IN = 2.6; // tiles from the vehicle: so near the body walks
/** Before the first enemy was on the screen: a medium biter, faster than small and big ones. */
const UNSEEN_KIND = 'medium-biter';
/** Without turrets to go to: so far, straight away from the enemies or a quarter turn to a side. */
export const AWAY_TILES = 250;
const SIDES = [0, 1, -1, 2, -2]; // eighths of a circle from straight away
const WALK_MS = 4000;

export type DriveAwayHands = DriveToHands;
export type DriveAwayResult = { ok: true; from: Pos; position: Pos; tiles: number; toward: 'turrets' | 'away' } | { ok: false; reason: string; seated: boolean };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

const SPEEDS = `local P = game.get_player(A.player)
local c, by = P.character, {}
for _, n in ipairs(A.kinds) do
  local k = prototypes.entity[n]
  if k and k.type == 'unit' then by[n] = k.speed * 60 end
end
local foot = c and math.max(P.character_running_speed, c.prototype.running_speed * (1 + P.force.character_running_speed_modifier)) * 60 or 0
return helpers.table_to_json{foot = foot, speeds = by}`;
/** How fast the body runs, also while it shoots and is slowed by that, and these kinds of enemies (tiles/s). */
export const readSpeeds = (b: DriveAwayHands['bridge'], player: string, kinds: string[]): Promise<{ foot: number; speeds: Record<string, number> }> => query(b, SPEEDS, { player, kinds });

/** Whether the body is at the vehicle before every enemy in sight, those apart that bite it already. */
async function winsRace(h: Pick<DriveAwayHands, 'bridge' | 'name' | 'self'>, car: Pos): Promise<boolean> {
  const me = (await h.self()).position, off = dist(me, car) - GET_IN;
  if (off <= 0) return true;
  const near = Math.min(Infinity, ...(await enemiesInSight(h.bridge, h.name)).units.filter((u) => dist(u, me) > AT_BODY).map((u) => dist(u, car)));
  if (near === Infinity) return true;
  const kinds = seenKinds(h.bridge, placeNow(h.bridge).surface), { foot, speeds } = await readSpeeds(h.bridge, h.name, [...kinds, UNSEEN_KIND]);
  const seen = kinds.flatMap((k) => speeds[k] ?? []);
  return off / foot < Math.max(0, near - GET_IN) / Math.max(...(seen.length ? seen : [speeds[UNSEEN_KIND]!]));
}

/** The own car that stands beside the player with fuel in it, or in its trunk or the bag, if there is one and the player is there before the enemies. */
export async function carBeside(h: Pick<DriveAwayHands, 'bridge' | 'name' | 'self'>, mine?: DriveToOptions['mine']): Promise<{ name: string; position: Pos } | undefined> {
  const near: Parked[] = [];
  for (const c of await parkedNear(h.bridge, h.name, CAR_BESIDE)) if (c.fuel > 0 || await anyFuel(h, c.position)) near.push(c);
  const users = mine ? await carUsers(h.bridge, h.name, near.map((c) => c.position)) : [];
  for (const [i, c] of near.entries()) if ((mine?.({ ...c, ...users[i] }) ?? true) && await winsRace(h, c.position)) return c;
  return undefined;
}

/** Never throws. o: whose car it is and the record of it, as for drive_to. */
export async function driveAway(h: DriveAwayHands, o: DriveToOptions = {}): Promise<DriveAwayResult> {
  let seated = false;
  const fail = (reason: string): DriveAwayResult => ({ ok: false, reason, seated });
  try {
    await h.closeMap(); await h.closeGui(); // with the map open the keys move the map
    let v = await readVehicle(h.bridge, h.name);
    if (!v) {
      const c = await carBeside(h, o.mine);
      if (!c) return fail(`no car of yours with fuel stands within ${CAR_BESIDE} tiles that you reach before the enemies`);
      await h.walkTo(c.position, 2.6, WALK_MS, 4, false);
      if (!(await enter(h, c.name)) || !(v = await readVehicle(h.bridge, h.name))) return fail(`could not get into the ${c.name}`);
    }
    seated = true;
    if (!v.fuel && !(await anyFuel(h))) return fail(`the ${v.name} has no fuel`);
    const from = v.position;
    const units = await enemiesInSight(h.bridge, h.name).then((s) => s.units.filter((u) => dist(u, from) <= SCREEN_TILES), (e) => { if (e instanceof Cancelled) throw e; return [] as Pos[]; });
    // Turrets this screen shows empty or gone are no refuge, for this flight and the next ones, whatever the team's notes say.
    const known = knownTo(h.bridge);
    if (known?.turretsSeen) try { await known.turretsSeen(await readCombat(h.bridge, h.name)); } catch (e) { if (e instanceof Cancelled) throw e; o.log?.(`own turrets on the screen: ${(e as Error).message}`); }
    const guns = await Promise.resolve(known?.turrets()).catch(() => undefined) ?? [];
    const gun = guns.filter((t) => dist(t, from) > TURRET_TILES && dist(t, from) <= FARTHEST).sort((a, b) => dist(a, from) - dist(b, from))[0];
    const mid = { x: units.reduce((n, u) => n + u.x, 0) / (units.length || 1), y: units.reduce((n, u) => n + u.y, 0) / (units.length || 1) };
    const off = units.length ? Math.atan2(from.y - mid.y, from.x - mid.x) : v.heading - Math.PI / 2; // nothing seen: straight ahead
    const ways: { to: Pos; toward: 'turrets' | 'away' }[] = [...(gun ? [{ to: gun, toward: 'turrets' as const }] : []),
      ...SIDES.map((k) => ({ to: { x: from.x + AWAY_TILES * Math.cos(off + (k * Math.PI) / 4), y: from.y + AWAY_TILES * Math.sin(off + (k * Math.PI) / 4) }, toward: 'away' as const }))];
    let why = '';
    for (const w of ways) {
      const r = await driveTo(h, w.to, { ...o, away: true });
      if (r.ok || r.ended) return { ok: true, from, position: r.position as Pos, tiles: Math.round(dist(from, r.position as Pos)), toward: w.toward };
      why = r.reason;
      if (r.interrupted || !(await readVehicle(h.bridge, h.name))) { seated = !!r.interrupted; break; } // stopped, or the car is gone
    }
    return fail(why);
  } catch (e) { return fail((e as Error).message); }
}
