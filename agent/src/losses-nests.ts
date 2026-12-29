// Which losses and ghosts are left alone: in reach of a nest, reached only past one, twice rebuilt and twice destroyed, or one part far
// outside the turrets that nothing of ours needs. Where a machine of ours works beside it, or the lost line joins two, the duty goes on while a loaded turret covers
// the place. keepOff is the one check; the rebuild job, rebuild_losses, build_ghosts, the gap job and the list go by it. The nests are those
// the agents' own looks have shown (look_threats on the map, a fight on the screen), put together for the team in nests.json beside the board
// (another surface than Nauvis: nests@SURFACE.json).
import fs from 'node:fs';
import path from 'node:path';
import type { Memory } from '../../rig/src/memory.ts';
import { HOME, surfaceFile } from '../../rig/src/place.ts';
import { kindTicks, seedKinds } from '../../rig/src/refuge.ts';
import { inSight, tooStrongKinds } from '../../rig/src/routines/clear-nest.ts';
import type { Looks } from '../../rig/src/looks.ts';
import { nestReach, planRoute, SPAWNER_TILES, TURRET_TILES, WORM_MARGIN, type Danger } from '../../rig/src/safe-route.ts';
import { tick as gameTick, type Pos } from '../../rig/src/senses.ts';
import { MAX_NESTS } from '../../rig/src/threats.ts';
import { removeText } from '../../rig/src/routines/remove-ghosts.ts';
import type { Board, LossBook } from './board.ts';
import { BITERS, DEATH_KIND, FOES_KIND, type DeathFact } from './death.ts';
import { WIRE } from './ghost-sweep.ts';
import { lasersKnown } from './losses-lasers.ts';
import { dropNests } from './threats-tool.ts';
import { GROUP_TILES, HOT_TILES, isListed, lossLines, ofLine, release, knownStanding, type Loss } from './losses.ts';

/** This near a spawner, or this far beyond a worm's own range, nothing is rebuilt, and no way leads there (safe-route.ts). */
export { SPAWNER_TILES, WORM_MARGIN };
/** Two falls after a rebuild within this time, and the place is left until no attack came there for CALM_MS. */
export const AGAIN_MS = 15 * 60_000;
export const CALM_MS = 20 * 60_000;
/** One part farther than this beyond the outermost turret is no duty, unless something of ours needs it. */
export const BEYOND_TILES = 30;
/** A nest only seen on the screen, never on a map look, is forgotten after this long (game ticks: 30 minutes): no look would say it is gone. */
export const SCREEN_TICKS = 108_000;
/** A working machine of ours this near makes a place needed. */
export const NEEDED_TILES = 15;
/** A needed place is built at while a loaded gun turret stands this near: its range. */
export const COVER_TILES = TURRET_TILES;
/** What a belt, pipe or pole feeds stands this near it (middle to middle). */
const FEED_TILES = 5;
/** A place near a nest is walked to up to this far, and looked at from there, before anything is built. */
const LOOK_TILES = 15;

export type Nest = Pos & { worm: boolean; /** Known once it was on a screen: the map shows no size. */ name?: string };
/** said: the team was told. refused: the agents whose rebuild_losses call got the whole reason. */
type Rule = 'nest' | 'way' | 'again' | 'far';
export type Leave = Pos & { why: Rule; what: string; /** A machine of ours works there. */ needed?: boolean; said?: boolean; refused?: string[] };
/** Kept on the loss, on the board. falls: when it fell again after it had been rebuilt. hitAt: the last attack near it. */
export type Marked = Loss & { leave?: Leave; falls?: number[]; hitAt?: number; /** Something of ours needs it (feeding), by what one agent remembers; it holds for the whole team until the thing falls again. */ feeds?: boolean };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
const key = (p: Pos) => `${p.x},${p.y}`;
export const label = (n: Nest) => (n.name?.replace(/-turret$/, '') ?? (n.worm ? 'worm' : 'spawner'));
const reach = (n: Nest) => nestReach(n);

// ----- the team's nests -----

/** A nest not seen for longer is no front any more (game ticks: one hour). */
export const FRESH_TICKS = 216_000;
/** A store this far ahead of an agent's tick belongs to another game; clients of one server lag each other by less (game ticks: 10 minutes). */
export const OTHER_GAME_TICKS = 36_000;
/** When a look last showed it, to the minute, so that the file is not written at every sighting. */
const minute = (tick: number) => tick - (tick % 3600);

type Stored = { tick: number; nests: (Nest & { /** Seen on a screen only: when. */ screen?: number; last?: number; /** Seen again after it had been seen to be gone: the tick of that sighting. */ back?: number })[]; /** Seen to be gone: only a sighting of a later game tick (goneAt) brings it back. */ gone: string[]; goneAt?: Record<string, number>; /** Where one of the team was killed by biters. */ deaths?: Death[]; /** Kinds of moving enemies an agent has had on screen here, each with the game tick it was last added. */ kinds?: Record<string, number> };
export type Death = Pos & { by: string; /** Wall clock, ms. */ at: number };
/** Biters notice a body from 30 tiles (vision_distance in data/base): so far is kept from the place where one of the team was killed, for
 *  half an hour; then the distance shrinks to half of it, and after an hour the place counts no more. */
export const DEATH_TILES = 30, DEATH_FULL_MS = 30 * 60_000, DEATH_MS = 60 * 60_000;
export const deathTiles = (ageMs: number): number => (ageMs < 0 || ageMs >= DEATH_MS ? 0 : DEATH_TILES * Math.min(1, 1 - (ageMs - DEATH_FULL_MS) / (DEATH_MS - DEATH_FULL_MS) / 2));
const MAX_GONE = 2000;
const packGone = (gone: Map<string, number>) => { const last = [...gone].slice(-MAX_GONE); return { gone: last.map(([k]) => k), goneAt: Object.fromEntries(last) }; };

const onMap = (memory: Memory): (Nest & { last?: number })[] => memory.recall<{ nests?: (Nest & { last?: number })[] }>('threats', 'me', { tick: 0, wall: 0 })?.value.nests ?? [];
const onScreen = (memory: Memory): { tick: number; nests: Nest[] } => {
  const f = memory.recall<{ entities?: { name: string; position: Pos }[] }>(FOES_KIND, 'fight', { tick: 0, wall: 0 });
  return { tick: f?.tick ?? 0, nests: (f?.value.entities ?? []).filter((e) => /-worm-turret$|-spawner$/.test(e.name)).map((e) => ({ x: e.position.x, y: e.position.y, name: e.name, worm: /worm/.test(e.name) })) };
};

/** Read and written only under the board's lock. */
export class TeamNests {
  private readonly file: string;
  private mine: Map<string, Nest> | undefined;
  private noted = '';
  private readonly surface: string;
  constructor(dir: string, surface?: string) { this.surface = surface ?? HOME; this.file = path.join(dir, surfaceFile('nests.json', surface)); }

  private read(): Stored & { goneAt: Record<string, number> } {
    let s: Stored;
    try { s = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Stored; } catch { s = { tick: 0, nests: [], gone: [] }; }
    // a file from before the ticks were kept: gone as of its last write
    return { ...s, goneAt: Object.fromEntries(s.gone.map((k) => [k, s.goneAt?.[k] ?? s.tick])) };
  }
  list(): Nest[] { return this.read().nests.map(({ last: _, back: __, ...n }) => n); }
  /** Those on the list that had been seen to be gone and were sighted again. */
  revived(): Pos[] { return this.read().nests.filter((n) => n.back !== undefined).map((n) => ({ x: n.x, y: n.y })); }
  /** Those a look showed within the last hour: a nest destroyed before a restart is nobody's to remove, and ages out here. */
  current(now: number): Nest[] { return this.read().nests.filter((n) => n.last !== undefined && now - n.last < FRESH_TICKS); }
  /** The kinds seen; one from a later tick than now is another game's. */
  kinds(now = Infinity): Record<string, number> { return Object.fromEntries(Object.entries(this.read().kinds ?? {}).filter(([, t]) => t <= now)); }
  addKinds(seen: Record<string, number>, now: number): void {
    const s = this.read();
    const kinds = { ...this.kinds(now) };
    for (const [name, tick] of Object.entries(seen)) kinds[name] ??= tick;
    if (JSON.stringify(kinds) !== JSON.stringify(s.kinds ?? {})) this.write({ ...s, kinds });
  }
  private write(next: Stored): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    const { goneAt, ...rest } = next;
    fs.writeFileSync(tmp, JSON.stringify(goneAt && Object.keys(goneAt).length ? next : rest));
    fs.renameSync(tmp, this.file);
  }
  /** The places where one of the team was killed within the last hour, as something a way keeps clear of. */
  deaths(now = Date.now()): (Danger & { at: number })[] {
    return (this.read().deaths ?? []).filter((d) => deathTiles(now - d.at) > 0).map((d) => ({ x: d.x, y: d.y, at: d.at, tiles: deathTiles(now - d.at), died: `${d.by} was killed by biters ${Math.round((now - d.at) / 60_000)} min ago` }));
  }
  private death(memory: Memory): DeathFact | undefined {
    const f = memory.recall<DeathFact>(DEATH_KIND, 'me', { tick: 0, wall: 0 })?.value;
    return f && (f.surface ?? HOME) === this.surface && Object.keys(f.enemies).some((n) => BITERS.test(n)) ? f : undefined;
  }
  private looksOf(memory: Memory): string { return `${memory.versionOf('threats')}/${onScreen(memory).nests.map(key).join(' ')}/${this.death(memory)?.tick ?? ''}`; }
  /** The agent's memory holds a look that was not put in yet. */
  news(memory: Memory): boolean { return this.looksOf(memory) !== this.noted; }

  /** Nests and worms in sight at this moment (drive_to): on the list at once, also where one was seen to be gone at an earlier tick. */
  saw(nests: Nest[], tick: number): void {
    const s = this.read(), all = new Map(s.nests.map((n) => [key(n), n])), gone = new Map(Object.entries(s.goneAt));
    for (const n of nests) {
      const k = key(n), old = all.get(k), at = gone.get(k);
      if (at !== undefined && tick <= at) continue;
      gone.delete(k);
      const name = n.name ?? old?.name, back = at === undefined ? old?.back : tick;
      all.set(k, { x: n.x, y: n.y, worm: n.worm, last: minute(tick), ...(name ? { name } : {}), ...(back === undefined ? {} : { back }) });
    }
    const next: Stored = { ...s, tick: Math.max(s.tick, tick), nests: [...all.values()], ...packGone(gone) };
    if (JSON.stringify([next.nests, next.gone]) !== JSON.stringify([s.nests, s.gone])) this.write(next);
  }

  /** Those seen to be gone, each with the game tick of the look that saw it so. */
  goneAt(): Map<string, number> { return new Map(Object.entries(this.read().goneAt)); }
  /** Nests a map in sight no longer shows, at this game tick: off the list, and no older look of a teammate brings them back. */
  drop(nests: Pos[], tick: number): void {
    const s = this.read(), gone = new Map(Object.entries(s.goneAt)), near = (n: Pos) => nests.some((m) => dist(m, n) < 1.5);
    const since = s.nests.filter((n) => (n.back ?? -Infinity) > tick); // sighted again after that look
    const out = new Set(s.nests.filter((n) => near(n) && !since.includes(n)));
    for (const n of [...out, ...nests.filter((m) => !since.some((o) => dist(m, o) < 1.5))]) {
      const at = Math.max(gone.get(key(n)) ?? 0, tick);
      gone.delete(key(n));
      gone.set(key(n), at);
    }
    const next: Stored = { ...s, nests: s.nests.filter((n) => !out.has(n)), ...packGone(gone) };
    if (JSON.stringify([next.nests, next.goneAt]) !== JSON.stringify([s.nests, s.goneAt])) this.write(next);
  }

  /** Puts in what this agent's looks show. What its earlier look had and its newest has not is gone. tick: now; a store from later is another game's (OTHER_GAME_TICKS).
   *  team: whose looks they are, and the board's book: a death counts only outside what is ours, an attack on the base is no reason to go round. */
  add(memory: Memory, tick: number, team?: { agent: string; book: LossBook }): void {
    let s = this.read();
    const before = JSON.stringify([s.nests, s.gone, s.deaths ?? []]);
    if (s.tick > tick + OTHER_GAME_TICKS) s = { tick, nests: [], gone: [], goneAt: {} };
    const map = new Map(onMap(memory).map((n) => [key(n), n])), seen = onScreen(memory);
    const mapTick = memory.recall('threats', 'me', { tick: 0, wall: 0 })?.tick ?? 0, last = (k: string, at: number) => Math.max(all.get(k)?.last ?? 0, minute(at));
    const gone = new Map(Object.entries(s.goneAt ?? {})), all = new Map(s.nests.map((n) => [key(n), n])), back = new Map<string, number>();
    /** Whether a sighting of that tick counts: not one as old as the look that saw it gone, or older. */
    const sighted = (k: string, at: number): boolean => {
      const g = gone.get(k);
      if (g !== undefined && at <= g) return false;
      if (gone.delete(k)) back.set(k, at);
      return true;
    };
    const again = (k: string) => { const b = back.get(k) ?? all.get(k)?.back; return b === undefined ? {} : { back: b }; };
    if (this.mine && map.size < MAX_NESTS) for (const k of this.mine.keys()) if (!map.has(k) && !((all.get(k)?.back ?? -Infinity) > mapTick)) { gone.set(k, Math.max(gone.get(k) ?? 0, mapTick)); all.delete(k); }
    this.mine = map;
    for (const [k, n] of map) if (sighted(k, n.last ?? mapTick)) { const name = n.name ?? all.get(k)?.name; all.set(k, { x: n.x, y: n.y, worm: n.worm, last: last(k, n.last ?? mapTick), ...(name ? { name } : {}), ...again(k) }); }
    for (const n of seen.nests) {
      const k = key(n), old = all.get(k);
      if (old && old.screen === undefined) all.set(k, { ...old, name: n.name!, last: last(k, seen.tick) });
      else if (tick - seen.tick < SCREEN_TICKS && sighted(k, seen.tick)) all.set(k, { ...n, screen: Math.max(old?.screen ?? 0, seen.tick), last: last(k, seen.tick), ...again(k) });
    }
    for (const [k, n] of all) if (n.screen !== undefined && tick - n.screen >= SCREEN_TICKS) all.delete(k);
    this.noted = this.looksOf(memory);
    const wall = Date.now(), died = team && this.death(memory), deaths = (s.deaths ?? []).filter((d) => deathTiles(wall - d.at) > 0);
    if (died && died.tick <= tick) {
      const d: Death = { ...died.at, by: team.agent, at: wall - Math.round((tick - died.tick) * 1000 / 60) };
      if (deathTiles(wall - d.at) > 0 && !deaths.some((o) => o.by === d.by && Math.abs(o.at - d.at) < 60_000 && dist(o, d) < 1) && !isOurs(team.book, d)) deaths.push(d);
    }
    const next: Stored = { tick: Math.max(s.tick, tick), nests: [...all.values()], ...packGone(gone), ...(deaths.length ? { deaths } : {}), ...(s.kinds ? { kinds: s.kinds } : {}) };
    if (JSON.stringify([next.nests, next.gone, deaths]) === before) return;
    this.write(next);
  }
}

/** A nest that was held near a place where the map now shows none: the one that is gone, else undefined. held: what was known
 *  before the look. It counts only where the map is in sight, or where the team's list already has it as seen gone; then it is
 *  forgotten by the team's list and the agent's memory. */
export async function forgetGone(h: { looks: unknown }, held: Pos[], near: (p: Pos) => boolean): Promise<Pos | undefined> {
  const looks = h.looks as Partial<Looks> | undefined, p = looks?.p;
  if (!looks?.memory || !p) return undefined;
  const team = nestTeam(looks.memory), list = team && new TeamNests(team.board.dir, team.board.surface);
  const shown = held.length ? await inSight(p.bridge, p.name, held) : [];
  const gone = held.filter((_, i) => shown[i]);
  if (gone.length) {
    list?.drop(gone, await gameTick(p.bridge));
    dropNests(looks, (n) => gone.some((m) => dist(m, n) < 1.5));
    return gone[0];
  }
  return [...(list?.goneAt().keys() ?? [])].map((k) => { const [x, y] = k.split(',').map(Number); return { x: x!, y: y! }; }).find(near);
}

/**
 * The kinds of enemies seen go both ways between the client's memory, lost at a restart, and the team's file: what is kept there is
 * known again, what is new on screen is written under the board's lock.
 */
export async function keepKinds(memory: Memory, bridge: object, tickNow = () => gameTick(bridge as Parameters<typeof gameTick>[0])): Promise<void> {
  const team = nestTeam(memory);
  if (!team) return;
  const nests = new TeamNests(team.board.dir, team.board.surface), surface = team.board.surface ?? HOME;
  const now = await tickNow(), mine = kindTicks(bridge, surface);
  const kept = nests.kinds(now);
  seedKinds(bridge, surface, kept);
  if (Object.keys(mine).some((name) => !(name in kept))) await team.board.losses(team.agent, () => nests.addKinds(mine, now));
}

/** The team has seen a kind that makes clear_nest refuse every nest: it is not advised then. */
export function noClearing(memory: Memory, tick: number): boolean {
  const team = nestTeam(memory);
  return !!team && tooStrongKinds(Object.keys(new TeamNests(team.board.dir, team.board.surface).kinds(tick))).length > 0;
}

/** Every nest and worm this agent or its team knows of: the team's list, the agent's own looks and the worms it has had on screen. */
export function knownNests(memory: Memory | undefined, worms: (Pos & { name?: string; tick?: number })[] = []): Nest[] {
  const team = memory && nestTeam(memory);
  const shared = team && new TeamNests(team.board.dir, team.board.surface), gone = shared?.goneAt();
  const mapTick = memory?.recall('threats', 'me', { tick: 0, wall: 0 })?.tick ?? 0, screen = memory && onScreen(memory);
  const own: { n: Nest; at: number }[] = [...(memory ? onMap(memory).map((n) => ({ n, at: n.last ?? mapTick })) : []), ...(screen?.nests.map((n) => ({ n, at: screen.tick })) ?? []),
    ...worms.map(({ tick, ...w }) => ({ n: { ...w, worm: true }, at: tick ?? -Infinity }))];
  // one seen to be gone counts again only by a sighting of a later tick
  return [...(shared?.list() ?? []), ...own.filter(({ n, at }) => !(at <= (gone?.get(key(n)) ?? NaN))).map((o) => o.n)];
}

/** Why a place is not gone to, from where the body stands: in reach of a nest, or reached only past one. */
export function whyOff(to: Pos, from: Pos, nests: Nest[]): string | undefined {
  const near = nestNear(to, nests);
  if (near) return `a ${label(near)} at ${at(near)} is ${Math.round(dist(near, to))} tiles from it`;
  const passed = nestInWay(from, to, nests);
  return passed && `no way there keeps clear of the nest at ${at(passed)}`;
}

// ----- the check -----

export const nestNear = (p: Pos, nests: Nest[]): Nest | undefined => nests.filter((n) => dist(n, p) <= reach(n)).sort((a, b) => dist(a, p) - dist(b, p))[0];

/** The nest no way there keeps clear of. One with a way round is no reason: goClear leads there. */
function nestInWay(from: Pos, to: Pos, nests: Pos[]): Pos | undefined {
  const r = planRoute(from, to, nests, 0);
  return r.kind === 'blocked' ? r.nest : undefined;
}

const MACHINE = /mining-drill|furnace|assembling-machine|chemical-plant|refinery|pumpjack|^lab$|boiler|steam-engine/;
type Thing = Pos & { name: string };
const stands = (book: LossBook, p: Pos) => !book.list.some((o) => !o.done && dist(o, p) < 1);
/** A machine of ours works beside this place, or the lost line there joins two. */
const isNeeded = (book: LossBook, p: Pos & { feeds?: boolean }): boolean => !!p.feeds || (book.works ?? []).some((w) => dist(w, p) <= NEEDED_TILES && MACHINE.test(w.name) && stands(book, w));
/** A turret of ours guards the place: a loaded gun turret, or a laser turret seen powered at the last look of anybody, and since the outage that is on, if any. */
const isCovered = (book: LossBook, p: Pos): boolean => [...book.turrets.filter((t) => t.ammo > 0), ...(book.lasers ?? []).filter((l) => l.power && l.tick >= (book.outage ?? -Infinity))].some((t) => !t.dead && dist(t, p) <= COVER_TILES && stands(book, t));
/** What opens a place in reach of a nest. */
const guard = () => `a loaded gun turret or a powered laser turret of ours within ${COVER_TILES} tiles`;

/** Inside what is ours: a loaded turret covers the place, or a machine of ours stands beside it. */
const isOurs = (book: LossBook, p: Pos): boolean => isCovered(book, p) || [...(book.works ?? []), ...book.anchors].some((w) => dist(w, p) <= NEEDED_TILES);

const FLAMES = 'flamethrower-turret';
/** A flamethrower turret passes its crude on to the next: it is a part of the pipe line, and what the line feeds. */
const LINES = [/transport-belt$|underground-belt$|splitter$/, /^pipe$|^pipe-to-ground$|^pump$|^storage-tank$|^flamethrower-turret$/, /electric-pole$|^substation$/];
const UNDER = /underground-belt$|^pipe-to-ground$/;
const joined = (a: Thing, b: Thing): boolean => {
  const d = dist(a, b);
  if (WIRE[a.name] && WIRE[b.name]) return d <= Math.min(WIRE[a.name]!, WIRE[b.name]!);
  if (UNDER.test(a.name) && UNDER.test(b.name) && (a.x === b.x || a.y === b.y)) return d <= 11;
  return d <= ([a.name, b.name].some((n) => n === 'storage-tank' || n === FLAMES) ? 2.5 : 1.5);
};

/** Things by their square: the ones within some tiles of a place, without going through all of them. */
class Grid<T extends Pos> {
  private readonly cells = new Map<number, T[]>();
  private readonly cell: number;
  constructor(cell: number, things: Iterable<T> = []) { this.cell = cell; for (const t of things) this.add(t); }
  /** The same thing seen twice is one. */
  once(t: T & { name: string }): void { if (!this.cells.get(this.square(t.x, t.y))?.some((o) => o.x === t.x && o.y === t.y && (o as T & { name: string }).name === t.name)) this.add(t); }
  private square(x: number, y: number): number { return Math.floor(x / this.cell) * 1_000_000 + Math.floor(y / this.cell); }
  add(t: T): void { const k = this.square(t.x, t.y), list = this.cells.get(k); if (list) list.push(t); else this.cells.set(k, [t]); }
  near(p: Pos, tiles: number): T[] {
    const out: T[] = [], c = this.cell;
    for (let x = Math.floor((p.x - tiles) / c); x <= Math.floor((p.x + tiles) / c); x++) for (let y = Math.floor((p.y - tiles) / c); y <= Math.floor((p.y + tiles) / c); y++) {
      for (const t of this.cells.get(x * 1_000_000 + y) ?? []) if (dist(t, p) <= tiles) out.push(t);
    }
    return out;
  }
}

/** All that hangs together with the first thing. */
function chain<T>(first: T, seen: Set<T>, next: (t: T) => Iterable<T>): T[] {
  const run = [first];
  seen.add(first);
  for (const p of run) for (const q of next(p)) if (!seen.has(q)) { seen.add(q); run.push(q); }
  return run;
}

/** The nodes that lie on a way from one end to another, each passed once: those in one ring with a node joined to every end. */
function between(links: Set<number>[], ends: Set<number>): Set<number> {
  const root = links.length, of = (n: number): Iterable<number> => (n === root ? ends : ends.has(n) ? [...links[n]!, root] : links[n]!);
  const seen = new Map<number, number>(), low = new Map<number, number>(), under = new Map<number, number[]>(), out = new Set<number>();
  const visit = (n: number, from: number): void => {
    seen.set(n, seen.size);
    low.set(n, seen.get(n)!);
    under.set(n, []);
    for (const m of of(n)) {
      if (m === from) continue;
      if (!seen.has(m)) { visit(m, n); under.get(n)!.push(m); low.set(n, Math.min(low.get(n)!, low.get(m)!)); } else low.set(n, Math.min(low.get(n)!, seen.get(m)!));
    }
  };
  visit(root, -1);
  // a branch from which nothing leads back past the node it hangs on is a spur
  const keep = (n: number): void => { out.add(n); for (const m of under.get(n)!) if (low.get(m)! < seen.get(n)!) keep(m); };
  for (const first of under.get(root)!) if (under.get(first)!.some((m) => low.get(m)! < seen.get(first)!)) keep(first);
  return out;
}

const isTurret = (t: Thing): boolean => t.name === 'gun-turret' || t.name === FLAMES;
/**
 * Those of the gone things that something of ours needs, by what this agent remembers: a machine it saw working stands beside the place; or
 * it is a belt, pipe or pole whose line has a working machine on both sides of the gap (a drill and a furnace, a pumpjack and the refinery,
 * the power plant and what it powers), over further gaps too; or it is a gun or flamethrower turret that covers a part of such a line, lost
 * or standing. A flamethrower turret, lost or standing, counts as such a machine for its pipes, and is needed itself with the turrets round
 * it: a place with one is a stronghold. A spur to a place where nothing works is not among them.
 */
export function feeding<T extends Thing>(gone: T[], memory: Memory, book: LossBook): Set<T> {
  if (!gone.length) return new Set();
  const open = (book.list as Marked[]).filter((l) => !l.done), isOpen = new Set<Thing>(open), down = new Grid<Thing>(8, new Set<Thing>([...gone, ...open]));
  const up = (p: Pos) => !down.near(p, 1).some((o) => dist(o, p) < (isOpen.has(o) ? 1 : 0.5));
  // only the kinds asked about are gone through
  const guards = gone.some(isTurret), kinds = LINES.filter((k) => guards || gone.some((g) => k.test(g.name)));
  const machines = new Grid<Thing>(8), standing = kinds.map((k) => new Grid<Thing>(k === LINES[2] ? 8 : 4)), use = new Map<string, Grid<Thing> | undefined>();
  for (const p of [...knownStanding(memory), ...(book.works ?? []).map((w) => ({ ...w, worked: 0 }))]) {
    if (!p.name) continue;
    if (!use.has(p.name)) use.set(p.name, standing[kinds.findIndex((k) => k.test(p.name!))] ?? (MACHINE.test(p.name) ? machines : undefined));
    const to = use.get(p.name);
    if (to && (to !== machines || p.worked !== undefined) && up(p)) to.once(p as Thing);
  }
  const out = new Set(gone.filter((g) => machines.near(g, NEEDED_TILES).length)), lostFlames = new Grid(8, [...gone, ...open].filter((g) => g.name === FLAMES)), pipes = standing[kinds.indexOf(LINES[1]!)];
  for (const g of gone) if (isTurret(g) && (lostFlames.near(g, COVER_TILES).length || pipes?.near(g, COVER_TILES).some((p) => p.name === FLAMES))) out.add(g);
  const turrets = gone.filter((g) => isTurret(g) && !out.has(g));
  /** The parts of needed lines, for the turrets beside them. */
  const lines: Pos[] = [];
  for (const [i, kind] of kinds.entries()) {
    if (!turrets.length && !gone.some((g) => !out.has(g) && kind.test(g.name))) continue;
    const reach = (p: Thing) => WIRE[p.name] ?? (UNDER.test(p.name) ? 11 : 2.5), line = standing[i]!;
    const lost = [...new Set<Thing>([...gone, ...open])].filter((p) => kind.test(p.name)), lostAt = new Grid(8, lost);
    const beside = (p: Thing, all: Grid<Thing>) => all.near(p, reach(p)).filter((q) => q !== p && joined(p, q));

    // the gaps and the pieces of line that stand between them, and what each touches
    const nodes: Thing[][] = [], nodeOf = new Map<Thing, number>(), links: Set<number>[] = [], ends = new Set<number>(), seen = new Set<Thing>();
    /** For each piece that stands: the part nearest to each working machine, and the part beside each gap. */
    const tips = new Map<number, Map<Thing | number, Thing>>();
    const add = (first: Thing, next: (p: Thing) => Iterable<Thing>): number => {
      const n = nodes.push(chain(first, seen, next)) - 1, near = new Map<Thing | number, Thing>();
      links.push(new Set());
      for (const p of nodes[n]!) { nodeOf.set(p, n); for (const m of p.name === FLAMES ? [p] : machines.near(p, FEED_TILES)) { const o = near.get(m); if (!o || dist(p, m) < dist(o, m)) near.set(m, p); } }
      tips.set(n, near);
      return n;
    };
    const join = (a: number, b: number) => { if (a !== b) { links[a]!.add(b); links[b]!.add(a); } };
    const piece = (p: Thing): number => {
      let n = nodeOf.get(p);
      if (n === undefined && tips.get(n = add(p, (q) => beside(q, line)))!.size) ends.add(n);
      return n;
    };
    for (const p of lost) if (!seen.has(p)) add(p, (q) => lostAt.near(q, GROUP_TILES));
    const gaps = nodes.length;
    for (const p of lost) {
      const n = nodeOf.get(p)!;
      for (const q of beside(p, lostAt)) join(n, nodeOf.get(q)!);
      for (const q of beside(p, line)) { const m = piece(q); join(n, m); tips.get(m)!.set(n, q); }
    }
    // a gap that reaches to a machine is an end too, but not by a machine its line is already at: that would make every spur a way through
    // (a lost flamethrower turret is in the gap itself)
    for (let n = 0; n < gaps; n++) {
      const old = [...links[n]!].filter((o) => ends.has(o)).flatMap((o) => [...tips.get(o)!.keys()]).filter((m) => typeof m !== 'number');
      if ([...tips.get(n)!.keys()].some((m) => typeof m !== 'number' && (m.name === FLAMES || !old.some((o) => dist(o, m) <= NEEDED_TILES)))) ends.add(n);
    }
    const needed = between(links, ends), isGone = new Set<Thing>(gone);
    for (const n of needed) if (n < gaps) for (const p of nodes[n]!) { lines.push(p); if (isGone.has(p)) out.add(p as T); }
    if (!turrets.length) continue;
    for (const p of lost) if ((p as Marked).feeds || machines.near(p, NEEDED_TILES).length) lines.push(p);
    // of a piece that stands: the shortest ways between its machines and needed gaps, so no spur
    for (const n of new Set(turrets.flatMap((t) => line.near(t, COVER_TILES)).map(piece))) {
      const [first, ...rest] = [...tips.get(n)!].filter(([to]) => typeof to !== 'number' || needed.has(to)).map(([, p]) => p);
      if (!rest.length) continue;
      const back = new Map<Thing, Thing | undefined>([[first!, undefined]]), on = new Set<Thing>();
      for (const p of back.keys()) for (const q of beside(p, line)) if (!back.has(q)) back.set(q, p);
      for (const tip of rest) for (let p: Thing | undefined = tip; p && !on.has(p); p = back.get(p)) on.add(p);
      lines.push(...on);
    }
  }
  const lineAt = new Grid<Pos>(8, lines);
  for (const t of turrets) if (lineAt.near(t, COVER_TILES).length) out.add(t);
  return out;
}

/** Notes on the losses that may be left alone whether something of ours needs them. asked: what this agent has looked up. */
export function noteFeeds(book: LossBook, nests: Nest[], memory: Memory, asked: Set<string>): void {
  const id = (l: Loss) => `${l.name}@${key(l)}#${l.tick}`;
  const open = (book.list as Marked[]).filter((l) => isListed(l) && !l.feeds && !asked.has(id(l)) && ((l.falls?.length ?? 0) > 1 || nestNear(l, nests) || farBeyond(book, l)));
  if (!open.length) return;
  for (const l of open) asked.add(id(l));
  const feeds = feeding(book.list.filter((l) => !l.done), memory, book);
  for (const l of open) if (feeds.has(l)) l.feeds = true;
}

/** The turret nearest to a single part that lies more than BEYOND_TILES farther out than it. */
function farBeyond(book: LossBook, l: Loss): Pos | undefined {
  if (ofLine(l) || book.list.some((o) => o !== l && isListed(o) && dist(o, l) <= GROUP_TILES)) return undefined;
  const up = book.turrets.filter((t) => !t.dead && !book.list.some((o) => !o.done && dist(o, t) < 0.5));
  const last = up.reduce<Pos | undefined>((a, t) => (!a || dist(t, l) < dist(a, l) ? t : a), undefined);
  if (!last || dist(last, l) <= BEYOND_TILES) return undefined;
  const base = book.anchors.length ? book.anchors : up, middle = { x: base.reduce((s, p) => s + p.x, 0) / base.length, y: base.reduce((s, p) => s + p.y, 0) / base.length };
  return dist(l, middle) > dist(last, middle) ? last : undefined;
}

/** Why a loss is left alone; undefined: it may be rebuilt. from: where the agent that would go stands (without it the way is not looked at). */
export function keepOff(book: LossBook, l: Marked, nests: Nest[], from?: Pos): Leave | undefined {
  const needed = isNeeded(book, l), covered = isCovered(book, l), held = needed && covered;
  const open = `, and no loaded gun turret or powered laser turret of ours stands within ${COVER_TILES} tiles of it`;
  const mark = needed ? { needed } : {}, bare = needed ? open : '';
  const near = nestNear(l, nests);
  if (near && !covered) return { why: 'nest', x: near.x, y: near.y, what: `a ${label(near)} at ${at(near)} is ${Math.round(dist(near, l))} tiles from it${open}`, ...mark };
  const [older, newer] = (l.falls ?? []).slice(-2);
  if (!held && newer !== undefined && newer - older! <= AGAIN_MS && book.now - (l.hitAt ?? newer) < CALM_MS) return { why: 'again', x: l.x, y: l.y, what: `it was rebuilt twice and destroyed twice within ${AGAIN_MS / 60_000} minutes${bare}`, ...mark };
  const last = needed ? undefined : farBeyond(book, l);
  if (last) return { why: 'far', x: last.x, y: last.y, what: `it is one part ${Math.round(dist(last, l))} tiles beyond the outermost turret, at ${at(last)}` };
  const passed = from && nestInWay(from, l, nests);
  return passed ? { why: 'way', x: passed.x, y: passed.y, what: `no way there from ${at(from!)} keeps clear of the nest at ${at(passed)}`, ...mark } : undefined;
}

/** A thing that had been rebuilt is destroyed again: what is remembered of it. */
export const fellAgain = (l: Marked, now: number): Pick<Marked, 'falls' | 'hitAt'> => ({ falls: [...(l.falls ?? []), now].slice(-3), hitAt: now });

const isSame = (a: PlaceLeave | undefined, b: PlaceLeave) => a?.why === b.why && (a.why === 'far' || dist(a, b) <= SPAWNER_TILES);
function mark(l: Marked, to: Leave | undefined, now: number): void {
  if (l.leave?.why === 'nest' && to?.why !== 'nest') l.at = now; // the nest is gone: its hour on the list begins now
  if (!to) { delete l.leave; return; }
  const old = isSame(l.leave, to) ? l.leave : undefined;
  l.leave = { ...to, ...(old?.said ? { said: true } : {}), ...(old?.refused ? { refused: old.refused } : {}) };
  if (l.by && !l.running) release(l);
}

/** Marks every open loss that is left alone and clears the marks that no longer hold. A mark for the way stays until a claim looks at the way again, or the nest is gone. */
export function judgePlaces(book: LossBook, nests: Nest[]): void {
  for (const l of book.list as Marked[]) {
    if (l.done) continue;
    const hit = Math.max(l.hitAt ?? l.at, ...book.hot.filter((h) => dist(h, l) <= HOT_TILES).map((h) => h.at));
    if (hit !== l.hitAt) l.hitAt = hit;
    if (!isListed(l)) continue;
    const why = keepOff(book, l, nests);
    if (why || l.leave?.why !== 'way' || !nests.some((n) => dist(n, l.leave!) < 1)) mark(l, why, book.now);
  }
}

/** Left alone whoever asks for the job. A single far part is a job again for an agent that an order sends there. */
export const barred = (book: LossBook, agent: string, l: Marked): boolean => !!l.leave && l.leave.why !== 'way' && !(l.leave.why === 'far' && book.ordered?.(agent, l));

/** No way there for this agent keeps clear of the nests: marked so, for another agent's claim to look at again. */
export function wayBarred(book: LossBook, g: Loss[], from: Pos, nests: Nest[]): boolean {
  const l = g.reduce((a, b) => (dist(b, from) < dist(a, from) ? b : a)), why = nests.length ? keepOff(book, l, nests, from) : undefined;
  const barring = why?.why === 'way' ? why : undefined;
  for (const o of g as Marked[]) if (barring || o.leave?.why === 'way') mark(o, barring, book.now);
  return !!barring;
}

// ----- what is said -----

const INFRA = /belt|splitter|pipe|electric-pole|mining-drill|pump/;
const HEAD: Record<Leave['why'], (l: Leave) => string> = {
  nest: (l) => `lost to a nest (${at(l)}), not rebuilt ${l.needed ? 'until there is' : 'while it stands unless there is'} ${guard()} of the place`,
  way: (l) => `lost to a nest (${at(l)}) on the way there, not rebuilt while it stands`,
  again: () => `rebuilt twice and destroyed twice, left until ${CALM_MS / 60_000} minutes without an attack there`,
  far: () => 'one part far outside the turrets, rebuilt only on an order',
};
/** The lines of the list for what is left alone, the parts of a line first. */
export function leftLines(list: Marked[]): string[] {
  const by = new Map<Leave, Marked[]>();
  for (const l of list) if (l.leave) { const k = [...by.keys()].find((o) => o.why !== 'again' ? isSame(o, l.leave!) : l.leave!.why === 'again') ?? l.leave; by.set(k, [...(by.get(k) ?? []), l]); }
  return [...by].sort(([, a], [, b]) => Number(b.some((l) => INFRA.test(l.kind))) - Number(a.some((l) => INFRA.test(l.kind))))
    .map(([k, of]) => `${HEAD[k.why](k)}: ${lossLines(of.map(({ leave: _, ...l }) => l)).join('; ')}`);
}

/** What the team has not been told yet, one line for each nest or place, once: belts, pipes, poles, drills and needed turrets lost to a nest, and what is not built a third time. */
export function newlyLeft(book: LossBook, nests: Nest[] = [], noClear = false, laser = false): string[] {
  const tell = (book.list as Marked[]).filter((l) => isListed(l) && (l.leave?.why === 'again' || (l.leave?.why === 'nest' && (INFRA.test(l.kind) || l.leave.needed))));
  const told = tell.filter((l) => l.leave!.said), fresh = new Map<Leave, Marked[]>();
  for (const l of tell) {
    if (l.leave!.said) continue;
    const leave = l.leave!;
    leave.said = true;
    if (told.some((o) => isSame(o.leave, leave))) continue;
    const head = [...fresh.keys()].find((k) => isSame(k, leave));
    if (head) fresh.get(head)!.push(l); else fresh.set(leave, [l]);
  }
  const text = (leave: Leave, of: Marked[]): string => {
    const what = lossLines(of.map(({ leave: _, ...l }) => l)).slice(0, 4).join('; ');
    return leave.why === 'nest' && leave.needed ? `Lost near the nest at ${at(leave)}: ${what}. Something of ours works there: it is rebuilt once there is ${guard()} of it.${laser ? ' rebuild_losses then puts laser turrets in place of gun turrets.' : ''}` : leave.why === 'nest' ? `Lost to the nest at ${at(leave)}: ${what}. Nobody rebuilds it while the nest stands unless there is ${guard()} of it; or have the nest gone (clear_nest, dry_run true).${endIt(of, nests, noClear)}`
      : `Rebuilt twice and destroyed twice within ${AGAIN_MS / 60_000} minutes: ${what}. It is left until no attack came there for ${CALM_MS / 60_000} minutes.`;
  };
  // at one nest what is needed and what is not may lie side by side: one message, each with its own line
  const nestNeeds = (l: Marked) => l.leave!.why === 'nest' && !!l.leave!.needed;
  return [...fresh.values()].map((of) => [true, false].flatMap((needed) => { const some = of.filter((l) => nestNeeds(l) === needed); return some.length ? [text(some[0]!.leave!, some)] : []; }).join(' '));
}

const asks = (l: Pos) => `clear_nest with x ${Math.round(l.x)}, y ${Math.round(l.y)}, dry_run true says what the nest takes; or `;
/** `noClear`: clear_nest refuses every nest now, so it is not named. */
/** What goes up to hold a place: a laser turret once researched and to be had. */
const turret = (laser?: boolean) => (laser ? 'a laser turret with power (a loaded gun turret while none is to be had)' : 'a loaded gun turret');
const NEXT: Record<PlaceLeave['why'], (l: PlaceLeave, noClear?: boolean, laser?: boolean) => string> = {
  nest: (l, noClear, laser) => `${l.needed ? 'something of ours works there, so ' : noClear ? '' : asks(l)}move ${laser ? 'laser turrets with power' : 'gun turrets'} forward from the last ${laser ? 'ones' : 'loaded ones'} a few tiles at a time with place (it loads each gun turret as it sets it down) until one stands within ${COVER_TILES} tiles of it, then rebuild`,
  way: (l, noClear) => noClear ? 'leave it and go on with other work' : `${asks(l)}leave it to an agent on the other side`,
  again: (_, noClear, laser) => `${noClear ? '' : 'find where the attacks come from (look_threats, then clear_nest with dry_run true), or '}build a group of ${laser ? 'laser' : 'loaded'} turrets nearer the base instead of this one`,
  far: () => 'go on with your own work; if the place is needed, ask the lead on the board for an order',
  death: (_, __, laser) => `put ${turret(laser)} beside the last ones that stand, and build on from there`,
  lost: (_, __, laser) => `put ${turret(laser)} beside the last ones that stand, and build on from there`,
};
/** Ends the circle of robots that rebuild what is shot again. Only of what a worm or nest reaches now, and only while clear_nest refuses every nest (noClear):
 *  else the nest goes, not the place. of: what is given up there, nothing that is needed. The call named holds just what the first such worm or nest reaches. */
export function endIt(of: Thing[], nests: Nest[], noClear: boolean): string {
  const hits = (n: Nest, p: Pos) => dist(n, p) <= (n.worm ? nestReach(n) - WORM_MARGIN : SPAWNER_TILES);
  const by = noClear ? nests.find((n) => of.some((p) => hits(n, p))) : undefined;
  return by ? ` If robots rebuild it there again and again: ${removeText(of.filter((p) => hits(by, p)))} ends that.` : '';
}
/**
 * A rebuild_losses call: what may be built now, and the reason for the rest. The whole reason with the next step is given once to an agent,
 * after that one short line. In reach of a nest no call builds; elsewhere the second one does, on an order or where a machine of ours works.
 */
export function sortOut(book: LossBook, agent: string, asked: Marked[], nests: Nest[], from?: Pos, noClear = false, laser = false): { go: Loss[]; left?: string } {
  judgePlaces(book, nests);
  const open = asked.filter((l) => !barred(book, agent, l));
  if (from && open.length) wayBarred(book, open, from, nests);
  // nothing builds in reach of a nest on a second call; a place left for another reason does where a machine works there or an order names it
  const no = asked.filter((l) => l.leave && (l.leave.why === 'way' ? from : barred(book, agent, l)) && !(!ofNest(l.leave) && l.leave.refused?.includes(agent) && (l.leave.needed || book.ordered?.(agent, l))));
  if (!no.length) return { go: asked };
  const first = no.find((l) => !l.leave!.refused?.includes(agent)), l = first ?? no[0]!, leave = l.leave!;
  const soft = no.filter((o) => !ofNest(o.leave!)), ordered = soft.some((o) => book.ordered?.(agent, o)), needed = soft.some((o) => o.leave!.needed);
  for (const o of no) o.leave!.refused = [...new Set([...(o.leave!.refused ?? []), agent])];
  const head = `${l.name} at ${l.x}, ${l.y}${no.length > 1 ? ` and ${no.length - 1} more` : ''} left alone: ${leave.what}`, end = endIt(no.filter((o) => isSame(o.leave, leave) && !o.leave!.needed), nests, noClear);
  return { go: asked.filter((o) => !no.includes(o)), left: !first ? `${head}.${end} As you were told: do not call again for it, go on with other work.`
    : `${head}. Next step: ${NEXT[leave.why](leave, noClear, laser)}.${end} ${ofNest(leave) ? `Do not call again for it${leave.why === 'nest' ? ' before then' : ''}.` : ordered ? 'An order names this place: call again and it is built all the same.' : needed ? 'If it cannot wait, call again and it is built all the same.' : 'Do not call again for it.'}` };
}

// ----- ghosts -----

/** The team an agent's tools ask about ghosts: set where the tools get their hands (run.ts). */
type TeamBoard = Pick<Board, 'dir' | 'losses'> & Partial<Pick<Board, 'turretLooks' | 'laserLooks' | 'strikes' | 'list' | 'closedTo' | 'message' | 'ghostsRemoved' | 'plans' | 'robotsRead'>> & { surface?: string };
const teams = new WeakMap<Memory, { board: TeamBoard; agent: string }>();
export const useNests = (memory: Memory, board: TeamBoard, agent: string): void => { teams.set(memory, { board, agent }); };
export const nestTeam = (memory: Memory) => teams.get(memory);

/** Left for a nest: no order and no second call builds there. */
const ofNest = (l: Pick<PlaceLeave, 'why'>): boolean => l.why === 'nest' || l.why === 'way';

/** Why a ghost is left alone. One that a loss of the list left goes by all the rules, any other by the nests alone. */
function ghostLeave(book: LossBook, g: Thing & { feeds?: boolean }, nests: Nest[]): Leave | undefined {
  const lost = (book.list as Marked[]).find((l) => isListed(l) && l.name === g.name && dist(l, g) < 0.5);
  if (lost) return keepOff(book, g.feeds ? { ...lost, feeds: true } : lost, nests);
  const why = nestNear(g, nests) && keepOff(book, { ...g, kind: g.name, tick: 0, at: 0 }, nests);
  return why && why.why === 'nest' ? why : undefined;
}

/** For ghosts there are two reasons more, both from what the team has: one of it was killed there, or it lost things there lately. */
export type PlaceLeave = Omit<Leave, 'why'> & { why: Rule | 'death' | 'lost' };
/** Why a ghost far from nests is left all the same. A place counts no more once a loaded turret covers it or something of ours stands beside it. */
function badPlace(book: LossBook, g: Pos, deaths: Danger[], fallen: Marked[]): PlaceLeave | undefined {
  const near = <T extends Pos>(list: T[], tiles: (p: T) => number) => list.filter((p) => dist(p, g) <= tiles(p)).sort((a, b) => dist(a, g) - dist(b, g));
  const [died] = near(deaths, (d) => d.tiles ?? 0), lost = died ? [] : near(fallen, () => HOT_TILES);
  if (!died && !lost.length) return undefined;
  if (isCovered(book, g) || [...(book.works ?? []), ...book.anchors].some((w) => dist(w, g) <= NEEDED_TILES && stands(book, w))) return undefined;
  if (died) return { why: 'death', x: died.x, y: died.y, what: `${died.died} at ${at(died)}, ${Math.round(dist(died, g))} tiles from it` };
  const last = Math.max(...lost.map(fellAt));
  return { why: 'lost', x: lost[0]!.x, y: lost[0]!.y, what: `the team lost ${lost.length} building${lost.length > 1 ? 's' : ''} round ${at(lost[0]!)}, the last ${Math.round((book.now - last) / 60_000)} min ago, and no loaded turret stands within ${COVER_TILES} tiles of it` };
}
const fellAt = (l: Marked): number => Math.max(l.at, l.hitAt ?? 0);
export type Off<G> = { g: G; leave: PlaceLeave };
/** sortGhosts for build_ghosts: also what lies where one of the team was killed (deaths), or where things of ours fell in the last CALM_MS, is left alone. */
export function sortPlaces<G extends Thing>(book: LossBook, agent: string, ghosts: G[], nests: Nest[], deaths: Danger[], memory: Memory): ReturnType<typeof sortGhosts<G>> {
  const s = nests.length ? sortGhosts(book, agent, ghosts, nests, memory) : { go: ghosts, near: [], off: [], ordered: [] };
  const fallen = (book.list as Marked[]).filter((l) => book.now - fellAt(l) < CALM_MS), byOrder = new Set(s.ordered.map((o) => o.g));
  const bad = new Map<G, PlaceLeave>();
  if (deaths.length || fallen.length) for (const g of s.go) { const leave = byOrder.has(g) ? undefined : badPlace(book, g, deaths, fallen); if (leave) bad.set(g, leave); }
  const named = new Set([...bad.keys()].filter((g) => book.ordered?.(agent, g)));
  const list = (some: G[]): Off<G>[] => some.map((g) => ({ g, leave: bad.get(g)! }));
  return { go: s.go.filter((g) => !bad.has(g) || named.has(g)), near: s.near, off: [...s.off, ...list([...bad.keys()].filter((g) => !named.has(g)))], ordered: [...s.ordered, ...list([...named])] };
}
/** What of these ghosts the team builds, and what it leaves alone. ordered: left alone but for an order that names the place (never for a nest). near: built, though in reach of a nest. */
export function sortGhosts<G extends Thing>(book: LossBook, agent: string, ghosts: G[], nests: Nest[], memory: Memory): { go: G[]; near: G[]; off: Off<G>[]; ordered: Off<G>[] } {
  const close = ghosts.filter((g) => nestNear(g, nests)), feeds = close.length ? feeding(ghosts, memory, book) : new Set<G>();
  const out = { go: [] as G[], near: [] as G[], off: [] as Off<G>[], ordered: [] as Off<G>[] };
  for (const g of ghosts) {
    const leave = ghostLeave(book, feeds.has(g) ? { ...g, feeds: true } : g, nests), ordered = !!leave && !ofNest(leave) && !!book.ordered?.(agent, g);
    if (leave && !ordered) { out.off.push({ g, leave }); continue; }
    if (leave) out.ordered.push({ g, leave });
    out.go.push(g);
    if (close.includes(g)) out.near.push(g);
  }
  return out;
}

const OFF = 'ghosts_off', MAX_TOLD = 3000;
type Told = PlaceLeave & { g: Pos; /** When. */ tick: number };
/** A warning of no nest read this lately (game ticks, 10 min) and the call names a place this near a ghost it left (tiles): it is built. */
export const ASKED_TICKS = 36_000, ASKED_TILES = 10;
type OffFact = { keys: string[]; told: Told[] };
const zero = { tick: 0, wall: 0 };
const offFact = (memory: Memory, tick: number): OffFact => {
  const f = memory.recall<OffFact>(OFF, 'me', { ...zero, tick });
  return f && tick - f.tick < SCREEN_TICKS && f.tick <= tick ? f.value : { keys: [], told: [] };
};
/** The ghosts (ghostKey) a call of this agent found to be left alone in the last 30 minutes: they are no open job. */
export const offKeys = (memory: Memory, tick: number): Set<string> => new Set(offFact(memory, tick).keys);
/** Notes what of the ghosts looked at is left alone. */
export function noteOff(memory: Memory, tick: number, looked: string[], off: string[]): void {
  const f = offFact(memory, tick), seen = new Set(looked), keys = [...f.keys.filter((k) => !seen.has(k)), ...off].slice(-3000);
  if (keys.length || f.keys.length) memory.remember(OFF, 'me', { ...f, keys }, { tick, wall: Date.now() });
}
/** This agent was given the reason for this place: a needed one is known by its own place, the others by their nest. */
const heard = <G extends Pos>(memory: Memory, tick: number, o: Off<G>): boolean =>
  offFact(memory, tick).told.some((t) => isSame(t, o.leave) && (o.leave.needed ? dist(t.g, o.g) <= NEEDED_TILES * 2 : tick - t.tick < ASKED_TICKS));
/** Told, and no nest holds it: a second call may build it. */
export const wasTold = <G extends Pos>(memory: Memory, tick: number, o: Off<G>): boolean => !ofNest(o.leave) && heard(memory, tick, o);
/** The agent read the warning for this place and names just that place again. Never true in reach of a nest. */
export const askedAgain = <G extends Pos>(memory: Memory, tick: number, o: Off<G>, named: Pos): boolean =>
  !ofNest(o.leave) && offFact(memory, tick).told.some((t) => tick - t.tick < ASKED_TICKS && dist(t.g, named) <= ASKED_TILES && dist(t.g, o.g) <= NEEDED_TILES * 2 && isSame(t, o.leave));
/** What the answer says of ghosts left alone: how many, where and why, for each place; the next step once, then one short line; and, where no nest holds them, how to have them built all the same. dry: a dry run is no warning read. */
export function offLine<G extends Thing>(memory: Memory, tick: number, off: Off<G>[], dry = false): string {
  const o = off.find((x) => !heard(memory, tick, x)), { g, leave } = o ?? off[0]!;
  const places: Off<G>[][] = [];
  for (const x of off) { const p = places.find((q) => isSame(q[0]!.leave, x.leave)); if (p) p.push(x); else places.push([x]); }
  const mine = places.find((p) => isSame(p[0]!.leave, leave))!, others = places.filter((p) => p !== mine);
  const also = others.slice(0, 3).map((p) => `; ${p.length} more near ${p[0]!.g.x}, ${p[0]!.g.y}: ${p[0]!.leave.what}`).join('') + (others.length > 3 ? `; ${others.slice(3).reduce((s, p) => s + p.length, 0)} more at ${others.length - 3} other places` : '');
  const head = `${g.name} at ${g.x}, ${g.y}${mine.length > 1 ? ` and ${mine.length - 1} more` : ''} left alone: ${leave.what}${also}`;
  const noClear = noClearing(memory, tick), end = endIt(mine.filter((x) => !x.leave.needed).map((x) => x.g), knownNests(memory), noClear);
  const again = leave.needed ? 'call again and it is built all the same' : `call build_ghosts again with x ${g.x}, y ${g.y} within ${ASKED_TICKS / 3600} minutes and it is built all the same`;
  if (!dry) {
    const f = offFact(memory, tick), old = new Set(off.map((x) => key(x.g)));
    const told = off.map((x): Told => ({ ...x.leave, g: { x: x.g.x, y: x.g.y }, tick }));
    memory.remember(OFF, 'me', { ...f, told: [...f.told.filter((t) => !old.has(key(t.g))), ...told].slice(-MAX_TOLD) }, { tick, wall: Date.now() });
  }
  if (!o) return `${head}.${end} As you were told: go on with other work${ofNest(leave) ? '' : `, or ${again}`}.`;
  return `${head}. Next step: ${NEXT[leave.why](leave, noClear, lasersKnown(memory))}.${end}${ofNest(leave) ? '' : ` If it cannot wait, ${again}.`}`;
}

// ----- the way -----

type Walks = { walkTo(to: Pos, tolerance?: number, timeoutMs?: number): Promise<{ ok: boolean; reason?: string; position?: Pos; interrupted?: unknown }> };
const LEG_MS = 15_000;
/**
 * Leads the body round the nests to where the straight way to the place is clear; near a nest on up to LOOK_TILES from it, so that it is
 * seen before anything is built. A reason: it stopped short, and the place is left.
 */
export async function goClear(h: Walks, from: Pos, to: Pos, nests: Nest[], signal?: AbortSignal): Promise<string | undefined> {
  if (!nests.length) return undefined;
  const r = planRoute(from, to, nests, 0), nest = r.kind === 'straight' ? undefined : r.nest;
  if (r.kind === 'blocked') return `no way there keeps clear of the nest at ${at(r.nest)}`;
  let p = from, missed = '';
  const leg = async (q: Pos, tiles: number, ms: number): Promise<string | undefined> => {
    // after a way point that was not reached the next one may lie behind the nest
    if (missed && planRoute(p, q, nests, 0).kind !== 'straight') return `could not go round the nest at ${at(nest!)}: ${missed}`;
    const w = await h.walkTo(q, tiles, ms);
    p = w.position ?? (w.ok ? q : p);
    if (w.interrupted || signal?.aborted) return `stopped on the way: ${w.reason ?? 'called off'}`;
    missed = w.ok ? '' : w.reason ?? 'not reached';
    return undefined;
  };
  for (const q of r.kind === 'round' ? r.points.slice(0, -1) : []) { const why = await leg(q, 3, LEG_MS); if (why) return why; }
  if (missed && planRoute(p, to, nests, 0).kind !== 'straight') return `could not go round the nest at ${at(nest!)}: ${missed}`;
  if (!nestNear(to, nests) || dist(p, to) <= LOOK_TILES) return undefined;
  return (await leg(to, LOOK_TILES, Math.max(LEG_MS, dist(p, to) * 250))) ?? (missed ? `could not walk there: ${missed}` : undefined);
}
/** The next of these places in order, up to the first whose way from the one before passes a nest. */
export function clearRun<G extends Pos>(places: G[], nests: Pos[]): G[] {
  const n = nests.length ? places.findIndex((p, i) => i > 0 && planRoute(places[i - 1]!, p, nests, 0).kind !== 'straight') : -1;
  return n < 0 ? places : places.slice(0, n);
}
export { nestInWay };
