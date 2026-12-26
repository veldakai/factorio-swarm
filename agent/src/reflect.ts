// The agent's own look back, every 15 minutes of play: when it is due, what is asked, how the answer is read, and what follows from it.
// Pure rules, no file, no clock and no model: reflect-run.ts runs them, reflect-facts.ts reads the records.
import { FRAMES, type Frame } from '../../rig/src/production.ts';
import { SAFE_NEST_TILES } from '../../rig/src/routines/drive-to.ts';
import { PRICES } from './budget.ts';
import { goalRates } from './goal-rate.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { facts, figure, gauge, lastOrder, numberLine, numberOf, openOrders, pointsIn, repeatLines, short, TITLE, type AgentHour, type Gauge, type GoalNumber, type OrderFact, type Records, type Repeat } from './look-back.ts';
import { nestText } from './projects.ts';

/** As in projects.ts, which keeps its own. */
const NESTS = /\b(?:nests?|biters?|spitters?|spawners?|worms?|demolishers?|enem(?:y|ies))\b/i;
const MIN = 60_000, HOUR = 60 * MIN, TICKS_A_MINUTE = 3600;
export const DECISIONS = ['CONTINUE', 'NEXT WORK', 'CHANGE APPROACH', 'REMOVE CAUSE', 'GIVE UP', 'ASK FOR HELP'] as const;
export type Word = typeof DECISIONS[number];
/** Those that set the agent to something: they stand until their test time is over. */
const SETS: readonly Word[] = ['NEXT WORK', 'CHANGE APPROACH', 'REMOVE CAUSE'];
/** What may be answered. free: no order is open and no decision of its own stands: then there is nothing to go on with or to give up, and it chooses its next work. */
export const offered = (free: boolean): Word[] => DECISIONS.filter((d) => (free ? d !== 'CONTINUE' && d !== 'GIVE UP' : d !== 'NEXT WORK'));

// ----- the setting -----

/** GAME/reflect/settings.json, read before every look back, so a change needs no restart. off_for: agents that do none. full_model: who answers the full one; the short ones go to the agent's everyday model. */
export type Settings = { on: boolean; minutes: number; full_every: number; full_model: string; off_for: string[] };
export const DEFAULTS: Settings = { on: true, minutes: 15, full_every: 4, full_model: 'claude-haiku-5-5', off_for: [] };
/** What the file says; anything it does not say, or says wrongly, is the default. What is no JSON, or says anything but true for on, switches it off: somebody meant to. */
export function settingsOf(text: string | undefined): Settings {
  let v: Partial<Record<keyof Settings, unknown>> = {};
  try { v = Object(JSON.parse(text ?? '{}')) as typeof v; } catch { v = { on: false }; }
  const whole = (x: unknown, least: number, other: number): number => (typeof x === 'number' && Number.isFinite(x) && x >= least ? Math.round(x) : other);
  return { on: v.on === undefined ? DEFAULTS.on : v.on === true, minutes: whole(v.minutes, 5, DEFAULTS.minutes), full_every: whole(v.full_every, 1, DEFAULTS.full_every),
    full_model: /^claude-/.test(String(v.full_model)) && String(v.full_model) in PRICES ? String(v.full_model) : DEFAULTS.full_model, off_for: Array.isArray(v.off_for) ? v.off_for.map(String) : [] };
}

// ----- what is kept -----

/** unclear: it moved no more than it does by itself. untried: the agent never began it, so its number says nothing of it. */
export type Verdict = 'better' | 'worse' | 'unclear' | 'unknown' | 'untried';
export type Decision = {
  id: number; /** Wall clock (ms) and game tick. */ at: number; tick: number;
  word: Word; why: string; step: string; runsOut: string;
  /** What shows whether it helped: its words, how to read it again, its value in each of the BEFORE hours before the decision (the last one first), and in the last hour once a whole one is over since. */
  what?: string; gauge?: Gauge; before?: (number | null)[]; later?: number;
  /** Minutes of play until it is judged. */ minutes: number;
  /** Set once judged. */ result?: Verdict;
  /** Why it ended before that. */ ended?: string;
  /** Tasks begun for it; stepDone: nothing more to do for it, only to be judged. */ tries: number; stepDone?: boolean;
  /** The records show that it was begun beside another task. */ worked?: boolean;
  /** Its place is near a nest the agent knows. */ nests?: boolean; /** The same for what it said runs out, or lies about. */ nestsAbout?: boolean;
  /** What lies about at its places that nobody needs. */ leftBehind?: string;
  /** Decided and tried twice before without effect: kept for the team review, nothing follows from it. */ again?: boolean;
};
export type Stored = { /** The game it belongs to. */ game?: string; /** Tick of the last look back, or of the first moment of play. */ lastTick?: number; count: number; /** Tick of the last message for help. */ helpTick?: number; /** Tick when a decision was last given up before its test time. */ earlyTick?: number; /** Ticks when its last own tasks began. */ ownTicks?: number[]; decisions: Decision[] };
export const KEPT = 12;
export const nothingKept = (game?: string): Stored => ({ ...(game === undefined ? {} : { game }), count: 0, decisions: [] });

/** The decision that is under way: set to do something, not judged and not ended. */
export const standing = (s: Stored): Decision | undefined => s.decisions.findLast((d) => SETS.includes(d.word) && !d.result && !d.ended && !d.again);
const testTick = (d: Decision): number => d.tick + d.minutes * TICKS_A_MINUTE;
/** Whether its test time is over; at the very tick it is. */
export const testDue = (d: Decision, tick: number): boolean => tick >= testTick(d);

// ----- when -----

/** Which look back is due: none, a short one, or every full_every-th time a full one. An earlier tick than the last one (an older save was loaded) begins the time anew. */
export function due(s: Stored, set: Settings, tick: number): 'short' | 'full' | undefined {
  if (!set.on || s.lastTick === undefined || tick - s.lastTick < set.minutes * TICKS_A_MINUTE) return undefined;
  return (s.count + 1) % set.full_every === 0 ? 'full' : 'short';
}

/** A short one asks nothing when no task ended since the last, no number got worse and nothing is to be judged. */
export const skips = (kind: 'short' | 'full', ended: number, worse: boolean, judged: boolean): boolean => kind === 'short' && !ended && !worse && !judged;

/** An older save was loaded: what was decided after it did not happen in this game. Says how many decisions went. */
export function backTo(s: Stored, tick: number): number {
  const n = s.decisions.length, later = (t: number | undefined): boolean => t !== undefined && t > tick;
  s.decisions = s.decisions.filter((d) => d.tick <= tick);
  if (s.ownTicks) s.ownTicks = s.ownTicks.filter((t) => t <= tick);
  if (later(s.lastTick)) s.lastTick = tick;
  if (later(s.helpTick)) delete s.helpTick;
  if (later(s.earlyTick)) delete s.earlyTick;
  return n - s.decisions.length;
}

/** The agent did something for it: a task of its own, or work the records show. */
const began = (d: Decision): boolean => d.tries > 0 || !!d.worked;
/** More of these is better; of everything else less is. */
const higherIsBetter = (d: Decision): boolean => d.gauge?.k === 'goal' && !/^nest /.test(d.gauge.what);
/** So many hours before a decision are kept: they show what its number does by itself. */
export const BEFORE = 5;
/**
 * Far beyond what the number does by itself: at most half of the lowest, or at least twice the highest, of the BEFORE hours before, and FAR_LEAST away from it.
 * Measured on the records of 25 and 26 December 2026 (four agents, 36 times half an hour apart, 1,008 numbers of the sheet, nobody looking back): "a tenth less
 * than the hour before" called 43 of 100 better, for work at a place comes and goes: of 25 places with 12 minutes or more, 14 fell by half and by 12 minutes in
 * the next hour by themselves. This rule called 11 better and 6 worse, under 2 of 100.
 */
const FAR_TIMES = 2, FAR_LEAST = 3;
export function judge(d: Decision, later: number | undefined): Verdict {
  if (SETS.includes(d.word) && !began(d)) return 'untried';
  const hours = d.before ?? [];
  if (later === undefined || typeof hours[0] !== 'number') return 'unknown';
  if (hours.length < BEFORE || hours.includes(null)) return 'unclear'; // what it does by itself is not known
  const low = Math.min(...hours as number[]), high = Math.max(...hours as number[]);
  const less = later <= low / FAR_TIMES && low - later >= FAR_LEAST, more = later >= high * FAR_TIMES && later - high >= FAR_LEAST;
  return !less && !more ? 'unclear' : more === higherIsBetter(d) ? 'better' : 'worse';
}

/** The middle of a place moves a little with the work done there: this near (tiles) it is the same. */
const SAME_TILES = 60;
export const sameGauge = (a: Gauge | undefined, b: Gauge | undefined): boolean => (a?.k === 'place' && b?.k === 'place' ? a.kind === b.kind && a.surface === b.surface && Math.hypot(a.x - b.x, a.y - b.y) <= SAME_TILES : JSON.stringify(a) === JSON.stringify(b));
const sameAs = (a: Pick<Decision, 'word' | 'gauge'>, b: Pick<Decision, 'word' | 'gauge'>): boolean => a.word === b.word && sameGauge(a.gauge, b.gauge);
/** NEXT WORK is another piece each time. The last two decisions of the same kind about the same number that were begun and are over show no effect: not clearly better, or ended before that. */
export function triedTwice(s: Stored, d: Pick<Decision, 'word' | 'gauge'>): boolean {
  const last = s.decisions.filter((x) => (x.result || x.ended) && began(x) && !x.again && sameAs(x, d)).slice(-2);
  return SETS.includes(d.word) && d.word !== 'NEXT WORK' && last.length === 2 && last.every((x) => x.result !== 'better');
}

// ----- the facts -----

/** One line of the sheet; with an id it is a number the decision can be measured by. */
export type Fact = { text: string; id?: string; gauge?: Gauge; what?: string; /** Its value in each of the last BEFORE hours, the last one first; null: nobody can tell. */ before?: (number | null)[] };
export const MAX_SHORT_LINES = 20;
const PLACES = 4;

const hm = (ms: number): string => new Date(ms).toISOString().slice(11, 16);
const round = (n: number): string => String(Math.round(n * 10) / 10);
const goalLine = (o: OrderFact | undefined): string =>
  (!o ? 'Your order: none.' : o.end ? `Your order: none is open now; the last one, ${o.id}, ${o.end.how} ${hm(o.end.t)} UTC: ${JSON.stringify(goalText(o.text, 160))}` : `Your order ${o.id}: ${JSON.stringify(short(o.text, 220))}`);
/** The number an order wants beside the last one seen; nothing for an order without one. */
function wantedOf(o: OrderFact | undefined, seen: GoalNumber | undefined): string {
  const l = (o && goalRates(o.text)) ?? [], now = seen?.now ?? seen?.last, n = now === undefined ? undefined : figure(now);
  const verdict = l.length === 1 && n !== undefined ? (n < l[0]!.perMinute ? ' That is not reached.' : (FRAMES[/window (1m|10m|1h)/.exec(seen!.what)?.[1] as Frame]?.minutes ?? 0) < l[0]!.minutes ? ` Reached in this window; it is to hold ${l[0]!.minutes} minutes.` : ' That is reached.') : '';
  return l.length ? ` Wanted: ${l.map((r) => `${r.perMinute} ${r.item}`).join(' and ')} a minute ${l[0]!.flow}${l[0]!.planet ? ` on ${l[0]!.planet}` : ''}.${verdict}` : '';
}
const gaugeOf = (g: Repeat): Gauge | undefined => {
  if (g.kind && g.at) return { k: 'place', kind: g.kind, surface: g.surface, x: g.at.x, y: g.at.y };
  const i = g.what.indexOf(': ');
  return i > 0 ? { k: 'fail', tool: g.what.slice(0, i), reason: g.what.slice(i + 2) } : undefined;
};

/** The goal of an order in one short line: what stands after "Goal:", else its beginning. */
const goalText = (text: string, n: number): string => short(/\bgoal(?: unchanged| stays(?: alone)?|, [^:\d]{1,50})? ?[:=] ?([\s\S]*?)(?:[.;] |$)/i.exec(text)?.[1] ?? text, n);
export const MAX_GOALS = 6;
/** The team's big goals: every open order of the lead and the players but the one the sheet begins with, each agent's newest first, MAX_GOALS at most. */
function goalLines(r: Records, agent: string, at: number, own: string | undefined): string[] {
  const open = openOrders(r, at).filter((o) => o.id !== own && (r.calls.has(o.to) || o.to === 'all')), first = open.filter((o, i) => open.findIndex((x) => x.to === o.to) === i);
  return [...first, ...open.filter((o) => !first.includes(o))].slice(0, MAX_GOALS).map((o) => `${o.to === agent ? 'You have as well' : `Goal of ${o.to}`} (${o.id}): ${goalText(o.text, 110)}`);
}
/** What the agent's own order needs next: what its last task named, else what that task said at its end. */
function needNext(r: Records, agent: string, h: AgentHour): string[] {
  const o = h.orders[0], last = o && !o.end ? r.asked.get(`${o.id} ${agent}`) : undefined;
  return !last ? [] : last.waits ? [`Your order needs next: ${short(last.waits, 160)} (${hm(last.t)} UTC).`] : last.said ? [`Your last word on it, ${hm(last.t)} UTC: ${JSON.stringify(short(last.said, 180))}`] : [];
}

/** The sheet of one agent at a time (ms): its goal, what it needs next, the goals of the others, its hour, and the work that came back, its own first. A full one has three more of it. */
export function factsOf(r: Records, agent: string, at: number, kind: 'short' | 'full', /** One line on the labs (science-gap.ts). */ science?: string): Fact[] {
  const f = facts(r, [agent], at), all = f.hour[0]!, open = all.orders.find((o) => !o.end), order = open ?? lastOrder(r, agent, at) ?? all.orders[0];
  const { number: seen, ...rest } = all, number = open ? seen : order && numberOf(r, agent, at, order), h: AgentHour = { ...rest, ...(number ? { number } : {}) };
  const measured = (g: Gauge | undefined): Pick<Fact, 'gauge' | 'before'> | undefined => {
    const before = g && Array.from({ length: BEFORE }, (_, i) => gauge(r, agent, g, at - (i + 1) * HOUR, at - i * HOUR) ?? null);
    return before && before[0] !== null ? { gauge: g!, before } : undefined;
  };
  const mine = (g: Repeat): number => g.byAgent.find(([a]) => a === agent)?.[1] ?? 0;
  const own = f.repeats.filter((g) => mine(g) >= 2).slice(0, PLACES - 1), shown = [...own, ...f.repeats.filter((g) => !own.includes(g))].slice(0, PLACES);
  const near = (g: Repeat): Repeat => (g.nests ? { ...g, nests: g.nests.slice(0, 1) } : g); // one nest is enough here
  const goal = measured(h.number && { k: 'goal', what: h.number.what }), n = (k: keyof AgentHour['minutes']): string => `${TITLE[k]} ${Math.round(h.minutes[k])}`;
  /** Numbers that stand in one line: the line belongs to the first. */
  const hour: [string, string, Gauge][] = [['keep', `your minutes an hour ${TITLE.keep}`, { k: 'own', kind: 'keep' }], ['carry', `your minutes an hour ${TITLE.carry}`, { k: 'own', kind: 'carry' }], ['deaths', 'your deaths an hour', { k: 'deaths' }]];
  return [
    { text: goalLine(order) },
    { text: `${goal ? '[goal] ' : ''}Its number: ${numberLine(h)}.${wantedOf(all.orders.find((o) => o.id === number?.order) ?? order, number)}`, ...(goal ? { id: 'goal', what: h.number!.what, ...goal } : {}) },
    ...needNext(r, agent, h).map((text) => ({ text })),
    ...(science ? [{ text: science }] : []),
    { text: `Your last 60 minutes: [keep] ${n('keep')}, [carry] ${n('carry')}, ${(['build', 'nest', 'look', 'move', 'other'] as const).map(n).join(', ')}; [deaths] deaths ${h.deaths}.` },
    ...hour.flatMap(([id, what, g]): Fact[] => { const m = measured(g); return m ? [{ text: '', id, what, ...m }] : []; }),
    ...goalLines(r, agent, at, h.orders[0]?.id).map((text) => ({ text })),
    ...shown.flatMap((g, i): Fact[] => {
      const id = `r${i + 1}`, m = measured(gaugeOf(g)), [first, ...more] = repeatLines(near(g), i, `[${id}] came back (team, 6 hours):`);
      const what = g.at ? `the team's minutes an hour ${TITLE[g.kind!]} at ${g.at.x},${g.at.y}${g.surface === 'nauvis' ? '' : ` on ${g.surface}`}` : `times an hour of: ${short(g.what, 90)}`;
      return [{ text: first!, ...(m ? { id, what, ...m } : {}) }, ...more.map((text) => ({ text }))];
    }),
    ...(kind === 'full' ? f.repeats.filter((g) => !shown.includes(g)).slice(0, 3).flatMap((g, i) => repeatLines(near(g), i, 'Also came back:')).map((text) => ({ text })) : []),
  ];
}

// ----- the question -----

/** What the driver knows beside the records. */
export type Around = { agent: string; fights: boolean; /** Tasks that ended since the last look back, the newest last: "done: ...". */ ended: string[]; /** The last word of the upkeep on what runs low. */ low?: string; tick: number; /** No order is open and no decision of its own stands: it chooses its next work (offered). */ free?: boolean; /** The team's open projects, one line each. */ projects?: string[] };

/** A number is judged over the last hour, all of it after the decision: so long it stands at least. */
export const LEAST_MINUTES = 60;
const MOST_MINUTES = 120;
export const SCHEMA: Record<string, unknown> = {
  type: 'object', additionalProperties: false, required: ['came_back', 'runs_out', 'why', 'decision', 'first_step', 'message', 'measured_by', 'look_after_minutes', 'can_go_on', 'cannot', 'left_behind'],
  properties: {
    came_back: { type: 'string', description: 'What you did again and again, and what brings it back. "unknown" when the facts do not say.' },
    runs_out: { type: 'string', description: 'What will run out next in your area, and who takes care of it. Empty when nothing will.' },
    left_behind: { type: 'string', description: 'Turrets, poles, chests, roboports or ghosts you left at a place that nobody needs any more, with the place. "unknown" when the facts do not say, empty when there are none.' },
    why: { type: 'string', description: 'One sentence: the reason for the decision, from the facts.' },
    decision: { type: 'string', enum: [...DECISIONS] },
    first_step: { type: 'string', description: 'One thing to do next, with its place. Empty for CONTINUE and ASK FOR HELP.' },
    message: { type: 'string', description: 'Only for ASK FOR HELP: the words said to the team, 300 characters at most, your name not before them. Else empty.' },
    measured_by: { type: 'string', description: 'The id in brackets of the number that will show whether it helped, such as goal or r1; "none" when no number does.' },
    look_after_minutes: { type: 'integer', description: `Minutes until that number is judged: ${LEAST_MINUTES} at the earliest, more for a long way or a nest.` },
    can_go_on: { type: 'boolean', description: 'False only when a decision still stands and danger, or something it needs and cannot get, stops it.' },
    cannot: { type: 'string', description: 'When can_go_on is false: that danger or lack. Else empty.' },
  },
};

/** The form of the answer with only the decisions that may be answered. */
export const schemaFor = (free: boolean): Record<string, unknown> => ({ ...SCHEMA, properties: { ...SCHEMA.properties as object, decision: { type: 'string', enum: offered(free) } } });

export const systemText = (agent: string, fights: boolean, free = false): string => `You are ${agent}, one of the players of a team that builds a factory in Factorio (Space Age). Between two tasks you look back at your own work for a moment and decide one thing for yourself. The facts are from the records: use only them, and say unknown where they say nothing. Most numbers go up and down by themselves: never write that something helped or failed unless a fact says so.

${free ? `- NEXT WORK: you have no order and nothing of your own under way, so you choose. Take the piece of work that brings a number of the team's goals, or an open project, nearer and that nobody has in hand; best is what lets a machine do it from now on. Say its first step.` : `- CONTINUE: a full answer. Right when the number of your work moves, when it is too early to tell, or when nothing better is seen. Being asked is no reason to change.`}
- REMOVE CAUSE: the same work comes back and its cause can be ended. Look ahead: what can you build now so that it does not come back?
- CHANGE APPROACH: the same way failed or did not move the number, and you know another one.
${free ? '' : `- GIVE UP: something you set yourself is not worth its time. An order is never given up here.
`}- ASK FOR HELP: only others can end it. One message to the team that says what you need and where.

An order given to you comes first: your first step has to fit beside it. The first step is something you can do yourself in the next minutes. Write short plain sentences.
${nestText(fights)}`;

const amount = (n: number | undefined): string => (n === undefined ? 'unknown' : round(n));
const verdictWords: Record<Verdict, string> = { better: ' It never was so good in the five hours before: far more than it moves by itself.', worse: ' It never was so bad in the five hours before: far more than it moves by itself.',
  unclear: ' It moves about as much by itself, so that proves nothing.', unknown: '', untried: ' Nothing in the records shows that you began it, so its number says nothing of it.' };
/** The numbers of a decision, each with its hour; no verdict of its own. */
const numbersOf = (d: Decision, tick: number): string => {
  if (!d.what) return ' No number was named for it.';
  const [first, ...older] = d.before ?? [], known = older.filter((n) => n !== null);
  const usual = known.length ? ` (${amount(Math.min(...known))} to ${amount(Math.max(...known))} in the ${known.length} hours before that)` : '';
  const left = Math.ceil((testTick(d) - tick) / TICKS_A_MINUTE), now = d.result || left <= 0 ? `${amount(d.later)} in the last hour` : `now it is too early to tell, ${left} more minutes`;
  return ` ${d.what[0]!.toUpperCase()}${d.what.slice(1)}: ${amount(first ?? undefined)} in the hour before it${usual}; ${now}.`;
};
/** One earlier decision and what became of its number. */
const pastLine = (d: Decision, tick: number): string => {
  const min = Math.round((tick - d.tick) / TICKS_A_MINUTE), untried = d.result === 'untried';
  return `${d.word}, ${min} min ago: ${JSON.stringify(short(d.step || d.why, 160))}.${untried ? '' : numbersOf(d, tick)}${!d.result && SETS.includes(d.word) && !began(d) ? ' Nothing in the records shows that you began it yet.' : ''}${d.result ? verdictWords[d.result] : ''}${d.ended ? ` Ended early: ${short(d.ended, 100)}.` : ''}`;
};

/** 2.5 characters make a token, and system text, answer form and the program take 1,550 tokens (measured on four live questions): with this the whole stays near 3,000. */
export const MAX_QUESTION_CHARS = 3600;
/** The lines goalLines writes of orders that are not the agent's present goal. */
const GOAL_LINE = /^(?:Goal of|You have as well)/;
const NEXT = 'No order is open and nothing of your own is under way. Which piece of work do you do next, toward a goal of the team or an open project, and what is its first step? If you can do nothing, ASK FOR HELP.';
const PROJECTS_CHARS = 300, PROJECT_CHARS = 140;
/** Whole projects only: a title may be shortened, who has it never is, and what does not fit is left out and counted. */
function listed(projects: string[]): string {
  const all = projects.map((p) => { const holder = / \([\w-]+ has it\)$/.exec(p)?.[0] ?? ''; return short(p.slice(0, p.length - holder.length), PROJECT_CHARS - holder.length) + holder; });
  let n = 1;
  while (n < all.length && all.slice(0, n + 1).join('; ').length <= PROJECTS_CHARS) n++;
  return all.slice(0, n).join('; ') + (n < all.length ? `; and ${all.length - n} more` : '');
}
/** The question. Its first lines are what became of the last decision. */
export function question(list: Fact[], s: Stored, a: Around, kind: 'short' | 'full'): string {
  const last = s.decisions.at(-1), now = standing(s), holds = now && !testDue(now, a.tick), past = (kind === 'full' ? s.decisions.slice(-4) : [last, now].filter((d, i, l) => d && l.indexOf(d) === i) as Decision[]);
  const before = past.map((d) => `Your decision ${pastLine(d, a.tick)}`);
  const ended = a.ended.slice(-3).map((t) => `A task of yours ended, ${JSON.stringify(short(t, 200))}`);
  const around = [...(a.free && a.projects?.length ? [`Open projects of the team: ${listed(a.projects)}`] : []), ...(a.low ? [`Upkeep says: ${short(a.low, 200)}`] : [])];
  const sheet = list.map((f) => f.text).filter(Boolean), room = kind === 'full' ? sheet.length : MAX_SHORT_LINES - before.length - ended.length - around.length;
  const asked = [
    'QUESTIONS',
    '1. Did the number of your last decision move?',
    '2. What did you do again and again, and what brings it back?',
    '3. What will run out next in your area, and who takes care of it?',
    '4. What did you leave behind after a fight or a build that nobody needs any more: turrets, poles, chests, roboports, ghosts?',
    ...(kind === 'full' ? ['5. Of what you did in this hour: what will last, and what will have to be done again?', `6. ${a.free ? NEXT : 'Do you go on, or is there something you can build now so that the largest repeat does not come back?'}`] : [`5. ${a.free ? NEXT : 'Do you go on, or do you need something else?'}`]),
    ...(holds ? [`Your decision ${now.word} (${JSON.stringify(short(now.step, 120))}) stands for ${Math.ceil((testTick(now) - a.tick) / TICKS_A_MINUTE)} more minutes: answer CONTINUE, or ASK FOR HELP, unless danger or something it needs and cannot get stops it. Then can_go_on is false and "cannot" says what.`] : []),
  ];
  const kept = [...sheet], whole = (): string => ['FACTS', ...before, ...kept, ...ended, ...around, '', ...asked].join('\n');
  while (kept.length && (kept.length > room || whole().length > MAX_QUESTION_CHARS)) { // first the goals of others beyond two, then what stands last: the smallest repeats
    const goals = kept.filter((l) => GOAL_LINE.test(l));
    kept.splice(goals.length > 2 ? kept.lastIndexOf(goals.at(-1)!) : kept.length - 1, 1);
  }
  return whole();
}

// ----- the answer -----

export type Answer = { word: Word; why: string; step: string; cameBack: string; runsOut: string; leftBehind: string; message: string; /** Why the decision that stands cannot go on; empty: it can. */ cannot: string; minutes: number; /** Id of the number. */ by?: string };
const EMPTY = /^(?:none|nothing|no|unknown|n\/a|-|empty)?\.?$/i;

/** The answer read and checked, or why it is none. */
export function readAnswer(text: string, list: Fact[], free = false): Answer | { bad: string } {
  let v: Record<string, unknown>;
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>; } catch { return { bad: 'no JSON' }; }
  /** Haiku once wrote "runs_out>" and the words of the form as the name: the text counts all the same. */
  const of = (k: string): unknown => v[k] ?? Object.entries(v).find(([name]) => name.startsWith(`${k}>`))?.[1];
  const say = (k: string, n: number): string => { const x = of(k), t = typeof x === 'string' ? short(x, n) : ''; return EMPTY.test(t) ? '' : t; };
  /** Lines for the prompt are made of these: "unknown, but ..." is none. */
  const sure = (k: string): string => { const t = say(k, 200); return /^unknown\b/i.test(t) ? '' : t; };
  const word = DECISIONS.find((d) => d === String(v.decision ?? '').trim().toUpperCase());
  if (!word) return { bad: `no such decision: ${short(String(v.decision ?? 'none'), 40)}` };
  if (!offered(free).includes(word)) return { bad: `${word} was not to choose from` };
  const step = say('first_step', 240), why = say('why', 200), message = say('message', 400);
  if (SETS.includes(word) && !step) return { bad: `${word} without a first step` };
  if (word === 'ASK FOR HELP' && !message) return { bad: 'ASK FOR HELP without a message' };
  const by = String(v.measured_by ?? '').replace(/[[\]\s]/g, ''), known = list.find((f) => f.id === by), m = Number(v.look_after_minutes);
  return { word, why, step, cameBack: say('came_back', 200), runsOut: sure('runs_out'), leftBehind: sure('left_behind'), message, cannot: v.can_go_on === false ? say('cannot', 160) : '', minutes: Math.min(MOST_MINUTES, Math.max(LEAST_MINUTES, Number.isFinite(m) ? Math.round(m) : LEAST_MINUTES)), ...(known ? { by } : {}) };
}

// ----- what follows -----

/** The lead and the team get at most one message of a look back in this time (ticks). */
export const HELP_EVERY = 60 * TICKS_A_MINUTE;
/** A decision is given up before its test time at most once in this time (ticks): looking back often must not become changing often. */
export const EARLY_EVERY = 60 * TICKS_A_MINUTE;
const since = (tick: number | undefined, now: number): number => (tick === undefined || now < tick ? Infinity : now - tick); // an older save: as if never
/** Tasks made for one decision, at most; and tasks of its own an agent gets in an hour of play, whatever it decides. */
export const MAX_TRIES = 2, OWN_AN_HOUR = 2;

/** Whether what is said names a place near a nest the agent knows, however it is said ("place turrets there"). */
const nearNest = (texts: string[], place: Gauge | undefined, nests: Pos[]): boolean =>
  [...texts.flatMap(pointsIn), ...(place?.k === 'place' ? [place] : [])].some((p) => nests.some((n) => Math.hypot(n.x - p.x, n.y - p.y) <= SAFE_NEST_TILES));

export type Taken = { decision: Decision; /** The standing one it ended before its time. */ early?: Decision; /** Wanted, but the standing decision goes on. */ held?: Word; /** One message to the team. */ message?: string };
/** Takes an answer into what is kept (changed in place). A decision that stands was not judged when the question was asked: it is replaced only when it cannot go on. */
export function take(s: Stored, a: Answer, list: Fact[], now: { at: number; tick: number }, /** Where the agent knows nests. */ nests: Pos[] = []): Taken {
  const old = standing(s), leaves = a.word !== 'CONTINUE' && a.word !== 'ASK FOR HELP';
  const held = old && leaves && (!a.cannot || since(s.earlyTick, now.tick) < EARLY_EVERY) ? a.word : undefined, word = held ? 'CONTINUE' : a.word;
  const fact = list.find((f) => f.id === a.by);
  const d: Decision = { id: (s.decisions.at(-1)?.id ?? 0) + 1, at: now.at, tick: now.tick, word, why: a.why, step: held ? '' : word === 'ASK FOR HELP' ? a.message : a.step, runsOut: a.runsOut, minutes: a.minutes, tries: 0,
    ...(fact?.gauge ? { what: fact.what!, gauge: fact.gauge, before: fact.before! } : {}),
    ...(nearNest([a.step, a.why, a.cameBack], fact?.gauge, nests) ? { nests: true } : {}), ...(nearNest([a.runsOut, a.leftBehind, a.cameBack], undefined, nests) ? { nestsAbout: true } : {}), ...(a.leftBehind ? { leftBehind: a.leftBehind } : {}) };
  let early: Decision | undefined, message: string | undefined;
  if (old && leaves && !held) { old.ended = a.cannot; early = old; s.earlyTick = now.tick; }
  if (triedTwice(s, d)) d.again = true;
  if (word === 'ASK FOR HELP' && since(s.helpTick, now.tick) >= HELP_EVERY) { message = `${a.message}${!/combat role/i.test(a.message) && nearNest([a.message, a.cameBack], undefined, nests) ? ' (Nests are near there: that part is for the agent with the combat role.)' : ''}`; s.helpTick = now.tick; }
  s.decisions = [...s.decisions, d].slice(-KEPT);
  if (old && !old.ended && !s.decisions.includes(old)) s.decisions[0] = old; // what stands is never forgotten
  return { decision: d, ...(early ? { early } : {}), ...(held ? { held } : {}), ...(message ? { message } : {}) };
}

/** At most two lines for the prompts until the next look back; beside: the task is not about this. */
export function linesFor(s: Stored, fights: boolean): string[] {
  const d = standing(s), last = s.decisions.at(-1);
  if (d && !d.stepDone && d.word !== 'NEXT WORK') { // its next work gets a task of its own (taskFor) and stands beside no other
    const nests = d.nests || NESTS.test(`${d.step} ${d.why}`) ? ` ${nestText(fights)}` : '';
    return [`Your own look back at ${hm(d.at)} UTC decided ${d.word}: ${JSON.stringify(d.step)}${d.why ? ` (why: ${JSON.stringify(d.why)})` : ''}.`,
      `The task above comes first; do that step beside it where it fits.${d.what ? ` It is judged by ${d.what}, ${amount(d.before?.[0] ?? undefined)} in the hour before.` : ''}${nests}`];
  }
  if (!last || last.again) return [];
  const nests = last.nestsAbout || NESTS.test(`${last.runsOut} ${last.leftBehind ?? ''}`) ? ` ${nestText(fights)}` : '', own = `Your own look back at ${hm(last.at)} UTC said`;
  return [...(last.runsOut ? [`${own} what runs out next in your area: ${JSON.stringify(last.runsOut)}. See that it does not, where it fits beside the task above.${nests}`] : []),
    ...(last.leftBehind ? [`${own} what lies about and nobody needs: ${JSON.stringify(last.leftBehind)}. Look whether that is so and take it away when you are there, unless an order says to leave it.${nests}`] : [])];
}

/** Sentences of an order that hold the agent back. */
const LIMIT = /\b(?:nothing|nobody|never|not|don't|no|only|until|unless|except|without|keep|leave|must|first)\b/i;
const ORDERS_NAMED = 4;
/** The agent's open orders ("p1: NOW ada: ...") with their limits, for a task that is not one of them. */
export function ordersBeside(orders: string[]): string[] {
  if (!orders.length) return [];
  const line = (o: string): string => {
    const [, id, text] = /^(\w+): (?:(?:NOW|URGENT)\b *)*(?:\w+: *)?([\s\S]*)$/.exec(o) ?? ['', '', '', o], limits = text!.split(/(?<=[.;!?])\s+|\n/).filter((t) => LIMIT.test(t));
    return `- ${id}: ${JSON.stringify(short(text!, 160))}${limits.length ? ` Its limits: ${JSON.stringify(short(limits.join(' '), 400))}` : ''}`;
  };
  return ['Your open orders stand, and what they forbid holds in this task too. If the step is against one of them, do not do it: finish_task with status blocked.', ...orders.slice(0, ORDERS_NAMED).map(line),
    'Before you remove or change what stands, read the whole order with board_list.'];
}

/** The task a decision gets when no order goes before it: OWN_AN_HOUR in an hour at most, whatever was decided meanwhile. */
export function taskFor(s: Stored, fights: boolean, tick: number): { decision: Decision; text: string } | undefined {
  const d = standing(s);
  if (!d || d.stepDone || d.tries >= MAX_TRIES || (s.ownTicks ?? []).filter((t) => t <= tick && tick - t < 60 * TICKS_A_MINUTE).length >= OWN_AN_HOUR) return undefined;
  return { decision: d, text: `Your task now is what you decided yourself when you looked back at your work: ${d.word}. First step: ${JSON.stringify(d.step)}.${d.why ? ` Why: ${JSON.stringify(d.why)}.` : ''}${d.what ? ` It is judged by ${d.what}, ${amount(d.before?.[0] ?? undefined)} in the hour before.` : ''}
${d.word === 'NEXT WORK' ? 'Do the first step, then what the work needs after it, until it stands and runs by itself: build what does it without hands.' : 'Look whether it is still so, then do it so that the same work does not come back: build what does it without hands.'} ${nestText(fights)}
When it is done, call finish_task with status done. If it cannot be done, call finish_task with status blocked and say what is missing.` };
}
