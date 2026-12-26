// Two models for one agent: the everyday one, and a stronger one for the tasks where precision pays (an order of the owner's side, a goal
// that failed before). The stronger one has its own hourly limit; when that is used up or a call to it fails, the everyday model answers the
// same request, so a task never stops for it.
import type { Budget } from './budget.ts';
import { costUsd } from './budget.ts';
import { ModelError, type Model, type ModelRequest, type ModelResponse } from './model.ts';
import { HARD_STARTS } from './order-texts.ts';

/** The stronger model is left alone this long after a call to it failed. */
export const REST_MS = 10 * 60_000;
/** The goal texts that get the stronger model (order-texts.ts): they carry an order, or the goal was tried and failed. */
const HARD = new RegExp(`^(?:${HARD_STARTS.join('|')})`, 'm');

export class TwoModels implements Model {
  private strongOn = false;
  private restUntil = 0;
  private readonly every: Model;
  private readonly strong: Model;
  private readonly budget: Budget;
  private readonly now: () => number;

  constructor(o: { every: Model; strong: Model; budget: Budget; now?: () => number }) {
    this.every = o.every;
    this.strong = o.strong;
    this.budget = o.budget;
    this.now = o.now ?? Date.now;
  }

  private useStrong(): boolean { return this.strongOn && this.now() >= this.restUntil && this.budget.check().ok; }
  get id(): string { return this.useStrong() ? this.strong.id : this.every.id; }

  /** Called with the goal text before every task. */
  begin(goal: string): void { this.strongOn = HARD.test(goal); }

  async call(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
    if (!this.useStrong()) return this.every.call(req, signal);
    try {
      const r = await this.strong.call(req, signal);
      this.budget.spend(costUsd(r.model || this.strong.id, r.usage));
      return r;
    } catch (e) {
      if (signal.aborted || (e instanceof ModelError && e.kind === 'aborted')) throw e;
      this.restUntil = this.now() + REST_MS;
      console.error(`the stronger model ${this.strong.id} failed (${(e as Error).message.slice(0, 200)}): ${this.every.id} goes on, next try in ${REST_MS / 60_000} minutes`);
      return this.every.call(req, signal);
    }
  }
}
