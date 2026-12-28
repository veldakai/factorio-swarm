// silo_auto: ticks or unticks the box 'Automatic requests from space platforms' in the window of a rocket silo and reads it back. Ticked,
// the silo has robots bring what the hub of a platform overhead requests (ship-request.ts) and starts the rocket by itself.
// By hand no cargo goes in while it is ticked; launch_rocket reads it too and says so. Measured on 2.1.28 (docs/routines.md, silo_auto).
import { query, type Pos } from '../senses.ts';
import { centre, readTree, siloBox } from '../layout.ts';
import { cleanup } from '../cancel.ts';
import { fromHere, type FromMap, type GroundHands, type MapLook } from './ground-view.ts';
import type { Player } from '../player.ts';

export const SILO_AUTO = { name: 'silo_auto', version: 1 } as const;
/** Two tries from the map of 40 s (ground-view.ts), the walk of 60 s, and 30 s in the window. Written out: the files import each other. */
export const SILO_AUTO_SECONDS = 2 * 40 + 60 + 30;
const SILO = 'rocket-silo';

/** The part of the open silo window that says what it does by itself. for: the platform whose request it fills now; asks: what it has robots bring; cargo: what is in the rocket. */
export type Auto = { x: number; y: number; on: boolean; for: string | null; asks: Record<string, number>; cargo: Record<string, number>; /** Goods the silo put out of the rocket. */ trash: Record<string, number>; covered: boolean; robots: number; /** A finished rocket stands in it. */ ready?: boolean };
export const OPEN_AUTO = `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'rocket-silo' or e.force ~= P.force then return '{}' end
local t, asks, cargo, trash = e.transitional_request_target, {}, {}, {}
for _, s in ipairs(e.get_logistic_sections().sections) do
  for i = 1, s.filters_count do local f = s.get_slot(i) if f.value then asks[type(f.value) == 'string' and f.value or f.value.name] = f.min or 0 end end
end
local iv = e.get_inventory(defines.inventory.rocket_silo_rocket)
for _, c in ipairs(iv and iv.get_contents() or {}) do cargo[c.name] = (cargo[c.name] or 0) + c.count end
local tr = e.get_inventory(defines.inventory.rocket_silo_trash)
for _, c in ipairs(tr and tr.get_contents() or {}) do trash[c.name] = (trash[c.name] or 0) + c.count end
local net = e.surface.find_logistic_network_by_position(e.position, P.force)
return helpers.table_to_json{x = e.position.x, y = e.position.y, on = e.use_transitional_requests, target = t and t.valid and t.name or nil, asks = asks, cargo = cargo, trash = trash, covered = net ~= nil, robots = net and net.all_logistic_robots or 0, ready = e.rocket_silo_status == defines.rocket_silo_status.rocket_ready}`;
const dict = (v: unknown): Record<string, number> => (Array.isArray(v) || !v ? {} : v as Record<string, number>);
/** The open silo window; null when none is open. */
export async function readAuto(h: Pick<Player, 'bridge' | 'name'>): Promise<Auto | null> {
  const r = await query(h.bridge, OPEN_AUTO, { player: h.name });
  if (r.on === undefined) return null;
  return { x: r.x, y: r.y, on: r.on, for: r.target ?? null, asks: dict(r.asks), cargo: dict(r.cargo), trash: dict(r.trash), covered: r.covered, robots: r.robots, ready: r.ready === true };
}

const words = (c: Record<string, number>): string => Object.entries(c).map(([n, k]) => `${k} ${n}`).join(', ');
/** What the silo does by itself, in plain words; '' while its box is off. */
export function autoText(a: Omit<Auto, 'trash'>): string {
  if (!a.on) return '';
  if (!a.for) return `the silo takes automatic requests of platforms; none is being filled now${a.ready ? ', though a finished rocket stands in it' : ''}`;
  return `the silo fills a request of ${a.for} by itself: ${words(a.cargo) || 'nothing'} in the rocket${Object.keys(a.asks).length ? ` of ${words(a.asks)}` : ''}, it starts when that is in`;
}

export type SiloHands = Pick<Player, 'nearby' | 'walkTo' | 'openEntity' | 'closeGui' | 'closeMap' | 'click' | 'until' | 'bridge' | 'name' | 'window'> & { /** With them a silo out of reach is opened from the map. */ looks?: MapLook };
/** on: true ticks the box, false unticks it, undefined only looks. */
export type SiloAutoOptions = { at: Pos; on?: boolean };
export type SiloAutoResult = { ok: boolean; reason?: string; line?: string; next?: string; automatic?: boolean; /** What this call moved from the rocket into the silo's trash. */ to_trash?: Record<string, number> } & FromMap;

/** Silos (by client and place) whose ticked box silo_auto unticked and nobody was seen to tick since: launch_rocket ticks it again after its launch. */
const unticked = new WeakMap<object, Set<string>>();
const place = (p: Pos): string => `${p.x}, ${p.y}`;
export const wasUnticked = (h: Pick<Player, 'bridge'>, p: Pos): boolean => !!unticked.get(h.bridge)?.has(place(p));
/** The box as just read or set: ticked, nothing is owed any more. */
export function noteBox(h: Pick<Player, 'bridge'>, p: Pos, ticked: boolean): void {
  const set = unticked.get(h.bridge) ?? new Set<string>();
  unticked.set(h.bridge, set);
  if (ticked) set.delete(place(p));
  else set.add(place(p));
}

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };

/** From where the character stands, on the map; it walks only when the map does not do it, and says why. Leaves no window open, however it ends. */
export async function siloAuto(h: SiloHands, o: SiloAutoOptions): Promise<SiloAutoResult> {
  try {
    const ground = await h.closeMap();
    if (!ground.ok) refuse(`the remote view is still open (${ground.reason}). Next: close_map, then call again`);
    const [silo] = await h.nearby(4, { center: o.at, names: [SILO], limit: 1, reach: true });
    if (!silo) refuse(`no rocket silo stands at ${o.at.x}, ${o.at.y}. Next: find it with look_around`);
    let why: { not_from_map?: string } = {};
    if (!silo.reachable) {
      if (h.looks) {
        const r = await fromHere(h as SiloHands & GroundHands, h.looks, silo, (x) => inWindow(x, silo, o));
        if (!r.not_from_map) return r;
        why = { not_from_map: r.not_from_map };
      }
      const w = await h.walkTo(silo.position, 8, 60_000);
      if (!w.ok) return { ok: false, reason: `could not walk to the silo: ${w.reason}. Next: walk_to a place beside it, then call again`, ...why };
    }
    return { ...await inWindow(h, silo, o), ...why };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** Opens the silo's window, sets the box, says what stands there and closes the window. */
async function inWindow(h: SiloHands, silo: { name: string; position: Pos }, o: SiloAutoOptions): Promise<SiloAutoResult> {
  const res: SiloAutoResult = { ok: false };
  try {
    const e = await h.openEntity(silo);
    if (!e.ok) refuse(`the silo's window did not open: ${e.reason}. Next: close_gui, then call again`);
    const read = async (): Promise<Auto> => (await readAuto(h)) ?? refuse('the silo window closed during the call. Next: call again');
    let a = await read();
    const was = a.on, first = a;
    if (a.on) noteBox(h, silo.position, true);
    if (o.on !== undefined && a.on !== o.on) {
      const box = (await h.until(async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t && siloBox(t); }, (b) => !!b, 1500, 80)).value;
      const spot = centre(box ?? refuse('the box for automatic requests was not found in the silo window: clicked nothing. Next: call again; when it stays so, tell a person'));
      if (!o.on) noteBox(h, silo.position, false); // before the click: a read that fails after it must not lose it
      await h.click(spot);
      a = (await h.until(read, (x) => x.on === o.on, 1500, 60)).value;
      if (a.on) noteBox(h, silo.position, true);
      // Cargo put in by hand leaves the rocket when the box is ticked, perhaps a moment later.
      if (words(a.cargo) && a.on) a = (await h.until(read, (x) => !words(x.cargo), 600, 60)).value;
    }
    const moved = Object.fromEntries(Object.entries(a.trash).map(([n, k]) => [n, k - (first.trash[n] ?? 0)] as const).filter(([, k]) => k > 0));
    if (words(moved)) res.to_trash = moved;
    res.automatic = a.on;
    res.line = `${o.on === undefined ? '' : was === a.on ? 'nothing to change: ' : `box ${a.on ? 'ticked' : 'unticked'}: `}${autoText(a) || 'the silo sends nothing by itself: its box for automatic requests is off'}${words(moved) ? `; it moved ${words(moved)} from the rocket into the silo's trash` : words(a.trash) ? `; in its trash: ${words(a.trash)}` : ''}`;
    if (o.on !== undefined && a.on !== o.on) refuse('the box did not change. Next: call again');
    if (a.on) {
      const lacks = [...(!a.covered ? [`no roboport covers the silo: place one within 25 tiles of ${a.x}, ${a.y}`] : !a.robots ? ['the roboport at the silo has no logistic-robot: insert_into it, 10 or more'] : [])];
      if (lacks.length) res.next = lacks.join('; ');
      else if (!a.for && a.ready && was) res.next = 'a rocket waits here when no platform overhead requests anything, when the chests hold less than a load, or when its hub has no room: ship_request with an empty item says which';
      else if (!a.for) res.next = 'ship_request sets what the platform requests; with an empty item it says what is still missing';
    } else if (o.on === undefined) res.next = 'on "true" ticks it';
    res.ok = true;
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
  } finally {
    await cleanup(async () => { if (!(await h.closeGui()).ok) res.next = 'the silo window did not close: call close_gui'; }, 1700).catch(() => {});
  }
  return res;
}
