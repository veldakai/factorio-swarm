// Team play on the board: who takes which part of the charter, and which machines are this agent's.
// The charter is cut into units (a milestone whose children are all tasks). Each unit is one board task "ID: title". An agent
// holds one unit at a time, works only its goals, and marks it done when its own checks say so; a unit done by a partner counts
// as done for the team (counting goals are judged per team, from what each agent has looked at).
// Rules (stated once, here):
//   1. Units that only place things (placement checks) are open to everyone at once; the others (fuel, working, bag, research) open
//      when every earlier unit is done, because they need the whole base.
//   2. A finished unit gives back its area claims; the machines are then common property.
//   3. Fuel upkeep (the coded rung) works only on machines this agent placed; the model's own tools may still fuel the partner's
//      machines when its unit asks for it (the board guard keeps it out of claimed areas).
//   4. A unit that fails (attempts used up or blocked) is marked failed, not released: the partner does not repeat it.
import type { Board, Task } from './board.ts';
import type { Goal, Charter, Results } from './goals.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';

export type Unit = { id: string; title: string; goal: Goal; building: boolean };

const PLACEMENT = new Set(['on_resource', 'seen_at_least', 'output_into']);
const tasksOf = (g: Goal): Goal[] => (g.children?.length ? g.children.flatMap(tasksOf) : [g]);
const isBuilding = (g: Goal): boolean => tasksOf(g).every((t) => t.check?.kind === 'state' && PLACEMENT.has(t.check.is) && !(t.check.is === 'seen_at_least' && [t.check.entity].flat().includes('lab')));

/** The units of a charter, in order: milestones with only task children (goals marked later are left out). */
export function unitsOf(charter: Charter): Unit[] {
  const out: Unit[] = [];
  const walk = (gs: Goal[]) => {
    for (const g of gs) {
      if (g.later) continue;
      if (g.children?.length && g.children.some((c) => c.children?.length)) walk(g.children);
      else out.push({ id: g.id, title: g.title, goal: g, building: isBuilding(g) });
    }
  };
  walk(charter.goals);
  return out;
}

export const unitText = (u: Unit) => `${u.id}: ${u.title}`;
const unitOfTask = (t: Task, units: Unit[]) => units.find((u) => t.goal === unitText(u));

export type Turn =
  | { kind: 'work'; unit: Unit }
  | { kind: 'wait'; reason: string }
  | { kind: 'end'; failed: string[] };

export type TeamOptions = { board: Board; agent: string; charter: Charter };

export class Team {
  readonly agent: string;
  readonly units: Unit[];
  private readonly board: Board;
  private readonly held = new Set<string>(); // unit ids this agent ever held
  private posted = false;
  /** Claims of tasks that lost a race, for the report. */
  refusedClaims = 0;

  constructor(o: TeamOptions) {
    this.board = o.board; this.agent = o.agent; this.units = unitsOf(o.charter);
  }

  /** Whether a goal belongs to a unit this agent held (its final checks are this agent's to settle). */
  owns(goalId: string): boolean {
    return this.units.some((u) => this.held.has(u.id) && containsId(u.goal, goalId));
  }

  /**
   * What this agent does now. Marks a unit it finished as done (and gives back its claims), keeps the unit it holds, or takes the next
   * one it may; otherwise waits, or ends when nothing is left (failed lists the units that failed).
   */
  async assign(results: Results): Promise<Turn> {
    if (!this.posted) { for (const u of this.units) await this.board.ensureTask(unitText(u), 'team'); this.posted = true; }
    let tasks = await this.board.allTasks(this.agent);
    const mine = tasks.filter((t) => t.state === 'claimed' && t.agent === this.agent);
    for (const t of mine) {
      const u = unitOfTask(t, this.units);
      if (!u) continue;
      this.held.add(u.id);
      if (results.get(u.id)?.status === 'done') {
        await this.board.complete(t.id, this.agent, 'done', 'its goals hold');
        for (const c of await this.board.myClaims(this.agent)) await this.board.release(this.agent, c.id);
      } else return { kind: 'work', unit: u };
    }
    tasks = await this.board.allTasks(this.agent);
    const state = (u: Unit) => tasks.find((t) => t.goal === unitText(u));
    const done = (u: Unit) => state(u)?.state === 'done' || results.get(u.id)?.status === 'done';
    for (const u of this.units) {
      const t = state(u);
      if (!t || t.state !== 'open') continue;
      if (!u.building && !this.units.slice(0, this.units.indexOf(u)).every(done)) continue;
      const r = await this.board.claimTask(t.id, this.agent);
      if (!r.ok) { this.refusedClaims++; continue; }
      this.held.add(u.id);
      return { kind: 'work', unit: u };
    }
    const failed = this.units.filter((u) => state(u)?.state === 'failed').map((u) => u.id);
    if (this.units.every((u) => done(u) || state(u)?.state === 'failed')) return { kind: 'end', failed };
    // Nobody is working and nothing may be taken: what is left waits for a unit that failed, so it can never open.
    if (!this.units.some((u) => state(u)?.state === 'claimed')) return { kind: 'end', failed: [...failed, ...this.units.filter((u) => !done(u) && state(u)?.state === 'open').map((u) => u.id)] };
    const who = this.units.filter((u) => !done(u) && state(u)?.state === 'claimed').map((u) => `${u.id} (${state(u)!.agent})`);
    return { kind: 'wait', reason: who.length ? `waiting for ${who.join(', ')}` : 'waiting for earlier units to be done' };
  }

  /** The unit failed for this agent: marked failed (the partner does not repeat it) and its claims are given back. */
  async fail(unit: Unit, reason: string): Promise<void> {
    const t = (await this.board.allTasks(this.agent)).find((x) => x.goal === unitText(unit) && x.state === 'claimed' && x.agent === this.agent);
    if (t) await this.board.complete(t.id, this.agent, 'failed', reason);
    for (const c of await this.board.myClaims(this.agent)) await this.board.release(this.agent, c.id);
  }

  /** Lines for the task prompt: who holds what, and the rules that matter to this unit. */
  async promptLines(unit: Unit): Promise<string[]> {
    const tasks = await this.board.allTasks(this.agent);
    const others = this.units.filter((u) => u.id !== unit.id).map((u) => {
      const t = tasks.find((x) => x.goal === unitText(u));
      return `${u.id} ${t?.state === 'done' ? 'done' : t?.state === 'claimed' ? `held by ${t.agent}` : t?.state === 'failed' ? 'failed' : 'open'}`;
    });
    return [
      `Team: you are ${this.agent}; another agent builds the same base with you. You hold the part "${unit.id}" and only do its goals; claim the area you build in (board_claim_area) before placing anything. Parts: ${others.join('; ')}.`,
      `Machines you did not place belong to the partner: do not move, mine or take from them. A goal that counts machines counts the whole team's, so look at the partner's too, but do not build what the partner's part already covers.`,
    ];
  }
}

const containsId = (g: Goal, id: string): boolean => g.id === id || (g.children ?? []).some((c) => containsId(c, id));

/**
 * A view of Memory that shows only the machines this agent placed (a hover fact counts when a placement of the same name stands within
 * one tile). Used by fuel upkeep. Everything else (inventory, around, map) is as in Memory.
 */
export function ownView(memory: Memory): Memory {
  const placed = (now: { tick: number; wall: number }) => memory.keys('placed').map((k) => memory.recall<{ name: string; position: Pos }>('placed', k, now)?.value).filter((v): v is { name: string; position: Pos } => !!v);
  const view = Object.create(memory) as Memory;
  const mineKey = (key: string): boolean => {
    const h = memory.recall<{ name?: string; position?: Pos }>('at', key, { tick: 0, wall: 0 })?.value;
    return !!h?.position && placed({ tick: 0, wall: 0 }).some((p) => p.name === h.name && Math.hypot(p.position.x - h.position!.x, p.position.y - h.position!.y) < 1);
  };
  view.keys = (kind: string) => (kind === 'at' ? memory.keys('at').filter(mineKey) : memory.keys(kind));
  return view;
}

/** Whether an entity at this place is one this agent placed. */
export function placedByMe(memory: Memory): (name: string, position: Pos) => boolean {
  return (name, position) => memory.keys('placed').some((k) => {
    const v = memory.recall<{ name: string; position: Pos }>('placed', k, { tick: 0, wall: 0 })?.value;
    return !!v && v.name === name && Math.hypot(v.position.x - position.x, v.position.y - position.y) < 1;
  });
}
