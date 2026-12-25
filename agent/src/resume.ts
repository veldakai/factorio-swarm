// Resume: the agent's Memory (looks with their ticks, placements, patches) and what it was doing are kept in a small file
// under runtime/agents/NAME/, so a process restarted in the same game (swarm play reload, a crash) carries on. Loaded
// facts keep their original ticks: an old look is stale exactly as if the process had lived on. Nothing is invented.
import fs from 'node:fs';
import path from 'node:path';
import type { Memory, MemorySnapshot } from '../../rig/src/memory.ts';
import { latchMatches, type LatchState } from './driver.ts';
import type { Goal } from './goals.ts';
import { moveAside } from './rulebook.ts';
import { LookPacker, type PackedLooks } from './look-pack.ts';

export const RESUME_FILE = 'memory.json';
export const RESUME_VERSION = 1;
/** The whole file is written at most this often (an agent's memory is over a megabyte), and at stop. */
export const SAVE_EVERY_MS = 30_000;
/** The newest screen looks kept per surface; an older one is dropped only if newer ones show all it showed. A look is one view position and zoom. */
export const MAX_LOOKS = 300;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The last task: its goal text, and its hand-over note once it finished. */
export type Doing = { goal: string; note?: string; finished: boolean };
export type Saved = { version: number; identity: string; tick: number; savedAt: number; facts: MemorySnapshot; doing?: Doing; /** What the driver had latched: goal verdicts, attempts and look turns of one charter name and version. */ latch?: LatchState; /** Every look around, packed (look-pack.ts); facts.around holds only the newest. */ looks?: PackedLooks; /** The same for the looks of other surfaces, by their name in facts ("@vulcanus around"). */ surfaceLooks?: Record<string, PackedLooks> };
export type Loaded = { saved: Saved; awayTicks: number; facts: number };

/** Looks that are big and cheap to redo are not kept. */
const bulky = (_kind: string, key: string) => key === 'history';

/** One per Memory and surface: it keeps what it has encoded from one save (or the load) to the next. */
const packers = new WeakMap<Memory, Map<string, LookPacker>>();
const packerOf = (memory: Memory, name = 'around'): LookPacker => {
  const m = packers.get(memory) ?? packers.set(memory, new Map()).get(memory)!;
  return m.get(name) ?? m.set(name, new LookPacker()).get(name)!;
};
const isLooks = (name: string): boolean => name === 'around' || /^@.+ around$/.test(name);

type LookThings = { entities?: { name?: string; position?: { x: number; y: number } }[]; resources?: { resource?: string; centroid?: { x: number; y: number } }[] };

/**
 * Drops looks of the surface the player is on beyond the newest MAX_LOOKS (the other surfaces do not grow meanwhile), but only those
 * whose every entity (name and position) and resource patch (resource and centroid) is in a newer look that stays: nothing seen is forgotten.
 */
export function boundLooks(memory: Memory): void {
  const keys = memory.keys('around');
  if (keys.length <= MAX_LOOKS) return;
  const looks = keys.map((key) => ({ key, ...memory.recall<LookThings>('around', key, { tick: 0, wall: 0 })! })).sort((a, b) => b.tick - a.tick);
  const shown = new Set<string>();
  looks.forEach(({ key, value }, i) => {
    let adds = false;
    const see = (name: string, p: { x: number; y: number }) => {
      const id = `${name} ${p.x} ${p.y}`;
      if (!shown.has(id)) { shown.add(id); adds = true; }
    };
    for (const e of value?.entities ?? []) if (e.name && e.position) see(e.name, e.position);
    for (const p of value?.resources ?? []) if (p.resource && p.centroid) see(`ore ${p.resource}`, p.centroid);
    if (i >= MAX_LOOKS && !adds) memory.forget('around', key);
  });
}

/**
 * The file's content when it belongs to this game: same identity (the server name and the map seed) and a game tick that has not gone
 * backwards (a new map under the same name, or an older save, has an earlier tick than the file). Anything else gives undefined and one
 * warning; a corrupt or foreign file never throws.
 */
export function readResume(file: string, identity: string, nowTick: number, memory: Memory, warn: (line: string) => void, nowWall: number = Date.now()): Loaded | undefined {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return undefined; } // no file: a first start
  try {
    const s = JSON.parse(raw) as Saved;
    if (!s || typeof s !== 'object' || s.version !== RESUME_VERSION || typeof s.identity !== 'string' || !Number.isFinite(s.tick) || !Number.isFinite(s.savedAt) || !s.facts || typeof s.facts !== 'object') throw new Error('not a resume file');
    if (s.identity !== identity) { warn(`resume: ${path.basename(file)} is from another game (${clip(s.identity, 60)}), starting clean`); return undefined; }
    if (s.tick > nowTick) { warn(`resume: ${path.basename(file)} is from tick ${s.tick}, the game is at ${nowTick} (a new map or an older save), starting clean`); return undefined; }
    // A game that is further ahead than the wall time since the save allows is another game (a server re-created under the same name and
    // seed, or an older autosave played on). Ticks run at most 60 per second; a game speed above 1 is not used in play sessions.
    const allowed = Math.max(0, nowWall - s.savedAt) / 1000 * 60 * 1.1 + 600;
    if (nowTick - s.tick > allowed) { warn(`resume: ${path.basename(file)} is from tick ${s.tick}, the game is at ${nowTick}, more than the time since the save allows, starting clean`); return undefined; }
    if (s.latch !== undefined && !(s.latch && typeof s.latch === 'object' && typeof s.latch.charter === 'string' && Number.isFinite(s.latch.version) && s.latch.goals && typeof s.latch.goals === 'object')) delete s.latch; // a damaged latch is dropped, the facts stay
    if (s.looks) s.facts.around = packerOf(memory).unpack(s.looks, s.facts.around);
    for (const [name, packed] of Object.entries(s.surfaceLooks ?? {})) if (isLooks(name)) s.facts[name] = packerOf(memory, name).unpack(packed, s.facts[name]);
    const facts = memory.restore(s.facts);
    return { saved: s, awayTicks: nowTick - s.tick, facts };
  } catch (e) {
    warn(`resume: ${path.basename(file)} ignored (${clip((e as Error).message, 80)}), starting clean`);
    return undefined;
  }
}

/** The stage a saved latch was in: the index of its charter in the chain (0 for a latch of no charter of the chain). A new game has no file, so it starts at 0. */
export function stageFrom(latch: LatchState | undefined, chain: { name: string }[]): number {
  const i = latch ? chain.findIndex((c) => c.name === latch.charter) : -1;
  return i < 0 ? 0 : i;
}

/** The stage file next to the resume file: which stage of the chain the agent plays now, for swarm play status. Best effort. */
export const STAGE_FILE = 'stage.json';
export type StageNote = { stage: number; of: number; charter: string; /** The game it was played in (server, map and board). */ game?: string };
export function writeStage(agentDir: string | undefined, s: StageNote): void {
  if (!agentDir) return;
  try { fs.mkdirSync(agentDir, { recursive: true }); fs.writeFileSync(path.join(agentDir, STAGE_FILE), JSON.stringify(s)); } catch { /* status only */ }
}

/** The furthest stage of the chain a teammate plays in this same game (0 when none is known): who joins later starts there, not at the beginner's stage. */
export function teamStage(agentDir: string, mates: string[], game: string, chain: { name: string }[]): number {
  let best = 0;
  for (const m of mates) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(path.dirname(agentDir), m, STAGE_FILE), 'utf8')) as StageNote;
      if (s.game === game) best = Math.max(best, chain.findIndex((c) => c.name === s.charter));
    } catch { /* no file: that teammate has not played */ }
  }
  return best;
}

/** The ears state file next to the resume file: the ticks of chat lines a model call already handled, so a restart does not answer them again. */
export const EARS_FILE = 'ears.json';
export function readEarsState(file: string, game?: string): number[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    // The ticks belong to one game: with a game given, a file of another game (or none) is moved aside once and nothing is known as handled.
    if (game !== undefined && raw?.game !== game) { moveAside(file, typeof raw?.game === 'string' ? raw.game : 'unknown-game'); return []; }
    const v = raw?.handled;
    return Array.isArray(v) ? v.filter((t: unknown) => typeof t === 'number' && Number.isFinite(t)) : [];
  } catch { return []; } // no file, or an unreadable one: nothing is known as handled
}
export function writeEarsState(file: string, handled: number[], game?: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ handled, ...(game !== undefined ? { game } : {}) }));
  fs.renameSync(tmp, file);
}

/** The one line the first prompt after a resume starts with. */
/** How many goals the saved latch carries as done for this charter (0 for another name, version or goal sig). */
export function carriedDone(latch: LatchState | undefined, charter: { name: string; version: number; goals: Goal[] } | undefined): number {
  if (!latch || !charter || !latchMatches(latch, charter)) return 0;
  return Object.values(latch.goals).filter((e) => e && e.done).length;
}

export function resumeLine(l: Loaded, charter?: { name: string; version: number; goals: Goal[] }): string {
  const secs = Math.round(l.awayTicks / 60);
  const d = l.saved.doing;
  const was = !d ? 'nothing recorded' : d.finished ? `last task finished: ${clip(d.goal, 160)}${d.note ? ` (your note: ${clip(d.note, 200)})` : ''}` : `you were working on: ${clip(d.goal, 200)}`;
  const carried = carriedDone(l.saved.latch, charter);
  const changed = !!l.saved.latch && !!charter && l.saved.latch.charter === charter.name && l.saved.latch.version === charter.version && !latchMatches(l.saved.latch, charter);
  return `You resumed after a restart (away ${secs} s of game time, ${l.facts} remembered facts kept, their ages as they were${carried ? `, ${carried} goals carried as done` : ''}${changed ? ', charter changed since the save: goal progress not carried, looks kept' : ''}); ${was}.`;
}

/** Writes the file atomically at most every SAVE_EVERY_MS while something changed, and at stop. */
export class ResumeKeeper {
  private doing: Doing | undefined;
  private savedVersion = -1;
  private doingDirty = false;
  private latch: LatchState | undefined;
  private latchJson = '';
  private lastTick: number | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;
  private o: { file: string; identity: string; memory: Memory; tick: () => Promise<number>; warn: (line: string) => void; everyMs?: number; doing?: Doing; latch?: LatchState };
  constructor(o: { file: string; identity: string; memory: Memory; tick: () => Promise<number>; warn: (line: string) => void; everyMs?: number; doing?: Doing; latch?: LatchState }) {
    this.o = o;
    this.doing = o.doing;
    this.latch = o.latch;
    this.latchJson = o.latch ? JSON.stringify(o.latch) : '';
  }

  start(): void {
    this.timer = setInterval(() => { void this.flush(false); }, this.o.everyMs ?? SAVE_EVERY_MS);
    this.timer.unref?.();
  }

  setDoing(d: Doing): void { this.doing = d; this.doingDirty = true; }

  /** The driver's latched state (runCharter's onLatch): written with the next save when it changed. */
  setLatch(s: LatchState): void {
    const j = JSON.stringify(s);
    if (j === this.latchJson) return;
    this.latch = s; this.latchJson = j; this.doingDirty = true;
  }

  async flush(force: boolean): Promise<void> {
    if (this.busy || (!force && this.o.memory.version === this.savedVersion && !this.doingDirty)) return;
    this.busy = true;
    try {
      try { this.lastTick = await Promise.race([this.o.tick(), new Promise<number>((_, no) => setTimeout(() => no(new Error('tick timeout')), 2000).unref())]); } catch { /* keep the last tick read */ }
      if (this.lastTick === undefined) return; // no tick has been read yet: nothing is saved (a file without a tick would pass for any game)
      boundLooks(this.o.memory);
      const version = this.o.memory.version;
      const saved: Saved = { version: RESUME_VERSION, identity: this.o.identity, tick: this.lastTick, savedAt: Date.now(), facts: this.o.memory.snapshot(bulky), ...(this.doing ? { doing: this.doing } : {}), ...(this.latch ? { latch: this.latch } : {}) };
      const packed: { name: string; json: string }[] = [];
      for (const name of Object.keys(saved.facts).filter(isLooks)) {
        const p = packerOf(this.o.memory, name).pack(saved.facts[name]!);
        saved.facts[name] = p.plain;
        packed.push({ name, json: p.json });
      }
      const home = packed.find((p) => p.name === 'around');
      const others = packed.filter((p) => p !== home).map((p) => `${JSON.stringify(p.name)}:${p.json}`);
      const tail = `${home ? `,"looks":${home.json}` : ''}${others.length ? `,"surfaceLooks":{${others.join()}}` : ''}`;
      const json = JSON.stringify(saved);
      const tmp = `${this.o.file}.tmp`;
      fs.mkdirSync(path.dirname(this.o.file), { recursive: true });
      fs.writeFileSync(tmp, `${json.slice(0, -1)}${tail}}`);
      fs.renameSync(tmp, this.o.file);
      this.savedVersion = version;
      this.doingDirty = false;
    } catch (e) {
      this.o.warn(`resume: could not save (${clip((e as Error).message, 80)})`);
    } finally {
      this.busy = false;
    }
  }

  /** Stops the timer and writes the last state. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.busy = false;
    await this.flush(true);
  }
}
