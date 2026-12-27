// Two models for one agent: the everyday one, and a stronger one for the tasks where precision pays (an order of the owner's side, a goal
// that failed before). The stronger one has its own hourly limit; when that is used up or a call to it fails, the everyday model answers the
// same request, so a task never stops for it.
import type { Budget } from './budget.ts';
import { costUsd } from './budget.ts';
import { ModelError, type Model, type ModelRequest, type ModelResponse } from './model.ts';
import { HARD_STARTS, TRIED_BEFORE, URGENT_ORDER } from './order-texts.ts';
import { urgentOrder } from './order-watch.ts';
import type { Pace } from '../../rig/src/plan-limit.ts';

/** The stronger model is left alone this long after a call to it failed. */
export const REST_MS = 10 * 60_000;
/** The goal texts that get the stronger model (order-texts.ts): they carry an order, or the goal was tried and failed. */
const HARD = new RegExp(`^(?:${HARD_STARTS.join('|')})`, 'm');

/** At level 1 these still get the stronger model: a failed goal, an urgent order, and an order in the owner's own words (its id in owners). */
const TRIED = new RegExp(`^(?:${TRIED_BEFORE}|${URGENT_ORDER})`, 'm');
const counts = (goal: string, owners: ReadonlySet<string>): boolean => TRIED.test(goal)
  || goal.split('\n').filter((l) => HARD.test(l)).some((l) => [...l.matchAll(/"(\w+): (NOW[^"]*)/g)].some(([, id, text]) => owners.has(id!) || urgentOrder(`${id}: ${text}`)));

export class TwoModels implements Model {
  /** How the plan is being used (plan-limit.ts paceOf), as it stood when this task began. */
  pace: Pick<Pace, 'level' | 'reason'> = { level: 0, reason: '' };
  private readonly paceNow?: () => Pick<Pace, 'level' | 'reason'>;
  private readonly makeLow?: () => Model;
  private low?: Model;
  private strongOn = false;
  private restUntil = 0;
  private readonly every: Model;
  private readonly strong: Model;
  private readonly budget: Budget;
  private readonly now: () => number;

  /** low: the everyday model at low effort, made at the first task of level 2. */
  constructor(o: { every: Model; strong: Model; budget: Budget; now?: () => number; pace?: () => Pick<Pace, 'level' | 'reason'>; low?: () => Model }) {
    this.paceNow = o.pace;
    this.makeLow = o.low;
    this.every = o.every;
    this.strong = o.strong;
    this.budget = o.budget;
    this.now = o.now ?? Date.now;
  }

  private useStrong(): boolean { return this.strongOn && this.now() >= this.restUntil && this.budget.check().ok; }
  private usual(): Model { return this.pace.level === 2 && this.makeLow ? (this.low ??= this.makeLow()) : this.every; }
  get id(): string { return this.useStrong() ? this.strong.id : this.every.id; }

  /** Called with the goal text before every task, the only time the pace level changes. owners: ids of the open orders in the owner's own words. */
  begin(goal: string, owners: ReadonlySet<string> = new Set()): void {
    this.pace = this.paceNow?.() ?? { level: 0, reason: '' };
    this.strongOn = HARD.test(goal) && (this.pace.level === 0 || (this.pace.level === 1 && counts(goal, owners)));
  }

  async call(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
    if (!this.useStrong()) return this.usual().call(req, signal);
    try {
      const r = await this.strong.call(req, signal);
      this.budget.spend(costUsd(r.model || this.strong.id, r.usage));
      return r;
    } catch (e) {
      if (signal.aborted || (e instanceof ModelError && e.kind === 'aborted')) throw e;
      this.restUntil = this.now() + REST_MS;
      console.error(`the stronger model ${this.strong.id} failed (${(e as Error).message.slice(0, 200)}): ${this.every.id} goes on, next try in ${REST_MS / 60_000} minutes`);
      return this.usual().call(req, signal);
    }
  }
}
