// artillery_auto: ticks or unticks the box 'Auto targeting' in the window of an artillery turret and reads it back. Unticked, the gun
// fires only by hand (artillery_aim). The window is opened by hand in reach, else from the map; it never walks. The answer names the gun,
// its shells, its automatic range and the nests known inside it. Only mouse and keyboard; the sense is read-only. Measured on 2.1.28.
import { query, type Pos } from '../senses.ts';
import { ancestry, centre, descendants, readTree, windows, type Rect, type Tree } from '../layout.ts';
import { cleanup } from '../cancel.ts';
import { fromHere, type FromMap, type GroundHands, type MapLook } from './ground-view.ts';
import type { Player } from '../player.ts';

export const ARTILLERY_AUTO = { name: 'artillery_auto', version: 2 } as const;
/** Two tries from the map of 40 s (ground-view.ts), 30 s in the window and 30 s for the look at the nests. */
export const ARTILLERY_AUTO_SECONDS = 2 * 40 + 30 + 30;
const GUN = 'artillery-turret';

export const OPEN_GUN = `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'artillery-turret' or e.force ~= P.force then return '{}' end
local range = e.prototype.indexed_guns[1].attack_parameters.range * (1 + P.force.artillery_range_modifier) * e.quality.range_multiplier
return helpers.table_to_json{x = e.position.x, y = e.position.y, on = e.artillery_auto_targeting, shells = e.get_item_count('artillery-shell'), range = range}`;
export type GunRead = { x: number; y: number; on: boolean; shells: number; range: number };
/** The box of the open artillery window; null when none is open. */
export async function readGunAuto(h: Pick<Player, 'bridge' | 'name'>): Promise<GunRead | null> {
  const r = await query(h.bridge, OPEN_GUN, { player: h.name });
  return r.on === undefined ? null : { x: r.x, y: r.y, on: r.on, shells: r.shells, range: r.range };
}

/** The box 'Auto targeting': the tick box beside the status line in the window of an artillery turret, or null when it is not in sight. */
export function gunAutoBox(t: Tree): Rect | null {
  const win = windows(t).find((w) => w.cls === 'ContainerGui');
  if (!win) return null;
  const all = descendants(t, win.i), status = all.find((w) => w.cls === 'StatusWidget');
  if (!status) return null;
  const column = ancestry(t, status.i).length;
  return all.find((w) => w.cls === 'agui::CheckBox' && ancestry(t, w.i).length === column && !!w.clip && w.clip.h >= w.rect.h / 2)?.rect ?? null;
}

export type GunAutoHands = Pick<Player, 'nearby' | 'view' | 'openEntity' | 'closeGui' | 'closeMap' | 'click' | 'until' | 'bridge' | 'name' | 'window'> & { /** With them a gun out of reach is opened from the map. */ looks?: MapLook };
/** on: true ticks the box, false unticks it, undefined only looks. */
export type GunAutoOptions = { at: Pos; on?: boolean; /** The spawners and worms on the map or remembered within range of a gun (read-only); without it they are not counted. */ nests?: (gun: Pos, planet: string, range: number) => Promise<Pos[]> };
export type GunAutoResult = { ok: boolean; reason?: string; line?: string; next?: string; /** The box before and after the call. */ was?: boolean; now?: boolean;
  gun?: Pos & { planet: string }; /** In the gun. */ shells?: number; /** Tiles it shoots by itself. */ range?: number; nests_known?: number } & FromMap;

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };
const words = (on: boolean): string => (on ? 'auto targeting is on: the gun fires by itself at nests in its range' : 'auto targeting is off: the gun fires only by artillery_aim');

/** The gun a point means: the one whose box it lies in, else the only one near. Two near and in neither box: refused. */
async function gunAt(h: GunAutoHands, at: Pos) {
  const near = await h.nearby(2, { center: at, names: [GUN], limit: 9, reach: true });
  if (!near.length) refuse(`no artillery turret stands at ${at.x}, ${at.y}. Next: find it with look_around`);
  const inside = near.filter(({ box: b }) => at.x >= b.left_top.x && at.x <= b.right_bottom.x && at.y >= b.left_top.y && at.y <= b.right_bottom.y);
  const meant = inside.length ? inside : near;
  if (meant.length > 1) refuse(`${meant.length} artillery turrets are near ${at.x}, ${at.y}, at ${meant.map((g) => `${g.position.x}, ${g.position.y}`).join(' and ')}: which one is meant is not clear. Nothing was changed. Next: call again with the x, y of one`);
  return meant[0]!;
}

/** From where the character stands: by hand in reach, else from the map. It never walks. Leaves no window open, however it ends. */
export async function artilleryAuto(h: GunAutoHands, o: GunAutoOptions): Promise<GunAutoResult> {
  try {
    const ground = await h.closeMap();
    if (!ground.ok) refuse(`the remote view is still open (${ground.reason}). Next: close_map, then call again`);
    const planet = (await h.view()).surface!; // the view sense always sets it (senses.ts)
    const found = await gunAt(h, o.at), gun = { ...found.position, planet };
    const named = `the artillery turret at ${gun.x}, ${gun.y} on ${planet}`;
    let res: GunAutoResult;
    if (found.reachable) res = await inWindow(h, found, o);
    else {
      res = h.looks ? await fromHere(h as GunAutoHands & GroundHands, h.looks, found, (x) => inWindow(x, found, o)) : { ok: false, not_from_map: 'there is no map to open it from' };
      if (res.not_from_map) res = { ok: false, not_from_map: res.not_from_map, reason: `${named} is out of reach and the map does not open it: ${res.not_from_map}. Nobody walked and nothing was changed. Next: call again when the map shows it in sight, or from beside it` };
    }
    res.gun = gun;
    if (res.shells !== undefined && !res.interrupted) await facts(res, named, o);
    return res;
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** Adds to the line which gun it is, its shells and automatic range, and the nests known inside that range. */
async function facts(res: GunAutoResult, named: string, o: GunAutoOptions): Promise<void> {
  const gun = res.gun!;
  let nests = 'the nests known inside that range were not counted';
  try {
    if (o.nests) {
      const inRange = (await o.nests(gun, gun.planet, res.range!)).filter((n) => Math.hypot(n.x - gun.x, n.y - gun.y) <= res.range!);
      res.nests_known = new Set(inRange.map((n) => `${n.x},${n.y}`)).size;
      nests = `${res.nests_known} enemy nests and worms inside that range in sight now or remembered (fogged ones you have never seen are missing: there may be many more)`;
    }
  } catch (e) {
    nests = `the nests known inside that range could not be counted (${(e as Error).message})`;
  }
  const said = `${named}: ${res.shells} shells in it, shoots by itself to ${Math.round(res.range!)} tiles, ${nests}`;
  if (res.ok) res.line = `${res.line}. ${said[0]!.toUpperCase()}${said.slice(1)}`;
  else res.reason = `${res.reason}. ${said[0]!.toUpperCase()}${said.slice(1)}`;
}
/** Opens the gun's window, sets the box, says what stands there and closes the window. */
async function inWindow(h: GunAutoHands, gun: { name: string; position: Pos }, o: GunAutoOptions): Promise<GunAutoResult> {
  const res: GunAutoResult = { ok: false };
  try {
    const e = await h.openEntity(gun);
    if (!e.ok) refuse(`the gun's window did not open: ${e.reason}. Next: close_gui, then call again`);
    const look = async (): Promise<GunRead> => (await readGunAuto(h)) ?? refuse('the gun window closed during the call. Next: call again');
    const read = async (): Promise<boolean> => (await look()).on;
    const first = await look();
    res.shells = first.shells;
    res.range = first.range;
    let on = first.on;
    res.was = res.now = on;
    if (o.on !== undefined && on !== o.on) {
      const box = (await h.until(async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t && gunAutoBox(t); }, (b) => !!b, 1500, 80)).value;
      await h.click(centre(box ?? refuse('the box for auto targeting was not found in the gun window: clicked nothing. Next: call again; when it stays so, tell a person')));
      res.now = undefined; // a read that fails after the click must not claim the old state
      res.now = on = (await h.until(read, (x) => x === o.on, 1500, 60)).value;
      if (on !== o.on) refuse('the box did not change. Next: call again');
    }
    res.line = `${o.on === undefined ? '' : res.was === on ? 'nothing to change: ' : `box ${on ? 'ticked' : 'unticked'}: `}${words(on)}`;
    res.ok = true;
  } catch (e) {
    res.reason = (e as Error).message;
  } finally {
    await cleanup(async () => { if (!(await h.closeGui()).ok) res.next = 'the gun window did not close: call close_gui'; }, 1700).catch(() => {});
  }
  return res;
}
