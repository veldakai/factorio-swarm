// What biters destroy is built again. Every agent's alerts go into one list on the team board (name, place, the way it faced
// where somebody had looked); a thing that stands again leaves it; when the enemies are gone one agent gets the nearest group
// of losses as a job: a short prompt line with the build_plan call, the belt directions worked out from the ends that stand.
import type { LossRead, Lost, Shown } from '../../rig/src/losses.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Board, LossBook } from './board.ts';

/** A loss farther than this from everything the noting agent knows of the base does not count. */
export const FAR_TILES = 150;
/** Losses this near each other (tiles) are one group, rebuilt by one agent. */
export const GROUP_TILES = 8;
/** A group is left alone until this long after its last loss, attack alert or enemy seen near it. */
export const QUIET_MS = 45_000;
export const HOT_TILES = 24;
/** The job turns one group gets from its holder before it is given up, and for how long. */
export const JOB_TURNS = 3;
export const REST_MS = 10 * 60_000;
/** Entries are dropped after this long. */
export const KEEP_MS = 60 * 60_000;
export const MAX_KEPT = 300;
/** The most entities one job names (one build_plan call). */
export const MAX_JOB = 30;
const SCAN_EVERY_MS = 5000;

/** A group given up this often is dropped: the job's turns are capped for good. */
export const GIVE_UPS = 2;

export type Loss = Lost & { at: number; done?: boolean; ends?: Shown[]; by?: string; restUntil?: number; gaveUp?: number };

const BELT = /transport-belt$/;
const LINE_KINDS = new Set(['transport-belt', 'underground-belt', 'splitter', 'inserter', 'electric-pole', 'mining-drill', 'pipe', 'pipe-to-ground']);
const BUILDINGS = new Set([...LINE_KINDS, 'furnace', 'assembling-machine', 'ammo-turret', 'electric-turret', 'wall', 'gate', 'container', 'logistic-container', 'boiler', 'generator', 'offshore-pump', 'pump', 'lab', 'radar', 'solar-panel', 'accumulator']);
const DIRS: Record<number, string> = { 0: 'north', 4: 'east', 8: 'south', 12: 'west' };
const STEP: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const same = (a: Pos, b: Pos) => dist(a, b) < 0.5;
/** The direction from a to the tile b beside it. */
const toward = (a: Pos, b: Pos): number | undefined => {
  for (const d of [0, 4, 8, 12]) if (same({ x: a.x + STEP[d]![0], y: a.y + STEP[d]![1] }, b)) return d;
  return undefined;
};

/** The way a thing at this place faced, from this agent's earlier looks (hovers and screen looks). */
export function lookedAt(memory: Memory, name: string, p: Pos): { direction?: number; recipe?: string } {
  const out: { direction?: number; recipe?: string } = {};
  type Seen = { name?: string; position?: Pos; direction?: number; recipe?: string };
  const take = (s: Seen | undefined) => {
    if (s?.name !== name || !s.position || !same(s.position, p)) return;
    if (typeof s.direction === 'number') out.direction = s.direction;
    if (typeof s.recipe === 'string') out.recipe = s.recipe;
  };
  const zero = { tick: 0, wall: 0 };
  const old = (kind: string) => memory.keys(kind).map((k) => memory.recall<any>(kind, k, zero)!).sort((a, b) => a.tick - b.tick); // the newest look wins
  for (const f of old('around')) for (const e of (f.value?.entities ?? []) as Seen[]) take(e);
  for (const f of old('at')) take(f.value as Seen);
  return out;
}

/** Where this agent knows the base to be. */
const basePlaces = (memory: Memory): Pos[] => ['placed', 'at'].flatMap((kind) => memory.keys(kind).flatMap((k) => {
  const p = memory.recall<{ position?: Pos }>(kind, k, { tick: 0, wall: 0 })?.value.position;
  return p ? [p] : [];
}));

/** Puts one agent's read into the list: new losses, what stands again, what the team took down itself, where it is still hot. */
export function noteLosses(book: LossBook, read: LossRead, memory: Memory, asked: Set<string> = new Set()): void {
  const now = book.now;
  /** This agent's earlier looks are searched once for each loss, whoever noted it. */
  const recall = (l: Loss) => {
    const key = `${l.name}@${l.x},${l.y}#${l.tick}`;
    if (asked.has(key)) return;
    asked.add(key);
    const known = lookedAt(memory, l.name, l);
    l.direction ??= known.direction;
    l.recipe ??= known.recipe;
  };
  book.list = book.list.filter((l) => now - l.at < KEEP_MS && l.tick <= read.tick); // a later tick is another game's
  const base = basePlaces(memory);
  if (!base.length) base.push(read.position);
  for (const lost of read.lost) {
    if (!BUILDINGS.has(lost.kind) || !base.some((p) => dist(p, lost) <= FAR_TILES)) continue;
    let l = book.list.find((x) => x.name === lost.name && same(x, lost));
    if (l?.done && lost.tick > l.tick) { book.list.splice(book.list.indexOf(l), 1); l = undefined; } // destroyed again
    if (!l) book.list.push((l = { ...lost, at: now }));
    if (l.done) continue;
    const known = { ...(lost.direction !== undefined ? { direction: lost.direction } : {}), ...(lost.recipe ? { recipe: lost.recipe } : {}), ...(lost.underground ? { underground: lost.underground } : {}) };
    Object.assign(l, known);
  }
  for (const l of book.list) {
    const seen = read.places.find((p) => p.name === l.name && same(p, l));
    if (seen?.stands) l.done = true;
    else if (seen) l.ends = seen.ends;
    if (book.removals.some((r) => r.name === l.name && same(r, l) && r.at >= l.at)) l.done = true;
    if (!l.done) recall(l);
  }
  book.list = book.list.slice(-MAX_KEPT);
  book.hot = [...book.hot.filter((h) => now - h.at < QUIET_MS && !read.hot.some((p) => dist(p, h) < 4)), ...read.hot.map((p) => ({ x: p.x, y: p.y, at: now }))].slice(-100);
}

/** The belt directions: the known ones stay, the rest follow the line from the ends that stand (forwards from a feeder, else back from where it goes on). */
export function beltDirections(lost: Loss[]): Map<Loss, number> {
  const belts = lost.filter((l) => BELT.test(l.name));
  const ends: Shown[] = lost.flatMap((l) => l.ends ?? []).filter((e) => e.direction !== undefined && !belts.some((b) => same(b, e)));
  const out = new Map<Loss, number>(belts.flatMap((b) => (b.direction !== undefined ? [[b, b.direction]] : [])));
  const at = (p: Pos) => belts.find((b) => same(b, p));
  const ahead = (p: Pos, d: number): Pos => ({ x: p.x + STEP[d]![0], y: p.y + STEP[d]![1] });
  const around = (p: Pos) => [0, 4, 8, 12].map((d) => ahead(p, d));
  /** The way items come into this tile. */
  const feed = (p: Pos): number | undefined => {
    for (const e of ends) if (same(ahead(e, e.direction!), p)) return e.direction;
    for (const [b, d] of out) if (same(ahead(b, d), p)) return d;
    return undefined;
  };
  /** A standing belt beside p that the line can go on into, straight on preferred. */
  const exit = (p: Pos, coming: number | undefined): number | undefined => {
    const open = ends.filter((e) => toward(p, e) !== undefined && !same(ahead(e, e.direction!), p)).map((e) => toward(p, e)!);
    return coming !== undefined && open.includes(coming) ? coming : open[0];
  };
  // forwards: a fed tile points at the next lost one (straight on first), else into what stands, else on as it came
  for (let moved = true; moved;) {
    moved = false;
    for (const b of belts) {
      const coming = out.has(b) ? undefined : feed(b);
      if (coming === undefined) continue;
      const free = around(b).map(at).filter((n): n is Loss => !!n && !out.has(n));
      const straight = free.find((n) => same(n, ahead(b, coming)));
      out.set(b, straight ? coming : free[0] ? toward(b, free[0])! : exit(b, coming) ?? coming);
      moved = true;
    }
  }
  // backwards: the line's start was taken too
  for (let moved = true; moved;) {
    moved = false;
    for (const b of belts) {
      if (out.has(b)) continue;
      const next = around(b).map(at).find((n): n is Loss => !!n && out.has(n) && !same(ahead(n, out.get(n)!), b));
      const d = next ? toward(b, next) : exit(b, undefined);
      if (d !== undefined) { out.set(b, d); moved = true; }
    }
  }
  return out;
}

function groups(open: Loss[]): Loss[][] {
  const left = [...open], out: Loss[][] = [];
  while (left.length) {
    const g = [left.shift()!];
    for (let i = 0; i < g.length; i++) for (let j = left.length - 1; j >= 0; j--) if (dist(g[i]!, left[j]!) <= GROUP_TILES) g.push(...left.splice(j, 1));
    out.push(g);
  }
  return out;
}

/** 0: a line, or a turret with no loaded one near; 1: other machines; 2: a turret whose neighbours still shoot. */
function rank(book: LossBook, l: Loss): number {
  if (LINE_KINDS.has(l.kind)) return 0;
  if (l.kind !== 'ammo-turret') return 1;
  return book.turrets.some((t) => t.ammo > 0 && !same(t, l) && dist(t, l) <= 12) ? 2 : 0;
}

/** The group this agent rebuilds now, claimed for it; undefined when there is none it may take. */
export function claimGroup(book: LossBook, agent: string, from: Pos): Loss[] | undefined {
  const now = book.now;
  const free = (l: Loss) => !l.by || l.by === agent || book.absent(l.by);
  const ready = groups(book.list.filter((l) => !l.done)).filter((g) => g.every((l) => free(l) && (l.restUntil ?? 0) <= now)
    && !g.some((l) => now - l.at < QUIET_MS || book.hot.some((h) => now - h.at < QUIET_MS && dist(h, l) <= HOT_TILES)));
  const near = (g: Loss[]) => Math.min(...g.map((l) => dist(l, from)));
  const best = (g: Loss[]) => Math.min(...g.map((l) => rank(book, l)));
  const held = (g: Loss[]) => (g.some((l) => l.by === agent) ? 0 : 1);
  const g = ready.sort((a, b) => held(a) - held(b) || best(a) - best(b) || near(a) - near(b))[0];
  if (!g) return undefined;
  for (const l of book.list) if (l.by === agent) delete l.by; // one group at a time
  for (const l of g) l.by = agent;
  return g.sort((a, b) => rank(book, a) - rank(book, b) || dist(a, from) - dist(b, from));
}

/** The job as the model reads it. */
export function rebuildText(group: Loss[]): string {
  const dirs = beltDirections(group);
  const directed = (l: Loss) => BELT.test(l.name) || ['underground-belt', 'splitter', 'inserter', 'mining-drill'].includes(l.kind);
  const entries: object[] = [], unknown: Loss[] = [];
  for (const l of group.slice(0, MAX_JOB)) {
    const d = dirs.get(l) ?? l.direction;
    if (directed(l) && (d === undefined || (l.kind === 'underground-belt' && !l.underground))) { unknown.push(l); continue; }
    entries.push({ name: l.name, x: l.x, y: l.y, ...(directed(l) ? { direction: DIRS[d!] } : {}), ...(l.recipe ? { recipe: l.recipe } : {}), ...(l.underground ? { underground: l.underground } : {}) });
  }
  const counts = new Map<string, number>();
  for (const l of group) counts.set(l.name, (counts.get(l.name) ?? 0) + 1);
  const what = [...counts].map(([n, c]) => `${c} ${n}`).join(', ');
  const centre = `${Math.round(group.reduce((s, l) => s + l.x, 0) / group.length)}, ${Math.round(group.reduce((s, l) => s + l.y, 0) / group.length)}`;
  return [
    `Rebuild first, before your goal: biters destroyed ${what} round ${centre} and are gone. You alone have this job (an owner's FIRST job still comes before it). Craft or fetch the parts, all at once.`,
    entries.length ? `Then call build_plan with anchor_x 0, anchor_y 0, dry_run false, partial true, entities ${JSON.stringify(entries)}` : '',
    unknown.length ? `Which way these faced is not known: ${unknown.map((l) => `${l.name} at ${l.x}, ${l.y}`).join('; ')}. Look at what stands beside them (look_around) and build them as the line runs.` : '',
    group.some((l) => l.kind === 'ammo-turret') ? 'Load 10 magazines into each turret you build.' : '',
    group.length > MAX_JOB ? `${group.length - MAX_JOB} more follow in the next such job.` : '',
    'Then call finish_task with status done.',
  ].filter(Boolean).join('\n');
}

export type LossTrackerOptions = { board: Board; agent: string; memory: Memory; read: (places: Loss[]) => Promise<LossRead>; now?: () => number };

/** One agent's end of the list: scan() notes what its alerts and screen say; job() is the rebuild job when it is this agent's turn. */
export function lossTracker(o: LossTrackerOptions) {
  const now = o.now ?? Date.now;
  let scannedAt = -Infinity, position: Pos = { x: 0, y: 0 }, scanning: Promise<void> | undefined;
  let held = { key: '', turns: 0, left: 0 };
  const asked = new Set<string>();
  const read = async () => {
    const places = await o.board.losses(o.agent, (book) => book.list.filter((l) => !l.done));
    const r = await o.read(places);
    position = r.position;
    await o.board.losses(o.agent, (book) => noteLosses(book, r, o.memory, asked));
  };
  /** At most every 5 s. A failed read or a busy board is no news. */
  const scan = (): Promise<void> => {
    if (!scanning && now() - scannedAt >= SCAN_EVERY_MS) {
      scannedAt = now();
      scanning = read().catch(() => undefined).finally(() => { scanning = undefined; });
    }
    return scanning ?? Promise.resolve();
  };
  return {
    scan,
    async job(): Promise<string | undefined> {
      if (!scanning) scannedAt = -Infinity; // a job is given on what is there now
      await scan();
      return o.board.losses(o.agent, (book) => {
        const g = claimGroup(book, o.agent, position);
        if (!g) return undefined;
        // the group is known by its members: progress (fewer of them) gives the turns back
        const key = g.map((l) => `${l.x},${l.y}`);
        const again = key.some((k) => held.key.split(';').includes(k));
        if (!again || g.length < held.left) held = { key: '', turns: 0, left: g.length };
        held.key = key.join(';');
        if (held.turns >= JOB_TURNS) {
          for (const l of g) {
            delete l.by;
            l.restUntil = book.now + REST_MS;
            l.gaveUp = (l.gaveUp ?? 0) + 1;
            if (l.gaveUp >= GIVE_UPS) l.done = true;
          }
          held = { key: '', turns: 0, left: 0 };
          return undefined;
        }
        held.turns++;
        return rebuildText(g);
      });
    },
  };
}
