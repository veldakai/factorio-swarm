// The only place the agent waits. One wait polls every interval for what may end it, lets the fuel upkeep work in between, and writes one
// span with its reason from start to end, so the idle time in a trace is the time the character really stood.
import type { Attrs, Span, Tracer } from './trace.ts';

/** Seconds between two polls. */
export const POLL_MS = 5000;
/** One wait lasts at most this long; then the caller looks at everything again (a teammate that went silent, for example, wakes nobody). The model back-off alone is longer. */
export const MAX_WAIT_MS = 30_000;
/** So many waits in a row may be ended by the same cause before they began; the next one stands for a poll first. */
export const MAX_AT_ONCE = 3;

/** killed: the run is over. chat: a person wrote. board: a teammate did something. world: a goal reads otherwise or something runs low. due: the caller's own condition. time: maxMs is over. */
export type WakeCause = 'killed' | 'chat' | 'board' | 'world' | 'due' | 'time';
export type WaitOptions = {
  /** What the wait is for: it goes on the span. */
  reason: string;
  maxMs: number;
  /** due alone needs the function below. */
  wakeOn: ('chat' | 'board' | 'world')[];
  /** Something is due: a retry, a game time, a free turn. */
  due?: () => boolean | Promise<boolean>;
  /** The ids of the blocked goals this wait is for: it is then a stuck_wait span. */
  blocked?: string[];
};
export type Waited = { woke: WakeCause; /** Time stood, in whole polls: a paused process does not count. */ ms: number };

export type WaiterDeps = {
  tracer: Tracer;
  /** The span of the run. */
  parent: Span;
  killed: () => boolean;
  /** The fuel upkeep between two polls. */
  upkeep: () => Promise<unknown>;
  chat?: () => Promise<boolean>;
  /** What the board and the goals look like now: a wait ends when the text is another one than at its start. */
  board?: () => Promise<string>;
  world?: () => Promise<string>;
  /** Test seams: the sleep, and the milliseconds it is given. */
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
};

export class Waiter {
  /** Time stood since the last model turn. */
  stood = 0;
  private readonly d: WaiterDeps;
  private atOnce: { cause?: WakeCause; n: number } = { n: 0 };
  constructor(d: WaiterDeps) { this.d = d; }

  async waitFor(o: WaitOptions): Promise<Waited> {
    const { d } = this, start: Partial<Record<'board' | 'world', string>> = {};
    const changed = async (what: 'board' | 'world'): Promise<boolean> => {
      if (!o.wakeOn.includes(what)) return false;
      const now = await d[what]?.().catch(() => undefined); // unreadable now: no change
      if (now === undefined) return false;
      start[what] ??= now;
      return now !== start[what];
    };
    const cause = async (ms: number): Promise<WakeCause | undefined> => {
      if (d.killed()) return 'killed';
      if (o.wakeOn.includes('chat') && await d.chat?.().catch(() => false)) return 'chat';
      if (await changed('board')) return 'board';
      if (await changed('world')) return 'world';
      if (await o.due?.()) return 'due';
      return ms >= o.maxMs ? 'time' : undefined;
    };
    let ms = 0, span: Span | undefined;
    for (;;) {
      const woke = await cause(ms);
      if (woke && (ms > 0 || this.mayReturnAtOnce(woke))) {
        span?.setAttributes({ 'swarm.wait_woke': woke, ...(o.blocked ? {} : { 'swarm.team_wait_ms_total': this.stood }) });
        span?.end();
        return { woke, ms };
      }
      span ??= this.open(o);
      await d.upkeep();
      if (!d.killed()) await (d.sleep ?? ((t) => new Promise<void>((r) => setTimeout(r, t))))(d.pollMs ?? POLL_MS);
      ms += POLL_MS;
      this.stood += POLL_MS;
      this.atOnce = { n: 0 };
    }
  }

  /** The guard against spinning: a caller that is woken by the same thing again and again, and cannot settle it, stands for a poll after MAX_AT_ONCE times. */
  private mayReturnAtOnce(cause: WakeCause): boolean {
    if (cause === 'killed') return true;
    this.atOnce = this.atOnce.cause === cause ? { cause, n: this.atOnce.n + 1 } : { cause, n: 1 };
    return this.atOnce.n <= MAX_AT_ONCE;
  }

  private open(o: WaitOptions): Span {
    const attributes: Attrs = o.blocked ? { 'swarm.wait_reason': o.reason.slice(0, 500), 'swarm.wait_for': o.blocked.join(',') } : { 'swarm.team_wait_reason': o.reason.slice(0, 500) };
    return this.d.tracer.startSpan(o.blocked ? 'stuck_wait' : 'team_wait', { parent: this.d.parent, attributes });
  }
}
