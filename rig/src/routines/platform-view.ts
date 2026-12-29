// The remote view on an own space platform, for the routines that work there from the ground (platform_build, orbital_drop): opens it
// with the camera on the hub, watches the character on the ground meanwhile, and leaves it with closed windows and empty hands
// however a call ends. Only mouse and keyboard. Measured on 2.1.28 (docs/routines.md, platform_build). ground-view.ts opens the
// windows of own things on the ground through the same view.
import * as look from './platform-look.ts';
import { centre, readTree, type Tree } from '../layout.ts';
import { readPlatforms, type Platform } from './launch-rocket.ts';
import { Cancelled, cleanup, rest, runningSignal, stopReason, stoppable, type StopHands, type StopReason } from '../cancel.ts';
import { MOUSE } from '../keys.ts';
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';

/** What was last seen of the body and the attack near it, per bridge: the attack that lasts and has stopped a call. Lost on a restart. */
export type Watched = WeakMap<object, { health: number | null; shield: number | null; attack?: { tick: number; near: number; keys: Set<string> } }>;
const shared: Watched = new WeakMap();
/** An attack of which no fresh alert was seen for this long (ticks) is over, as is one whose alerts the game dropped. */
export const ATTACK_GAP = 3600;
/** An alert closer than this (tiles) is on the character itself. */
const OWN_TILES = 0.5;
/** The screen away from the surface list, the side panel and the hotbar (points, 1280 x 720 window). */
export const CLEAR = { x0: 185, x1: 1100, y0: 40, y1: 640 };
/** The camera counts as on the hub within this many tiles. */
const CENTRED_TILES = 2;
/** Zoomed out further than this, the remote view draws the chart: nothing on a platform can be pointed at or clicked. platform_build
 *  zooms no further out; the hub was selected at this zoom (measured, 2.1.28). */
const POINT_ZOOM = 0.2;
/** The longest drag as a share of the window, and the way out that makes a press a drag (points). */
const DRAG = 0.35;
const NUDGE = 80;

export type ViewHands = Pick<Player, 'bridge' | 'name' | 'window' | 'view' | 'toScreen' | 'click' | 'moveMouse' | 'seq' | 'tap' | 'openMap' | 'closeMap' | 'releaseAll' | 'zoom'>;
/** The other platforms by name and place, for an answer about one that cannot serve. The list they come from shows no thrusters. */
export const otherPlatforms = (others: Pick<Platform, 'name' | 'location'>[]): string => (others.length
  ? `Your other platforms: ${others.map((p) => `${p.name} (${p.location ? `at ${p.location}` : 'travelling'})`).join(', ')}` : 'It is your only platform with a hub');

/** What every routine on a platform reports. */
export type ViewResult = { ok: boolean; reason?: string; interrupted?: StopReason; platform?: string; next?: string };

/** An expected problem: it ends the run, its message is the answer. */
export class Refused extends Error {}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A wait that a stopped call does not sit out. */
export const wait = async (ms: number): Promise<void> => {
  const signal = runningSignal();
  await rest(ms, signal);
  if (signal?.aborted) throw new Cancelled(stopReason(signal)!);
};

/** The steps one call takes on a platform (or, without enter, on any map picture: robot_build); what goes wrong is written into res.
 *  alertTiles: how near the body an attack must be to end the call. */
export function platformView(h: ViewHands, res: ViewResult, o: { alertTiles?: number;
  /** A memory of the caller's own for the body and the attack near it, instead of the one all calls share. */
  watched?: Watched;
  /** Of the fresh attack alerts off the body, those that are expected and end no call (asked only while health has not fallen). */
  expected?: (alerts: { x: number; y: number }[], health: number) => Promise<boolean[]> } = {}) {
  const watched = o.watched ?? shared;
  const refuse = (why: string): never => { throw new Refused(why); };
  const screen = () => look.readScreen(h);
  const tree = (): Promise<Tree | null> => readTree(h.bridge, h.window.pxPerPt);
  /** Why the character on the ground needs its player back now, or ''. */
  const danger = async (): Promise<string> => {
    const alertTiles = o.alertTiles ?? look.ALERT_TILES, d = await look.readDanger(h, alertTiles);
    if (d.health === null) {
      watched.delete(h.bridge); // the body that respawns is a new one
      return 'your character is dead: the call ended. Next: when it has respawned and stands safe you may call again, it goes on where it was';
    }
    const was = watched.get(h.bridge) ?? { health: null, shield: null };
    const fell = (before: number | null, now: number | null) => before !== null && now !== null && now < before;
    const hurt = fell(was.health, d.health) ? 'health falling' : fell(was.shield, d.shield) ? 'shield falling' : '';
    let attack = d.alerts.length ? was.attack : undefined;
    if (attack && d.now - attack.tick > ATTACK_GAP) attack = undefined;
    let fresh = d.alerts.filter((a) => a.fresh);
    if (o.expected && !hurt && fresh.length) {
      const off = fresh.filter((a) => a.d >= OWN_TILES);
      const known = off.length ? await o.expected(off.map((a) => { const [, x, y] = a.key.split(' '); return { x: Number(x), y: Number(y) }; }), d.health) : [];
      fresh = fresh.filter((a) => !known[off.indexOf(a)]);
    }
    // A hit on the body always stops a call. An attack elsewhere that lasts stops one once: after that only a place not seen
    // under attack and nearer than any so far does.
    const own = fresh.filter((a) => a.d < OWN_TILES), others = fresh.filter((a) => a.d >= OWN_TILES);
    const last = attack;
    const news = [...own, ...(last ? others.filter((a) => !last.keys.has(a.key) && a.d < last.near) : others)];
    if (fresh.length) {
      attack = { tick: d.now, near: Math.min(attack?.near ?? Infinity, ...others.map((a) => a.d)), keys: new Set([...(attack?.keys ?? []), ...fresh.map((a) => a.key)]) };
    }
    watched.set(h.bridge, { health: d.health, shield: d.shield, ...(attack ? { attack } : {}) });
    if (!news.length && !hurt) return '';
    return `your character is in danger or your side is attacked near you (${news.length} new attack alerts within ${alertTiles} tiles, health ${Math.round(d.health)}${hurt ? `, ${hurt}` : ''}): the call ended. Next: get safe; when you stand safe you may call again, it goes on where it was`;
  };
  /** Before every step; the watch below asks the same while a step runs. */
  const guard = async (): Promise<void> => {
    const why = await danger();
    if (why) { res.interrupted = 'alarm'; refuse(why); }
  };
  const until = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<{ held: boolean; value: T }> => {
    const end = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (ok(value) || Date.now() > end) return { held: ok(value), value };
      await wait(60);
    }
  };

  /** Waits for a window to go after Escape. A second press on a slow server (400 ms seen) finds no window and opens the game's menu, which then eats the map key. */
  const gone = async (rest: (ms: number) => Promise<unknown>): Promise<void> => {
    for (const end = Date.now() + 1200; Date.now() < end;) { await rest(60); if ((await screen()).opened === 0) return; }
  };

  /** Closes the windows and leaves the view as it is; whether none is open. For a cleanup too: no wait in it that a stopped call skips. */
  const shut = async (): Promise<boolean> => {
    for (let i = 0; i < 4 && (await screen()).opened !== 0; i++) { await h.tap('toggle-menu'); await gone(sleep); }
    return (await screen()).opened === 0;
  };
  /** Windows closed, the ghost cursor emptied, the remote view left. Sends input even when the call was stopped. */
  const leave = () => cleanup(async () => {
    // A step that fails must not keep the view from being closed.
    try {
      await h.releaseAll();
      await shut();
      if ((await screen()).ghost) { await h.tap('clear-cursor'); await sleep(120); }
    } catch { /* the close below still runs */ }
    const closed = await h.closeMap();
    if (!closed.ok) res.next = 'the remote view did not close: call close_map before anything else';
  }, 4000);

  const closeWindows = async () => {
    for (let i = 0; i < 4 && (await screen()).opened !== 0; i++) { await h.tap('toggle-menu'); await gone(wait); }
  };
  const emptyHand = async () => {
    if (!(await screen()).ghost) return;
    await h.tap('clear-cursor');
    await until(screen, (s) => !s.ghost, 600);
  };
  /** How many tiles the camera of the remote view is off a point, and how many points of the screen a tile is. */
  const off = async (p: Pos): Promise<{ tiles: number; dx: number; dy: number }> => {
    const v = await h.view(), k = (32 * v.zoom * v.density) / h.window.pxPerPt;
    return { tiles: Math.hypot(p.x - v.position.x, p.y - v.position.y), dx: (p.x - v.position.x) * k, dy: (p.y - v.position.y) * k };
  };
  /** The camera keeps where it was panned, also after the view is closed (measured): drag it back to the hub as a player does. */
  const centreOn = async (hub: Pos): Promise<boolean> => {
    for (let i = 0; i < 8; i++) {
      const d = await off(hub);
      if (d.tiles <= CENTRED_TILES) return true;
      await guard();
      const clamp = (n: number, m: number) => Math.max(-m, Math.min(m, n));
      const cx = h.window.w / 2, cy = h.window.h / 2, mx = clamp(-d.dx, h.window.w * DRAG), my = clamp(-d.dy, h.window.h * DRAG);
      // Out and back in one press: a short drag alone would be taken as a click.
      await h.seq([
        { op: 'mouse_move', x: cx, y: cy }, { op: 'wait', ms: 50 }, { op: 'mouse_button', button: MOUSE.left, down: true }, { op: 'wait', ms: 50 },
        { op: 'mouse_move', x: cx + NUDGE, y: cy }, { op: 'wait', ms: 50 }, { op: 'mouse_move', x: cx + mx, y: cy + my }, { op: 'wait', ms: 100 },
        { op: 'mouse_button', button: MOUSE.left, down: false },
      ]);
      await wait(250);
      await closeWindows(); // the press may have opened what stood under it
    }
    return (await off(hub)).tiles <= CENTRED_TILES;
  };
  /** The view keeps the zoom it was last left at: wheel in until things can be pointed at again. */
  const nearEnough = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      const { zoom } = await screen();
      if (!(zoom < POINT_ZOOM * 0.99)) return;
      await guard();
      await h.zoom(Math.ceil(Math.log(POINT_ZOOM / zoom) / Math.log(2 ** (1 / 3)) - 1e-6));
      await wait(200);
    }
    if ((await screen()).zoom < POINT_ZOOM * 0.99) refuse('the remote view is zoomed too far out to click and the wheel did not bring it in. Next: call again; when it stays so, tell a person');
  };
  let hubAt: Pos | null = null;
  const pointOf = async (p: Pos): Promise<Pos> => {
    const at = h.toScreen(p, await h.view());
    if (at.x < CLEAR.x0 - 10 || at.x > CLEAR.x1 + 10 || at.y < CLEAR.y0 - 10 || at.y > CLEAR.y1 + 10) {
      const away = hubAt ? (await off(hubAt)).tiles : 0;
      refuse(away > CENTRED_TILES
        ? `${p.x}, ${p.y} is not on screen: the camera of the remote view moved ${Math.round(away)} tiles off the hub during the call. Next: call again, it brings the camera back`
        : `${p.x}, ${p.y} is not on screen in the remote view. Next: ${hubAt ? 'a smaller plan, within 40 tiles of the hub' : 'call again; when it stays so, split the plan'}`);
    }
    return at;
  };
  /** Opens the surface list's row that shows this platform, or this planet. */
  const openSurface = async (surface: string, planet = false): Promise<void> => {
    const m = await h.openMap();
    if (!m.ok) refuse(`the remote view did not open: ${m.reason}. Next: close_gui, then call again`);
    if ((await screen()).surface === surface) return;
    const rows = (await until(tree, (t) => !!t?.widgets.some((w) => w.cls === 'SurfaceList::SurfaceButton'), 1500)).value?.widgets.filter((w) => w.cls === 'SurfaceList::SurfaceButton' && w.clip) ?? [];
    if (!planet) rows.reverse(); // platforms are listed below the planets
    for (const ms of [700, 2500]) for (const r of rows) { // once more with patience: a slow server shows the surface late
      await h.click(centre(r.rect));
      if ((await until(screen, (s) => s.surface === surface, ms)).held) return;
    }
    refuse(`${planet ? surface : 'the platform'} was not found in the list of surfaces of the remote view. Next: tell a person`);
  };


  /** Opens the view on the platform of that name (or the only one), the camera on its hub, hands empty and windows closed. others: the rest of
   *  the list it was picked from, the own side's platforms with a hub. */
  const enter = async (name?: string): Promise<{ surface: string; hub: Pos; platform: Platform; others: Platform[] }> => {
    const all = (await readPlatforms(h)).list.filter((p) => p.hub);
    const named = all.filter((p) => !name || p.name === name);
    if (named.length !== 1) refuse(!all.length ? 'you have no space platform with a hub. Next: launch_rocket, target new' : `name one platform: ${all.map((p) => p.name).join(', ')}`);
    res.platform = named[0].name;
    const surfaceName = (await look.readSurfaceName(h, named[0].index)) ?? refuse('the platform has no surface yet. Next: call again in half a minute');
    await openSurface(surfaceName);
    const s = await look.readSurface(h);
    if (s.surface !== surfaceName || !s.hub) refuse('the remote view does not show the platform. Next: call again');
    hubAt = s.hub!;
    await emptyHand();
    await closeWindows();
    await nearEnough();
    if (!(await centreOn(hubAt))) {
      // Once more on a view opened afresh.
      await h.closeMap();
      await openSurface(surfaceName);
      if (!(await centreOn(hubAt))) refuse(`the camera of the remote view is ${Math.round((await off(hubAt)).tiles)} tiles off the hub and dragging did not bring it back. Next: tell a person to centre it on the hub`);
    }
    return { surface: surfaceName, hub: hubAt, platform: named[0], others: all.filter((p) => p !== named[0]) };
  };
  /** Runs the routine for at most so many seconds and leaves the view, however it ends; what ended it goes into res. */
  const run = async (work: () => Promise<void>, seconds: number, settleMs?: number): Promise<void> => {
  try {
    // The remote view hides the body: asked twice a second, and danger stops the step that runs.
    let fight = '';
    const r = await stoppable(work, {
      hands: h as StopHands, limitMs: seconds * 1000, ...(settleMs !== undefined ? { settleMs } : {}),
      watch: async () => { const why = await danger(); if (!why) return undefined; fight = why; return 'alarm'; },
    });
    if (r.why === 'alarm' && fight) { res.interrupted = 'alarm'; refuse(fight); }
    if (r.error !== undefined) throw r.error;
    if (r.why) throw new Cancelled(r.why);
  } catch (e) {
    res.ok = false;
    res.reason = (e as Error).message;
    if (e instanceof Cancelled) res.interrupted = e.why;
    else if (!(e instanceof Refused)) res.reason = `broke off: ${res.reason}. Next: call with dry_run true and look at the platform`;
  }
  try { await leave(); } catch (e) { res.ok = false; res.next = `the remote view may still be open (${(e as Error).message}): call close_map before anything else`; }
  };
  return { refuse, screen, tree, guard, until, closeWindows, shut, emptyHand, pointOf, openSurface, enter, run };
}
