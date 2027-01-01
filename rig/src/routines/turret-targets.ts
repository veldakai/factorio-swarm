// turret_targets: sets the target priority list of a turret and the box 'Ignore unlisted targets' in its window, on a space platform
// (through the remote view) or on the ground, only where they differ, and reads them back. In the window (measured on 2.1.28): the
// list is a row of slots with an empty one after the last filled; a click on a slot opens a selection window with a search box, the
// item chosen goes into that slot; a right click empties a slot and the others stay where they are. The sense is read-only.
import { query, type Pos } from '../senses.ts';
import { ancestry, centre, descendants, readTree, windows, type Rect, type Tree } from '../layout.ts';
import { cleanup, runningSignal } from '../cancel.ts';
import { MOUSE } from '../keys.ts';
import { fromHere, withHands, GROUND_SETTLE_MS, type FromMap, type GroundHands, type MapLook } from './ground-view.ts';
import { platformView, wait, type ViewResult } from './platform-view.ts';
import { readPlatforms } from './launch-rocket.ts';
import type { Player } from '../player.ts';

export const TURRET_TARGETS = { name: 'turret_targets', version: 1 } as const;
/** One row of the window holds 10 slots; the row is not scrolled. */
export const MAX_TARGETS = 10;
/** A whole platform's guns: about 14 windows of up to 8 choices each. A call that runs out of time says what it did; the next one goes on. */
export const PLATFORM_SECONDS = 420;
export const TURRET_TARGETS_SECONDS = PLATFORM_SECONDS + 30;
const TYPES = ['ammo-turret', 'electric-turret', 'fluid-turret'];
/** Entities the game shows under other words than their name with spaces (2.1.28 locale): the selection window's search wants the shown words. */
const SHOWN: Record<string, string> = {
  'small-worm-turret': 'small worm', 'medium-worm-turret': 'medium worm', 'big-worm-turret': 'big worm', 'behemoth-worm-turret': 'behemoth worm',
  'gleba-spawner': 'egg raft', 'gleba-spawner-small': 'small egg raft',
};
export const shownEntity = (name: string): string => SHOWN[name] ?? name.replace(/-/g, ' ');

export type Targets = { targets: string[]; ignore_unprioritised: boolean };
export const OPEN_TARGETS = `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.force ~= P.force or not (e.type == 'ammo-turret' or e.type == 'electric-turret' or e.type == 'fluid-turret') then return '{}' end
local list, filled = {}, 0
for i = 1, 40 do
  local ok, p = pcall(e.get_priority_target, i)
  if not ok then break end
  list[i] = p and p.name or ''
  if p then filled = i end
end
for i = #list, filled + 1, -1 do list[i] = nil end
return helpers.table_to_json{ignore = e.ignore_unprioritised_targets, list = list}`;
/** The list (slot by slot, '' for an empty one) and box of the open turret window; null when none is open. */
export async function readTargets(h: Pick<Player, 'bridge' | 'name'>): Promise<Targets | null> {
  const r = await query(h.bridge, OPEN_TARGETS, { player: h.name });
  return r.ignore === undefined ? null : { targets: Array.isArray(r.list) ? r.list : [], ignore_unprioritised: r.ignore };
}

/** Which of the names are no entity of the game, and the type of a turret's name. */
export const NAMES = `local unknown = {}
for _, n in ipairs(A.names) do if not prototypes.entity[n] then unknown[#unknown+1] = n end end
local t = prototypes.entity[A.turret]
return helpers.table_to_json{unknown = unknown, type = t and t.type or nil}`;

/** The own turrets of a platform, of one kind when name is given. */
export const PLATFORM_TURRETS = `local P = game.get_player(A.player)
local p = P.force.platforms[A.index]
local out = {}
if p and p.valid and p.surface then
  for _, e in ipairs(p.surface.find_entities_filtered{type = {'ammo-turret', 'electric-turret', 'fluid-turret'}, force = P.force}) do
    if A.name == '' or e.name == A.name then out[#out+1] = {name = e.name, x = e.position.x, y = e.position.y} end
  end
end
return helpers.table_to_json{list = out}`;
export type Turret = { name: string; x: number; y: number };
export async function readPlatformTurrets(h: Pick<Player, 'bridge' | 'name'>, index: number, name: string): Promise<Turret[]> {
  const r = await query(h.bridge, PLATFORM_TURRETS, { player: h.name, index, name });
  return Array.isArray(r.list) ? r.list : [];
}

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };

/** The clicks a turret's window takes; each verifies nothing, applyTargets reads after every one. */
export type TargetWindow = {
  read(): Promise<Targets>;
  /** Right click on slot i: it is emptied. */ remove(i: number): Promise<void>;
  /** The name into slot i, through the selection window. */ choose(i: number, name: string): Promise<void>;
  tick(): Promise<void>;
};
const same = (a: Targets, b: Targets): boolean => a.ignore_unprioritised === b.ignore_unprioritised && a.targets.join() === b.targets.join();
/** Brings the open window to what is wanted, only where it differs, and returns how it was and how it is. */
export async function applyTargets(w: TargetWindow, want: Targets): Promise<{ was: Targets; now: Targets }> {
  const was = await w.read();
  let now = was;
  for (let i = 0; i < want.targets.length; i++) {
    if (now.targets[i] === want.targets[i]) continue;
    const had = now.targets[i] ?? '';
    try {
      await w.choose(i, want.targets[i]);
      now = await w.read();
      if (now.targets[i] !== want.targets[i]) refuse(`${want.targets[i]} did not get into slot ${i + 1}; the list now reads ${listed(now)}`);
    } catch (e) {
      throw await emptyWrong(w, i, had, want.targets[i], e as Error);
    }
  }
  // Extra slots, from the last one back.
  for (let i = now.targets.length - 1; i >= want.targets.length; i--) {
    if (!now.targets[i]) continue;
    await w.remove(i);
    now = await w.read();
    if (now.targets[i]) refuse(`slot ${i + 1} did not empty; the list now reads ${listed(now)}`);
  }
  if (now.ignore_unprioritised !== want.ignore_unprioritised) {
    await w.tick();
    now = await w.read();
  }
  if (!same(now, want)) refuse(`the window does not read as asked: ${words(now)}`);
  return { was, now };
}
/** After a failed choice: a wrong entry it left in the slot is emptied again. Returns what to throw. */
async function emptyWrong(w: TargetWindow, i: number, had: string, name: string, failed: Error): Promise<Error> {
  const slot = async () => (await w.read()).targets[i] ?? '';
  let wrong = '';
  try {
    wrong = await slot();
    if (!wrong || wrong === had || wrong === name) return failed;
    await w.remove(i);
    if (!await slot()) return new Refused(`${failed.message}; the wrong ${wrong} was emptied from slot ${i + 1}`);
  } catch {
    if (!wrong) return failed; // the window cannot be read: the choice's own failure says why
  }
  return new Refused(`${failed.message}; ${wrong} may still be in slot ${i + 1}`);
}
const listed = (t: Targets): string => t.targets.map((x) => x || '(empty)').join(', ') || 'no list';
export const words = (t: Targets): string => `${listed(t)}; ignore unlisted ${t.ignore_unprioritised ? 'on' : 'off'}`;

/** The parts of the turret window: the slots of the list and the box under it. */
export function turretParts(t: Tree): { slots: Rect[]; box: Rect | null } | null {
  const win = windows(t).find((w) => w.cls === 'TurretGui');
  if (!win) return null;
  const all = descendants(t, win.i), row = all.find((w) => w.cls === 'DragPaneWidget');
  if (!row) return null;
  const pane = [...ancestry(t, row.i)].length;
  const slots = descendants(t, row.i).filter((w) => w.cls === 'ChooseButton' && w.clip).map((w) => w.rect);
  // The box stands in the column of the list's scroll pane, two levels above the row.
  const box = all.find((w) => w.cls === 'agui::CheckBox' && w.i > row.i && !!w.clip && ancestry(t, w.i).length === pane - 2)?.rect ?? null;
  return { slots, box };
}
/** The open selection window: its search box, the cells that show and the tabs. */
function picker(t: Tree): { search: Rect | null; field: boolean; cells: Rect[]; tabs: Rect[] } | null {
  const win = windows(t).find((w) => w.cls === 'SelectListGui');
  if (!win) return null;
  const all = descendants(t, win.i).filter((w) => !!w.clip);
  return { search: all.find((w) => w.cls === 'SearchBar')?.rect ?? null, field: all.some((w) => w.cls === 'agui::TextField'),
    cells: all.filter((w) => w.cls === 'SimpleSlot').map((w) => w.rect), tabs: all.filter((w) => w.cls === 'ItemGroupTab').map((w) => w.rect) };
}

export type WindowHands = Pick<Player, 'click' | 'type' | 'tap' | 'until' | 'bridge' | 'name' | 'window'>;
/** Choices tried for one name before giving up: a search may show several cells. */
const PICKS = 6;
export function targetWindow(h: WindowHands): TargetWindow {
  const tree = () => readTree(h.bridge, h.window.pxPerPt);
  const parts = async () => (await h.until(async () => { const t = await tree(); return t && turretParts(t); }, (p) => !!p, 1500, 60)).value
    ?? refuse('the list of targets was not found in the window');
  const pick = async <T>(ok: (p: NonNullable<ReturnType<typeof picker>>) => T, ms: number) =>
    (await h.until(async () => { const t = await tree(), p = t && picker(t); return p && ok(p) ? p : null; }, (p) => !!p, ms, 50)).value;
  const read = async () => (await readTargets(h)) ?? refuse('the turret window closed during the call. Next: call again');
  const clickSlot = async (i: number, button?: number) => {
    const s = (await parts()).slots[i] ?? refuse(`slot ${i + 1} is not in sight in the window`);
    await h.click(centre(s), button);
  };
  const changed = async (before: Targets) => { await h.until(read, (x) => !same(x, before), 1500, 60); };
  return {
    read,
    async remove(i) { const before = await read(); await clickSlot(i, MOUSE.right); await changed(before); },
    async choose(i, name) {
      const text = shownEntity(name);
      for (let k = 0; k < PICKS; k++) {
        const before = await read();
        await clickSlot(i);
        let p = await pick(() => true, 1500) ?? refuse('the selection window did not open');
        if (!p.field) {
          await h.click(centre(p.search ?? refuse('the selection window has no search box')));
          if (!await pick((x) => x.field, 1000)) refuse('the search box of the selection window did not open');
          await wait(250); // the box takes the keyboard a frame after it shows
        }
        await h.type(text);
        await wait(400);
        p = await pick(() => true, 500) ?? refuse('the selection window closed while searching');
        for (let tab = 0; !p.cells.length && tab < p.tabs.length; tab++) {
          await h.click(centre(p.tabs[tab]));
          await wait(200);
          p = await pick(() => true, 500) ?? refuse('the selection window closed while searching');
        }
        if (k >= p.cells.length) break;
        await h.click(centre(p.cells[k]));
        await changed(before);
        if ((await read()).targets[i] === name) return;
        if (await pick(() => true, 200)) await h.tap('toggle-menu'); // still open: this cell chose nothing
      }
      const t = await tree();
      if (t && picker(t)) await h.tap('toggle-menu');
      refuse(`${name} was not found in the selection window (searched "${text}")`);
    },
    async tick() {
      const before = await read(), p = await parts();
      await h.click(centre(p.box ?? refuse('the box to ignore unlisted targets was not found: clicked nothing')));
      await changed(before);
    },
  };
}

export type TargetHands = WindowHands & GroundHands & Pick<Player, 'walkTo' | 'closeGui'> & { looks?: MapLook };
export type TargetOptions = {
  /** A space platform of ours; none: the planet the character stands on. */ platform?: string;
  /** A kind of turret (all of them on a platform) or the place of one. */ turret: string | Pos;
  want: Targets; dryRun?: boolean;
};
export type TurretResult = { turret: string; x: number; y: number; was?: Targets; now?: Targets; reason?: string };
export type TargetResult = { ok: boolean; reason?: string; next?: string; platform?: string; line?: string; turrets?: TurretResult[];
  /** dry_run: turrets with an empty list. */ without_list?: string[] } & FromMap;

const place = (t: { x: number; y: number }): string => `${t.x}, ${t.y}`;
/** What is said of the whole call once every turret was tried. */
export function summary(all: number, done: TurretResult[], want: Targets, dry: boolean): Pick<TargetResult, 'ok' | 'line' | 'reason' | 'without_list' | 'next'> {
  const failed = done.filter((t) => t.reason), read = done.filter((t) => !t.reason);
  if (dry) {
    const without = read.filter((t) => !t.now!.targets.length).map((t) => `${t.turret} at ${place(t)}`);
    return { ok: !failed.length && done.length === all, without_list: without, line: `${read.length} of ${all} turrets read, ${without.length} with no list`,
      ...(failed.length || done.length < all ? { reason: failed[0]?.reason ?? 'not all turrets were reached' } : {}) };
  }
  const changed = read.filter((t) => !same(t.was!, t.now!)).length;
  const line = `${read.length} of ${all} turrets read as asked (${words(want)}); ${changed} changed, ${read.length - changed} already so`;
  if (!failed.length && done.length === all) return { ok: true, line };
  return { ok: false, line, reason: failed.length ? `${failed.length} not set: ${failed[0].turret} at ${place(failed[0])}: ${failed[0].reason}` : `${all - done.length} turrets not reached`,
    next: 'call again: only what differs is clicked' };
}
/** Changes in flight have lost ships: refused; a look is allowed. */
export const flightRefusal = (p: { name: string; location: string | null }, dry: boolean): string | null =>
  !dry && !p.location ? `${p.name} is in flight between planets: changing targets in flight has lost ships. Next: do it at a stop (dry_run true only reads)` : null;

/** Before anything is clicked: names the game knows, no more than the row holds, and a turret kind that has a list. */
export async function checkOrder(h: Pick<Player, 'bridge'>, o: TargetOptions): Promise<string | null> {
  const names = o.dryRun ? [] : o.want.targets;
  if (names.length > MAX_TARGETS) return `${names.length} targets, but the list takes at most ${MAX_TARGETS} here. Nothing was changed`;
  if (!names.length && typeof o.turret !== 'string') return null;
  const r = await query(h.bridge, NAMES, { names, turret: typeof o.turret === 'string' ? o.turret : '' });
  const unknown: string[] = Array.isArray(r.unknown) ? r.unknown : [];
  if (unknown.length) return `the game knows no ${unknown.join(', ')} (names like big-metallic-asteroid). Nothing was changed`;
  if (typeof o.turret === 'string' && !TYPES.includes(r.type)) return `${o.turret} is no turret with a target list (gun-turret, rocket-turret, railgun-turret, laser-turret, tesla-turret). Nothing was changed`;
  return null;
}

export async function turretTargets(h: TargetHands, o: TargetOptions): Promise<TargetResult> {
  try {
    const bad = await checkOrder(h, o);
    if (bad) return { ok: false, reason: bad };
    return o.platform !== undefined ? await onPlatform(h, o) : await onGround(h, o);
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** Opens one turret, reads or sets it, closes it; a failure becomes the turret's reason. */
async function oneTurret(h: TargetHands, t: { name: string; position: Pos }, o: TargetOptions): Promise<TurretResult> {
  const res: TurretResult = { turret: t.name, x: t.position.x, y: t.position.y };
  const w = targetWindow(h);
  try {
    const e = await h.openEntity(t);
    if (!e.ok) refuse(`its window did not open: ${e.reason}`);
    if (o.dryRun) res.was = res.now = await w.read();
    else {
      res.was = await w.read();
      Object.assign(res, await applyTargets(w, o.want));
    }
  } catch (e) {
    res.reason = (e as Error).message;
    res.now = await readTargets(h).then((x) => x ?? undefined).catch(() => undefined);
  } finally {
    await cleanup(async () => { await h.closeGui(); }, 1700).catch(() => {});
  }
  return res;
}

/** Turret after turret into done, until go() says no or the call is stopped: a turret not tried is not recorded. */
export async function eachTurret(list: Turret[], go: () => Promise<boolean>, one: (t: Turret) => Promise<TurretResult>, done: TurretResult[]): Promise<void> {
  for (const t of list) {
    if (!await go() || runningSignal()?.aborted) return;
    done.push(await one(t));
  }
}

async function onGround(h: TargetHands, o: TargetOptions): Promise<TargetResult> {
  const at = typeof o.turret === 'string' ? refuse('on the ground name one turret by x,y: a kind name means all of one kind on a platform') : o.turret;
  const ground = await h.closeMap();
  if (!ground.ok) refuse(`the remote view is still open (${ground.reason}). Next: close_map, then call again`);
  const [found] = await h.nearby(2, { center: at, types: TYPES, limit: 1, reach: true });
  if (!found) refuse(`no turret stands at ${at.x}, ${at.y}. Next: find it with look_around`);
  const turret = found!;
  const inWindow = async (x: TargetHands): Promise<TargetResult> => {
    const t = await oneTurret(x, turret, o);
    return { ...summary(1, [t], o.want, !!o.dryRun), turrets: [t], ...(t.reason ? { ok: false, reason: t.reason } : {}) };
  };
  let why: { not_from_map?: string } = {};
  if (!turret.reachable) {
    if (h.looks) {
      const r = await fromHere(h, h.looks, turret, inWindow);
      if (!r.not_from_map) return r;
      why = { not_from_map: r.not_from_map };
    }
    const w = await h.walkTo(turret.position, 8, 60_000);
    if (!w.ok) return { ok: false, reason: `could not walk to the turret: ${w.reason}. Next: walk_to a place beside it, then call again`, ...why };
  }
  return { ...await inWindow(h), ...why };
}

/** The share of the screen one drag of the camera covers at most, and the first small move that makes a press a drag. */
const DRAG = 0.3, NUDGE = 40;
async function onPlatform(h: TargetHands, o: TargetOptions): Promise<TargetResult> {
  const res: ViewResult = { ok: false }, view = platformView(h, res);
  const done: TurretResult[] = [];
  let all = 0, refused = '';
  const closeGui = async () => (await view.shut() ? { ok: true as const } : { ok: false as const, reason: 'the window did not close' });
  /** Where on screen a thing is, dragging the camera there when it is off screen (the next call drags it back to the hub). */
  const onScreen = async (p: Pos): Promise<Pos> => {
    for (let i = 0; i < 8; i++) {
      try { return await view.pointOf(p); } catch { /* off screen: drag */ }
      const v = await h.view(), at = h.toScreen(p, v), cx = h.window.w / 2, cy = h.window.h / 2;
      const clamp = (n: number, m: number) => Math.max(-m, Math.min(m, n));
      const mx = clamp(cx - at.x, h.window.w * DRAG), my = clamp(cy - at.y, h.window.h * DRAG);
      await h.seq([
        { op: 'mouse_move', x: cx, y: cy }, { op: 'wait', ms: 50 }, { op: 'mouse_button', button: MOUSE.left, down: true }, { op: 'wait', ms: 50 },
        { op: 'mouse_move', x: cx + NUDGE, y: cy }, { op: 'wait', ms: 50 }, { op: 'mouse_move', x: cx + mx, y: cy + my }, { op: 'wait', ms: 100 },
        { op: 'mouse_button', button: MOUSE.left, down: false },
      ]);
      await wait(250);
      await view.shut(); // the press may have opened what stood under it
    }
    return view.pointOf(p);
  };
  const openEntity = async (t: { name: string; position: Pos }) => {
    const bad = (reason: string) => ({ ok: false as const, reason });
    if (!await view.shut()) return bad('a window in the remote view did not close');
    const at = await onScreen(t.position);
    await h.moveMouse(at);
    const here = (name: string | null | undefined, p: Pos | undefined) => name === t.name && !!p && Math.hypot(p.x - t.position.x, p.y - t.position.y) < 0.2;
    if (!(await h.until(view.screen, (s) => here(s.selected, s.at), 800)).held) return bad(`the mouse finds no ${t.name} there on the platform`);
    await h.click(at);
    const w = (await h.until(() => h.opened(), (x) => x !== null, 1500)).value;
    return w && here(w.name, w.position) ? { ok: true as const, opened: w } : bad(w ? `the window of ${w.name} opened instead` : 'the window did not open');
  };
  const viewHands = withHands(h, { openEntity, closeGui } as Partial<Record<keyof TargetHands, unknown>>);
  // From the character's own screen: a window or a thing in the hand would take the clicks meant for the platform.
  for (const step of [() => h.closeGui(), () => h.closeMap(), () => h.clearCursor()]) { const s = await step(); if (!s.ok) return { ok: false, reason: s.reason }; }
  await view.run(async () => {
    const entered = await view.enter(o.platform);
    const flying = flightRefusal(entered.platform, !!o.dryRun);
    if (flying) view.refuse(flying);
    const kind = typeof o.turret === 'string' ? o.turret : '', at = typeof o.turret === 'string' ? null : o.turret;
    let list = await readPlatformTurrets(h, entered.platform.index, kind);
    if (at) list = list.filter((t) => Math.abs(t.x - at.x) <= 1 && Math.abs(t.y - at.y) <= 1).slice(0, 1);
    if (!list.length) view.refuse(kind ? `${entered.platform.name} has no ${kind}` : `no turret stands at ${at!.x}, ${at!.y} on ${entered.platform.name}`);
    all = list.length;
    await eachTurret(list, async () => {
      await view.guard();
      const now = (await readPlatforms(h)).list.find((p) => p.index === entered.platform.index);
      refused = (now && flightRefusal(now, !!o.dryRun)) || '';
      return !refused;
    }, (t) => oneTurret(viewHands, { name: t.name, position: { x: t.x, y: t.y } }, o), done);
  }, PLATFORM_SECONDS, GROUND_SETTLE_MS);
  const more = { ...(res.platform ? { platform: res.platform } : {}), ...(res.next ? { next: res.next } : {}), ...(res.interrupted ? { interrupted: res.interrupted } : {}) };
  if (!all) return { ok: false, reason: res.reason, ...more };
  const s = summary(all, done, o.want, !!o.dryRun);
  const why = refused || res.reason;
  return { ...s, turrets: done, ...(why ? { ok: false, reason: why } : {}), ...more };
}
