// What of the board fits into one tool result and into the text of a turn: long lists are cut to a character budget, and a line says
// how many were left out. Plans come first: orders to the reader, then general plans (newest first), then orders to others.
import type { Plan } from './board.ts';

/** board_list stays about this long in all; the loop refuses nothing under 12,000. */
export const LIST_CHARS = 8000;
/** The plans in the board text of one turn. */
export const PLAN_TEXT_CHARS = 2500;
const OTHER_ORDERS_CHARS = 600;
const OTHER_ORDER_CUT = 60;

const size = (v: unknown) => JSON.stringify(v).length + 1;
const total = (list: unknown[]) => list.reduce<number>((n, v) => n + size(v), 0);

/** The first entries of a list that fit into chars, then a line for the rest. */
export function fit<T>(list: T[], chars: number, what: string): (T | string)[] {
  let used = 0, n = 0;
  while (n < list.length && used + size(list[n]) <= chars) used += size(list[n++]);
  return n === list.length ? list : [...list.slice(0, n), `${list.length - n} ${what} left out`];
}

/** Whom an order is for ('' for all), undefined for a general plan. */
type To = (p: Plan) => string | undefined;

function sorted(plans: Plan[], agent: string, to: To) {
  const own: Plan[] = [], general: Plan[] = [], others: Plan[] = [];
  for (const p of [...plans].reverse()) {
    const t = to(p);
    (t === undefined ? general : !t || t === agent ? own : others).push(p);
  }
  return { own, general, others };
}

/** Every plan in full, in reading order (board_list). */
export function allPlans(plans: Plan[], agent: string, to: To, line: (p: Plan) => string): string[] {
  const s = sorted(plans, agent, to);
  return [...s.own, ...s.general, ...s.others].map(line);
}

/** The plans for the text of a turn, within PLAN_TEXT_CHARS. Orders to the reader are never left out. */
export function turnPlans(plans: Plan[], agent: string, to: To, line: (p: Plan) => string): string[] {
  const s = sorted(plans, agent, to);
  const own = s.own.map(line);
  const short = (p: Plan) => line({ ...p, rect: undefined, notes: undefined, text: p.text.length > OTHER_ORDER_CUT || p.text.includes('\n') ? p.text.split('\n')[0].slice(0, OTHER_ORDER_CUT) + '...' : p.text });
  const others = fit(s.others.map(short), OTHER_ORDERS_CHARS, 'more orders to others');
  return [...own, ...fit(s.general.map(line), PLAN_TEXT_CHARS - total(own) - total(others), 'older plans (board_list shows them)'), ...others];
}

/**
 * The lists of board_list. Plans and own tasks are whole. Each other list gets what is left of LIST_CHARS up to its share, and never less than
 * its floor; the messages (newest first) get the rest.
 */
export function listView<T, C, R, M>(v: { plans: string[]; own: T[]; open: T[]; claims: C[]; requests: R[]; rebuild: string[]; messages: M[] }) {
  let used = total(v.plans) + total(v.own);
  const take = <X>(list: X[], share: number, floor: number, what: string) => {
    const out = fit(list, Math.max(floor, Math.min(share, LIST_CHARS - used)), what);
    used += total(out);
    return out;
  };
  const open = take(v.open, 2000, 800, 'more open tasks');
  const claims = take(v.claims, 1200, 400, 'more claims');
  const requests = take([...v.requests].reverse(), 1500, 600, 'older requests');
  const to_rebuild = take(v.rebuild, 1000, 300, 'more places to rebuild');
  const messages = take([...v.messages].reverse(), LIST_CHARS, 1200, 'older messages');
  return { plans: v.plans, tasks: [...v.own, ...open], claims, requests, to_rebuild, messages };
}
