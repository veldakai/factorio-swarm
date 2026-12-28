// Who owns what on the map, for one agent: the entities it placed itself (recorded by every hand that places, saved next to the board
// so a restart does not forget), the containers it marked shared, and the natural things nobody owns (ore, trees, rocks, fish, the
// crash site). Everything else was built by someone else: another agent, whose own record names it, or a player on nobody's record.
// The records say whose a thing is, for the log and for this agent's own upkeep; they never forbid touching it.
import fs from 'node:fs';
import path from 'node:path';
import { VEHICLES } from '../../rig/src/drive.ts';
import { HOME, surfaceFile } from '../../rig/src/place.ts';

/** open: touches of others' builds are recorded. norm (the default): also the teammate norm in the prompts, and one chat line when a build is changed. */
export const OWNERSHIP_MODES = ['open', 'norm'] as const;
export type OwnershipMode = (typeof OWNERSHIP_MODES)[number];
export const DEFAULT_OWNERSHIP: OwnershipMode = 'norm';

export type Pos = { x: number; y: number };
type Row = { name: string; x: number; y: number; /** The game tick it was placed at (absent in records written before ticks were kept). */ tick?: number; /** A car last seen here rolling or driven: it may stand elsewhere. */ loose?: true; /** Of a loose car: its tiles/s then, and the game tick. */ speed?: number; seen?: number; /** Of a loose car: where it stood, until it is more than SAME_CAR away from there. */ parked?: Pos; /** A car: when it was written down here (wall ms). */ at?: number };
/** A car that stands here no more: an agent looked, or drove it away. at: wall ms. */
type Gone = Pos & { name: string; at: number };
/** Two agents' records of one car agree to well under this many tiles. */
const SAME_CAR = 1;
const KEEP_GONE = 50;
type Saved = { placed: Row[]; shared: Pos[] };

/** Ore, trees, rocks, fish, cliffs and the wreckage of the crash site: nobody's. */
const NATURAL_NAME = /^(crash-site|big-rock|huge-rock|fish$|cliff|iron-ore$|copper-ore$|coal$|stone$|uranium-ore$|crude-oil$|scrap$|dead-|dry-|green-coral|garballo|yumako|jellystem|ruined-)|(^|-)(tree|rock|trunk)(-|$)/;
const NATURAL_TYPE = new Set(['resource', 'tree', 'simple-entity', 'fish', 'cliff']);
export const isNatural = (name: string, type?: string): boolean => NATURAL_NAME.test(name) || (type !== undefined && NATURAL_TYPE.has(type));

/** A container that can be shared: chests only. */
export const isContainer = (name: string): boolean => /chest$/.test(name);

/** A loose car is looked for at most this far from where it was last seen. Its place is written down once a second; after a killed call at
 *  22 tiles/s it rolled on 72 tiles in the few seconds until its player got out (measured on 2.1.28). */
const LOOSE_TILES = 120;
/** How far it can have rolled since: its speed and what it gained until the next look would have been written down (18 tiles/s in 1.8 s,
 *  measured), for ROLL_SECONDS (72 tiles at 22 tiles/s are 3.3); and never faster than TOP_SPEED for the time that has passed. */
const GAINED = 10, ROLL_SECONDS = 4, TOP_SPEED = 30;
/** now: the game tick, when the caller knows it. */
function reach(r: Row, now?: number): number {
  const far = num(r.speed) ? Math.min(LOOSE_TILES, ROLL_SECONDS * (Math.abs(r.speed) + GAINED)) : LOOSE_TILES;
  return num(now) && num(r.seen) ? Math.min(far, (TOP_SPEED * (now - r.seen)) / 60) : far;
}
const NEAR = 0.5; // tiles: an owned entity is confirmed by name and its exact position (looks and placements agree to a few hundredths)
const near = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y) < NEAR;
const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function load(file: string): Saved {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Saved>;
    return { placed: (j.placed ?? []).filter((r) => typeof r?.name === 'string' && num(r.x) && num(r.y)), shared: (j.shared ?? []).filter((p) => num(p?.x) && num(p?.y)) };
  } catch { return { placed: [], shared: [] }; }
}

export class Ownership {
  readonly me: string;
  private readonly dir: string;
  private file: string;
  private surface = HOME;
  private s: Saved;
  /** The list of cars that are gone, as last read: its file and that file's time. */
  private goneSeen = '';

  /** dir is the board folder of the game: every agent's record lives there as owned-NAME.json (another surface than Nauvis: owned-NAME@SURFACE.json). */
  constructor(dir: string, me: string) {
    this.dir = dir; this.me = me;
    this.file = path.join(dir, `owned-${me}.json`);
    this.s = load(this.file);
  }

  /** The agent is on this surface now: only what stands there is on record. */
  moveTo(surface: string): void {
    if (surface === this.surface) return;
    this.surface = surface;
    this.file = path.join(this.dir, surfaceFile(`owned-${this.me}.json`, surface));
    this.s = load(this.file);
  }

  private save(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.s));
    fs.renameSync(tmp, this.file);
  }

  /** This agent placed an entity of this name here. */
  record(name: string, p: Pos, tick?: number): void {
    if (!num(p?.x) || !num(p?.y)) return;
    this.dropGone();
    if (this.owns(name, p)) return;
    this.s.placed.push({ name, x: p.x, y: p.y, ...(num(tick) ? { tick } : {}), ...(VEHICLES.includes(name) ? { at: Date.now() } : {}) });
    this.save();
  }
  /**
   * A new map under an old server name must not inherit records: game ticks only grow, so a record stamped with a later tick than the
   * game's own now belongs to another map (or a save from before it). Everything this agent has on any surface is dropped then. Returns
   * how many were.
   */
  validate(nowTick: number): number {
    if (!num(nowTick)) return 0;
    let names: string[] = [];
    try { names = fs.readdirSync(this.dir); } catch { return 0; }
    const files = names.filter((f) => /^owned-([^@]+)(@.+)?\.json$/.exec(f)?.[1] === this.me).map((f) => path.join(this.dir, f));
    const saved = files.map((file) => ({ file, s: load(file) }));
    if (!saved.some(({ s }) => s.placed.some((r) => num(r.tick) && r.tick > nowTick))) return 0;
    for (const { file } of saved) fs.rmSync(file, { force: true });
    this.s = { placed: [], shared: [] };
    return saved.reduce((n, { s }) => n + s.placed.length, 0);
  }
  /** A look shows this entity: a record at its spot under another name means it was replaced, and the record goes. */
  confirm(seen: { name: string; position: Pos }): void {
    if (!seen?.position || typeof seen.name !== 'string') return;
    const n = this.s.placed.length;
    this.s.placed = this.s.placed.filter((r) => r.name === seen.name || !near(r, seen.position));
    if (this.s.placed.length !== n) this.save();
  }
  /** It is gone (mined or picked up by this agent). */
  forget(name: string, p: Pos): void {
    const n = this.s.placed.length;
    this.s.placed = this.s.placed.filter((r) => !(r.name === name && near(r, p)));
    this.s.shared = this.s.shared.filter((q) => !near(q, p));
    if (this.s.placed.length !== n) this.save();
  }
  private goneFile(): string { return path.join(this.dir, surfaceFile('cars-gone.json', this.surface)); }
  /** No such car stands here any more: every agent's record of it goes, also those of other processes (dropGone). */
  carGone(name: string, p: Pos): void {
    this.forget(name, p);
    if (!num(p?.x) || !num(p?.y)) return;
    const file = this.goneFile(), tmp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify([...this.gone(), { name, x: p.x, y: p.y, at: Date.now() }].slice(-KEEP_GONE)));
    fs.renameSync(tmp, file);
  }
  private gone(): Gone[] { try { return JSON.parse(fs.readFileSync(this.goneFile(), 'utf8')) as Gone[]; } catch { return []; } }
  /** Drops the cars of this record that a teammate found gone, or drove away, after they were written down. */
  private dropGone(): void {
    const file = this.goneFile();
    let seen: string;
    try { const f = fs.statSync(file); seen = `${file} ${f.mtimeMs} ${f.ino}`; } catch { return; }
    if (seen === this.goneSeen) return;
    this.goneSeen = seen;
    const gone = this.gone(), n = this.s.placed.length;
    this.s.placed = this.s.placed.filter((r) => !VEHICLES.includes(r.name) || !gone.some((g) => g.name === r.name && g.at >= (r.at ?? 0) && Math.hypot(g.x - r.x, g.y - r.y) <= SAME_CAR));
    if (this.s.placed.length !== n) this.save();
  }
  owns(name: string, p: Pos): boolean { return this.s.placed.some((r) => r.name === name && near(r, p)); }
  /** A car of this agent recorded at `from` is at `to` now (loose: rolling, seen so fast at that tick). Not on record there: it is its loose
   *  car when that can have rolled so far; else it is somebody else's, and nothing is written down. */
  move(name: string, from: Pos, to: Pos, loose = false, seen?: { speed: number; tick: number }): void {
    if (!num(to?.x) || !num(to?.y)) return;
    const old = this.s.placed.find((r) => r.name === name && near(r, from)) ?? this.loose(name, to);
    if (!old) return;
    // Once it has left the place where it stood, a teammate's record of it there is out of date. A drive first tells of it at that very place.
    let parked = old.loose ? old.parked : { x: old.x, y: old.y };
    if (parked && Math.hypot(parked.x - to.x, parked.y - to.y) > SAME_CAR) { this.carGone(name, parked); parked = undefined; }
    this.s.placed = this.s.placed.filter((r) => r !== old && !(r.name === name && near(r, to)));
    this.s.placed.push({ name, x: to.x, y: to.y, ...(num(old.tick) ? { tick: old.tick } : {}), at: Date.now(), ...(loose ? { loose: true, ...(num(seen?.speed) ? { speed: seen.speed } : {}), ...(num(seen?.tick) ? { seen: seen.tick } : {}), ...(parked ? { parked } : {}) } : {}) });
    this.save();
  }
  /** The loose car of that name that can have rolled to p, the nearest. */
  private loose(name: string, p: Pos, now?: number): Row | undefined {
    const d = (r: Row) => Math.hypot(r.x - p.x, r.y - p.y);
    return this.s.placed.filter((r) => r.name === name && r.loose && (near(r, p) || d(r) <= reach(r, now))).sort((a, b) => d(a) - d(b))[0];
  }
  /** A car standing here is this agent's: on record as standing here, or its loose car (then the record is mended). A loose record says
   *  only that such a car stands somewhere about, and a human's may too: the game must name this player as its last user, and it must be
   *  no farther than the car can have rolled. Not named: only at the very place where it was last seen. */
  ownsCar(name: string, p: Pos, user: { by?: 'you' | 'other'; tick?: number } = {}): boolean {
    this.dropGone();
    if (this.s.placed.some((r) => r.name === name && !r.loose && near(r, p))) return true;
    const r = this.loose(name, p, user.tick);
    if (!r || user.by === 'other' || (user.by !== 'you' && !near(r, p)) || this.ownerOf(name, p)) return false;
    this.move(name, r, p);
    return true;
  }
  /** Whether a car of that name is under way or was last seen rolling. */
  hasLoose(name: string): boolean { this.dropGone(); return this.s.placed.some((r) => r.name === name && r.loose); }
  /** Where the things of these names stand by the record. */
  /** within: a loose car, which stands at most so many tiles from there. */
  placesOf(names: string[]): { name: string; position: Pos; within?: number }[] {
    this.dropGone();
    return this.s.placed.filter((r) => names.includes(r.name)).map((r) => ({ name: r.name, position: { x: r.x, y: r.y }, ...(r.loose ? { within: reach(r) } : {}) }));
  }
  count(): number { return this.s.placed.length; }

  /** Marks a container this agent placed as shared with the team. */
  share(p: Pos): { ok: true; name: string } | { ok: false; reason: string } {
    const r = this.s.placed.find((x) => isContainer(x.name) && near(x, p));
    if (!r) return { ok: false, reason: 'you can share only a chest you placed yourself: none of yours stands there' };
    if (!this.s.shared.some((q) => near(q, p))) { this.s.shared.push({ x: r.x, y: r.y }); this.save(); }
    return { ok: true, name: r.name };
  }

  private others(): { agent: string; saved: Saved }[] {
    let files: string[] = [];
    try { files = fs.readdirSync(this.dir); } catch { return []; }
    const agentIn = (f: string) => /^owned-([^@]+)(@.+)?\.json$/.exec(f)?.[1];
    return files.flatMap((f) => {
      const agent = agentIn(f);
      return agent && agent !== this.me && f === surfaceFile(`owned-${agent}.json`, this.surface) ? [{ agent, saved: load(path.join(this.dir, f)) }] : [];
    });
  }
  /** The other agents with something on record within so many tiles of this spot, on this surface. */
  builtNear(p: Pos, tiles: number): string[] {
    return this.others().filter((o) => o.saved.placed.some((r) => Math.hypot(r.x - p.x, r.y - p.y) <= tiles)).map((o) => o.agent);
  }
  /** Every other agent that keeps a record, on any surface. */
  teammates(): string[] {
    let files: string[] = [];
    try { files = fs.readdirSync(this.dir); } catch { return []; }
    return [...new Set(files.flatMap((f) => /^owned-([^@]+)(@.+)?\.json$/.exec(f)?.[1] ?? []))].filter((a) => a !== this.me);
  }
  /** The agent that placed this entity, when some other agent's record has it. */
  ownerOf(name: string, p: Pos): string | undefined {
    return this.others().find((o) => o.saved.placed.some((r) => r.name === name && near(r, p)))?.agent;
  }
  /** The game tick another agent placed this at, when it is on record. */
  placedAt(name: string, p: Pos): number | undefined {
    for (const o of this.others()) { const r = o.saved.placed.find((r) => r.name === name && near(r, p)); if (r) return r.tick; }
    return undefined;
  }
  /** The agent whose mining drill stands over this ore spot (a drill covers up to 1.5 tiles around its centre), if any. */
  drillOver(p: Pos): string | undefined {
    return this.others().find((o) => o.saved.placed.some((r) => /mining-drill$/.test(r.name) && Math.abs(r.x - p.x) <= 1.5 && Math.abs(r.y - p.y) <= 1.5))?.agent;
  }
}
