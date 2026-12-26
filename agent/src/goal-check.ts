// Whether an order that is reported done has reached the number it names as its goal (goal-rate.ts): the production window over that time is looked
// at once, as look_production does it, and compared. No model is asked. board.ts decides with it whether the order closes.
import { loadGameData } from '../../rig/src/gamedata.ts';
import { HOME } from '../../rig/src/place.ts';
import { frameFor, type Frame, type ProductionRow, type ProductionView } from '../../rig/src/production.ts';
import type { Board } from './board.ts';
import { goalRates, type GoalRate } from './goal-rate.ts';
import type { Hands } from './tools.ts';

/** One number of the goal beside what the window showed. */
export type NumberSeen = Pick<GoalRate, 'item' | 'flow'> & { now: number; wanted: number };
/** short: at least one number is below the goal; unread: nobody could tell. said: in words, for the report and the answer. */
export type NumberCheck = { state: 'reached' | 'short' | 'unread'; said: string; planet?: string; frame?: Frame; numbers?: NumberSeen[] };
/** The production window over a frame, on the surface the agent is on; or why it cannot be read. */
export type ShowProduction = (frame: Frame) => Promise<{ planet: string; rows: ProductionRow[] } | { why: string }>;

const round = (n: number): number => Math.round(n * 10) / 10;
const numberText = (n: NumberSeen): string => `${n.now} of ${n.wanted} ${n.item} a minute ${n.flow}`;
const unread = (why: string): NumberCheck => ({ state: 'unread', said: why });

/** home: the surface the order is for when its goal names none. Undefined: the order names no number, so there is nothing to check. */
export async function checkGoal(order: string, home: string, show: ShowProduction): Promise<NumberCheck | undefined> {
  const rates = goalRates(order);
  if (!rates) return unread('the number of its goal cannot be read for certain');
  if (!rates.length) return undefined;
  if (rates.some((r) => r.flow === 'arriving')) return unread('no window shows what arrives');
  const { recipes } = loadGameData(), made = new Set(Object.values(recipes).flatMap((r) => r.results.filter((p) => !p.fluid).map((p) => p.name))), RAW = /^(?:coal|stone|calcite|wood|[a-z]+-ore)$/;
  const items = rates.map((r) => ({ ...r, item: [r.item, r.item.replace(/s$/, '')].find((i) => made.has(i) || RAW.test(i)) })), other = items.findIndex((r) => !r.item);
  if (other >= 0) return unread(`the production window has no item ${rates[other]!.item}`);
  const planet = rates[0]!.planet ?? home, frame = frameFor(Math.max(10, ...rates.map((r) => r.minutes))) ?? '1h';
  let seen: Awaited<ReturnType<ShowProduction>>;
  try { seen = await show(frame); } catch (e) { seen = { why: (e as Error).message }; }
  if ('why' in seen) return unread(`the production window could not be read: ${seen.why.slice(0, 100)}`);
  if (seen.planet !== planet) return unread(`its number is of ${planet}, the agent is on ${seen.planet}`);
  const { rows } = seen, numbers = items.map((r): NumberSeen => { const row = rows.find((x) => x.item === r.item); return { item: r.item!, flow: r.flow, now: round((r.flow === 'used' ? row?.consumed : row?.produced) ?? 0), wanted: r.perMinute }; });
  return { state: numbers.every((n) => n.now >= n.wanted) ? 'reached' : 'short', said: `${numbers.map(numberText).join(' and ')} on ${planet} (${frame} window)`, planet, frame, numbers };
}

/** A look this young (ticks) is not made again: a report repeated at once costs no second gesture. */
const SAME_LOOK = 3600;
/** The window as the agent's own hands show it. */
export const productionOf = (h: Pick<Hands, 'self' | 'looks'>): ShowProduction => async (frame) => {
  const { surface, tick } = await h.self(), known = h.looks.memory?.recall<ProductionView>(`production_${frame}`, 'me', { tick, wall: Date.now() });
  if (known && !known.invalid && known.ageTicks <= SAME_LOOK) return { planet: surface, rows: known.value.rows };
  const r = await h.looks.production(frame, { refresh: true });
  if (!r.ok) return { why: r.reason };
  return (await h.self()).surface === surface ? { planet: surface, rows: r.value.rows } : { why: 'the agent left the surface' };
};

/** The number of one order of the board, for its report. busy: an attack is on, so no window is opened: it throws, and the order stays open with the word as a note. */
export async function checkOrder(board: Pick<Board, 'read'>, id: string, show: ShowProduction, busy?: () => Promise<boolean>): Promise<NumberCheck | undefined> {
  const p = board.read().find((x) => x.id === id && x.closedAt === undefined);
  if (p && goalRates(p.text)?.length && await busy?.()) throw new Error('an attack is on: the number is looked at with the next report');
  return p && checkGoal(p.text, p.surface ?? HOME, show);
}
