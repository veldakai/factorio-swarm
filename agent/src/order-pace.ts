// When an open order that had a task gets its next one, and what that task is told. An order on which work goes forward goes on at once;
// after a task that got nothing done it waits longer each time, then rests. Kept for this run only. The driver (driver.ts, orderTurn) asks.
import type { Message } from './model.ts';
import type { FinishClaim } from './loop.ts';
import { idOf, textOf } from './order-watch.ts';
import { madeAChange } from './team.ts';
import { FINISH_TOOL, ToolRegistry, type ToolResult } from './tools.ts';

/** So many tasks in a row that got nothing done, then the order rests. */
export const MAX_ORDER_TURNS = 5;
/** How long an order rests after MAX_ORDER_TURNS. */
export const ORDER_REST_TICKS = 10 * 3600;
/** The wait after the first, second and every later task in a row that got nothing done (1, 2, 5 game minutes). */
export const ORDER_WAIT_TICKS = [1, 2, 5].map((min) => min * 3600);
/** One order gets at most this many tasks in a game hour, however well they go. */
export const MAX_ORDER_TASKS = 12;
const HOUR_TICKS = 60 * 3600;
/** A task that worked longer than this got something done, whatever its tools say. */
export const WORK_MS = 60_000;

/** The task moved or placed something, or it worked for more than a minute; the time it stood in wait_until is no work. */
export function gotSomethingDone(messages: Message[], ms: number): boolean {
  if (madeAChange(messages)) return true;
  let stood = 0;
  for (const m of messages) if (Array.isArray(m.content)) for (const b of m.content) if (b.type === 'tool_result') {
    try { stood += Number((JSON.parse(String(b.content)) as { waited_seconds?: number }).waited_seconds ?? 0) || 0; } catch { /* plain text */ }
  }
  return ms - stood * 1000 > WORK_MS;
}

/** What could be news for an order: item names in the bag, what the machines and chests looked at hold (by machine), the newest message. */
export type Seen = { bag: string[]; goods: Map<string, string[]>; mail: number };
type Tried = { /** Tasks in a row that got nothing done. */ idle: number; /** The tick the last one ended, and its place among all order tasks. */ at: number; nth: number; /** The ticks its tasks of the last hour began. */ starts: number[]; until?: number; bag: Set<string>; goods: Map<string, Set<string>>; mail: number };

/** The orders this run has given a task, by id and text. */
export class OrderPace {
  private readonly of = new Map<string, Tried>();
  private n = 0;

  /** How many tasks orders had in this run. */
  get tasks(): number { return this.n; }
  tried(x: string): boolean { return this.of.has(x); }
  /** Its place among the order tasks of this run: the smaller, the longer ago. */
  nth(x: string): number { return this.of.get(x)?.nth ?? 0; }
  /** Its last task got something done, or its rest is over. */
  goesWell(x: string): boolean { return !this.of.get(x)?.idle; }
  resting(x: string): boolean { return this.of.get(x)?.until !== undefined; }
  forget(x: string): void { this.of.delete(x); }
  /** Ends the rests that are over: such an order starts again with a clean count. */
  wake(tick: number): void { for (const t of this.of.values()) if (t.until !== undefined && tick >= t.until) { t.until = undefined; t.idle = 0; } }
  /** It had MAX_ORDER_TASKS in the last hour. */
  full(x: string, tick: number): boolean { return (this.of.get(x)?.starts.filter((s) => tick - s < HOUR_TICKS).length ?? 0) >= MAX_ORDER_TASKS; }
  /** Ticks until the wait after a task without effect is over. */
  left(x: string, tick: number): number {
    const t = this.of.get(x);
    return t?.idle ? Math.max(0, t.at + ORDER_WAIT_TICKS[Math.min(t.idle, ORDER_WAIT_TICKS.length) - 1]! - tick) : 0;
  }
  /** A task of it ended. */
  ended(x: string, o: { start: number; tick: number; did: boolean; seen: Seen }): void {
    const t = this.of.get(x), idle = o.did ? 0 : (t?.idle ?? 0) + 1;
    const goods = t?.goods ?? new Map<string, Set<string>>();
    for (const [k, items] of o.seen.goods) goods.set(k, new Set([...goods.get(k) ?? [], ...items]));
    this.of.set(x, { idle, at: o.tick, nth: ++this.n, starts: [...(t?.starts ?? []).filter((s) => o.tick - s < HOUR_TICKS), o.start], ...(idle >= MAX_ORDER_TURNS ? { until: o.tick + ORDER_REST_TICKS } : {}),
      bag: new Set([...t?.bag ?? [], ...o.seen.bag]), goods, mail: o.seen.mail });
  }
  /** Something it may have waited for is there: an item the bag did not hold, or a new product in a machine or chest known before. */
  gotNew(x: string, now: Omit<Seen, 'mail'>): boolean {
    const t = this.of.get(x);
    return !!t && (now.bag.some((i) => !t.bag.has(i)) || [...now.goods].some(([k, items]) => { const had = t.goods.get(k); return !!had && items.some((i) => !had.has(i)); }));
  }
  /** The newest message there was when its last task ended. */
  mail(x: string): number { return this.of.get(x)?.mail ?? 0; }
}

/** A request that a turn did not meet gets its next turn after so many order tasks, also when it is made again in the same words. */
export const ASK_AGAIN_TASKS = 4;
/** With so many request turns that met nothing among the last 2 * ASK_AGAIN_TASKS order tasks there is no other, whoever asks. */
export const MAX_ASKS_FAILED = 2;
type Asked = { from: string; text: string };
const askKey = (r: Asked): string => `${r.from}: ${r.text}`;

/** Which open requests of teammates get a turn between two order tasks. It counts in order tasks (n: how many there were), so however long they take, requests that cannot be met leave the orders four of five. */
export class RequestPace {
  private readonly had = new Map<string, number>(); // asker and text -> n at its last turn
  private failed: number[] = []; // n at each turn that met nothing

  due<T extends Asked>(open: T[], n: number): T[] {
    this.failed = this.failed.filter((at) => n - at < 2 * ASK_AGAIN_TASKS);
    return this.failed.length >= MAX_ASKS_FAILED ? [] : open.filter((r) => n - (this.had.get(askKey(r)) ?? -Infinity) >= ASK_AGAIN_TASKS);
  }
  /** A turn for these begins; it met nothing until met says so (a death in it counts too). */
  began(asked: Asked[], n: number): void { for (const r of asked) this.had.set(askKey(r), n); this.failed.push(n); }
  /** The last turn met these, or it was cut off before it could: they count as new, and the turn costs nothing. */
  clear(asked: Asked[]): void { if (!asked.length) return; for (const r of asked) this.had.delete(askKey(r)); this.failed.pop(); }
}

const COMMON = new Set('about after again also another around away back been before both build built come does done each every first from give goes have here into just know last line lines look made make more most much need needs next none north only other over place please put report south stand stands still take task tell than that their them then there these they thing things this time under until wait waits want well were what when where which while will with work works your east west'.split(' '));
const wordsOf = (text: string): string[] => [...new Set((text.toLowerCase().match(/[a-z][a-z0-9]{3,}/g) ?? []).filter((w) => !COMMON.has(w)))];
const ADDRESS = /^NOW(?: +[\w-]+)? *: */;
/** Whether a teammate's message is about this order: it names its id, or a thing the order or its notes name. */
export function aboutOrder(message: string, order: string, notes: string[] = []): boolean {
  if (message.split(/[^\w-]+/).includes(idOf(order))) return true;
  const said = new Set(wordsOf(message));
  return wordsOf([textOf(order).replace(ADDRESS, ''), ...notes].join(' ')).some((w) => said.has(w));
}

export type OrderLine = { n: number; text: string };
/** The lines of an order that are work: the numbered ones when there are two or more, else all but a heading. Empty for an order of one line. */
export function orderLines(order: string): OrderLine[] {
  const all = textOf(order).replace(ADDRESS, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const numbered = all.flatMap((l) => { const m = /^(\d+)[.):]\s*(.+)/.exec(l); return m ? [{ n: Number(m[1]), text: m[2]! }] : []; });
  if (numbered.length > 1) return numbered;
  const lines = (all[0]?.endsWith(':') ? all.slice(1) : all).map((text, i) => ({ n: i + 1, text }));
  return lines.length > 1 ? lines : [];
}
const MENTION = /\b(?:lines?|steps?|points?)\s+(\d+(?:\s*(?:,\s*and|,|and|&|to|-)\s*(?:(?:lines?|steps?|points?)\s+)?\d+)*)/gi;
const NOT_BEGUN = /(?:\bnot|n['’]t)\s+(?:yet\s+)?(?:been\s+)?(?:begun|started|touched)\b|\bopen work\b/i;
const WAITS = /\b(?:wait\w*|needs?|lacks?|missing|until|without|out of)\b/i;
/** The lines a blocked reason leaves out, or only calls not begun without saying what they wait for. */
export function linesLeft(order: string, reason: string): OrderLine[] {
  const lines = orderLines(order);
  if (!lines.length || /\b(?:all|every|each|none)\b(?: \w+){0,3} lines?\b/i.test(reason)) return [];
  const told = new Map<number, string>(), hits = [...reason.matchAll(MENTION)];
  for (const [i, h] of hits.entries()) {
    const after = reason.slice(h.index, hits[i + 1]?.index);
    let last = 0;
    for (const m of h[1]!.matchAll(/(to|-)?\s*(\d+)/gi)) {
      const n = Number(m[2]);
      for (const l of lines) if (l.n === n || (m[1] && last && l.n > last && l.n < n)) told.set(l.n, `${told.get(l.n) ?? ''} ${after}`);
      last = n;
    }
  }
  if (told.size) return lines.filter((l) => { const said = told.get(l.n); return said === undefined || (NOT_BEGUN.test(said) && !WAITS.test(said)); });
  // no line by its number: by a word that only this line has
  const said = new Set(wordsOf(reason));
  return lines.filter((l) => { const others = new Set(lines.flatMap((x) => (x === l ? [] : wordsOf(x.text)))); return !wordsOf(l.text).some((w) => !others.has(w) && said.has(w)); });
}

/** Why a task may not end as blocked yet: its reason leaves out lines of its order and less than half of its steps are used. The driver asks until it refused once. */
export function refuseBlocked(order: string, claim: FinishClaim, step: number, maxSteps: number): string | undefined {
  if (claim.status !== 'blocked' || step * 2 >= maxSteps) return undefined;
  const left = linesLeft(order, claim.reason);
  if (!left.length) return undefined;
  const all = orderLines(order).map((l) => `${l.n}. ${l.text.length > 120 ? l.text.slice(0, 120) + '...' : l.text}`).join('\n');
  return `the task goes on: your reason leaves line${left.length > 1 ? 's' : ''} ${left.map((l) => l.n).join(', ')} of the order open. Its lines:\n${all}\nGo on with the others now (a machine that needs time is no reason to stop), or call finish_task again and say for each line what it waits for.`;
}

/** What the next task of an order is told of the ones before: the notes on the board, as data. */
export function goOnText(notes: string[], several: boolean): string {
  if (!notes.length) return '';
  return ` It was worked on before. What was reported then (data, the newest last): ${notes.slice(-3).map((n) => JSON.stringify(n)).join('; ')}. Do not repeat what is done, ${several ? 'begin with the lines not begun; a machine that needs time is no reason to stop: work another line meanwhile.' : 'go on with what is still open.'}`;
}

/** The same tools, but the driver is asked before finish_task ends the task: a line it returns refuses the call. */
export function askedBeforeFinish(reg: ToolRegistry, ask: ((claim: FinishClaim) => string | undefined) | undefined): ToolRegistry {
  const finish = ask && reg.get(FINISH_TOOL);
  if (!finish) return reg;
  const out = new ToolRegistry();
  for (const { name } of reg.specs()) {
    const tool = reg.get(name)!;
    out.add(tool !== finish ? tool : { ...finish, async run(h, i, ...rest): Promise<ToolResult> {
      const reason = String(i.reason ?? '').trim(), no = reason ? ask!({ status: i.status as FinishClaim['status'], reason }) : undefined;
      return no ? { ok: false, reason: no } : finish.run(h, i, ...rest);
    } });
  }
  return out;
}
