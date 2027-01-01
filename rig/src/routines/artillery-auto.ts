// artillery_auto: ticks or unticks the box 'Auto targeting' in the window of an artillery turret and reads it back. Unticked, the gun
// fires only by hand (artillery_aim). The window is reached as silo_auto reaches a silo: by hand in reach, else from the map, else after
// a walk. Only mouse and keyboard; the sense is read-only. Measured on 2.1.28.
import { query, type Pos } from '../senses.ts';
import { ancestry, centre, descendants, readTree, windows, type Rect, type Tree } from '../layout.ts';
import { cleanup } from '../cancel.ts';
import { fromHere, type FromMap, type GroundHands, type MapLook } from './ground-view.ts';
import type { Player } from '../player.ts';

export const ARTILLERY_AUTO = { name: 'artillery_auto', version: 1 } as const;
/** Two tries from the map of 40 s (ground-view.ts), the walk of 60 s, and 30 s in the window. */
export const ARTILLERY_AUTO_SECONDS = 2 * 40 + 60 + 30;
const GUN = 'artillery-turret';

export const OPEN_GUN = `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'artillery-turret' or e.force ~= P.force then return '{}' end
return helpers.table_to_json{x = e.position.x, y = e.position.y, on = e.artillery_auto_targeting}`;
/** The box of the open artillery window; null when none is open. */
export async function readGunAuto(h: Pick<Player, 'bridge' | 'name'>): Promise<{ x: number; y: number; on: boolean } | null> {
  const r = await query(h.bridge, OPEN_GUN, { player: h.name });
  return r.on === undefined ? null : { x: r.x, y: r.y, on: r.on };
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

export type GunAutoHands = Pick<Player, 'nearby' | 'walkTo' | 'openEntity' | 'closeGui' | 'closeMap' | 'click' | 'until' | 'bridge' | 'name' | 'window'> & { /** With them a gun out of reach is opened from the map. */ looks?: MapLook };
/** on: true ticks the box, false unticks it, undefined only looks. */
export type GunAutoOptions = { at: Pos; on?: boolean };
export type GunAutoResult = { ok: boolean; reason?: string; line?: string; next?: string; /** The box before and after the call. */ was?: boolean; now?: boolean } & FromMap;

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };
const words = (on: boolean): string => (on ? 'auto targeting is on: the gun fires by itself at nests in its range' : 'auto targeting is off: the gun fires only by artillery_aim');

/** From where the character stands, on the map; it walks only when the map does not do it, and says why. Leaves no window open, however it ends. */
export async function artilleryAuto(h: GunAutoHands, o: GunAutoOptions): Promise<GunAutoResult> {
  try {
    const ground = await h.closeMap();
    if (!ground.ok) refuse(`the remote view is still open (${ground.reason}). Next: close_map, then call again`);
    const [gun] = await h.nearby(2, { center: o.at, names: [GUN], limit: 1, reach: true });
    if (!gun) refuse(`no artillery turret stands at ${o.at.x}, ${o.at.y}. Next: find it with look_around`);
    let why: { not_from_map?: string } = {};
    if (!gun!.reachable) {
      if (h.looks) {
        const r = await fromHere(h as GunAutoHands & GroundHands, h.looks, gun!, (x) => inWindow(x, gun!, o));
        if (!r.not_from_map) return r;
        why = { not_from_map: r.not_from_map };
      }
      const w = await h.walkTo(gun!.position, 8, 60_000);
      if (!w.ok) return { ok: false, reason: `could not walk to the gun: ${w.reason}. Next: walk_to a place beside it, then call again`, ...why };
    }
    return { ...await inWindow(h, gun!, o), ...why };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** Opens the gun's window, sets the box, says what stands there and closes the window. */
async function inWindow(h: GunAutoHands, gun: { name: string; position: Pos }, o: GunAutoOptions): Promise<GunAutoResult> {
  const res: GunAutoResult = { ok: false };
  try {
    const e = await h.openEntity(gun);
    if (!e.ok) refuse(`the gun's window did not open: ${e.reason}. Next: close_gui, then call again`);
    const read = async (): Promise<boolean> => (await readGunAuto(h))?.on ?? refuse('the gun window closed during the call. Next: call again');
    let on = await read();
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
