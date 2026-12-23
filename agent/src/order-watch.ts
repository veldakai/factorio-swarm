// Whether the running task is to end because of the owner's orders: its own order was withdrawn or changed, a new order came for a
// task that is no order task, or an urgent one for an order task. Orders are "ID: text" strings and are compared by text, so a repost
// is no change and one order never stops twice. Nothing is stopped while there is a fight.
const textOf = (order: string): string => order.slice(order.indexOf(':') + 2);
const idOf = (order: string): string => order.slice(0, order.indexOf(':'));
/** An order whose own text starts with URGENT or POWER also stops the task of another order. */
export const urgentOrder = (order: string): boolean => /^NOW(?: +[\w-]+)? *: *(URGENT|POWER)\b/.test(textOf(order));

/** The orders this run has already put before the model or stopped a task for, by text. */
export class KnownOrders {
  private readonly texts = new Set<string>();
  add(order: string): void { this.texts.add(textOf(order)); }
  has(order: string): boolean { return this.texts.has(textOf(order)); }
}

export type OrderWatchOptions = {
  /** Every order posted for this agent, reported ones too. */
  posted: () => Promise<string[]>;
  known: KnownOrders;
  /** The order the task is for; absent for every other task. */
  own?: string;
  fighting?: () => boolean;
};

/** Asked often while a task runs: the one line the model is to hear once the task has to end, else nothing. It stays the same from then on. */
export function orderWatch(o: OrderWatchOptions): () => Promise<string | undefined> {
  let said: string | undefined;
  return async () => {
    if (said || o.fighting?.()) return said;
    let now: string[];
    try { now = await o.posted(); } catch { return undefined; } // unreadable now: no change
    const own = o.own;
    if (own && !now.some((x) => textOf(x) === textOf(own))) {
      const edited = now.find((x) => idOf(x) === idOf(own));
      return said = edited ? `Your order was changed to: ${JSON.stringify(edited)}. Stop what you did for the old one.` : 'Your order was withdrawn. Stop what you did for it.';
    }
    const fresh = now.find((x) => !o.known.has(x) && (!own || urgentOrder(x)));
    if (!fresh) return undefined;
    o.known.add(fresh);
    return said = own ? `An urgent order came in from the owner's side: ${JSON.stringify(fresh)}. It goes first; your order ${idOf(own)} stays open.` : `A new order from the owner's side: ${JSON.stringify(fresh)}.`;
  };
}
