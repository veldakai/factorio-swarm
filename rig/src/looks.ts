// Looks: every state query an agent makes, paired with the visible gesture a human would make (open the
// character screen, hover the thing, open the map and pan there). A look answers only for what is being
// looked at, remembers it with its age (memory.ts), and a recent fact is returned without repeating the gesture.
// Also holds the map-view motor helpers (pan by dragging, zoom to fit) that player.ts does not have.
import type { Step } from './bridge.ts';
import { Memory, type Clock } from './memory.ts';
import type { Player, Result, View } from './player.ts';
import * as senses from './senses.ts';
import { Cancelled } from './cancel.ts';
import type { Box, Entity, Hovered, Item, Patch, Pos, SelfState } from './senses.ts';
import { MOUSE } from './keys.ts';
import { readStrikeDim } from './in-sight.ts';
import { readModuleGroups, type ModuleGroup } from './module-slots.ts';
import { readCombat, type Combat } from './combat.ts';
import * as research from './research.ts';
import * as recipes from './recipes.ts';
import * as production from './production.ts';
import { clipBox, nearestUncharted, readShore, readShoreAvoiding, searchShore, SHORE_RADIUS, type ShoreSearch, type ShoreView } from './shore.ts';
import { readSoil, soilView, SOIL_MARGIN, SOIL_RADIUS, SOIL_RADIUS_MAX, type SoilView } from './soil.ts';

/** What a look returns: the value, when it was seen, and whether it came from memory (no gesture made). */
export type Seen<T> = Result<{ value: T; tick: number; ageTicks: number; remembered: boolean }>;
export type SeenPatch = Omit<Patch, 'amount'>; // the map shows where ore is, not how much
export type Around = { rect: Box; entities: Entity[]; resources: SeenPatch[]; /** The machines on screen with module slots, by kind; a text when they could not be read. */ modules?: ModuleGroup[] | string };
export type MapView = { rect: Box; position: Pos; zoom: number; render_mode: string; patches: SeenPatch[] };
export type TechnologiesView = research.ResearchView;
export type ProductionView = production.ProductionView;
export type { ShoreView, SoilView };
export type Richness = { resource: string; position: Pos; amount: number }; // amount of the hovered tile

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r2 = (n: number) => Math.round(n * 100) / 100;
const posKey = (p: Pos) => `${r2(p.x)},${r2(p.y)}`;
const MIN_HOVER_ZOOM = 0.5; // below this a hovered map tile can be one off; measured at 0.25 (off by one) and 0.63 (exact)
const MAP_FIT = 0.8; // the area should fill at most this much of the window when the map is zoomed to it
const MAX_ZOOM = 3; // the wheel goes no further in (2.1.25); a notch is a factor of the cube root of 2
const MAX_NOTCHES = 24; // more than the whole range of the zoom: an area without size would ask for endlessly many
const notches = (factor: number) => 3 * Math.log2(factor);
const DRAG = 0.35; // the longest drag, as a share of the window
const DRAG_SHOW_MS = 4000; // the longest wait until the map shows a drag
const DRAG_REST_MS = 500; // a map that moved and then rests this long somewhere else is taken as it is
const AROUND_WHY = 50; // so many of the nearest entities are asked why they stand: look_around lists no more
const FAR_DRAGS = 4; // a target more drags away than this is worth a turn of the wheel there and back (about 0.7 s each)

/** The world rectangle a view shows (window centred on the view position). */
export function viewRect(p: Player, v: View): Box {
  const k = p.ptsPerTile(v);
  const hw = p.window.w / 2 / k, hh = p.window.h / 2 / k;
  return { left_top: { x: v.position.x - hw, y: v.position.y - hh }, right_bottom: { x: v.position.x + hw, y: v.position.y + hh } };
}

/** A lab as its window showed it: a hover has its health and no contents, an opened window of an empty lab lists nothing and has none. */
export const sawInside = (h: { type?: string; contents?: Item[]; health?: unknown }): boolean => h.type === 'lab' && (!!h.contents || !h.health);

/** How long what was seen inside a lab counts, and a chest sighting with it (30 minutes; agent/src/chests.ts). */
export const SEEN_TICKS = 30 * 3600;

export class Looks {
  readonly p: Player;
  readonly memory: Memory;
  private readonly atAlias = new Map<string, string>(); // where something was hovered, to the key of the entity found there

  constructor(p: Player, memory: Memory = new Memory()) {
    this.p = p;
    this.memory = memory;
  }

  /** The agent changed something (used items, crafted, placed): facts of this kind must be looked at again. */
  changed(kind: string, key?: string): void {
    this.memory.invalidate(kind, key);
    if (kind === 'inventory') this.memory.invalidate('weapons', key); // read in the same look
    if (kind === 'around') for (const k of ['find', 'soil']) this.memory.invalidate(k); // what stands changed: a search of the map and the soil look are out of date
  }

  private async clock(): Promise<Clock> {
    return { tick: await senses.tick(this.p.bridge), wall: Date.now() };
  }

  private async recalled<T>(kind: string, key: string, force: boolean | undefined): Promise<{ now: Clock; hit?: Seen<T> }> {
    const now = await this.clock();
    if (!force) {
      const f = this.memory.recall<T>(kind, key, now);
      if (f && !f.stale) return { now, hit: { ok: true, value: f.value, tick: f.tick, ageTicks: f.ageTicks, remembered: true } };
    }
    return { now };
  }

  private fresh<T>(kind: string, key: string, value: T, now: Clock): Seen<T> {
    this.memory.remember(kind, key, value, now);
    return { ok: true, value, tick: now.tick, ageTicks: 0, remembered: false };
  }

  /** Back to the game view (closing the map is what a person would do before looking at the world). */
  private async gameView(): Promise<Result> {
    if ((await this.p.view()).render_mode === 'game') return { ok: true };
    return this.p.closeMap();
  }

  // ---------- inventory ----------

  /** Opens the character screen (E), reads the inventory, closes it again if it was not open before. */
  async inventory(opts: { refresh?: boolean } = {}): Promise<Seen<Item[]>> {
    const { now, hit } = await this.recalled<Item[]>('inventory', 'me', opts.refresh);
    if (hit) return hit;
    const g = await this.gameView();
    if (!g.ok) return g;
    const wasOpen = (await this.p.self()).opened === 'controller';
    const o = await this.p.openInventory();
    if (!o.ok) return o;
    const s = await this.p.self();
    let free: number | undefined; // the empty slots of the open screen
    try { free = await this.p.freeSlots(); } catch { /* unread: the view goes without it */ }
    if (!wasOpen) {
      const c = await this.p.closeGui();
      if (!c.ok) return c;
    }
    this.fresh('weapons', 'me', { guns: s.guns, ammo: s.ammo, free }, { tick: s.tick, wall: now.wall });
    return this.fresh('inventory', 'me', s.inventory, { tick: s.tick, wall: now.wall });
  }

  /** The weapon and ammunition slots (HUD, bottom left) and the bag's free slots as read by the last inventory look; null when not remembered. */
  async weapons(): Promise<{ guns: Item[]; ammo: Item[]; free?: number } | null> {
    const { hit } = await this.recalled<{ guns: Item[]; ammo: Item[]; free?: number }>('weapons', 'me', false);
    return hit?.ok ? hit.value : null;
  }

  // ---------- the screen ----------

  /** What is on screen in game view: entities and ore inside the viewport rectangle only. Looking at the screen needs no gesture. */
  async around(opts: { refresh?: boolean } = {}): Promise<Seen<Around>> {
    // Memory first, so a remembered answer costs no input. In game view the key is where the player stands and zoom.
    let v = await this.p.view();
    if (v.render_mode === 'game') {
      const { hit } = await this.recalled<Around>('around', `${posKey(v.position)}@${r2(v.zoom)}`, opts.refresh);
      if (hit) return hit;
    }
    const g = await this.gameView();
    if (!g.ok) return g;
    const c = await this.p.closeGui();
    if (!c.ok) return c;
    v = await this.p.view();
    const rect = viewRect(this.p, v);
    const key = `${posKey(v.position)}@${r2(v.zoom)}`;
    const now = await this.clock();
    const [entities, patches, modules] = await Promise.all([
      senses.entitiesIn(this.p.bridge, this.p.name, rect, { why: AROUND_WHY }),
      senses.resources(this.p.bridge, this.p.name, rect),
      readModuleGroups(this.p.bridge, this.p.name, rect).catch((e) => `not read: ${(e as Error).message.slice(0, 100)}`),
    ]);
    return this.fresh('around', key, { rect, entities, resources: patches.map(hideAmount), ...(modules.length ? { modules } : {}) }, now);
  }

  // ---------- the power ----------

  private around_(tiles: number, up: number, me: Pos): Box {
    return { left_top: { x: me.x - tiles, y: me.y - up }, right_bottom: { x: me.x + tiles, y: me.y + up } };
  }

  /** The nearest electric pole on screen within `tiles` (and `up` tiles up or down). */
  async powerPole(tiles: number, up: number): Promise<{ name: string; position: Pos; network: number } | undefined> {
    const me = (await this.p.self()).position, d = (p: Pos) => Math.hypot(p.x - me.x, p.y - me.y);
    const { poles } = await senses.powerLines(this.p.bridge, this.p.name, this.around_(tiles, up, me));
    return poles.filter((x) => d(x.position) <= tiles).sort((a, b) => d(a.position) - d(b.position))[0];
  }

  /** A power icon over a machine on screen: looking at the screen needs no gesture. */
  async powerIcon(tiles: number, up: number): Promise<{ network: number; dead: boolean } | undefined> {
    const me = (await this.p.self()).position;
    return (await senses.powerIcon(this.p.bridge, this.p.name, this.around_(tiles, up, me))) ?? undefined;
  }

  /** Clicks a pole, reads its network window and closes it; undefined when no window came up. plant: asked with the window open whether to look at the
   * power plants too; when that fails the window is returned all the same, with the reason. */
  async power(pole: { name: string; position: Pos }, plant?: (w: senses.PowerWindow) => Promise<boolean>): Promise<senses.PowerWindow | undefined> {
    if (!(await this.p.closeGui()).ok) return undefined;
    const sel = await this.p.select(pole);
    if (!sel.ok) return undefined;
    try {
      await this.p.click(sel.screen);
      const w = (await this.p.until(() => senses.powerWindow(this.p.bridge, this.p.name), (w) => w !== null, 1500)).value ?? undefined;
      if (!w || !plant) return w;
      try {
        if (!(await plant(w))) return w;
        const facts = await senses.powerPlant(this.p.bridge, this.p.name, pole.position);
        return facts ? { ...w, plant: facts } : { ...w, plantFailed: 'the pole was not found' };
      } catch (e) {
        if (e instanceof Cancelled) throw e;
        return { ...w, plantFailed: e instanceof Error ? e.message : String(e) };
      }
    } finally {
      await this.p.closeGui();
    }
  }

  /** The character's health and the enemies near, as the screen shows them. */
  async combat(): Promise<Combat> {
    return readCombat(this.p.bridge, this.p.name);
  }

  /** Hovers something on screen (an entity or a position) and reads what its hover panel shows: name, type, status, contents, ore amount. */
  async at(target: { name?: string; position: Pos }, opts: { refresh?: boolean; onIt?: boolean } = {}): Promise<Seen<Hovered>> {
    // Stored under the entity's own name and position, so a 2x2 drill hovered at two offsets is one fact; atAlias finds it again from where it was hovered.
    const alias = posKey(target.position);
    const known = this.atAlias.get(alias);
    const { now, hit } = known ? await this.recalled<Hovered>('at', known, opts.refresh) : { now: await this.clock(), hit: undefined };
    if (hit) return hit;
    const g = await this.gameView();
    if (!g.ok) return g;
    const c = await this.p.closeGui();
    if (!c.ok) return c;
    type Probe = { fail: string } | { h: Hovered | null };
    const r = await this.p.until(async (): Promise<Probe> => {
      const hv = await this.p.hover(target.position);
      return hv.ok ? { h: await senses.hovered(this.p.bridge, this.p.name) } : { fail: hv.reason };
    }, (x) => 'fail' in x || (x.h !== null && (target.name === undefined || (x.h.name === target.name && Math.hypot(x.h.position.x - target.position.x, x.h.position.y - target.position.y) < 0.5))), 800);
    if ('fail' in r.value) return { ok: false, reason: r.value.fail };
    const v = r.value.h;
    if (!v || !(r.held || (opts.onIt && v.name === target.name))) return { ok: false, reason: 'nothing there' };
    return this.hoverFact(alias, v, now);
  }

  /** Keeps what a hover showed as the fact of that entity, found again from where it was hovered. */
  private hoverFact(alias: string, v: Hovered, now: Clock): Seen<Hovered> {
    const key = `${v.name}@${posKey(v.position)}`;
    this.atAlias.set(alias, key);
    // A hover does not show what a lab holds: what its window showed is kept, with the age it had.
    const old = this.memory.recall<Hovered>('at', key, now);
    if (old && sawInside(old.value)) this.memory.remember('lab', key, old.value, { tick: old.tick, wall: old.wall });
    return this.fresh('at', key, v, now);
  }

  // ---------- the map ----------

  /**
   * The hover panel of something far off, read on the map as a player does instead of walking there: only where the map shows the
   * place in sight now (not under fog). Opens the map, pans and zooms in until it shows the things themselves, hovers, closes.
   * 'nothing there' is an answer about the place; any other reason says the map did not show it. area: what the map showed.
   * onIt: the position may be any point of the named thing, not its centre (a 3x3 turret asked at a corner): what the hover
   * shows under the resting cursor is taken when it has that name. Without it the centre must be within half a tile.
   */
  async atOnMap(target: { name?: string; position: Pos }, opts: { onIt?: boolean } = {}): Promise<Seen<Hovered> & { area?: Box }> {
    const o = await this.p.openMap();
    if (!o.ok) return o;
    try {
      const chunk = { x: Math.floor(target.position.x / 32), y: Math.floor(target.position.y / 32) };
      if ((await readStrikeDim(this.p, [chunk])).length) return { ok: false, reason: 'not in sight on the map' };
      const there = await this.panTo(target.position);
      if (!there.ok) return there;
      for (let i = 0; i < 8; i++) {
        const v = await this.p.view();
        if (v.render_mode === 'chart_zoomed_in' && v.zoom >= MIN_HOVER_ZOOM) break;
        const z = await this.p.zoom(1);
        if (!z.ok) return { ok: false, reason: 'cannot zoom the map in far enough' };
      }
      const v = await this.p.view();
      if (v.render_mode !== 'chart_zoomed_in' || v.zoom < MIN_HOVER_ZOOM) return { ok: false, reason: 'cannot zoom the map in far enough' };
      const pan = await this.panTo(target.position);
      if (!pan.ok) return pan;
      const r = await this.p.until(async () => {
        await this.p.moveMouse(this.p.toScreen(target.position, await this.p.view()));
        await sleep(60);
        return senses.hovered(this.p.bridge, this.p.name);
      }, (h) => h !== null && (target.name === undefined || (h.name === target.name && Math.hypot(h.position.x - target.position.x, h.position.y - target.position.y) < 0.5)), 1000);
      if (!r.value || !(r.held || (opts.onIt && r.value.name === target.name))) return { ok: false, reason: 'nothing there' };
      return { ...this.hoverFact(posKey(target.position), r.value, await this.clock()), area: viewRect(this.p, await this.p.view()) };
    } finally {
      await this.p.closeMap().catch(() => {});
    }
  }

  /**
   * Opens the map, zooms so `area` fits and pans to it by dragging, reads the ore patches inside the visible
   * rectangle (charted chunks only; no amounts), and closes the map again unless keepOpen.
   */
  async map(area: Box, opts: { refresh?: boolean; keepOpen?: boolean } = {}): Promise<Seen<MapView>> {
    const key = `${posKey(area.left_top)}|${posKey(area.right_bottom)}`;
    const { now, hit } = await this.recalled<MapView>('map', key, opts.refresh);
    if (hit) return hit;
    const o = await this.p.openMap();
    if (!o.ok) return o;
    try {
      const centre = { x: (area.left_top.x + area.right_bottom.x) / 2, y: (area.left_top.y + area.right_bottom.y) / 2 };
      // Pan at the zoom the map opens with (far), zoom to the area, then close the last tiles.
      const there = await this.panTo(centre);
      if (!there.ok) return there;
      const z = await this.zoomToFit(area);
      if (!z.ok) return z;
      const pan = await this.panTo(centre);
      if (!pan.ok) return pan;
      const v = await this.p.view();
      const rect = viewRect(this.p, v);
      const patches = await senses.resources(this.p.bridge, this.p.name, rect);
      return this.fresh('map', key, { rect, position: v.position, zoom: v.zoom, render_mode: v.render_mode, patches: patches.map(hideAmount) }, now);
    } finally {
      if (!opts.keepOpen) await this.p.closeMap().catch(() => {});
    }
  }

  /** The factory search of the map: opens it, reads where the own things of one name stand (charted chunks only), closes it. */
  async find(name: string, opts: { refresh?: boolean } = {}): Promise<Seen<senses.Found>> {
    const { now, hit } = await this.recalled<senses.Found>('find', name, opts.refresh);
    if (hit) return hit;
    const o = await this.p.openMap();
    if (!o.ok) return o;
    try {
      const found = await senses.find(this.p.bridge, this.p.name, name);
      if (!found) return { ok: false, reason: `no entity is called "${name}": use the exact entity name` };
      return this.fresh('find', name, found, now);
    } finally {
      await this.p.closeMap().catch(() => {});
    }
  }

  /**
   * Where an offshore pump fits along a shore near `near`, with the facing it takes and a tile to stand on. The area is a square of side 2 x radius around the point. All on
   * screen: a glance at the game view. Otherwise opens the map and pans to the area, as look_map does (charted land only). Remembered like any look, for a short while: building near the water makes it stale.
   */
  async shore(near: Pos, opts: { refresh?: boolean; radius?: number } = {}): Promise<Seen<ShoreView>> {
    const r = Math.max(4, Math.min(opts.radius ?? SHORE_RADIUS, 40));
    const key = `${posKey({ x: Math.round(near.x), y: Math.round(near.y) })}|${r}`;
    const { now, hit } = await this.recalled<ShoreView>('shore', key, opts.refresh);
    if (hit) return hit;
    const g = await this.gameView();
    if (!g.ok) return g;
    let box: Box = { left_top: { x: near.x - r, y: near.y - r }, right_bottom: { x: near.x + r, y: near.y + r } };
    const rect = viewRect(this.p, await this.p.view());
    const onScreen = box.left_top.x >= rect.left_top.x && box.left_top.y >= rect.left_top.y && box.right_bottom.x <= rect.right_bottom.x && box.right_bottom.y <= rect.right_bottom.y;
    if (!onScreen) {
      const m = await this.map(box, { refresh: true });
      if (!m.ok) return m; // the map failed to fit the box: the look fails, it does not read what was not shown
      const part = clipBox(box, m.value.rect); // read only what the map showed
      if (!part) return this.fresh('shore', key, { area: box, water: 0, spots: [] }, now);
      box = part;
    }
    return this.fresh('shore', key, await readShore(this.p, box, near), now);
  }

  /**
   * Yumako and jellynut soil within `radius` tiles of `near`, what is built on it and the cells of the towers there: opens the map,
   * pans and zooms to the place, reads only what the map showed (charted land), closes it. Remembered like any look.
   */
  async soil(near: Pos, opts: { refresh?: boolean; radius?: number } = {}): Promise<Seen<SoilView>> {
    const r = Math.max(8, Math.min(Math.round(opts.radius || SOIL_RADIUS), SOIL_RADIUS_MAX));
    const at = { x: Math.round(near.x), y: Math.round(near.y) };
    const key = `${posKey(at)}|${r}`;
    const { now, hit } = await this.recalled<SoilView>('soil', key, opts.refresh);
    if (hit) return hit;
    const reach = r + SOIL_MARGIN;
    const box: Box = { left_top: { x: at.x - reach, y: at.y - reach }, right_bottom: { x: at.x + reach, y: at.y + reach } };
    const o = await this.p.openMap();
    if (!o.ok) return o;
    try {
      const there = await this.panTo(at);
      if (!there.ok) return there;
      const z = await this.zoomToFit(box);
      if (!z.ok) return z;
      const pan = await this.panTo(at);
      if (!pan.ok) return pan;
      const part = clipBox(box, viewRect(this.p, await this.p.view())); // only what the map shows
      if (!part) return { ok: false, reason: 'the map did not show the place' };
      return this.fresh('soil', key, soilView(await readSoil(this.p, part), near, r), now);
    } finally {
      await this.p.closeMap().catch(() => {});
    }
  }

  /** Tiles to walk from where the agent stands to `stand`, by the path planner the walk uses; null when there is no way on foot. */
  async reach(stand: Pos, from?: Pos): Promise<number | null> {
    from ??= (await this.p.self()).position; // with the map open the sensed position is the map's centre: callers there pass where the character stands
    const path = await this.p.plan(from, stand, 1.5);
    if (!path) return null;
    let len = 0, at = from;
    for (const w of path) { len += Math.hypot(w.x - at.x, w.y - at.y); at = w; }
    return Math.round(len);
  }

  /**
   * The nearest shore where a pump fits and the agent can walk to, as a player looks for it: opens the map and looks over what is
   * charted round `near` (the agent when not given) in up to three steps, each a zoom out (and a pan to the centre), reading only the
   * rectangle the map showed. Spots found are tested with the path planner from where the agent stands; one with no way on foot is
   * listed last, as such. Remembered like any look: building near the water makes it stale.
   */
  async shoreNearest(opts: { near?: Pos; refresh?: boolean; maxMs?: number } = {}): Promise<Seen<ShoreSearch>> {
    const g = await this.gameView();
    if (!g.ok) return g;
    const from = (await this.p.self()).position;
    const centre = opts.near ?? from;
    const key = `nearest|${Math.round(from.x / 8)},${Math.round(from.y / 8)}|${Math.round(centre.x)},${Math.round(centre.y)}`;
    const { now, hit } = await this.recalled<ShoreSearch>('shore', key, opts.refresh);
    if (hit) return hit;
    const o = await this.p.openMap();
    if (!o.ok) return o;
    try {
      const r = await searchShore({
        from, centre, maxMs: opts.maxMs,
        look: async (radius, avoid) => {
          const box: Box = { left_top: { x: centre.x - radius, y: centre.y - radius }, right_bottom: { x: centre.x + radius, y: centre.y + radius } };
          const z = await this.zoomToFit(box);
          if (!z.ok) return z;
          const pan = await this.panTo(centre);
          if (!pan.ok) return pan;
          const part = clipBox(box, viewRect(this.p, await this.p.view())); // only what the map shows
          return { ok: true, view: part ? await readShoreAvoiding(this.p, part, centre, avoid) : { area: box, water: 0, spots: [] } };
        },
        reach: (stand) => this.reach(stand, from),
        edge: (max) => nearestUncharted(this.p, centre, max),
      });
      return r.ok ? this.fresh('shore', key, r.search, now) : r;
    } finally {
      await this.p.closeMap().catch(() => {});
    }
  }

  /**
   * Hovers a patch in map view to learn how rich it is. The game reveals it as the hovered ore tile's amount,
   * and only when the map is zoomed in enough to show the terrain. Pans to the patch and zooms in first.
   */
  async richness(patch: { resource: string; centroid: Pos }, opts: { refresh?: boolean } = {}): Promise<Seen<Richness>> {
    const key = `${patch.resource}@${posKey({ x: Math.round(patch.centroid.x), y: Math.round(patch.centroid.y) })}`;
    const { now, hit } = await this.recalled<Richness>('richness', key, opts.refresh);
    if (hit) return hit;
    const o = await this.p.openMap();
    if (!o.ok) return o;
    try {
      for (let i = 0; i < 8; i++) {
        const v = await this.p.view();
        if (v.render_mode === 'chart_zoomed_in' && v.zoom >= MIN_HOVER_ZOOM) break;
        const z = await this.p.zoom(1);
        if (!z.ok) return { ok: false, reason: 'cannot zoom the map in far enough' };
      }
      const there = await this.panTo(patch.centroid); // look at the patch, then pick the tile to hover
      if (!there.ok) return there;
      const tile = await senses.resourceTile(this.p.bridge, this.p.name, patch.resource, patch.centroid);
      if (!tile) return { ok: false, reason: 'no such ore charted near there' };
      const pan = await this.panTo(tile);
      if (!pan.ok) return pan;
      const r = await this.p.until(async () => {
        const v = await this.p.view();
        await this.p.moveMouse(this.p.toScreen(tile, v));
        await sleep(60);
        return (await this.p.self()).selected;
      }, (s) => s?.name === patch.resource && s.amount !== undefined, 1000);
      const sel = r.value;
      if (!r.held || !sel || sel.amount === undefined) return { ok: false, reason: 'hover did not select the ore' };
      return this.fresh('richness', key, { resource: sel.name, position: sel.position, amount: sel.amount }, now);
    } finally {
      await this.p.closeMap().catch(() => {});
    }
  }

  // ---------- HUD glances ----------

  /** The crafting queue is on the HUD in game view: a glance, no gesture beyond leaving the map. */
  async crafting(opts: { refresh?: boolean } = {}): Promise<Seen<SelfState['crafting']>> {
    const { now, hit } = await this.recalled<SelfState['crafting']>('crafting', 'me', opts.refresh);
    if (hit) return hit;
    const g = await this.gameView();
    if (!g.ok) return g;
    const s = await this.p.self();
    return this.fresh('crafting', 'me', s.crafting, { tick: s.tick, wall: now.wall });
  }

  /** The current research and its progress are on the HUD in game view: a glance. */
  async research(opts: { refresh?: boolean } = {}): Promise<Seen<SelfState['research']>> {
    const { now, hit } = await this.recalled<SelfState['research']>('research', 'me', opts.refresh);
    if (hit) return hit;
    const g = await this.gameView();
    if (!g.ok) return g;
    const s = await this.p.self();
    return this.fresh('research', 'me', s.research, { tick: s.tick, wall: now.wall });
  }

  /**
   * The research screen: opens it (T), reads the queue, progress and the technologies that can be started with their
   * cost in packs, closes it. Remembered like any look; starting research or feeding a lab makes it stale.
   */
  async technologies(opts: { refresh?: boolean; goal?: string } = {}): Promise<Seen<TechnologiesView>> {
    const { now, hit } = await this.recalled<TechnologiesView>('technologies', 'me', opts.refresh || !!opts.goal);
    if (hit) return hit;
    const g = await this.gameView();
    if (!g.ok) return g;
    const r = await research.lookResearchScreen(this.p, opts.goal);
    if (!r.ok) return r;
    return this.fresh('technologies', 'me', r.view, { tick: await senses.tick(this.p.bridge), wall: now.wall });
  }

  /**
   * The production statistics window: opens it (P), picks the time frame, reads items made and used per minute over it, closes it.
   * Remembered per frame with a freshness window that grows with the frame (memory.ts). Time passing is what makes it stale.
   * graph: the graphs of these too, always looked at anew and not remembered.
   */
  async production(frame: production.Frame, opts: { refresh?: boolean; graph?: production.GraphOf } = {}): Promise<Seen<ProductionView>> {
    const kind = `production_${frame}`;
    const { now, hit } = await this.recalled<ProductionView>(kind, 'me', opts.refresh || !!opts.graph);
    if (hit) return hit;
    const g = await this.gameView();
    if (!g.ok) return g;
    const r = await production.lookProduction(this.p, frame, opts.graph);
    if (!r.ok) return r;
    const { graph, ...view } = r.view;
    const out = this.fresh<ProductionView>(kind, 'me', view, { tick: await senses.tick(this.p.bridge), wall: now.wall });
    if (out.ok) this.rememberPacks(research.packsIn(r.view.rows), { tick: out.tick, wall: now.wall });
    if (out.ok) { // every look is also kept in a short history: a rate that must hold is judged from looks a frame apart
      const clock = { tick: out.tick, wall: now.wall };
      const old = this.memory.recall<production.ProductionSample[]>(kind, 'history', clock)?.value ?? [];
      this.memory.remember(kind, 'history', [...old, { tick: out.tick, rows: r.view.rows }].slice(-production.HISTORY_MAX), clock);
    }
    return out.ok && graph ? { ...out, value: { ...view, graph } } : out;
  }

  private packsKnown(now: Clock): string[] {
    return this.memory.recall<string[]>('packs', 'made', now)?.value ?? [];
  }

  /** Packs seen made stay known for the whole game (memory is kept over a restart of the same game); what a lab held does not. */
  private rememberPacks(packs: string[], now: Clock): void {
    if (packs.length) this.memory.remember('packs', 'made', [...new Set([...this.packsKnown(now), ...packs])], now);
  }

  /** The science packs the team holds, on any surface: seen in labs, or enough of them in chests (set by the agent run, run.ts heldPacks). */
  labPacks?: () => Promise<string[]>;

  /** What the planet with the labs holds of these packs (set by the agent run, run.ts labSupply). */
  labSupply?: (packs: string[]) => Promise<research.LabSupply>;

  /** For start_research: availablePacks, plus what is stocked by the labs (research.judgePacks). */
  private async researchPacks(needs: string[]): Promise<Result<research.PacksSeen>> {
    const r = await this.availablePacks();
    if (!r.ok || !this.labSupply) return r;
    try { return { ok: true, ...research.judgePacks(r.packs, needs, await this.labSupply(needs)) }; } catch (e) { return { ok: false, reason: `the stock by the labs could not be read: ${(e as Error).message}` }; }
  }

  /** The science packs that can be had (research.packsAvailable): both production frames, what labs held in the last SEEN_TICKS, what the team holds (labPacks), what was seen made earlier. */
  async availablePacks(): Promise<Result<{ packs: Set<string> }>> {
    const now = await this.clock();
    const inLabs = ['lab', 'at'].flatMap((kind) => this.memory.keys(kind).flatMap((k) => {
      const f = this.memory.recall<{ type?: string; contents?: Item[] }>(kind, k, now);
      const e = f && f.ageTicks <= SEEN_TICKS ? f.value : undefined;
      return e?.type === 'lab' ? (e.contents ?? []).map((c) => c.name).filter((n) => n.endsWith('-science-pack')) : [];
    }));
    let teamLabs: string[] = [];
    try { teamLabs = (await this.labPacks?.()) ?? []; } catch (e) { return { ok: false, reason: `the team's record of labs could not be read: ${(e as Error).message}` }; }
    const made: string[] = [];
    const r = await research.packsAvailable(async (frame) => {
      const v = await this.production(frame, { refresh: true });
      if (v.ok) made.push(...research.packsIn(v.value.rows));
      return v.ok ? { ok: true, rows: v.value.rows } : v;
    }, [...this.packsKnown(now), ...inLabs, ...teamLabs]);
    if (r.ok) this.rememberPacks(made, now);
    return r;
  }

  /** Motor, kept here so tools reach it through the looks: starts or queues technologies through the research screen. */
  startResearch(names: string[], opts: research.Place & { /** The caller has judged the packs: the production window is not looked at. */ judged?: true } = {}) {
    const { judged, ...place } = opts;
    return research.startResearchAll(this.p, names, { ...place, made: judged ? async () => ({ ok: true as const, packs: new Set<string>() }) : (_, needs) => this.researchPacks(needs) });
  }

  /** Motor: sets an assembling machine's recipe through its window and the recipe picker. from: how a machine out of reach is got at (ground-view.ts). */
  async setRecipe(machine: { name: string; position: Pos }, recipe: string, from: (p: Player, set: (p: Player) => ReturnType<typeof recipes.setRecipe>) => ReturnType<typeof recipes.setRecipe> = (p, set) => set(p)) {
    const r = await from(this.p, (p) => recipes.setRecipe(p, machine, recipe));
    // Remembered for the team's layout (agent/src/details.ts): a machine destroyed later is rebuilt with it.
    if (r.ok) {
      const position = r.position ?? machine.position;
      const now = await this.clock().catch(() => undefined);
      if (now) this.memory.remember('recipe', posKey(position), { name: machine.name, position, recipe }, now);
    }
    return r;
  }

  /** Motor: puts science packs into a lab in reach and reads the lab. */
  feedLab(lab: { name: string; position: Pos }, pack: string, count?: number) {
    return research.feedLab(this.p, lab, pack, count);
  }

  // ---------- map view motor primitives ----------
  // Measured (Factorio 2.1.25, 1280x720): in map view player.position is the map centre and player.zoom its
  // zoom (the character's own position is separate), with the same points-per-tile formula as game view.
  // Dragging with the left button pans: a drag of d points moves the centre by d / ptsPerTile tiles opposite.

  /** Turns the wheel and waits until the zoom rests: the game glides there, and Player.zoom can return a notch or two early. */
  private async scroll(n: number): Promise<Result> {
    const z = await this.p.zoom(n);
    if (!z.ok) return z;
    let last = NaN; // two reads apart in time must agree
    await this.p.until(() => this.p.view(), (v) => { const still = v.zoom === last; last = v.zoom; return still; }, 1500, 150);
    return { ok: true };
  }

  /** Scrolls until `area` fits the window, as far in as it still fits: the whole way in one turn of the wheel. */
  private async zoomToFit(area: Box): Promise<Result> {
    const w = area.right_bottom.x - area.left_top.x, h = area.right_bottom.y - area.left_top.y;
    const room = (v: View) => { const k = this.p.ptsPerTile(v); return Math.min(this.p.window.w * MAP_FIT / (w * k), this.p.window.h * MAP_FIT / (h * k)); };
    const v = await this.p.view();
    const n = Math.max(-MAX_NOTCHES, Math.min(MAX_NOTCHES, Math.floor(notches(room(v)) + 1e-6)));
    if (n < 0 || (n > 0 && v.zoom < MAX_ZOOM * 0.99)) await this.scroll(n);
    for (let i = 0; i < 12 && room(await this.p.view()) < 1; i++) {
      const z = await this.scroll(-1);
      if (!z.ok) break;
    }
    return room(await this.p.view()) >= 1 ? { ok: true } : { ok: false, reason: 'area does not fit the map window' };
  }

  /**
   * Centres the map on `target`. A far target is gone about as a player does: wheel out until a drag or two reaches it, drag,
   * wheel back in to the zoom the map had, then drag the rest.
   */
  private async panTo(target: Pos): Promise<Result> {
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) return { ok: false, reason: `no place to pan the map to: ${target.x},${target.y}` };
    const v = await this.p.view();
    const k = this.p.ptsPerTile(v);
    const drags = Math.max(Math.abs(target.x - v.position.x) * k / (this.p.window.w * DRAG), Math.abs(target.y - v.position.y) * k / (this.p.window.h * DRAG));
    if (drags > FAR_DRAGS && (await this.scroll(-Math.ceil(notches(drags / 2)))).ok) {
      const coarse = await this.dragTo(target);
      for (let i = 0; i < 3; i++) { // read again after: a notch still gliding would leave the zoom short
        const back = Math.round(notches(v.zoom / (await this.p.view()).zoom));
        if (back === 0) break;
        const z = await this.scroll(back);
        if (!z.ok) return { ok: false, reason: `could not zoom the map back in: ${z.reason}` };
      }
      if (!coarse.ok) return coarse;
    }
    return this.dragTo(target);
  }

  /** Drags the map until its centre is within a tile or two of `target`, or near it after four drags (closed loop on the sensed centre). */
  private async dragTo(target: Pos): Promise<Result> {
    const maxX = this.p.window.w * DRAG, maxY = this.p.window.h * DRAG;
    const clamp = (n: number, m: number) => Math.max(-m, Math.min(m, n));
    let v = await this.p.view();
    const start = v.position;
    const short = (why: string) => {
      const left = Math.round(Math.hypot(target.x - v.position.x, target.y - v.position.y));
      return { ok: false as const, reason: `${why}: it got ${Math.round(Math.hypot(v.position.x - start.x, v.position.y - start.y))} tiles and is ${left} tiles short of ${Math.round(target.x)},${Math.round(target.y)}` };
    };
    let stalls = 0; // drags that moved nothing: the first drag after the map opened (or after a join) can be lost
    for (let i = 0; i < 12 + stalls; i++) {
      const k = this.p.ptsPerTile(v);
      const dx = (target.x - v.position.x) * k, dy = (target.y - v.position.y) * k;
      // The last few points often do not close (a short drag is taken as a click): after some drags near the middle is good enough, callers read the real view.
      if (Math.hypot(dx, dy) < (i < 4 ? Math.max(3, k) : Math.max(this.p.window.h * 0.08, k))) return { ok: true };
      const mx = clamp(-dx, maxX), my = clamp(-dy, maxY);
      // After a lost drag the next one starts elsewhere (against its direction, so it stays in the window): something clickable may lie under the middle.
      const back = 0.12 * stalls;
      const cx = this.p.window.w * (0.5 - back * (mx < 0 ? -1 : 1)), cy = this.p.window.h * (0.5 - back * (my < 0 ? -1 : 1));
      const steps: Step[] = [
        { op: 'mouse_move', x: cx, y: cy }, { op: 'wait', ms: 50 },
        { op: 'mouse_button', button: MOUSE.left, down: true }, { op: 'wait', ms: 50 },
        { op: 'mouse_move', x: cx + mx / 2, y: cy + my / 2 }, { op: 'wait', ms: 50 },
        { op: 'mouse_move', x: cx + mx, y: cy + my }, { op: 'wait', ms: 100 },
        { op: 'mouse_button', button: MOUSE.left, down: false },
      ];
      try {
        await this.p.seq(steps);
      } finally {
        await this.p.call({ op: 'mouse_button', button: MOUSE.left, down: false }).catch(() => {}); // never leave it held
      }
      // The view must show this drag, not the one before: for half a minute after a planet's land was made the game answers input
      // about 1.5 s late (measured, 2.1.28), and a drag planned from a stale middle overshoots again and again.
      const before = v.position, want = { x: before.x - mx / k, y: before.y - my / k };
      const small = Math.hypot(dx, dy) < Math.max(this.p.window.h * 0.08, k);
      let last = before, since = Date.now();
      const r = await this.p.until(() => this.p.view(), (x) => {
        if (x.position.x !== last.x || x.position.y !== last.y) { last = x.position; since = Date.now(); }
        const moved = last.x !== before.x || last.y !== before.y;
        return moved && (Math.hypot(last.x - want.x, last.y - want.y) <= Math.max(1, 8 / k) || Date.now() - since >= DRAG_REST_MS);
      }, small ? 600 : DRAG_SHOW_MS, 50);
      v = r.value;
      if (!r.held && v.position.x === before.x && v.position.y === before.y) {
        if (Math.hypot(dx, dy) < Math.max(this.p.window.h * 0.08, k)) return { ok: true }; // too short a drag for the game, and near enough
        if (++stalls > 2) return short('map did not pan');
        await sleep(300 * stalls); // give the freshly opened map a moment, then drag again
      }
    }
    return short('could not centre the map there');
  }
}

function hideAmount(p: Patch): SeenPatch {
  const { amount: _amount, ...rest } = p;
  return rest;
}
