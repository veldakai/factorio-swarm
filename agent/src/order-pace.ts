// When an open order that had a task gets its next one, and what that task is told. An order on which work goes forward goes on at once;
// after a task that got nothing done it waits longer each time, then rests; something new that its last report said was missing ends
// the wait. After a task that ended as blocked it rests at once: until the thing it named is there, somebody writes of the order, or a time
// that is short while work was done on the order (BLOCK_REST_TICKS), else ORDER_REST_TICKS. Blocked PARK_BLOCKS times in a row for the
// same thing it is parked: it rests PARK_TICKS and then gets one try, sooner when what it waited for comes or a message names it or
// is from the lead to this agent (a changed order is a new one). Kept for this run only. The driver (driver.ts, orderTurn) asks.
import type { Message } from './model.ts';
import { shortNote } from './board.ts';
import type { FinishClaim } from './loop.ts';
import { namedItems } from './chests.ts';
import { idOf, textOf } from './order-watch.ts';
import { MAGAZINES } from './stocks.ts';
import { placesIn } from './store.ts';
import { tellsToTravel } from './passenger-tool.ts';
import { okCalls } from './team.ts';
import { didWork } from './tool-work.ts';
import { FINISH_TOOL, ToolRegistry, type ToolResult } from './tools.ts';

/** So many tasks in a row that got nothing done, then the order rests. */
export const MAX_ORDER_TURNS = 5;
/** How long an order rests after MAX_ORDER_TURNS, and at most after a task that ended as blocked. */
export const ORDER_REST_TICKS = 10 * 3600;
/** The wait after the first, second and every later task in a row that got nothing done (1, 2, 5 game minutes). */
export const ORDER_WAIT_TICKS = [1, 2, 5].map((min) => min * 3600);
/** The rest after a blocked task: the first, and then each further blocked task in a row without work (half a minute, then 2, 5, 10 game minutes). Work does not set it back for the
 *  same reason: from the third blocked task in a row that gives it, the rest is 2, 5, then 10 game minutes whatever the tasks did. */
export const BLOCK_REST_TICKS = [30 * 60, ...ORDER_WAIT_TICKS.slice(1), ORDER_REST_TICKS];
/** Blocked so many times in a row for the same thing, an order is parked. */
export const PARK_BLOCKS = 3;
/** A parked order gets one try after this long. */
export const PARK_TICKS = 3 * ORDER_REST_TICKS;
/** While every order rests after a block, an agent on another planet that just did something there gets its next such turn this long after it, not at the stand-by pace. */
export const REST_WORK_MS = 60_000;
/** A look round that did new work and took at least this long had a job, not a touch-up: the next one follows at once (driver.ts). */
export const REAL_WORK_MS = 20_000;
/** So many look rounds at most follow one another at once; the next keeps the stand-by pace. */
export const MAX_CHAINED_ROUNDS = 3;

/** So near a place the order names, in tiles, is there. */
export const THERE_TILES = 5;

/** While an agent holds an open order of the lead that does not rest after a block, rebuild and bring-back jobs, dry drills and its own ideas together get one turn in
 *  this time. Attacks, chat, turrets and broken lines keep their place; reviews, projects and goals get none (driver.ts, holds). Kept for this run only. */
export const SIDE_EVERY_TICKS = ORDER_REST_TICKS;
export class SideTurns {
  private at: number | undefined;
  due(ordered: boolean, tick: number): boolean { return !ordered || this.at === undefined || tick < this.at /* an older save */ || tick - this.at >= SIDE_EVERY_TICKS; }
  took(ordered: boolean, tick: number): void { this.at = ordered ? tick : undefined; }
}

/** The places an order names as "82.5,59.5" that these calls went to or worked at; walks: only where a walk ended. */
export function placesOf(order: string, messages: Message[], walks = false): string[] {
  const spots = okCalls(messages).filter((c) => !walks || c.name === 'walk_to').map((c) => (c.name === 'walk_to' ? c.out.position as { x: number; y: number } | undefined : undefined) ?? c.input as { x: number; y: number });
  return [...textOf(order).matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(?:y\s*)?(-?\d+(?:\.\d+)?)/g)]
    .filter((m) => spots.some((s) => Math.hypot(Number(s.x) - Number(m[1]), Number(s.y) - Number(m[2])) <= THERE_TILES)).map((m) => `${m[1]},${m[2]}`);
}

/** The task did work with a tool (tool-work.ts), or a walk of it ended at a place its order names where no earlier task of the order was (been). Looks and time are no work. */
export const gotSomethingDone = (messages: Message[], order = '', been: ReadonlySet<string> = new Set()): boolean =>
  didWork(messages) || placesOf(order, messages, true).some((p) => !been.has(p));

/** What could be news for an order: item names in the bag (empty: not looked at), what the machines and chests looked at hold (by machine), the newest message. */
export type Seen = { bag: string[]; goods: Map<string, string[]>; mail: number };
type Tried = { /** Tasks in a row that got nothing done. */ idle: number; /** goes_on tasks in a row without tool work. */ workless?: number; /** The tick the last one ended, and its place among all order tasks. */ at: number; nth: number; until?: number; /** The rest is that after a block. */ blocked?: boolean; /** What the block waited for is there. */ come?: boolean; /** Those with the same one rest and wake together (restWith). */ tie?: number; /** Blocked tasks in a row without work; 0: none since work was done, or since it was set back. */ short: number; /** Blocked tasks in a row, with or without work, that gave the same reason, and the last reason. */ again?: { n: number; why: string }; /** The reason its last task gave for blocked. */ why?: string; /** The rest of that block, for the report on it that now waits for the lead (park). */ rest?: number; /** Its rest is PARK_TICKS. */ parked?: boolean; /** A message has named it since its last task. */ named?: boolean; bag: Set<string>; goods: Map<string, Set<string>>; mail: number; /** What its last report said was missing. */ lacks: string; /** The places it names where a task of it was. */ been: Set<string> };

/** The orders this run has given a task, by id and text. */
export class OrderPace {
  private readonly of = new Map<string, Tried>();
  private n = 0;

  /** How many tasks orders had in this run. */
  get tasks(): number { return this.n; }
  tried(x: string): boolean { return this.of.has(x); }
  /** Its place among the order tasks of this run: the smaller, the longer ago. */
  nth(x: string): number { return this.of.get(x)?.nth ?? 0; }
  /** Its last task got something done, its rest is over, or what it waited for came. */
  goesWell(x: string): boolean { const t = this.of.get(x); return !t?.idle || !!t.come; }
  resting(x: string): boolean { return this.of.get(x)?.until !== undefined; }
  /** It rests because its last task ended as blocked. */
  blocked(x: string): boolean { return this.resting(x) && !!this.of.get(x)!.blocked; }
  /** Its rest is the long one after PARK_BLOCKS blocks for the same thing. */
  parked(x: string): boolean { return !!this.of.get(x)?.parked; }
  /** Some order rests after a block. */
  anyBlocked(): boolean { return [...this.of.keys()].some((x) => this.blocked(x)); }
  forget(x: string): void { this.of.delete(x); }
  /** It does not rest after its block any more: from now on it waits like one whose task got nothing done. */
  unrest(x: string): void { const t = this.of.get(x); if (t?.blocked) { t.until = undefined; delete t.parked; } }
  /** What it waited for is there, or somebody writes of it: it goes on at once, and those that rest with it (restWith). A parked order only after names() found it, or when what it waited for is there (there). */
  come(x: string, there = false): void {
    const { tie, parked, named } = this.of.get(x) ?? {};
    if (parked && !named && !there) return;
    for (const [y, t] of this.of) if (y === x || (tie !== undefined && t.tie === tie && (there || named || !t.parked))) { t.until = undefined; t.come = true; delete t.parked; delete t.named; }
  }
  /** It waits for the same thing as of, which just began to rest: it rests as long and wakes with it. */
  restWith(x: string, of: string): void {
    const t = this.of.get(x), o = this.of.get(of);
    if (t && o?.until !== undefined) Object.assign(t, { blocked: true, come: false, until: o.until, idle: Math.max(1, t.idle), tie: (o.tie ??= o.nth), parked: o.parked });
  }
  /** The lead wrote or gave an order, or the thing it waited for came: the next block rests the shortest time again. */
  restart(x: string): void { const t = this.of.get(x); if (t) { t.short = 0; delete t.again; if (t.workless) t.come = true; } }
  /** It waits because its last task said goes_on and did no work: a message to the agent ends that wait. */
  workless(x: string): boolean { return !!this.of.get(x)?.workless && !this.of.get(x)!.blocked; }
  /** What its last task reported as blocking it. */
  why(x: string): string | undefined { return this.of.get(x)?.why; }
  /** Ends the rests that are over: such an order starts again with a clean count. After a block the time alone met nothing: the count stays, and aboard it is no reason to go on. */
  wake(tick: number): void { for (const t of this.of.values()) if (t.until !== undefined && tick >= t.until) { t.until = undefined; delete t.parked; if (!t.blocked) t.idle = 0; } }
  /** Ticks until the wait after a task without effect, or the rest after a block, is over. */
  left(x: string, tick: number): number {
    const t = this.of.get(x);
    if (this.blocked(x)) return Math.max(0, t!.until! - tick);
    return t?.idle ? Math.max(0, t.at + ORDER_WAIT_TICKS[Math.min(t.idle, ORDER_WAIT_TICKS.length) - 1]! - tick) : 0;
  }
  /** The places the order names where a task of it was. */
  been(x: string): ReadonlySet<string> { return this.of.get(x)?.been ?? new Set(); }
  /** A task of it ended with this report. The wait grows also when news had ended the last one. */
  ended(x: string, o: { tick: number; did: boolean; seen: Seen; report: string; /** The places it names where this task was. */ places?: string[]; /** It ended as blocked, all of it. */ blocked?: boolean; /** finish_task said goes_on. */ goesOn?: boolean; /** finish_task said done. */ done?: boolean; /** The reason of finish_task blocked. */ why?: string; /** Its waits_for. Only a block that gives it can park the order. */ waits?: string }): void {
    const t = this.of.get(x), workless = o.goesOn && !o.did ? (t?.workless ?? 0) + 1 : 0;
    // goes_on without work: the order waits from the first on, 1 then at most 2 minutes, but it does not rest for that.
    const short = o.did ? (o.blocked ? 1 : 0) : (t?.short ?? 0) + (o.blocked ? 1 : 0);
    // A block counts to the same reason's row; goes_on and done end it, a task that says nothing does not.
    const why = o.waits || (o.why ?? ''), again = o.blocked ? { n: t?.again && sameWait(t.again.why, why) ? t.again.n + 1 : 1, why } : o.goesOn || o.done ? undefined : t?.again;
    const step = Math.max(short, (again?.n ?? 0) > 2 ? again!.n - 1 : 1);
    const parked = !!(o.blocked && o.waits && again!.n >= PARK_BLOCKS);
    const rest = parked ? PARK_TICKS : BLOCK_REST_TICKS[Math.min(step, BLOCK_REST_TICKS.length) - 1]!;
    const idle = workless ? Math.min(workless, 2) : o.did && !o.blocked ? 0 : o.blocked ? short : (t?.idle ?? 0) + 1;
    const goods = new Map(t?.goods);
    for (const [k, items] of o.seen.goods) goods.set(k, new Set(items));
    this.of.set(x, { idle, workless, at: o.tick, nth: ++this.n, ...(o.blocked ? { blocked: true } : {}), ...(o.blocked ? { until: o.tick + rest } : idle >= MAX_ORDER_TURNS ? { until: o.tick + ORDER_REST_TICKS } : {}), short, ...(again ? { again } : {}), ...(o.why === undefined ? {} : { why: o.why, rest }), ...(parked ? { parked } : {}),
      bag: o.seen.bag.length ? new Set(o.seen.bag) : t?.bag ?? new Set(), goods, mail: o.seen.mail, lacks: missingIn(o.report), been: new Set([...t?.been ?? [], ...o.places ?? []]) });
  }
  /** A report on it waits for the lead: it rests as after a block, whatever its task got done; as long as that block when its task ended blocked. mail: the newest message now. */
  park(x: string, o: { tick: number; seen: Seen; report: string }): void {
    if (!this.of.has(x)) this.ended(x, { ...o, did: false, blocked: true });
    const t = this.of.get(x)!;
    const rest = t.rest ?? ORDER_REST_TICKS;
    delete t.rest;
    delete t.named;
    Object.assign(t, { blocked: true, come: false, until: Math.max(o.tick + rest, t.parked ? t.until! : 0), idle: Math.max(1, t.idle), mail: Math.max(t.mail, o.seen.mail), lacks: missingIn(o.report) });
  }
  /** What its last report said was missing is there: an item the bag did not hold at the end of the last task, or a new product in a machine or chest known then. */
  gotNew(x: string, now: Omit<Seen, 'mail'>): boolean {
    const t = this.of.get(x);
    if (!t) return false;
    const fresh = [...now.bag.filter((i) => !t.bag.has(i)), ...[...now.goods].flatMap(([k, items]) => { const had = t.goods.get(k); return had ? items.filter((i) => !had.has(i)) : []; })];
    return fresh.length > 0 && sameThing([...new Set(fresh)].join('. '), t.lacks);
  }
  /** A teammate's message names this order, or a thing its last report said was missing. */
  isAbout(x: string, message: string): boolean { return message.split(/[^\w-]+/).includes(idOf(x)) || sameThing(message, this.of.get(x)?.lacks ?? ''); }
  /** A message names this order: its number, or with goal also what it is about. */
  names(x: string, message: string, goal = true): boolean {
    const is = message.split(/[^\w-]+/).includes(idOf(x)) || (goal && namesGoal(x, message)), t = this.of.get(x);
    if (is && t) t.named = true;
    return is;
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
export const LACKS = /\b(?:wait\w*|needs?|needed|lacks?|lacking|missing|until|without|out of|no|not|none|cannot|more|must|short|still)\b|n['’]t\b/i;
/** The parts of a report that say what is missing ("its hub holds no circuits", not "its hub holds 40 magazines"); all of it when none does. */
export function missingIn(report: string): string {
  const parts = report.split(/[.;:!?\n]+(?=\s|$)|,?\s+(?:but|so)\s+/);
  // "with X" belongs to what is lacking before it ("not arrived with the calcite"); after a part that lacks nothing it counts by itself.
  return parts.flatMap((p) => { const [first, ...rest] = p.split(/(?=,?\s+with\s)/); return LACKS.test(first!) ? [p] : rest.filter((w) => LACKS.test(w)); }).join('. ') || report;
}
const single = (w: string): string => w.replace(/s$/, '');
/** What people call a kind of thing, and the items that are it. */
const KINDS: Record<string, readonly string[]> = { ammunition: MAGAZINES, ammo: MAGAZINES, fuel: ['coal', 'solid-fuel'] };
/** The items a text names in full or by their kind, and its other words: "no steel plates and no circuits" is steel-plate and circuit. */
function thingsOf(text: string): { items: string[]; words: Set<string> } {
  const items = [...namedItems(text, []).keys()], plain = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  const rest = items.reduce((t, i) => t.replace(new RegExp(` ${i.replace(/-/g, ' ')}s?(?= )`, 'g'), ' '), plain);
  for (const [kind, of] of Object.entries(KINDS)) if (rest.includes(` ${kind} `)) items.push(...of);
  return { items, words: new Set([...wordsOf(rest), ...items.filter((i) => !i.includes('-'))].map(single)) };
}
/** Two texts name the same item, or one names in short what the other names. "iron plate" and "copper plate" are two things. */
export function sameThing(a: string, b: string): boolean {
  const x = thingsOf(a), y = thingsOf(b);
  const inShort = (items: string[], words: Set<string>): boolean => items.some((i) => i.split('-').some((w) => words.has(single(w))));
  return x.items.some((i) => y.items.includes(i)) || [...x.words].some((w) => y.words.has(w)) || inShort(x.items, y.words) || inShort(y.items, x.words);
}

/** What an order tells to do, not what it is about. */
const DOING = new Set('bring craft fetch finish lay load mine move place remove repair replace research send unload upgrade'.split(' '));
/** A message speaks of what an order is about: an item the order names, or half of the words of one of its lines, two at least when it has them. */
export function namesGoal(order: string, message: string): boolean {
  const things = (text: string) => thingsOf(text.replace(/(\w{3})ies\b/gi, '$1y')), said = things(message); // foundries: foundry
  return textOf(order).replace(ADDRESS, '').split('\n').some((line) => {
    const { items, words } = things(line), about = [...words].filter((w) => !DOING.has(w)), hits = about.filter((w) => said.words.has(w)).length;
    return items.some((i) => said.items.includes(i)) || (hits >= Math.min(2, about.length) && hits > 0 && hits * 2 >= about.length);
  });
}

/** An order to travel, or to fly or unload a ship: it goes on by where the ship stands, so a block does not rest it, unless the next one in a row is for the same named thing (driver.ts). */
export const ofShip = (order: string): boolean => { const text = textOf(order).replace(ADDRESS, ''); return tellsToTravel(text) || text.split(/[.;:!?\n]+/).some((c) => /\b(?:fly|unload|platform_go)\b|\bsend\b.*\b(?:ship|platform)\b/i.test(c) && !/\b(?:train|wagon|car)s?\b/i.test(c)); };

/** What can be lacking and is no recipe's name. */
export const RAW = ['coal', 'stone', 'wood', 'iron-ore', 'copper-ore', 'uranium-ore', 'tungsten-ore', 'calcite', 'scrap', 'water', 'steam', 'crude-oil', 'petroleum-gas', 'light-oil', 'heavy-oil', 'power'];
/** Machines and what connects them: in a reason they say where, unless they are what is lacking. */
const MACHINE = '(?:machine|plant|furnace|assembler|refinery|refinerie|drill|miner|lab|foundry|foundrie|boiler|engine|turbine|reactor|centrifuge|pump|pumpjack|inserter|belt|pipe|chest|pole|substation|turret|roboport|beacon|silo|pad)';
const NAMES_MACHINE = new RegExp(`\\b${MACHINE}\\b`);
const LACKED = '(?:no|not enough|lacks?|lacking|needs?|needed|without|missing|out of|short of|more|waits? for|waiting for) (?:(?:an?|the|any|more|other|enough|further|free|of|\\d+|one|two|three|four) )*';
/** Words of a reason that say where, or nothing. */
const PLACE_WORDS = new Set('nauvis vulcanus fulgora gleba aquilo base site area spot factory planet reach reache reachable arrive available enough left found nothing stopped blocked goal game minute'.split(' ').map(single));
const spaced = (item: string): string => item.replace(/-/g, ' ');

/** What a blocked report says is lacking: things with a name, and the other words. none: names and words that tell nothing. */
export function causesOf(report: string, none: ReadonlySet<string>): { items: string[]; words: string[] } {
  const parts = missingIn(report).split(/[.;,:!?\n]+(?=\s|$)/), lacking = parts.filter((p) => LACKS.test(p)), items = new Set<string>(), words = new Set<string>();
  for (const part of lacking.length ? lacking : parts) {
    let machine = false; // a machine is what is lacking
    let t = ` ${part.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `.replace(/ (?:electricity|energy|(?:un)?powered) /g, ' power ');
    const named = [...namedItems(t, RAW).keys()];
    for (const i of named) if (NAMES_MACHINE.test(spaced(i))) { // "lack electric furnaces" is a cause, "at the electric furnaces" a place
      const lack = new RegExp(` ${LACKED}${spaced(i)}s? | ${spaced(i)}s? (?:(?:is|are|still) )*(?:missing|needed|lacking) `, 'g');
      if (lack.test(t)) { machine = true; items.add(i); t = t.replace(lack, ' '); }
    }
    const kind = [...named.map(spaced), 'purple', 'yellow', 'red', 'green', 'blue', 'black', 'white', 'science', 'pack'].join('|');
    t = t.replace(new RegExp(` (?:(?:${kind})s? )*${MACHINE}s?(?= )`, 'g'), ' '); // with what they make: "the coal drills"
    const thingsIn = (x: string): string[] => [...namedItems(x, RAW).keys(), ...Object.entries(KINDS).flatMap(([k, of]) => (x.includes(` ${k} `) ? of : []))].filter((i) => !none.has(i) && !NAMES_MACHINE.test(spaced(i)));
    // what stands after "for", "at" and the like is what it is wanted for, or where; "wait for coal" names it only there, "missing 30 inserters to feed coal" has named what is lacking before it
    const head = ` ${t.split(/ (?:for|to|at|in|on|near|from) /)[0]!.trim()} `, before = thingsIn(head), told = machine || before.length > 0, found = told ? before : thingsIn(t);
    for (const i of found) items.add(i);
    const rest = found.reduce((x, i) => x.replace(new RegExp(` ${spaced(i)}s?(?= )`, 'g'), ' '), told ? head : t);
    for (const w of wordsOf(rest).map(single)) if (!none.has(w) && !PLACE_WORDS.has(w)) words.add(w);
  }
  return { items: [...items], words: [...words] };
}

/**
 * Two blocked reports give the same cause: they name a thing in common that is lacking, or, when neither names one, share more than half of
 * the words of the shorter. Machines and places are no cause. In doubt they differ: a goal that rests wrongly is hidden from the team.
 * except: the item the goal is about, which is in both and tells nothing.
 */
export function sameReason(a: string, b: string, except = ''): boolean {
  const none = new Set([...except.split('-').map(single), except]), x = causesOf(a, none), y = causesOf(b, none);
  if (x.items.length || y.items.length) return x.items.some((i) => y.items.includes(i));
  const least = Math.min(x.words.length, y.words.length);
  return least > 0 ? x.words.filter((w) => y.words.includes(w)).length * 2 > least : a.trim() === b.trim();
}

/** Two blocks wait for the same thing (sameReason); two places to be cleared only in the same words. */
const sameWait = (a: string, b: string): boolean => (/^clear\b.*\d *, *-?\d/i.test(a) ? a === b : sameReason(a, b));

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
/** Finished, and not only in part. */
const LINE_DONE = /\b(?:done|finished|completed?|stands?|built|placed|laid|runs?|works?)\b/i, IN_PART = /\b(?:part|partly|half|nearly|almost|only|not)\b|n['’]t\b/i;
const EVERY_LINE = /\b(?:all|every|each|none)\b(?: \w+){0,3} lines?\b/i;
/** What a reason says of the lines it names by their number. */
function toldOf(lines: OrderLine[], reason: string): Map<number, string> {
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
  return told;
}
/** The lines a blocked reason leaves out, or only calls not begun without saying what they wait for. */
export function linesLeft(order: string, reason: string): OrderLine[] {
  const lines = orderLines(order);
  if (!lines.length || EVERY_LINE.test(reason)) return [];
  const told = toldOf(lines, reason);
  if (told.size) return lines.filter((l) => { const said = told.get(l.n); return said === undefined || (NOT_BEGUN.test(said) && !WAITS.test(said)); });
  // no line by its number: by a word that only this line has
  const said = new Set(wordsOf(reason));
  return lines.filter((l) => { const others = new Set(lines.flatMap((x) => (x === l ? [] : wordsOf(x.text)))); return !wordsOf(l.text).some((w) => !others.has(w) && said.has(w)); });
}

/** The lines that can go on after a block: those linesLeft names, and those said to be under way without a word of what they wait for. */
export function linesFree(order: string, reason: string): OrderLine[] {
  const left = new Set(linesLeft(order, reason).map((l) => l.n)), lines = orderLines(order), told = EVERY_LINE.test(reason) ? new Map<number, string>() : toldOf(lines, reason);
  const underWay = (said: string): boolean => !WAITS.test(said) && !/\b(?:no|cannot)\b/i.test(said) && (IN_PART.test(said) || !LINE_DONE.test(said));
  return lines.filter((l) => left.has(l.n) || (told.has(l.n) && underWay(told.get(l.n)!)));
}

/** Why a task may not end as blocked yet: its reason leaves out lines of its order and less than half of its steps are used. The driver asks until it refused once. */
export function refuseBlocked(order: string, claim: FinishClaim, step: number, maxSteps: number): string | undefined {
  if (claim.status !== 'blocked' || step * 2 >= maxSteps) return undefined;
  const left = linesLeft(order, claim.reason);
  if (!left.length) return undefined;
  const all = orderLines(order).map((l) => `${l.n}. ${l.text.length > 120 ? l.text.slice(0, 120) + '...' : l.text}`).join('\n');
  return `the task goes on: your reason leaves line${left.length > 1 ? 's' : ''} ${left.map((l) => l.n).join(', ')} of the order open. Do the next step of the order that can be done; blocked is only for when no step can be done. Its lines:\n${all}\nGo on with the others now (a machine that needs time is no reason to stop), or call finish_task again and say for each line what it waits for.`;
}

/** What the next task of an order is told of the ones before: the notes on the board, as data. */
export function goOnText(notes: string[], several: boolean, /** It waits for something that comes first (needs.ts needLine). */ waits = false): string {
  if (!notes.length) return '';
  return ` It was worked on before. What was reported then (data, the newest last): ${notes.slice(-3).map((n) => JSON.stringify(shortNote(n))).join('; ')}. Do not repeat what is done${waits ? '.' : several ? ', begin with the lines not begun; a machine that needs time is no reason to stop: work another line meanwhile.' : ', go on with what is still open.'}`;
}

/** What the next task of an order is told after one that ended as blocked. why: its reason; it is not quoted again when the newest note says it. */
export function blockedText(notes: string[], why: string | undefined): string {
  if (!why) return '';
  const said = notes.at(-1)?.includes(why) ? ' (the newest report above)' : `: ${JSON.stringify(shortNote(why))}`;
  return ` Your last task on it ended as blocked${said}. Try another way or another step of the order, not the same call again.`;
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
