// Beliefs: what the agent holds true about each goal of its charter, and how old that is. One record per goal, written by evaluate()
// from the look Memory; one rule, standing(), says what counts: a milestone counts once it was ever done, a condition (goalLatch
// 'final': fuel, working, where an output goes, a rate) only while it holds now. A goal without a check derives from its parts, in view()
// and nowhere else. Nothing outside this file reads whether a goal latched. What a teammate said is a fact with source 'told', asked
// for at every reading, so it can be withdrawn; it is never written into a record.
import { createHash } from 'node:crypto';
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Chest } from './chests.ts';
import type { Planets } from './planets.ts';
import { brokenIn, drains, entityNames, evaluate, goalLatch, lookAgeSeconds, next, rollUp, tasksOf, unknownIn, type Charter, type GameEvent, type Goal, type LookSample, type Results, type Verdict } from './goals.ts';

/** One goal as this agent's own looks show it: the verdict at the last evaluation, when and why it was first done, and the age in seconds of the newest look behind it. */
export type Belief = { now: Verdict; everDone?: { reason: string; tick: number }; age?: number };
/** A teammate's word that a goal is done: who, and how long ago. */
export type Word = { by: string; ageMs?: number };
export type Node = { g: Goal; depth: number; later: boolean };

/** What the saved state keeps of one goal: whether it was ever done, why, when, and the model attempts and look turns spent on it. */
export type LatchEntry = { done: boolean; reason: string; tick: number; attempts: number; lookTurns: number };
/** The goal progress of one charter run, saved by the resume keeper and handed back to a run of the same charter name and version. */
export type LatchState = { charter: string; version: number; /** Hash of the charter's goal tree (charterSig): a seed with another or no sig seeds nothing. */ sig?: string; goals: Record<string, LatchEntry>; /** The 'all goals done' line was said in this game (the file belongs to one game): a restart does not say it again. */ doneSaid?: true };
const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, stable(x)])) : v;
const sigGoal = (g: Goal): unknown => ({ id: g.id, kind: g.kind, check: g.check, sustainMinutes: g.sustainMinutes, deadlineHours: g.deadlineHours, later: g.later, ...(g.duty ? { duty: true } : {}), children: g.children?.map(sigGoal) });
/** A short hash of the goal tree (ids, kinds, checks, sustain minutes, limits) in stable key order: an edited goal changes it, a retitled one does not. */
export function charterSig(c: { goals: Goal[] }): string { return createHash('sha256').update(JSON.stringify(stable(c.goals.map(sigGoal)))).digest('hex').slice(0, 16); }
/** Whether a saved state belongs to this charter: name and version equal, and the goal sig is the present one or one the charter names as its own of before (was). */
export const latchMatches = (s: LatchState | undefined, c: { name: string; version: number; goals: Goal[]; was?: string[] }): s is LatchState => !!s && s.charter === c.name && s.version === c.version && !!s.sig && (s.sig === charterSig(c) || !!c.was?.includes(s.sig));

const flatten = (gs: Goal[], depth = 0, later = false): Node[] => gs.flatMap((g) => { const l = later || !!g.later; return [{ g, depth, later: l }, ...flatten(g.children ?? [], depth + 1, l)]; });
const spanAge = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
const NOT_YET: Verdict = { status: 'unknown', reason: 'not evaluated' };

/** Whether a condition that held once and does not read done now is left to upkeep when the stage moves on: it drains by normal play, or it is a runs_itself goal no look can tell. */
const leaves = (g: Goal, now: Verdict): boolean => drains(g) || (now.status === 'unknown' && g.check?.kind === 'state' && g.check.is === 'runs_itself');

export type BeliefOptions = {
  charter: Charter; memory: Memory;
  /** Recorded game events; a goal done for the first time appends goal_done. */
  events: GameEvent[];
  /** The stage can move on (stay mode, the charter has a next): a condition that held once and drains, or cannot be told now, then stands, left to upkeep. */
  moving?: boolean;
  /** A teammate's word on a goal (Team.toldGoal). */
  word?: (id: string) => Word | undefined;
  /** Whether the conditions of this goal are this agent's to settle (Team.owns). */
  owns?: (id: string) => boolean;
};

export class Beliefs {
  /** Every goal of the tree, depth first. */
  nodes: Node[] = [];
  /** The tick of the last evaluation. */
  tick = 0;
  private charter: Charter;
  private readonly o: BeliefOptions;
  private readonly records = new Map<string, Belief>();
  /** The goals the charter got since the saved state, in parts that were done then: the part still counts as reached, its unit is opened again (driver.ts). */
  added: string[] = [];
  private readonly since = new Map<string, number>();
  private readonly looks = new Map<string, LookSample[]>(); // what each sustained working check saw, look by look
  constructor(o: BeliefOptions) { this.o = o; this.charter = o.charter; this.setCharter(o.charter); }

  /** The planner replaced the tree: the records of the goals it kept stay. */
  setCharter(c: Charter): void { this.charter = c; this.nodes = flatten(c.goals); }

  /** Reads Memory once and writes every record. final: a final check (reckoned fuel keeps its margin). chests: what the team saw in chests. planets: what it knows is made on which planet. */
  evaluate(tick: number, final = false, chests?: Chest[], planets?: Planets): void {
    const { memory, events } = this.o;
    this.tick = tick;
    const read = evaluate(this.charter, { memory, events, tick, since: this.since, looks: this.looks, final, ...(chests ? { chests } : {}), ...(planets ? { planets } : {}) });
    const visit = (g: Goal): boolean => {
      const kids = (g.children ?? []).map(visit), seen = read.get(g.id)!, age = g.check && lookAgeSeconds(memory, { tick, wall: 0 }, g.check);
      // Nobody is there to look again, and a line does not move: what was done stays done until a newer look says otherwise.
      const now: Verdict = seen.old && this.everDone(g.id) ? { status: 'done', reason: `it held when last looked at; now ${seen.reason}` } : seen;
      const b: Belief = { ...this.records.get(g.id), now, age };
      this.records.set(g.id, b);
      if (!b.everDone && (now.status === 'done' || (!g.check && kids.length > 0 && kids.every(Boolean)))) {
        const why = now.status === 'done' ? now.reason : `all ${kids.length} done`;
        b.everDone = { reason: g.check && g.sustainMinutes !== undefined ? `${why} (held the full window once, at tick ${tick}: kept for the final check)` : why, tick };
        events.push({ tick, name: 'goal_done', data: { id: g.id } });
      }
      return !!b.everDone;
    };
    this.charter.goals.forEach(visit);
  }

  /** What this agent's own looks said at the last evaluation. */
  now(id: string): Verdict { return this.records.get(id)?.now ?? NOT_YET; }
  /** Whether the goal was ever done by this agent's own looks (also in the run before a restart). */
  everDone(id: string): boolean { return !!this.records.get(id)?.everDone; }
  /** Seconds since the newest look behind the verdict; undefined when it reads none. */
  age(id: string): number | undefined { return this.records.get(id)?.age; }
  /** What counts for this goal in every decision. */
  standing(id: string): Verdict { return this.standings().get(id) ?? NOT_YET; }

  /** standing() of every goal. */
  standings(): Results { return this.view('standing'); }
  /** standing() without the allowance for a stage that moves on: what the trace, the summary and the counts say. */
  report(): Results { return this.view('report'); }
  /** What was reached at least once: the order of work goes by it, so a condition that broke does not come before goals never done. */
  reached(): Results { return this.view('reached'); }

  private view(kind: 'reached' | 'report' | 'standing'): Results {
    const out: Results = new Map();
    const visit = (g: Goal): Verdict => {
      const kids = (g.children ?? []).map(visit), ever = this.records.get(g.id)?.everDone;
      const once: Verdict | undefined = ever && { status: 'done', reason: ever.reason };
      let v: Verdict;
      if (g.check) v = (kind === 'reached' || goalLatch(g) !== 'final' ? once : undefined) ?? this.now(g.id);
      else {
        v = kind === 'reached' && once ? once : rollUp(g, kids, this.tick);
        if (v.status === 'done') v = once ?? (kids.some((k) => k.source) ? { ...v, reason: `${v.reason} (told)`, source: 'told' } : v);
      }
      if (v.status !== 'done') v = this.told(g.id) ?? v;
      if (kind === 'standing' && this.o.moving && once && v.status !== 'done' && leaves(g, v)) v = { status: 'done', reason: `held earlier, left to upkeep (now: ${v.reason})` };
      out.set(g.id, v);
      return v;
    };
    this.charter.goals.forEach(visit);
    return out;
  }
  private told(id: string): Verdict | undefined {
    const w = this.o.word?.(id);
    return w && { status: 'done', reason: `told by ${w.by}${w.ageMs !== undefined ? ` ${spanAge(w.ageMs)} ago` : ''}`, source: 'told' };
  }

  // ---------- the lists the driver works from ----------

  /** The leaf goals of a part to work on: those never done first, then, with broken, those that were done and do not hold now. */
  open(part: Goal, broken: boolean): Goal[] {
    const reached = this.reached(), never = tasksOf(part).filter((g) => !g.later && reached.get(g.id)?.status !== 'done');
    return broken ? [...new Set([...never, ...brokenIn(part, this.standings())])] : never;
  }
  /** The first goal of the charter never done, but for those set aside. */
  nextOpen(aside: Set<string> = new Set()): Goal | undefined {
    const r = this.reached();
    for (const id of aside) r.set(id, { status: 'done', reason: 'set aside' });
    return next(this.charter, r);
  }
  /** The leaf goals whose last look says they do not hold. */
  broken(): Goal[] { const s = this.standings(); return this.charter.goals.flatMap((g) => brokenIn(g, s)); }
  /** The leaf goals of a part a look must settle. */
  unknown(part: Goal): Goal[] { return unknownIn(part, this.standings()); }
  /** The conditions that do not hold by this agent's own looks: what a final check is about. In a team those of the units this agent held. */
  failing(): Goal[] { return this.nodes.filter(({ g, later }) => !later && g.check && goalLatch(g) === 'final' && (this.o.owns?.(g.id) ?? true) && this.now(g.id).status !== 'done').map((n) => n.g); }
  /** Those of failing() that held earlier and drain by normal play or cannot be told now, when the stage can move on: the fuel upkeep and the next stage carry them. */
  leftToUpkeep(): Goal[] { return this.o.moving ? this.failing().filter((g) => leaves(g, this.now(g.id)) && this.everDone(g.id)) : []; }

  // ---------- trace and saved state ----------

  countDone(r: Results): number { return this.nodes.filter((n) => r.get(n.g.id)?.status === 'done').length; }
  /** swarm.goal.ID is the verdict and reason in shown; swarm.verdict.ID is the one that stands now, swarm.verdict_age_s.ID how old the look behind it is, or who told it and when. */
  attributes(shown: Results, report: Results): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    for (const { g: { id } } of this.nodes) {
      const s = shown.get(id)!, v = report.get(id)!, w = v.source ? this.o.word?.(id) : undefined, age = this.age(id);
      out[`swarm.goal.${id}`] = `${s.status}: ${s.reason}`;
      out[`swarm.verdict.${id}`] = v.status;
      if (w) { out[`swarm.verdict_source.${id}`] = 'told'; out[`swarm.told_by.${id}`] = w.by; if (w.ageMs !== undefined) out[`swarm.told_age_s.${id}`] = Math.round(w.ageMs / 1000); }
      else if (age !== undefined) out[`swarm.verdict_age_s.${id}`] = age;
    }
    return out;
  }
  /** The state for the resume file; spent gives the attempts and look turns of a goal. */
  save(spent: (id: string) => { attempts: number; lookTurns: number }, doneSaid: boolean): LatchState {
    const goals: Record<string, LatchEntry> = {};
    for (const { g: { id } } of this.nodes) {
      const e = this.records.get(id)?.everDone, s = spent(id);
      if (e || s.attempts || s.lookTurns) goals[id] = { done: !!e, reason: e?.reason ?? '', tick: e?.tick ?? 0, ...s };
    }
    return { charter: this.charter.name, version: this.charter.version, sig: charterSig(this.charter), goals, ...(doneSaid ? { doneSaid: true as const } : {}) };
  }
  /** Takes over what an earlier run of the same charter (name, version and goal sig) had done; a condition is still read anew. False when the state is another charter's. */
  load(s: LatchState | undefined): s is LatchState {
    if (!latchMatches(s, this.charter)) return false;
    for (const { g } of this.nodes) {
      const { id } = g, e = s.goals[id];
      if (!e?.done || this.everDone(id)) continue;
      if (!g.check) this.added.push(...tasksOf(g).filter((t) => !s.goals[t.id]?.done && !this.nodes.find((n) => n.g.id === t.id)!.later).map((t) => t.id));
      this.records.set(id, { now: NOT_YET, everDone: { reason: e.reason, tick: e.tick } });
      this.o.events.push({ tick: e.tick, name: 'goal_done', data: { id } });
    }
    return true;
  }
}

/**
 * Whether this agent's own look, taken after a teammate's word (since, ms), says otherwise: its check over its own facts reads not_done and it looked
 * since at the reported places of the goal's entities (within a tile): a hover of every one of them, or a look around that covers a place and does not
 * show it. Having seen only some of them proves nothing (its count is short because it has not looked), nor does a machine of the same name elsewhere.
 */
export function contradictsWord(memory: Memory, g: Goal, own: Verdict | undefined, built: { name: string; x: number; y: number }[], since: number): boolean {
  const c = g.check, zero = { tick: 0, wall: 0 };
  if (own?.status !== 'not_done' || c?.kind !== 'state' || !('entity' in c)) return false;
  const names = entityNames(c), near = (a: Pos, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) <= 1;
  const told = built.filter((b) => names.includes(b.name));
  const hovered = (b: { name: string; x: number; y: number }): boolean => memory.keys('at').some((k) => { const f = memory.recall<{ name?: string; position?: Pos }>('at', k, zero); return !!f && f.wall > since && f.value.name === b.name && !!f.value.position && near(f.value.position, b); });
  return (told.length > 0 && told.every(hovered)) || told.some((b) => memory.keys('around').some((k) => {
      const f = memory.recall<{ rect?: { left_top: Pos; right_bottom: Pos }; entities?: { name: string; position?: Pos }[] }>('around', k, zero);
      const r = f?.value.rect;
      if (!f || f.wall <= since || !r || b.x < r.left_top.x || b.x > r.right_bottom.x || b.y < r.left_top.y || b.y > r.right_bottom.y) return false;
      return !(f.value.entities ?? []).some((e) => names.includes(e.name) && (!e.position || near(e.position, b)));
    }));
}
