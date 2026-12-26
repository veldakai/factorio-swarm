// Projects: a cause to remove or a need to meet, on the board (docs/team.md, Projects). One owner has it until the result has held; what
// is missing becomes its next step (fetch it) or a project of its own, a child, for which it waits. What cannot be done now is given up with
// a reason and what has to change first, and comes back by itself.
// Pure rules over the one list of the game, each entry with its surface: board.ts keeps the list under its lock, writes the moves into the
// board log and opens the projects of its sources (carry.ts, tech-use.ts, robot-duty.ts and what the mall lacks).
import { loadGameData } from '../../rig/src/gamedata.ts';
import { HOME } from '../../rig/src/place.ts';
import type { Pos } from '../../rig/src/senses.ts';

/** A result has to hold this long, or as long as its project says (prove: a carry twice its usual gap). */
export const PROVE_MS = 10 * 60_000;
/** Given up after so many turns, so much work or so many deaths. */
export const MAX_TURNS = 8, MAX_WORK_MS = 45 * 60_000, MAX_DEATHS = 2;
/** Given up, it comes back after this long at the latest. */
export const BACK_MS = 24 * 3600_000;
/** With so many projects open on a surface no source opens another; a child may, as its parent waits meanwhile. */
export const MAX_OPEN = 8;
/** A project, its child and the child of that. */
export const MAX_DEPTH = 3;
/** The owner loses it when the board heard nothing of it for this long, or when an order kept it from the project for so long. */
export const SILENT_MS = 10 * 60_000, BEHIND_MS = 30 * 60_000;
/** Turns that fetch a thing the chests are known to hold; named again after them, it is there for something else: given up until much more comes. */
export const FETCHES = 2;
/** Two places this near each other, in tiles, are one. */
export const SAME_PLACE_TILES = 40;
const DONE_KEPT_MS = 24 * 3600_000, MAX_DONE = 40, LAST_CHARS = 200, GOAL_CHARS = 700;

// ----- what something waits for -----

/** item: also a machine. other: a text nothing could be read from. */
export type Wanted = { kind: 'item' | 'technology' | 'place' | 'other'; /** Its name in the game, "X, Y", or the text. */ what: string; count?: number };
let piped: Set<string> | undefined;
/** What comes by pipe: no bag and no chest holds it. */
export function isFluid(what: string): boolean {
  if (!piped) try { piped = new Set(['water', 'steam', 'crude-oil', ...Object.values(loadGameData().recipes).flatMap((r) => [...r.ingredients, ...r.results].filter((p) => p.fluid).map((p) => p.name))]); } catch { return /^(?:water|steam|.*-(?:oil|gas))$/.test(what); }
  return piped.has(what);
}
export const inNoChest = (n: Wanted): boolean => n.kind === 'item' && (n.what === 'power' || isFluid(n.what));
/** The need in words: "400 stone-brick", "the technology foundry". */
export const needWords = (n: Wanted): string => (n.kind === 'item' ? `${n.count && !inNoChest(n) ? `${n.count} ` : ''}${n.what}` : n.kind === 'technology' ? `the technology ${n.what}` : n.kind === 'place' ? `the place at ${n.what} to be cleared` : JSON.stringify(n.what));

const NESTS = /\b(?:nests?|biters?|spitters?|spawners?|worms?|demolishers?|enem(?:y|ies))\b/i;
/** The words of a report around the enemies it names. */
const nestsIn = (text: string): string | undefined => { const t = text.replace(/\s+/g, ' ').trim(), m = NESTS.exec(t); return m ? t.slice(Math.max(0, m.index - 120), m.index + 60) : undefined; };
/** Nests are for the combat role (docs/team.md): only its holder has the playbook. */
export const nestText = (fights?: boolean): string => (fights ? 'Nests there: clear them as playbook combat says, the dry run first.'
  : 'Nests and biters there are for the agent with the combat role: ask it with board_request (the lead gives the role when nobody has it), and do not go near them yourself.');
/** How what no chest holds is come by; undefined for an item of a chest or bag. */
export function howToEnd(n: Wanted, fights?: boolean): string | undefined {
  return n.kind === 'technology' ? 'Put it first in the research queue and see that the labs get its packs.'
    : n.kind === 'place' ? `${nestText(fights)} Trees, rocks and what else stands there take away yourself, once no enemy is near.`
    : n.kind === 'other' ? (NESTS.test(n.what) ? nestText(fights) : 'Do what ends that.')
    : n.what === 'power' ? 'No chest holds that. Do what ends the lack of it: fuel or water for the generators, a pole missing in the line, or more generators.'
    : isFluid(n.what) ? 'It comes by pipe, not from a chest. Do what ends the lack of it: the pump or machine it comes from, the power of that, or a pipe missing between.'
    : undefined;
}

// ----- the record -----

export type Life = 'open' | 'held' | 'waits' | 'proving' | 'done' | 'given_up';
export type Project = {
  id: string; /** One project for a key: a kind of cause and an item, or a place behind "@". */ key: string;
  /** Short, for the texts of others. */ title: string; goal: string; /** What is true when it is done. */ check: string;
  /** Who found the cause: carry, mall, use, robots, need (a child), or a later source. */ source: string;
  /** When not on Nauvis. */ surface?: string;
  /** Kept while it waits or is proven. */ owner?: string; /** The project or order it was opened for. */ for?: string;
  /** What it waits for or fetches. child: the project that brings it. fetched: turns told to fetch it. */ needs?: Wanted & { child?: string; fetched?: number };
  /** What a child is to bring about: known by the chests and the research. */ brings?: Wanted;
  state: Life; since: number; opened: number;
  /** Turns, and the time they took (ms), since it was opened, came back or got on. */ tries: number; worked: number;
  /** The last word on it. */ last?: string; deaths?: string[]; /** The last report that named enemies: said until its place is cleared. */ nests?: string;
  /** Needs that were met, and when. The first time its turns count anew; given up for one of them again within BACK_MS, only the day brings it back. */ came?: (Wanted & { at: number })[];
  /** When an order or a job that comes first took its owner off it. */ behind?: number;
  prove?: number; /** While it is proven: the last sign that the cause is still there. */ against?: { at: number; why: string };
  /** Given up: it comes back when the need is met, or from at on. */ until?: { need?: Wanted; at?: number }; gaveUp?: number;
  /** Its owner has said in this turn what became of it (board_done). */ said?: true;
  /** mall: what it lacks. */ items?: string[]; /** carry: its cell in the ledger. */ cell?: string; /** use: the technology, and how many old ones were known when it was opened. */ tech?: string; stands?: number;
};
/** A change for the board log; from and to are the same when only the owner lost it. */
export type Move = { p: Project; from?: Life; to: Life; why: string; agent?: string };
/** What the board knows on this surface. */
export type Facts = {
  now: number; surface: string; /** How many the team's chests hold. */ stock: (item: string) => number; researched?: string[];
  seen: (agent: string) => number | undefined; /** Not on this surface, or in the combat role. */ gone: (agent: string) => boolean; newId: () => string;
};
export type Opening = Pick<Project, 'key' | 'title' | 'goal' | 'check' | 'source'> & Partial<Pick<Project, 'owner' | 'for' | 'brings' | 'prove' | 'items' | 'cell' | 'tech' | 'stands' | 'tries' | 'nests'>>;
/** How a turn on it ended. want: what it waits for. got: it got on, so its turns count anew. */
export type TurnEnd = { status?: 'done' | 'blocked' | 'goes_on'; reason: string; want?: Wanted; got?: boolean; /** Where the agent died in it. */ died?: string; ms?: number };

const cut = (text: string, n: number): string => { const t = text.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '...' : t; };
const spot = (text: string): Pos | undefined => { const m = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(text); return m ? { x: Number(m[1]), y: Number(m[2]) } : undefined; };
const near = (a: string, b: string): boolean => { const p = spot(a), q = spot(b); return !!p && !!q && Math.hypot(p.x - q.x, p.y - q.y) <= SAME_PLACE_TILES; };
/** The same cause: the same key, or of one kind at places within SAME_PLACE_TILES. */
export function sameKey(a: string, b: string): boolean {
  const i = a.lastIndexOf('@'), j = b.lastIndexOf('@');
  return a === b || (i >= 0 && j >= 0 && a.slice(0, i) === b.slice(0, j) && near(a, b));
}
const keyFor = (w: Wanted): string => (w.kind === 'item' ? `make>${w.what}` : w.kind === 'technology' ? `research>${w.what}` : `clear@${w.what.replace(/\s/g, '')}`);
const sameWant = (a: Wanted, b: Wanted): boolean => a.kind === b.kind && (a.kind === 'place' ? near(a.what, b.what) : a.what === b.what);
export const isLive = (p: Project): boolean => p.state !== 'done' && p.state !== 'given_up';

/** The projects of one surface for one operation of the board. moves: what changed; tells: what the lead is told. */
export class Projects {
  readonly moves: Move[] = [];
  readonly tells: string[] = [];
  private readonly all: Project[];
  private readonly f: Facts;
  constructor(all: Project[], facts: Facts) { this.all = all; this.f = facts; }

  here(): Project[] { return this.all.filter((p) => (p.surface ?? HOME) === this.f.surface); }
  /** The one that is not done for this cause. */
  find(key: string): Project | undefined { return this.here().find((p) => p.state !== 'done' && sameKey(p.key, key)); }
  get(id: string): Project | undefined { return this.here().find((p) => p.id === id); }
  /** The one that is to bring this item. */
  bringing(item: string): Project | undefined { return this.find(`make>${item}`) ?? this.here().find((p) => p.state !== 'done' && p.items?.includes(item)); }
  heldBy(agent: string): Project | undefined { return this.here().find((p) => p.state === 'held' && p.owner === agent); }
  full(): boolean { return this.here().filter(isLive).length >= MAX_OPEN; }
  private parents(p: Project): Project[] { return this.here().filter((q) => q.needs?.child === p.id && q.state !== 'done'); }

  private set(p: Project, to: Life, why: string, agent = p.owner): void {
    const from = p.state;
    p.state = to; p.since = this.f.now; this.heard(p, why);
    this.moves.push({ p, from, to, why: p.last!, ...(agent ? { agent } : {}) });
  }

  /** The turns of what was said to be done in the last day and whose cause shows again: it did not hold, so they count on. */
  triedBefore(same: (p: Project) => boolean): number { return Math.max(0, ...this.here().filter((p) => p.state === 'done' && this.f.now - p.since < BACK_MS && same(p)).map((p) => p.tries)); }

  /** Opens a project. Refused, with the reason and the one there is, when its cause has one that is not done, or when there are MAX_OPEN. */
  open(o: Opening): Project | { refused: string; same?: Project } {
    const same = this.find(o.key);
    if (same) return { refused: `${same.id} is on it (${same.state})`, same };
    return o.source !== 'need' && this.full() ? { refused: `${MAX_OPEN} projects are open here already` } : this.add(o);
  }
  private add(o: Opening): Project {
    const p: Project = { id: this.f.newId(), ...o, title: cut(o.title, 80), goal: cut(o.goal, GOAL_CHARS), ...(this.f.surface === HOME ? {} : { surface: this.f.surface }), state: 'open', since: this.f.now, opened: this.f.now, tries: o.tries ?? 0, worked: 0 };
    this.all.push(p);
    this.moves.push({ p, to: 'open', why: p.goal, ...(p.owner ? { agent: p.owner } : {}) });
    return p;
  }

  /** The one this agent may take now; rank: the smaller, the sooner. ready: whether it may take one that is not its own (an agent with a part of its own may not take all). */
  next(agent: string, rank: (p: Project) => number, ready: (p: Project) => boolean = () => true): Project | undefined {
    const mine = (p: Project): boolean => p.owner === agent;
    return this.here().filter((p) => p.state === 'open' && (mine(p) || ((!p.owner || !!this.heldBy(p.owner)) && ready(p))))
      .sort((a, b) => Number(mine(b)) - Number(mine(a)) || rank(a) - rank(b) || a.opened - b.opened)[0];
  }
  take(p: Project, agent: string): void { p.owner = agent; delete p.behind; delete p.said; const last = p.last; this.set(p, 'held', 'taken', agent); if (last) p.last = last; else delete p.last; }

  /** Nothing goes before its projects now. */
  free(agent: string): void { for (const p of this.here()) if (p.owner === agent) delete p.behind; }
  /** Something else goes before the projects of this agent; true when that is new. It keeps them for BEHIND_MS. */
  behind(agent: string): boolean {
    const own = this.here().filter((p) => p.owner === agent && isLive(p) && p.behind === undefined);
    for (const p of own) p.behind = this.f.now;
    return own.length > 0;
  }

  private release(p: Project, why: string): void {
    const agent = p.owner, last = p.last;
    delete p.owner; delete p.behind;
    if (p.state === 'held') { this.set(p, 'open', why, agent); if (last) p.last = last; } else this.moves.push({ p, from: p.state, to: p.state, why, ...(agent ? { agent } : {}) });
  }

  /** An agent's word on it. */
  heard(p: Project, why: string): void { p.last = cut(why, LAST_CHARS); p.nests = nestsIn(why) ?? p.nests; if (!p.nests) delete p.nests; }

  /** A turn on it ended, or its owner said what became of it. */
  ended(p: Project, e: TurnEnd): void {
    if (p.state !== 'held') return;
    if (e.got) { p.tries = 0; p.worked = 0; }
    p.tries++; p.worked += e.ms ?? 0; this.heard(p, e.reason);
    if (e.died !== undefined) {
      const there = p.deaths?.find((d) => near(d, e.died!));
      p.deaths = [...p.deaths ?? [], e.died];
      if (p.deaths.length >= MAX_DEATHS) return this.giveUp(p, `${p.deaths.length} deaths${there ? ` at ${e.died}` : ''}: ${e.reason}`, there ? { kind: 'place', what: e.died } : undefined);
    } else if (e.status === 'done') { delete p.needs; delete p.against; return this.set(p, 'proving', e.reason); }
    else if (p.tries >= MAX_TURNS || p.worked >= MAX_WORK_MS) { // also when it only waits again and again
      const need = e.status === 'blocked' && e.want ? e.want : p.needs;
      return this.giveUp(p, `not done in ${p.tries} turns: ${e.reason}`, need && need.kind !== 'other' ? need : undefined);
    } else if (e.status === 'blocked' && e.want) this.need(p, e.want, e.reason);
  }

  /** since: a place counts as cleared only by what was done after that. */
  private met(w: Wanted, since = this.f.now): boolean {
    return w.kind === 'item' ? !inNoChest(w) && this.f.stock(w.what) >= (w.count ?? 1) : w.kind === 'technology' ? !!this.f.researched?.includes(w.what) || this.here().some((p) => p.state === 'done' && p.key === keyFor(w)) // not every agent has seen it
      : w.kind === 'place' && this.here().some((p) => p.state === 'done' && p.since >= since && sameKey(p.key, keyFor(w)));
  }

  /** It lacks this: the next step is to fetch it when the chests hold it, else it waits for a project that brings it. */
  need(p: Project, want: Wanted, why: string): void {
    const w: Wanted = { kind: want.kind, what: want.what, ...(want.count ? { count: want.count } : {}) }, had = p.needs && sameWant(p.needs, w) ? p.needs.fetched ?? 0 : 0;
    p.needs = w;
    p.nests = nestsIn(w.what) ?? nestsIn(why) ?? p.nests;
    if (!p.nests) delete p.nests;
    if (w.kind === 'other') return;
    if (w.kind !== 'place' && this.met(w)) {
      p.needs.fetched = had + 1;
      // what lies there is for something else, as in requester chests: only a real delivery brings it back, more than twice what there is
      if (w.kind === 'item' && had >= FETCHES) this.giveUp(p, `the chests hold ${needWords(w)}, but not for this: ${why}`, { ...w, count: 2 * this.f.stock(w.what) + (w.count ?? 1) });
      return;
    }
    const child = this.childFor(p, w, why);
    if (typeof child === 'string') return this.giveUp(p, child, w);
    p.needs.child = child.id;
    if (child.state === 'given_up') this.giveUp(p, `${needWords(w)} cannot be had now: ${child.last}`, w, true);
    else this.set(p, 'waits', `waits for ${needWords(w)} (${child.id}): ${why}`);
  }

  /** The project that brings it: the one there is, or a new child. A text: why there can be none. */
  private childFor(p: Project, w: Wanted, why: string): Project | string {
    const above = (q: Project): Project[] => [q, ...this.parents(q).flatMap(above)], up = above(p), key = keyFor(w);
    const depth = (q: Project): number => 1 + Math.max(0, ...this.parents(q).map(depth)), below = (q: Project): number => { const c = q.needs?.child && this.get(q.needs.child); return 1 + (c ? below(c) : 0); };
    const had = (w.kind === 'item' ? this.bringing(w.what) : undefined) ?? this.find(key);
    if (up.some((q) => q === had || sameKey(q.key, key))) return `it waits for ${needWords(w)}, and that waits for this: ${why}`;
    if (depth(p) + (had ? below(had) : 1) > MAX_DEPTH) return `it waits for ${needWords(w)}, the ${MAX_DEPTH + 1}th thing in a row: ${why}`;
    if (had) {
      if (had.brings && (w.count ?? 0) > (had.brings.count ?? 0)) Object.assign(had, childText({ ...had.brings, ...(w.count ? { count: w.count } : {}) }));
      return had;
    }
    return this.add({ key, source: 'need', for: p.id, ...(p.owner ? { owner: p.owner } : {}), ...(p.nests ? { nests: p.nests } : {}), ...childText(w) });
  }

  /** The cause is gone: it is done now, and what waited for it goes on. */
  finish(p: Project, why: string): void {
    const up = this.parents(p);
    this.set(p, 'done', why);
    delete p.needs; delete p.behind;
    for (const q of up) if (q.state === 'waits' || (q.state === 'given_up' && q.until?.need)) this.wake(q, `${needWords(q.needs!)} is there: ${why}`);
  }
  private wake(q: Project, why: string): void {
    const need = q.needs;
    if (need?.kind === 'place') delete q.nests; // cleared
    delete need?.child; delete need?.fetched;
    const { deaths } = q, first = !!need && need.kind !== 'other' && !this.cameFor(q, need);
    if (q.state === 'given_up' || first) this.fresh(q, need); // a thing it got for the first time: it gets on
    if (deaths && q.state === 'waits') q.deaths = deaths;
    this.set(q, 'open', why);
  }
  private cameFor(p: Project, need: Wanted): boolean { return !!p.came?.some((w) => sameWant(w, need) && this.f.now - w.at < BACK_MS); }
  /** need: what was met and lets it go on. */
  private fresh(p: Project, need?: Wanted): void {
    const came = (p.came ?? []).filter((w) => this.f.now - w.at < BACK_MS && !(need && sameWant(w, need)));
    if (need) came.push({ kind: need.kind, what: need.what, at: this.f.now });
    if (came.length) p.came = came; else delete p.came;
    p.tries = 0; p.worked = 0; delete p.until; delete p.deaths; delete p.needs?.fetched;
  }

  /** The cause showed again while the result was to hold. */
  disprove(p: Project, why: string): void {
    if (p.state !== 'proving') return;
    if (p.tries >= MAX_TURNS || p.worked >= MAX_WORK_MS) this.giveUp(p, `not done in ${p.tries} turns, the last time it did not hold: ${why}`);
    else this.set(p, 'open', `it did not hold: ${why}`);
  }

  /** linked: it comes back with the child it waits for. From the second time on the lead is told, once for all that wait for it. */
  giveUp(p: Project, why: string, need?: Wanted, linked = false): void {
    const agent = p.owner, up = this.parents(p);
    // it is there already, or came in the last day, and did not help: only the day counts
    if (need && (this.met(need) || this.cameFor(p, need))) need = undefined;
    p.until = { ...(need ? { need: { kind: need.kind, what: need.what, ...(need.count ? { count: need.count } : {}) } } : {}), ...(linked && need ? {} : { at: this.f.now + BACK_MS }) };
    delete p.owner; delete p.behind; delete p.said;
    if (!linked) p.gaveUp = (p.gaveUp ?? 0) + 1;
    this.set(p, 'given_up', why, agent);
    if (!linked && p.gaveUp! >= 2) this.tells.push(`Project ${p.id} (${p.title}) is given up for the ${p.gaveUp === 2 ? '2nd' : `${p.gaveUp}th`} time: ${JSON.stringify(p.last)}. ${up.length ? `${up.map((q) => q.id).join(', ')} waited for it. ` : ''}Lead: what has to change first?`);
    for (const q of up) if (q.state === 'waits') this.giveUp(q, `${needWords(q.needs!)} cannot be had now: ${p.last}`, q.needs, true);
  }

  private back(p: Project, why: string, need?: Wanted): void {
    this.fresh(p, need);
    if (p.needs?.child && (this.get(p.needs.child)?.state ?? 'done') === 'done') delete p.needs.child;
    this.set(p, 'open', why);
    for (const q of this.parents(p)) if (q.state === 'given_up' && q.until?.need) { this.fresh(q); this.set(q, 'waits', `${p.id} is tried again`); }
  }

  /** What time and the facts change: owners that are gone, needs that are met, results that held, what comes back. */
  tidy(): void {
    const { now, seen, gone } = this.f;
    for (const p of this.here()) if (p.owner && isLive(p)) {
      const at = seen(p.owner);
      if (gone(p.owner)) this.release(p, `${p.owner} is not here for it`);
      else if (at !== undefined && now - at >= SILENT_MS) this.release(p, `no sign of ${p.owner} for ${SILENT_MS / 60_000} min`);
      else if (p.behind !== undefined && now - p.behind >= BEHIND_MS) this.release(p, `${p.owner} has had something else to do for ${BEHIND_MS / 60_000} min`);
    }
    for (const p of this.here()) if (p.state !== 'done' && p.brings && this.met(p.brings, p.opened)) this.finish(p, p.brings.kind === 'item' ? `the chests hold ${this.f.stock(p.brings.what)} ${p.brings.what}` : `${p.brings.what} is researched`);
    for (const p of this.here()) {
      if (p.state === 'proving' && now - p.since >= (p.prove ?? PROVE_MS)) {
        if (p.against && now - p.against.at <= (p.prove ?? PROVE_MS) / 2) this.disprove(p, p.against.why);
        else this.finish(p, p.last ?? 'it held');
      } else if (p.state === 'waits' && p.needs && this.met(p.needs, p.since)) this.wake(p, `${needWords(p.needs)} is there`);
      else if (p.state === 'given_up' && !(p.source === 'need' && !this.parents(p).length)) {
        const waiting = 1 + this.parents(p).length, room = this.here().filter(isLive).length + waiting <= Math.max(MAX_OPEN, waiting);
        if (room && p.until?.need && this.met(p.until.need, p.since)) { delete p.needs?.child; this.back(p, `${needWords(p.until.need)} is there`, p.until.need); }
        else if (room && p.until?.at !== undefined && now >= p.until.at) this.back(p, 'a day is over');
      }
    }
    // a child nobody waits for any more is no cause; of what is done the latest are kept
    for (const p of this.here()) if (p.source === 'need' && (p.state === 'given_up' || p.state === 'open' || p.state === 'waits') && !this.parents(p).length) this.finish(p, 'nothing waits for it any more');
    const done = this.here().filter((p) => p.state === 'done').sort((a, b) => b.since - a.since), over = new Set(done.filter((p, i) => i >= MAX_DONE || now - p.since >= DONE_KEPT_MS));
    for (let i = this.all.length - 1; i >= 0; i--) if (over.has(this.all[i]!)) this.all.splice(i, 1);
  }
}

/** What a child is to bring about, in words. */
function childText(w: Wanted): Pick<Project, 'title' | 'goal' | 'check' | 'brings'> {
  const words = needWords(w), brings = { brings: { ...w } };
  if (w.kind === 'technology') return { title: words, goal: `${words} researched.`, check: 'the research screen shows it', ...brings };
  if (w.kind === 'place') return { title: `the clearing at ${w.what}`, goal: `The place at ${w.what} is clear: no enemy, and nothing in the way.`, check: 'you saw it clear', ...brings };
  if (inNoChest(w)) return { title: w.what, goal: `Enough ${w.what} where it is short.`, check: 'the machines that lacked it work', ...brings };
  return { title: words, goal: `${words} in the chests of the team.`, check: `the chests hold ${words}`, ...brings };
}

/** What its owner is told, in the turn text only. now, how: what the board knows of its cause. */
export function projectText(p: Project, list: Project[], o: { now?: string; how?: string; /** The next step, when the board knows it. */ next?: string; /** The reader holds the combat role. */ fights?: boolean } = {}): string {
  const up = list.filter((q) => q.needs?.child === p.id && q.state === 'waits'), others = list.filter((q) => q !== p && q.state === 'held' && !up.includes(q)).slice(0, 3);
  // beside a nest only the combat role goes: said for its need, its last words and its deaths, and for the words of a teammate in its goal
  const nests = p.nests ?? nestsIn(`${p.needs?.what ?? ''} ${p.goal}`), told = (text?: string): boolean => !!text && text.replace(/\.\.\.$/, '').includes(nests!.trim());
  const care = nests && !o.how?.includes(nestText(o.fights)) ? [`CARE: ${nestText(o.fights)}${told(p.last) || told(p.goal) ? '' : ` Reported (data): ${JSON.stringify(nests)}.`}`] : [];
  const lines = [`Project ${p.id}, yours. GOAL: ${p.goal}`,
    `${up.length ? `WHY: ${up.map((q) => `${q.title} (${q.id})`).join(', ')} wait${up.length > 1 ? '' : 's'} for it. ` : ''}DONE WHEN: ${p.check}.${o.now ? ` NOW: ${o.now}.` : ''}`,
    ...(p.last ? [`LAST (data): ${JSON.stringify(p.last)}.`] : []), ...(o.how ? [`HOW: ${o.how}`] : []), ...care,
    `${o.next ?? 'Do the next step.'} Stopped? finish_task blocked with waits_for: ITEM COUNT, a technology or a place. Not finished: goes_on. Finished and seen working: done.`];
  const rest = [...up.map((q) => `${q.id} waits for this`), ...others.map((q) => `${q.id} ${q.owner}`)];
  return [...lines, ...(rest.length ? [`Others: ${rest.join('; ')}.`] : [])].join('\n');
}
