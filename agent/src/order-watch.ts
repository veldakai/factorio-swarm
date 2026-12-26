// Whether the running task is to end because of the owner's orders: its own order was withdrawn or changed, a new order came for a
// task that is no order task, or an urgent one for an order task. Orders are "ID: text" strings and are compared by text, so a repost
// is no change and one order never stops twice. Nothing is stopped while there is a fight, except that a running fight call ends for a new
// URGENT order.
import { headline } from './board.ts';

export const textOf = (order: string): string => order.slice(order.indexOf(':') + 2);
export const idOf = (order: string): string => order.slice(0, order.indexOf(':'));
/** An order whose own text starts with URGENT or POWER also stops the task of another order. */
export const urgentOrder = (order: string): boolean => /^NOW(?: +[\w-]+)? *: *(URGENT|POWER)\b/.test(textOf(order));

/** Whether a line of orderWatch tells of such an order. */
export const saysUrgent = (line: string): boolean => /^An urgent order\b/.test(line) || /^A new order [^"]*"(?:[^":]+: )?NOW(?: +[\w-]+)? *: *(URGENT|POWER)\b/.test(line);

const URGENT = /^NOW(?: +[\w-]+)? *: *URGENT\b/;

/** The open orders this run has already put before the model or stopped a task for, by text. */
export class KnownOrders {
  private readonly texts = new Set<string>();
  add(order: string): void { this.texts.add(textOf(order)); }
  has(order: string): boolean { return this.texts.has(textOf(order)); }
  /** Forgets every text that is no longer open: the same order posted again after that is a new one. */
  keep(open: string[]): void {
    const texts = new Set(open.map(textOf));
    for (const t of this.texts) if (!texts.has(t)) this.texts.delete(t);
  }
}

export type OrderWatchOptions = {
  /** Every order posted for this agent, reported ones too. */
  posted: () => Promise<string[]>;
  /** The orders still open for this agent: only these can be new ones. Default: posted. */
  open?: () => Promise<string[]>;
  known: KnownOrders;
  /** The order the task is for; absent for every other task. */
  own?: string;
  fighting?: () => boolean;
  /** Only a new URGENT order ends this task; a plain one waits for the next (the combat role's attack). */
  urgentOnly?: boolean;
  /** An open order that has had no task yet and would get one now. With own it lets the task's timed wait be asked about (idle). */
  untried?: (order: string) => Promise<boolean>;
};

/** Asked often while a task runs: the one line the model is to hear once the task has to end, else nothing. It stays the same from then on.
 *  inFight: asked from a running fight call; only a new URGENT order (not POWER) counts then.
 *  idle: asked for a wait on nothing but time (wait_until seconds or research): an order newer than the task's own that has had no task is
 *  named, plain ones too, once per order; the task goes on. */
export function orderWatch(o: OrderWatchOptions): (inFight?: boolean, idle?: boolean) => Promise<string | undefined> {
  let said: string | undefined;
  const named = new Set<string>();
  const notBegun = async (own: string): Promise<string | undefined> => {
    let open: string[];
    try { open = await (o.open ?? o.posted)(); } catch { return undefined; }
    const at = open.findIndex((x) => textOf(x) === textOf(own));
    if (at < 0) return undefined;
    for (const x of open.slice(at + 1).reverse()) {
      if (named.has(textOf(x)) || !await o.untried!(x)) continue;
      named.add(textOf(x));
      return `A newer order for you is open and not begun: ${JSON.stringify(headline(x))}. Do not wait: begin with it. Call finish_task now (status done if your order ${idOf(own)} is done, else blocked) and you get it next.`;
    }
    return undefined;
  };
  return async (inFight, idle) => {
    if (idle) return o.own && o.untried && !o.fighting?.() ? notBegun(o.own) : undefined;
    if (said || (!inFight && o.fighting?.())) return said;
    let now: string[], open: string[];
    try { now = await o.posted(); open = o.open ? await o.open() : now; } catch { return undefined; } // unreadable now: no change
    const own = o.own;
    if (own && !inFight && !now.some((x) => textOf(x) === textOf(own))) {
      const edited = now.find((x) => idOf(x) === idOf(own));
      return said = edited ? `Your order was changed to: ${JSON.stringify(headline(edited))}. Stop what you did for the old one.` : 'Your order was withdrawn. Stop what you did for it.';
    }
    o.known.keep(open);
    const all = open.filter((x) => !o.known.has(x) && (inFight || o.urgentOnly ? URGENT.test(textOf(x)) && textOf(x) !== textOf(own ?? '') : !own || urgentOrder(x))), fresh = all.findLast(urgentOrder) ?? all[0];
    if (!fresh) return undefined;
    for (const x of all) if (x === fresh || urgentOrder(x)) o.known.add(x); // an older urgent one does not stop the newest one's task
    return said = own || inFight ? `An urgent order came in from the owner's side: ${JSON.stringify(headline(fresh))}. It goes first${own ? `; your order ${idOf(own)} stays open` : ''}.` : `A new order from the owner's side: ${JSON.stringify(headline(fresh))}.`;
  };
}
