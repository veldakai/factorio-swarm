// platform_build: from the ground, in remote view, place ghosts on an own space platform (foundation and entities, with direction
// and recipe), and say what stands, what is open, what the hub holds (seen by hovering it) and what rockets still have to bring.
// The hub builds the ghosts by itself from its stock; a delivery that covers only part is built as far as it reaches. Only mouse and keyboard; every action is verified by reading the platform. However a call
// ends, it leaves the remote view with empty hands. Measured on 2.1.28 (docs/routines.md, platform_build).
import * as look from './platform-look.ts';
import { picker, recipeButton, centre, readTree, type Tree } from '../layout.ts';
import { readPlatforms } from './launch-rocket.ts';
import { Cancelled, cleanup, rest, runningSignal, stopReason, stoppable, type StopHands, type StopReason } from '../cancel.ts';
import { MOUSE, KEYS } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import type { Player } from '../player.ts';
import type { Proto, Surface, Thing } from './platform-look.ts';
import type { Pos } from '../senses.ts';

export const PLATFORM_BUILD = { name: 'platform_build', version: 1 } as const;
export const PLATFORM_SECONDS = 170;
export const FOUNDATION = 'space-platform-foundation';
/** How long a look into the hub is remembered. */
export const STOCK_SECONDS = 20;
/** What was last seen of the body and the attack near it, per bridge: the attack that lasts and has stopped a call. Lost on a restart. */
const watched = new WeakMap<object, { health: number | null; shield: number | null; attack?: { tick: number; near: number; keys: Set<string> } }>();
/** An attack of which no fresh alert was seen for this long (ticks) is over, as is one whose alerts the game dropped. */
export const ATTACK_GAP = 3600;
/** An alert closer than this (tiles) is on the character itself. */
const OWN_TILES = 0.5;
const seen = new WeakMap<object, Map<string, { at: number; stock: Record<string, number> }>>();
/** One rocket lifts one ton (grams). */
const ROCKET_GRAMS = 1_000_000;
const DIRECTIONS = { north: 0, east: 4, south: 8, west: 12 } as const;
export type Direction = keyof typeof DIRECTIONS;

/** x, y: tiles from the hub's middle. An entity: its middle. Foundation: the north-west tile of a w by h rectangle. */
export type Entry = { name: string; x: number; y: number; direction?: Direction; recipe?: string; w?: number; h?: number };
export type Placed = { name: string; x: number; y: number; dir: number; w: number; h: number; recipe?: string; collector: boolean; rotates: boolean };
export type Plan = { tiles: [number, number][]; things: Placed[] };
export type Send = { item: string; count: number; per_rocket: number; rockets: number };

const key = (x: number, y: number) => `${x},${y}`;
/** The middle the game gives a thing of this width: on a tile's middle for an odd width, on a tile's edge for an even one. */
export const snap = (v: number, size: number): number => (size % 2 ? Math.floor(v) + 0.5 : Math.round(v));

/** The plan as tiles and snapped entities; the faults name entries the game cannot place. */
export function normalize(entries: Entry[], protos: Map<string, Proto>): { plan: Plan; faults: string[] } {
  const tiles = new Map<string, [number, number]>(), things: Placed[] = [], faults: string[] = [];
  for (const e of entries) {
    const p = protos.get(e.name);
    if (!p) { faults.push(`${e.name}: nothing of that name can be built`); continue; }
    if (p.refused) { faults.push(`${e.name}: not allowed (${p.refused})`); continue; }
    if (p.tile) {
      if (e.name !== FOUNDATION) { faults.push(`${e.name}: the only floor of a platform is ${FOUNDATION}`); continue; }
      const w = Math.min(64, Math.max(1, Math.floor(e.w ?? 1))), h = Math.min(64, Math.max(1, Math.floor(e.h ?? 1)));
      for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
        const x = Math.floor(e.x) + dx, y = Math.floor(e.y) + dy;
        tiles.set(key(x, y), [x, y]);
      }
      continue;
    }
    const dir = DIRECTIONS[e.direction ?? 'north'];
    if (dir === undefined) { faults.push(`${e.name}: direction is north, east, south or west`); continue; }
    const turned = dir === 4 || dir === 12, w = turned ? p.h : p.w, h = turned ? p.w : p.h;
    things.push({ name: e.name, x: snap(e.x, w), y: snap(e.y, h), dir: p.rotates ? dir : 0, w, h, ...(e.recipe ? { recipe: e.recipe } : {}), collector: p.collector, rotates: p.rotates });
  }
  return { plan: { tiles: [...tiles.values()], things }, faults };
}

type Box = { x: number; y: number; w: number; h: number };
const covered = (b: Box): [number, number][] => {
  const out: [number, number][] = [];
  for (let y = Math.round(b.y - b.h / 2); y < Math.round(b.y + b.h / 2); y++) for (let x = Math.round(b.x - b.w / 2); x < Math.round(b.x + b.w / 2); x++) out.push([x, y]);
  return out;
};
export const sameSpot = (t: Thing, p: Placed): boolean => t.name === p.name && Math.abs(t.x - p.x) < 0.1 && Math.abs(t.y - p.y) < 0.1;
/** The row of a collector that hangs over empty space: the one it faces (measured on 2.1.28: its tile rules). */
const overhang = (p: Placed) => (x: number, y: number): boolean => {
  if (!p.collector) return false;
  const dx = x + 0.5 - p.x, dy = y + 0.5 - p.y;
  return p.dir === 0 ? dy < -0.5 : p.dir === 8 ? dy > 0.5 : p.dir === 4 ? dx > 0.5 : dx < -0.5;
};

/** What of the plan cannot go where it is meant to: on top of something else, off the foundation, a collector with no space ahead. */
export function misfits(plan: Plan, s: Surface): string[] {
  const floor = new Set([...s.tiles, ...s.tileGhosts, ...plan.tiles].map(([x, y]) => key(x, y)));
  const used = new Map<string, string>();
  for (const t of s.things) for (const [x, y] of covered(t)) used.set(key(x, y), t.name);
  const out: string[] = [];
  for (const p of plan.things) {
    if (s.things.some((t) => sameSpot(t, p))) continue; // stands or is a ghost already
    const at = `${p.name} at ${p.x}, ${p.y}`, over = overhang(p);
    let fault = '';
    for (const [x, y] of covered(p)) {
      const other = used.get(key(x, y));
      if (other) fault = `overlaps ${other}`;
      else if (over(x, y)) { if (floor.has(key(x, y))) fault = 'its front row must hang over empty space, not foundation'; }
      else if (!floor.has(key(x, y))) fault = `no foundation under tile ${x}, ${y} (add it to the plan)`;
      if (fault) break;
    }
    if (fault) out.push(`${at}: ${fault}`);
    else for (const [x, y] of covered(p)) used.set(key(x, y), p.name);
  }
  return out;
}

/** The items the hub still has to take from its stock: every open ghost and every part of the plan that is not there yet. */
export function needs(plan: Plan, s: Surface, protos: Map<string, Proto>): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (name: string, n = 1) => { const item = protos.get(name)?.item ?? name; if (n) out[item] = (out[item] ?? 0) + n; };
  const floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y)));
  add(FOUNDATION, s.tileGhosts.length + plan.tiles.filter(([x, y]) => !floor.has(key(x, y))).length);
  for (const t of s.things) if (t.ghost) add(t.name);
  for (const p of plan.things) if (!s.things.some((t) => sameSpot(t, p))) add(p.name);
  return out;
}

/** The plan's entities that are neither built nor a ghost. */
export const unplaced = (plan: Plan, s: Surface): Placed[] => plan.things.filter((p) => !s.things.some((t) => sameSpot(t, p)));
/** Whether the built floor carries a thing now: a collector cannot stand on floor that is only a ghost. */
export function floorBuilt(p: Placed, s: Surface): boolean {
  const built = new Set(s.tiles.map(([x, y]) => key(x, y))), over = overhang(p);
  return covered(p).every(([x, y]) => over(x, y) || built.has(key(x, y)));
}

/** What rockets have to bring: what is needed and the hub does not hold, one item to a rocket. */
export function shipping(need: Record<string, number>, stock: Record<string, number>, grams: Record<string, number>): Send[] {
  return Object.entries(need).flatMap(([item, n]) => {
    const count = n - (stock[item] ?? 0);
    if (count <= 0) return [];
    const per = Math.max(1, Math.floor(ROCKET_GRAMS / (grams[item] || ROCKET_GRAMS)));
    return [{ item, count, per_rocket: per, rockets: Math.ceil(count / per) }];
  });
}

/** The missing foundation as horizontal runs, the runs that touch the floor there is first. */
export function runs(tiles: [number, number][], max = 16): { y: number; x0: number; x1: number }[] {
  const out: { y: number; x0: number; x1: number }[] = [];
  for (const [x, y] of [...tiles].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && last.y === y && last.x1 === x - 1 && x - last.x0 < max) last.x1 = x;
    else out.push({ y, x0: x, x1: x });
  }
  return out.sort((a, b) => Math.abs(a.y) - Math.abs(b.y));
}

/** The screen away from the surface list, the side panel and the hotbar (points, 1280 x 720 window). */
const CLEAR = { x0: 185, x1: 1100, y0: 40, y1: 640 };
/** The camera counts as on the hub within this many tiles. */
const CENTRED_TILES = 2;
/** The longest drag as a share of the window, and the way out that makes a press a drag (points). */
const DRAG = 0.35;
const NUDGE = 80;
/** The zoom at which the box round the hub fits the clear part of the screen; a tile is 32 * zoom * density / pxPerPt points. */
export function fitZoom(maxX: number, maxY: number, window: { w: number; h: number }, ptsAtZoom1: number): number {
  const halfX = Math.min(window.w / 2 - CLEAR.x0, CLEAR.x1 - window.w / 2), halfY = Math.min(window.h / 2 - CLEAR.y0, CLEAR.y1 - window.h / 2);
  return Math.min(1, halfX / (maxX * ptsAtZoom1), halfY / (maxY * ptsAtZoom1));
}

export type BuildHands = Pick<Player, 'bridge' | 'name' | 'window' | 'view' | 'toScreen' | 'click' | 'moveMouse' | 'seq' | 'tap' | 'type' | 'zoom' | 'openMap' | 'closeMap' | 'closeGui' | 'releaseAll'>;
export type BuildOptions = { platform?: string; entities?: Entry[]; dryRun?: boolean };
export type BuildResult = {
  ok: boolean; reason?: string; interrupted?: StopReason;
  platform?: string; line?: string;
  foundation?: { tiles: number; ghosts: number; from: [number, number]; to: [number, number] };
  stands?: string[]; ghosts?: string[]; not_placed?: string[]; stock?: Record<string, number>; stock_seen_seconds_ago?: number;
  needs?: Record<string, number>; send?: Send[]; launches?: number; problems?: string[];
  placed?: number; next?: string;
};

class Refused extends Error {}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A wait that a stopped call does not sit out. */
const wait = async (ms: number): Promise<void> => {
  const signal = runningSignal();
  await rest(ms, signal);
  if (signal?.aborted) throw new Cancelled(stopReason(signal)!);
};
const face = (dir: number) => Object.keys(DIRECTIONS)[dir / 4] ?? String(dir);
const row = (t: Thing) => `${t.name} ${t.x},${t.y}${t.dir ? ` ${face(t.dir)}` : ''}${t.recipe ? ` (${t.recipe})` : ''}`;

export async function platformBuild(h: BuildHands, o: BuildOptions): Promise<BuildResult> {
  const res: BuildResult = { ok: false };
  const refuse = (why: string): never => { throw new Refused(why); };
  const screen = () => look.readScreen(h);
  const tree = (): Promise<Tree | null> => readTree(h.bridge, h.window.pxPerPt);
  /** Why the character on the ground needs its player back now, or ''. */
  const danger = async (): Promise<string> => {
    const d = await look.readDanger(h);
    if (d.health === null) {
      watched.delete(h.bridge); // the body that respawns is a new one
      return 'your character is dead: the call ended. Next: when it has respawned and stands safe you may call again, it goes on where it was';
    }
    const was = watched.get(h.bridge) ?? { health: null, shield: null };
    const fell = (before: number | null, now: number | null) => before !== null && now !== null && now < before;
    const hurt = fell(was.health, d.health) ? 'health falling' : fell(was.shield, d.shield) ? 'shield falling' : '';
    let attack = d.alerts.length ? was.attack : undefined;
    if (attack && d.now - attack.tick > ATTACK_GAP) attack = undefined;
    const fresh = d.alerts.filter((a) => a.fresh);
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
    return `your character is in danger or your side is attacked near you (${news.length} new attack alerts within ${look.ALERT_TILES} tiles, health ${Math.round(d.health)}${hurt ? `, ${hurt}` : ''}): the call ended. Next: get safe; when you stand safe you may call again, it goes on where it was`;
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

  /** Windows closed, the ghost cursor emptied, the remote view left. Sends input even when the call was stopped. */
  const leave = () => cleanup(async () => {
    // A step that fails must not keep the view from being closed.
    try {
      await h.releaseAll();
      for (let i = 0; i < 4 && (await screen()).opened !== 0; i++) { await h.tap('toggle-menu'); await sleep(250); }
      if ((await screen()).ghost) { await h.tap('clear-cursor'); await sleep(120); }
    } catch { /* the close below still runs */ }
    const closed = await h.closeMap();
    if (!closed.ok) res.next = 'the remote view did not close: call close_map before anything else';
  }, 4000);

  const closeWindows = async () => {
    for (let i = 0; i < 4 && (await screen()).opened !== 0; i++) { await h.tap('toggle-menu'); await wait(300); }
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
  let hubAt: Pos | null = null;
  const pointOf = async (p: Pos): Promise<Pos> => {
    const at = h.toScreen(p, await h.view());
    if (at.x < CLEAR.x0 - 10 || at.x > CLEAR.x1 + 10 || at.y < CLEAR.y0 - 10 || at.y > CLEAR.y1 + 10) {
      const away = hubAt ? (await off(hubAt)).tiles : 0;
      refuse(away > CENTRED_TILES
        ? `${p.x}, ${p.y} is not on screen: the camera of the remote view moved ${Math.round(away)} tiles off the hub during the call. Next: call again, it brings the camera back`
        : `${p.x}, ${p.y} is not on screen in the remote view. Next: a smaller plan, within 40 tiles of the hub`);
    }
    return at;
  };
  const platform = () => look.readSurface(h);

  /** The hub's stock: hover the hub and read what it shows, or what was seen there a moment ago. */
  const stockOf = async (surface: string, hub: Pos): Promise<Record<string, number>> => {
    const memory = seen.get(h.bridge) ?? new Map<string, { at: number; stock: Record<string, number> }>();
    seen.set(h.bridge, memory);
    let known = memory.get(surface);
    if (!known || Date.now() - known.at > STOCK_SECONDS * 1000) {
      await emptyHand();
      await h.moveMouse(await pointOf(hub));
      const got = await until(() => look.readStock(h), (v) => v !== null, 1500);
      const stock = got.value ?? refuse('the hub could not be looked into (the cursor did not select it). Next: call again; when it stays so, tell a person');
      memory.set(surface, known = { at: Date.now(), stock });
    }
    res.stock_seen_seconds_ago = Math.round((Date.now() - known.at) / 1000);
    return known.stock;
  };

  /** Opens the surface list's row that shows this platform. */
  const openPlatform = async (surface: string): Promise<void> => {
    const m = await h.openMap();
    if (!m.ok) refuse(`the remote view did not open: ${m.reason}. Next: close_gui, then call again`);
    if ((await screen()).surface === surface) return;
    const rows = (await until(tree, (t) => !!t?.widgets.some((w) => w.cls === 'SurfaceList::SurfaceButton'), 1500)).value?.widgets.filter((w) => w.cls === 'SurfaceList::SurfaceButton' && w.clip) ?? [];
    for (const r of rows.reverse()) { // platforms are listed below the planets
      await h.click(centre(r.rect));
      if ((await until(screen, (s) => s.surface === surface, 700)).held) return;
    }
    refuse('the platform was not found in the list of surfaces of the remote view. Next: tell a person');
  };

  /** A window of the picker kind: search, type, click the cell of what is wanted, confirm when the game asks. */
  const choose = async (label: string, index: number, tab: number, first: boolean, find: (t: Tree) => ReturnType<typeof picker>): Promise<boolean> => {
    let p = (await until(tree, (t) => !!t && !!find(t), 2000)).value;
    const open = p && find(p);
    if (!open) return false;
    if (!open.field) await h.click(centre(open.search));
    await until(tree, (t) => !!t && !!find(t)?.field, 1000);
    // The box keeps the words of the search before: select them, so that typing replaces them.
    await h.seq([{ op: 'key', key: KEYS.command, down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'A', down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'A', down: false }, { op: 'key', key: KEYS.command, down: false }]);
    await h.type(label);
    await wait(250);
    if (!first) {
      const tabs = (await tree())?.widgets.filter((w) => w.cls === 'ItemGroupTab' && w.clip) ?? [];
      if (tabs[tab]) { await h.click(centre(tabs[tab].rect)); await wait(200); }
    }
    p = await tree();
    const cell = p && find(p)?.cells[index];
    if (!cell) return false;
    await h.click(centre(cell));
    await wait(250);
    const after = await tree(), confirm = after && find(after)?.confirm;
    if (confirm) await h.click(centre(confirm));
    return true;
  };
  /** The ghost picker (E in remote view), laid out as the recipe picker is. */
  const ghostPicker = (t: Tree) => {
    const g = t.widgets.find((w) => w.cls === 'GhostPickerGui');
    return g ? picker({ widgets: t.widgets.map((w) => (w === g ? { ...w, cls: 'IDSelectListGui' } : w)), children: t.children }) : null;
  };

  /** The ghost of an item in the hand. */
  const holdGhost = async (item: string): Promise<void> => {
    // A picker that was not ready or a click that did not take: up to three tries, each with a fresh look.
    for (let attempt = 0; attempt < 3; attempt++) {
      if ((await screen()).ghost === item) return;
      await emptyHand();
      await closeWindows();
      const c = await look.readCells(h, item, 'item');
      const guess = c.names.indexOf(item);
      if (guess < 0) refuse(`the ghost picker does not list ${item}. Next: tell a person`);
      const order = [guess, ...c.names.map((_, i) => i).filter((i) => i !== guess)].slice(0, 6);
      for (const i of order) {
        await guard();
        await closeWindows();
        await h.tap('open-character-gui');
        if (!await choose(shownName(item), i, c.tab, c.first, ghostPicker)) break;
        const got = await until(screen, (s) => !!s.ghost, 800);
        await closeWindows();
        if (got.value.ghost === item) return;
        await emptyHand();
      }
    }
    await closeWindows();
    refuse(`could not take a ${item} ghost into the hand. Next: call again; when it stays so, tell a person`);
  };

  /** Foundation ghosts, painted row by row with the button held. */
  const paint = async (want: [number, number][]): Promise<void> => {
    for (let pass = 0; pass < 3; pass++) {
      const s = await platform();
      const floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y)));
      const open = want.filter(([x, y]) => !floor.has(key(x, y)));
      if (!open.length) return;
      await holdGhost(FOUNDATION);
      // The floor brush is 2 x 2 or wider unless made small (measured): the game shows its size only on screen.
      for (let i = 0; i < 8; i++) await h.tap(KEYS['brush-smaller']);
      for (const r of runs(open)) {
        await guard();
        const a = await pointOf({ x: r.x0 + 0.5, y: r.y + 0.5 }), b = await pointOf({ x: r.x1 + 0.5, y: r.y + 0.5 }), n = r.x1 - r.x0;
        await h.seq([
          { op: 'mouse_move', x: a.x, y: a.y }, { op: 'wait', ms: 40 }, { op: 'mouse_button', button: MOUSE.left, down: true }, { op: 'wait', ms: 40 },
          ...Array.from({ length: n }, (_, i) => [{ op: 'mouse_move', x: a.x + ((b.x - a.x) * (i + 1)) / n, y: a.y }, { op: 'wait', ms: 35 }]).flat(),
          { op: 'mouse_button', button: MOUSE.left, down: false }, { op: 'wait', ms: 40 },
        ]);
      }
      await wait(200);
    }
  };

  /** Which way the ghost in the hand of each item faces, as far as this call has seen. */
  const facing = new Map<string, number>();
  const thingAt = async (p: Placed): Promise<Thing | undefined> => (await platform()).things.find((t) => sameSpot(t, p));
  const turn = async (times: number) => { for (let i = 0; i < times; i++) { await h.tap('rotate'); await wait(80); } };
  const put = async (p: Placed, item: string): Promise<string | null> => {
    await holdGhost(item);
    const at = await pointOf(p);
    if (p.rotates && facing.has(item)) { await turn((p.dir - facing.get(item)! + 16) % 16 / 4); facing.set(item, p.dir); }
    await h.moveMouse(at);
    await wait(120);
    for (let attempt = 0; attempt < (p.rotates ? 4 : 1); attempt++) {
      await guard();
      await h.click(at);
      const got = await until(() => thingAt(p), (t) => !!t, 500);
      if (got.value) { facing.set(item, got.value.dir); return null; }
      if (p.rotates) await turn(1);
    }
    return `${p.name} at ${p.x}, ${p.y}: the game did not take the ghost there`;
  };
  /** A thing that faces another way than asked is turned with R under an empty hand. */
  const setFacing = async (p: Placed): Promise<string | null> => {
    const t = await thingAt(p);
    if (!t || !p.rotates || t.dir === p.dir) return null;
    await emptyHand();
    await h.moveMouse(await pointOf(p));
    await wait(150);
    await turn((p.dir - t.dir + 16) % 16 / 4);
    const after = await until(() => thingAt(p), (x) => x?.dir === p.dir, 800);
    return after.held ? null : `${p.name} at ${p.x}, ${p.y}: faces ${face(after.value?.dir ?? 0)}, not ${face(p.dir)}`;
  };
  const setRecipe = async (p: Placed): Promise<string | null> => {
    const fail = (why: string) => `${p.name} at ${p.x}, ${p.y}: ${why}`;
    if ((await thingAt(p))?.recipe === p.recipe) return null;
    const c = await look.readCells(h, p.recipe!, 'recipe', p.name);
    const index = c.names.indexOf(p.recipe!);
    if (index < 0) return fail(`it cannot make ${p.recipe}, or the recipe is not researched`);
    await emptyHand();
    await closeWindows();
    await guard();
    await h.click(await pointOf(p));
    if (!(await until(screen, (s) => s.opened !== 0, 1500)).held) return fail('its window did not open for the recipe');
    const t = await tree();
    if (t && !picker(t)) { const b = recipeButton(t); if (b) await h.click(centre(b)); }
    const chosen = await choose(shownName(p.recipe!), index, c.tab, c.first, picker);
    const got = chosen ? await until(() => thingAt(p), (x) => x?.recipe === p.recipe, 1500) : null;
    await closeWindows();
    return got?.held ? null : fail(`the recipe could not be set to ${p.recipe}`);
  };

  const report = (s: Surface, plan: Plan, protos: Map<string, Proto>, grams: Record<string, number>, stock: Record<string, number>): void => {
    const built = s.things.filter((t) => !t.ghost), ghosts = s.things.filter((t) => t.ghost);
    const xs = s.tiles.map((t) => t[0]), ys = s.tiles.map((t) => t[1]);
    res.foundation = { tiles: s.tiles.length, ghosts: s.tileGhosts.length, from: [Math.min(...xs), Math.min(...ys)], to: [Math.max(...xs), Math.max(...ys)] };
    res.stands = built.slice(0, 80).map(row);
    res.ghosts = ghosts.slice(0, 80).map(row);
    const left = unplaced(plan, s), floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y)));
    const bare = plan.tiles.filter(([x, y]) => !floor.has(key(x, y))).length;
    if (left.length) res.not_placed = left.slice(0, 80).map((p) => `${p.name} ${p.x},${p.y}`);
    res.stock = stock;
    res.needs = needs(plan, s, protos);
    res.send = shipping(res.needs, stock, grams);
    res.launches = res.send.reduce((n, x) => n + x.rockets, 0);
    res.line = `${s.tiles.length} foundation, ${built.length} things stand, ${ghosts.length + s.tileGhosts.length} ghosts open`;
    const unset = plan.things.flatMap((p) => {
      const t = p.recipe ? s.things.find((x) => sameSpot(x, p)) : undefined;
      return t && t.recipe !== p.recipe ? [`${p.name} ${p.x},${p.y} (${p.recipe})`] : [];
    });
    const open = left.length + bare, again = 'call platform_build again with the same entities and dry_run false';
    const noRecipe = unset.length ? `recipe not set yet: ${unset.slice(0, 8).join(', ')}` : '';
    if (noRecipe) res.line += `, ${unset.length} without their recipe`;
    res.next = res.send.length
      ? `still to be launched: ${res.send.map((x) => `${x.count} ${x.item} (${x.rockets} rocket${x.rockets > 1 ? 's' : ''})`).join(', ')}. launch_rocket, target ${res.platform}, that cargo, count 0 (takes what your bag has, one ton a rocket); after it arrives ${open || noRecipe ? again : 'the hub builds the ghosts'}${noRecipe ? `. Open too, ${noRecipe}` : ''}`
      : open ? `${open} parts of the plan are not placed yet: ${again}${noRecipe ? `. Open too, ${noRecipe}` : ''}`
      : noRecipe ? `${noRecipe}: ${again}`
      : ghosts.length + s.tileGhosts.length ? 'the hub is building the ghosts from its stock: look again in a minute' : 'nothing is open';
  };

  const run = async (): Promise<void> => {
    await guard();
    const all = (await readPlatforms(h)).list.filter((p) => p.hub);
    const named = all.filter((p) => !o.platform || p.name === o.platform);
    if (named.length !== 1) refuse(!all.length ? 'you have no space platform with a hub. Next: launch_rocket, target new' : `name one platform: ${all.map((p) => p.name).join(', ')}`);
    res.platform = named[0].name;
    const surfaceName = (await look.readSurfaceName(h, named[0].index)) ?? refuse('the platform has no surface yet. Next: call again in half a minute');
    await openPlatform(surfaceName);
    let s = await platform();
    if (s.surface !== surfaceName || !s.hub) refuse('the remote view does not show the platform. Next: call again');
    hubAt = s.hub!;
    await emptyHand();
    await closeWindows();
    if (!(await centreOn(hubAt))) {
      // Once more on a view opened afresh.
      await h.closeMap();
      await openPlatform(surfaceName);
      if (!(await centreOn(hubAt))) refuse(`the camera of the remote view is ${Math.round((await off(hubAt)).tiles)} tiles off the hub and dragging did not bring it back. Next: tell a person to centre it on the hub`);
    }
    const entries = o.entities ?? [];
    const names = [...new Set([FOUNDATION, ...entries.map((e) => e.name), ...s.things.map((t) => t.name)])];
    const protos = await look.readProtos(h, names, surfaceName);
    let stock = await stockOf(surfaceName, s.hub!);
    const { plan, faults } = normalize(entries, protos);
    const grams = Object.fromEntries([...protos.values()].map((p) => [p.item, p.weight]));
    const problems = [...faults, ...misfits(plan, s)];
    if (problems.length) res.problems = problems.slice(0, 20);
    if (o.dryRun || !entries.length) { report(s, plan, protos, grams, stock); res.ok = !problems.length; if (problems.length) res.reason = 'the plan does not fit, see problems'; return; }
    if (problems.length) { report(s, plan, protos, grams, stock); refuse(`the plan does not fit, nothing was placed: ${problems[0]}. Next: change the plan (dry_run true checks it)`); }

    const reach = [...plan.tiles.map(([x, y]) => ({ x: x + 0.5, y: y + 0.5 })), ...plan.things];
    const max = (a: 'x' | 'y') => Math.max(4, ...reach.map((p) => Math.abs(p[a]) + 1));
    const v = await h.view();
    const k = (32 * v.density) / h.window.pxPerPt;
    const zoom = fitZoom(max('x'), max('y'), h.window, k);
    if (zoom < 0.2) refuse('the plan reaches too far from the hub to see at once. Next: keep it within 40 tiles');
    const notches = Math.floor(Math.log(zoom / v.zoom) / Math.log(2 ** (1 / 3)) + 1e-6);
    if (notches) await h.zoom(notches);
    await wait(200);

    const failed: string[] = [];
    await paint(plan.tiles);
    const open = plan.things.filter((p) => !s.things.some((t) => sameSpot(t, p)));
    // A collector needs built floor: wait while the hub goes on building it.
    if (open.some((p) => p.collector)) {
      let left = -1, since = Date.now();
      for (const end = Date.now() + 30_000; Date.now() < end;) {
        await guard();
        const n = (await platform()).tileGhosts.length;
        if (n !== left) { left = n; since = Date.now(); }
        if (!n || Date.now() - since > 3000) break;
        await wait(500);
      }
    }
    const floored = await platform();
    res.placed = 0;
    for (const p of [...open].sort((a, b) => a.name.localeCompare(b.name) || a.y - b.y || a.x - b.x)) {
      if (p.collector && !floorBuilt(p, floored)) continue; // its floor is not there yet: reported as not placed
      const why = await put(p, protos.get(p.name)!.item);
      if (why) failed.push(why); else res.placed++;
    }
    await emptyHand();
    for (const p of plan.things) { const why = await setFacing(p); if (why) failed.push(why); }
    for (const p of plan.things) if (p.recipe && await thingAt(p)) { const why = await setRecipe(p); if (why) failed.push(why); }

    s = await platform();
    seen.get(h.bridge)?.delete(surfaceName); // the hub has been taking from its stock
    stock = await stockOf(surfaceName, s.hub!);
    report(s, plan, protos, grams, stock);
    const floor = new Set([...s.tiles, ...s.tileGhosts].map(([x, y]) => key(x, y)));
    const bare = plan.tiles.filter(([x, y]) => !floor.has(key(x, y))).length;
    if (bare) failed.push(`${bare} foundation tiles were not taken (they must touch the floor there is)`);
    if (failed.length) { res.problems = failed.slice(0, 20); res.reason = `${failed.length} parts of the plan are not as asked: ${failed[0]}. Next: call again with the same plan, it does what is left`; return; }
    res.ok = true;
  };

  try {
    // The remote view hides the body: asked twice a second, and danger stops the step that runs.
    let fight = '';
    const r = await stoppable(run, {
      hands: h as StopHands, limitMs: PLATFORM_SECONDS * 1000,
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
  return res;
}
