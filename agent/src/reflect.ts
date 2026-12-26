// The agent's own look back, every 15 minutes of play: when it is due, what is asked, how the answer is read, and what follows from it.
// Pure rules, no file, no clock and no model: reflect-run.ts runs them, reflect-facts.ts reads the records.
import { facts, gauge, numberLine, repeatLines, short, TITLE, type AgentHour, type Gauge, type Records, type Repeat } from './look-back.ts';
import { NESTS, nestText } from './needs.ts';

const MIN = 60_000, HOUR = 60 * MIN, TICKS_A_MINUTE = 3600;
export const DECISIONS = ['CONTINUE', 'CHANGE APPROACH', 'REMOVE CAUSE', 'GIVE UP', 'ASK FOR HELP'] as const;
export type Word = typeof DECISIONS[number];
/** Those that set the agent to something: they stand until their test time is over. */
const SETS: readonly Word[] = ['CHANGE APPROACH', 'REMOVE CAUSE'];

// ----- the setting -----

/** GAME/reflect/settings.json, read before every look back, so a change needs no restart. off_for: agents that do none. */
export type Settings = { on: boolean; minutes: number; full_every: number; off_for: string[] };
export const DEFAULTS: Settings = { on: true, minutes: 15, full_every: 4, off_for: [] };
/** What the file says; anything it does not say, or says wrongly, is the default. */
export function settingsOf(text: string | undefined): Settings {
  let v: Partial<Record<keyof Settings, unknown>> = {};
  try { v = Object(JSON.parse(text ?? '{}')) as typeof v; } catch { /* broken: the defaults */ }
  const whole = (x: unknown, least: number, other: number): number => (typeof x === 'number' && Number.isFinite(x) && x >= least ? Math.round(x) : other);
  return { on: typeof v.on === 'boolean' ? v.on : DEFAULTS.on, minutes: whole(v.minutes, 5, DEFAULTS.minutes), full_every: whole(v.full_every, 1, DEFAULTS.full_every), off_for: Array.isArray(v.off_for) ? v.off_for.map(String) : [] };
}

// ----- what is kept -----

export type Verdict = 'better' | 'worse' | 'same' | 'unknown';
export type Decision = {
  id: number; /** Wall clock (ms) and game tick. */ at: number; tick: number;
  word: Word; why: string; step: string; runsOut: string;
  /** What shows whether it helped: its words, how to read it again, the value then and at the last look. */
  what?: string; gauge?: Gauge; then?: number; later?: number;
  /** Minutes of play until it is judged. */ minutes: number;
  /** Set once judged. */ result?: Verdict;
  /** Why it ended before that. */ ended?: string;
  /** Tasks begun for it; stepDone: nothing more to do for it, only to be judged. */ tries: number; stepDone?: boolean;
  /** Decided and tried twice before without effect: kept for the team review, nothing follows from it. */ again?: boolean;
};
export type Stored = { /** The game it belongs to. */ game?: string; /** Tick of the last look back, or of the first moment of play. */ lastTick?: number; count: number; /** Tick of the last message for help. */ helpTick?: number; /** Tick when a decision was last given up before its test time. */ earlyTick?: number; decisions: Decision[] };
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

/** More of these is better; of everything else less is. */
const higherIsBetter = (d: Decision): boolean => d.gauge?.k === 'goal' && !/^nest /.test(d.gauge.what);
/** A change of less than a tenth, or of less than half a unit, is none. */
export function judge(d: Decision, later: number | undefined): Verdict {
  if (d.then === undefined || later === undefined) return 'unknown';
  const diff = (later - d.then) * (higherIsBetter(d) ? 1 : -1);
  return Math.abs(diff) < Math.max(0.5, Math.abs(d.then) * 0.1) ? 'same' : diff > 0 ? 'better' : 'worse';
}

/** The middle of a place moves a little with the work done there: this near (tiles) it is the same. */
const SAME_TILES = 60;
const sameGauge = (a: Gauge | undefined, b: Gauge | undefined): boolean => (a?.k === 'place' && b?.k === 'place' ? a.kind === b.kind && a.surface === b.surface && Math.hypot(a.x - b.x, a.y - b.y) <= SAME_TILES : JSON.stringify(a) === JSON.stringify(b));
const sameAs = (a: Pick<Decision, 'word' | 'gauge'>, b: Pick<Decision, 'word' | 'gauge'>): boolean => a.word === b.word && sameGauge(a.gauge, b.gauge);
/** The last two decisions of the same kind about the same number that are over did not help: judged so, or ended before that. */
export function triedTwice(s: Stored, d: Pick<Decision, 'word' | 'gauge'>): boolean {
  const last = s.decisions.filter((x) => (x.result || x.ended) && !x.again && sameAs(x, d)).slice(-2);
  return SETS.includes(d.word) && last.length === 2 && last.every((x) => x.result !== 'better');
}

// ----- the facts -----

/** One line of the sheet; with an id it is a number the decision can be measured by. */
export type Fact = { text: string; id?: string; gauge?: Gauge; what?: string; value?: number };
export const MAX_SHORT_LINES = 20;
const PLACES = 4;

const round = (n: number): string => String(Math.round(n * 10) / 10);
const goalLine = (h: AgentHour): string => {
  const o = h.orders[0];
  return !o ? 'Your order: none.' : o.end ? `Your order: none is open now; the last one, ${o.id}, ${o.end.how}: ${JSON.stringify(short(o.text, 120))}` : `Your order ${o.id}: ${JSON.stringify(short(o.text, 260))}`;
};
const gaugeOf = (g: Repeat): Gauge | undefined => {
  if (g.kind && g.at) return { k: 'place', kind: g.kind, surface: g.surface, x: g.at.x, y: g.at.y };
  const i = g.what.indexOf(': ');
  return i > 0 ? { k: 'fail', tool: g.what.slice(0, i), reason: g.what.slice(i + 2) } : undefined;
};

/** The sheet of one agent at a time (ms): its goal, its hour, and the work that came back, its own first. A full one has three more of it. */
export function factsOf(r: Records, agent: string, at: number, kind: 'short' | 'full'): Fact[] {
  const f = facts(r, [agent], at), h = f.hour[0]!, value = (g: Gauge) => gauge(r, agent, g, at - HOUR, at);
  const mine = (g: Repeat): number => g.byAgent.find(([a]) => a === agent)?.[1] ?? 0;
  const own = f.repeats.filter((g) => mine(g) >= 2).slice(0, PLACES - 1), shown = [...own, ...f.repeats.filter((g) => !own.includes(g))].slice(0, PLACES);
  const goal: Gauge | undefined = h.number && { k: 'goal', what: h.number.what }, now = goal && value(goal);
  const about = (id: string, k: 'keep' | 'carry'): Fact => { const g: Gauge = { k: 'own', kind: k }; return { id, gauge: g, what: `your minutes an hour ${TITLE[k]}`, value: Math.round(h.minutes[k]), text: `[${id}] ${TITLE[k]}: ${Math.round(h.minutes[k])} of your last 60 minutes.` }; };
  const rest = (['build', 'nest', 'look', 'move', 'other'] as const).map((k) => `${TITLE[k]} ${Math.round(h.minutes[k])}`).join(', ');
  return [
    { text: goalLine(h) },
    { text: `${goal && now !== undefined ? '[goal] ' : ''}Its number: ${numberLine(h)}`, ...(goal && now !== undefined ? { id: 'goal', gauge: goal, what: h.number!.what, value: now } : {}) },
    about('keep', 'keep'), about('carry', 'carry'),
    { id: 'deaths', gauge: { k: 'deaths' }, what: 'your deaths an hour', value: h.deaths, text: `[deaths] your deaths in the last hour: ${h.deaths}. Other minutes: ${rest}.` },
    ...shown.flatMap((g, i): Fact[] => {
      const id = `r${i + 1}`, gg = gaugeOf(g), v = gg && value(gg), [first, ...more] = repeatLines(g, i, `[${id}] came back in 6 hours, whole team:`);
      const what = g.at ? `the team's minutes an hour ${TITLE[g.kind!]} at ${g.at.x},${g.at.y}${g.surface === 'nauvis' ? '' : ` on ${g.surface}`}` : `times an hour of: ${short(g.what, 90)}`;
      return [{ text: first!, ...(gg && v !== undefined ? { id, gauge: gg, what, value: v } : {}) }, ...more.map((text) => ({ text }))];
    }),
    ...(kind === 'full' ? f.repeats.filter((g) => !shown.includes(g)).slice(0, 3).flatMap((g, i) => repeatLines(g, i, 'Also came back:')).map((text) => ({ text })) : []),
  ];
}

// ----- the question -----

/** What the driver knows beside the records. */
export type Around = { agent: string; fights: boolean; /** Tasks that ended since the last look back, the newest last: "done: ...". */ ended: string[]; /** The last word of the upkeep on what runs low. */ low?: string; tick: number };

export const SCHEMA: Record<string, unknown> = {
  type: 'object', additionalProperties: false, required: ['came_back', 'runs_out', 'why', 'decision', 'first_step', 'message', 'measured_by', 'look_after_minutes', 'can_go_on', 'cannot'],
  properties: {
    came_back: { type: 'string', description: 'What you did again and again, and what brings it back. "unknown" when the facts do not say.' },
    runs_out: { type: 'string', description: 'What will run out next in your area, and who takes care of it. Empty when nothing will.' },
    why: { type: 'string', description: 'One sentence: the reason for the decision, from the facts.' },
    decision: { type: 'string', enum: [...DECISIONS] },
    first_step: { type: 'string', description: 'One thing to do next, with its place. Empty for CONTINUE and ASK FOR HELP.' },
    message: { type: 'string', description: 'Only for ASK FOR HELP: the words said to the team, nothing before or after them. Else empty.' },
    measured_by: { type: 'string', description: 'The id in brackets of the number that will show whether it helped, such as goal or r1; "none" when no number does.' },
    look_after_minutes: { type: 'integer', description: 'When that number is judged: 20 at the earliest, more for a long way or a nest.' },
    can_go_on: { type: 'boolean', description: 'False only when a decision still stands and danger, or something it needs and cannot get, stops it.' },
    cannot: { type: 'string', description: 'When can_go_on is false: that danger or lack. Else empty.' },
  },
};

export const systemText = (agent: string, fights: boolean): string => `You are ${agent}, one of the players of a team that builds a factory in Factorio (Space Age). Between two tasks you look back at your own work for a moment and decide one thing for yourself. The facts are from the records: use only them, and say unknown where they say nothing.

- CONTINUE: a full answer. Right when the number of your work moves, when it is too early to tell, or when nothing better is seen. Being asked is no reason to change.
- REMOVE CAUSE: the same work comes back and its cause can be ended. Look ahead: what can you build now so that it does not come back?
- CHANGE APPROACH: the same way failed or did not move the number, and you know another one.
- GIVE UP: something you set yourself is not worth its time. An order is never given up here.
- ASK FOR HELP: only others can end it. One message to the team that says what you need and where.

An order given to you comes first: your first step has to fit beside it. The first step is something you can do yourself in the next minutes. Write short plain sentences.
${nestText(fights)}`;

const hm = (ms: number): string => new Date(ms).toISOString().slice(11, 16);
const amount = (n: number | undefined): string => (n === undefined ? 'unknown' : round(n));
const verdictWords: Record<Verdict, string> = { better: 'it helped', worse: 'it got worse', same: 'it did not move', unknown: 'nobody can tell' };
/** One earlier decision with its number then and now. */
const pastLine = (d: Decision, tick: number): string => {
  const min = Math.round((tick - d.tick) / TICKS_A_MINUTE), num = d.what ? ` Measured by ${d.what}: then ${amount(d.then)}, since then ${amount(d.later)}` : ' No number for it';
  return `${d.word}, ${min} min ago: ${JSON.stringify(short(d.step || d.why, 160))}.${num}${d.result ? `: ${verdictWords[d.result]}.` : '.'}${d.ended ? ` Ended early: ${short(d.ended, 100)}.` : ''}`;
};

/** The question. Its first lines are what became of the last decision. */
export function question(list: Fact[], s: Stored, a: Around, kind: 'short' | 'full'): string {
  const last = s.decisions.at(-1), now = standing(s), holds = now && !testDue(now, a.tick), past = (kind === 'full' ? s.decisions.slice(-4) : [last, now].filter((d, i, l) => d && l.indexOf(d) === i) as Decision[]);
  const before = past.map((d) => `Your decision ${pastLine(d, a.tick)}`);
  const ended = a.ended.slice(-3).map((t) => `A task of yours ended, ${JSON.stringify(short(t, 200))}`);
  const around = [...(a.low ? [`Upkeep says: ${short(a.low, 200)}`] : [])];
  const room = MAX_SHORT_LINES - before.length - ended.length - around.length, sheet = list.map((f) => f.text);
  return [
    'FACTS', ...before, ...(kind === 'full' ? sheet : sheet.slice(0, room)), ...ended, ...around, '',
    'QUESTIONS',
    '1. Did the number of your last decision move?',
    '2. What did you do again and again, and what brings it back?',
    '3. What will run out next in your area, and who takes care of it?',
    ...(kind === 'full' ? ['4. Of what you did in this hour: what will last, and what will have to be done again?', '5. Do you go on, or is there something you can build now so that the largest repeat does not come back?'] : ['4. Do you go on, or do you need something else?']),
    ...(holds ? [`Your decision ${now.word} (${JSON.stringify(short(now.step, 120))}) stands for ${Math.ceil((testTick(now) - a.tick) / TICKS_A_MINUTE)} more minutes: answer CONTINUE, or ASK FOR HELP, unless danger or something it needs and cannot get stops it. Then can_go_on is false and "cannot" says what.`] : []),
  ].join('\n');
}

// ----- the answer -----

export type Answer = { word: Word; why: string; step: string; cameBack: string; runsOut: string; message: string; /** Why the decision that stands cannot go on; empty: it can. */ cannot: string; minutes: number; /** Id of the number. */ by?: string };
export const LEAST_MINUTES = 20;
const MOST_MINUTES = 120;
const EMPTY = /^(?:none|nothing|no|unknown|n\/a|-|empty)?\.?$/i;

/** The answer read and checked, or why it is none. */
export function readAnswer(text: string, list: Fact[]): Answer | { bad: string } {
  let v: Record<string, unknown>;
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>; } catch { return { bad: 'no JSON' }; }
  const say = (k: string, n: number): string => { const t = typeof v[k] === 'string' ? short(v[k], n) : ''; return EMPTY.test(t) ? '' : t; };
  const word = DECISIONS.find((d) => d === String(v.decision ?? '').trim().toUpperCase());
  if (!word) return { bad: `no such decision: ${short(String(v.decision ?? 'none'), 40)}` };
  const step = say('first_step', 240), why = say('why', 200), message = say('message', 400);
  if (SETS.includes(word) && !step) return { bad: `${word} without a first step` };
  if (word === 'ASK FOR HELP' && !message) return { bad: 'ASK FOR HELP without a message' };
  const by = String(v.measured_by ?? '').replace(/[[\]\s]/g, ''), known = list.find((f) => f.id === by), m = Number(v.look_after_minutes);
  return { word, why, step, cameBack: say('came_back', 200), runsOut: say('runs_out', 200), message, cannot: v.can_go_on === false ? say('cannot', 160) : '', minutes: Math.min(MOST_MINUTES, Math.max(LEAST_MINUTES, Number.isFinite(m) ? Math.round(m) : LEAST_MINUTES)), ...(known ? { by } : {}) };
}

// ----- what follows -----

/** The lead and the team get at most one message of a look back in this time (ticks). */
export const HELP_EVERY = 60 * TICKS_A_MINUTE;
/** A decision is given up before its test time at most once in this time (ticks): looking back often must not become changing often. */
export const EARLY_EVERY = 60 * TICKS_A_MINUTE;
const since = (tick: number | undefined, now: number): number => (tick === undefined || now < tick ? Infinity : now - tick); // an older save: as if never
/** Tasks made for one decision, at most. */
export const MAX_TRIES = 2;

export type Taken = { decision: Decision; /** The standing one it ended before its time. */ early?: Decision; /** Wanted, but the standing decision goes on. */ held?: Word; /** One message to the team. */ message?: string };
/** Takes an answer into what is kept (changed in place). A decision that stands was not judged when the question was asked: it is replaced only when it cannot go on. */
export function take(s: Stored, a: Answer, list: Fact[], now: { at: number; tick: number }): Taken {
  const old = standing(s), leaves = a.word !== 'CONTINUE' && a.word !== 'ASK FOR HELP';
  const held = old && leaves && (!a.cannot || since(s.earlyTick, now.tick) < EARLY_EVERY) ? a.word : undefined, word = held ? 'CONTINUE' : a.word;
  const fact = list.find((f) => f.id === a.by);
  const d: Decision = { id: (s.decisions.at(-1)?.id ?? 0) + 1, at: now.at, tick: now.tick, word, why: a.why, step: held ? '' : word === 'ASK FOR HELP' ? a.message : a.step, runsOut: a.runsOut, minutes: a.minutes, tries: 0,
    ...(fact?.gauge ? { what: fact.what!, gauge: fact.gauge, ...(fact.value === undefined ? {} : { then: fact.value }) } : {}) };
  let early: Decision | undefined, message: string | undefined;
  if (old && leaves && !held) { old.ended = a.cannot; early = old; s.earlyTick = now.tick; }
  if (triedTwice(s, d)) d.again = true;
  if (word === 'ASK FOR HELP' && since(s.helpTick, now.tick) >= HELP_EVERY) { message = a.message; s.helpTick = now.tick; }
  s.decisions = [...s.decisions, d].slice(-KEPT);
  if (old && !old.ended && !s.decisions.includes(old)) s.decisions[0] = old; // what stands is never forgotten
  return { decision: d, ...(early ? { early } : {}), ...(held ? { held } : {}), ...(message ? { message } : {}) };
}

/** At most two lines for the prompts until the next look back; beside: the task is not about this. */
export function linesFor(s: Stored, fights: boolean): string[] {
  const d = standing(s), last = s.decisions.at(-1);
  if (d && !d.stepDone) {
    const nests = NESTS.test(`${d.step} ${d.why}`) ? ` ${nestText(fights)}` : '';
    return [`Your own look back at ${hm(d.at)} UTC decided ${d.word}: ${JSON.stringify(d.step)}${d.why ? ` (why: ${JSON.stringify(d.why)})` : ''}.`,
      `The task above comes first; do that step beside it where it fits.${d.what ? ` It is judged by ${d.what}, ${amount(d.then)} then.` : ''}${nests}`];
  }
  return last?.runsOut && !last.again ? [`Your own look back at ${hm(last.at)} UTC said what runs out next in your area: ${JSON.stringify(last.runsOut)}. See that it does not, where it fits beside the task above.`] : [];
}

/** The task a decision gets when no order goes before it. */
export function taskFor(s: Stored, fights: boolean): { decision: Decision; text: string } | undefined {
  const d = standing(s);
  if (!d || d.stepDone || d.tries >= MAX_TRIES) return undefined;
  return { decision: d, text: `Your task now is what you decided yourself when you looked back at your work: ${d.word}. First step: ${JSON.stringify(d.step)}.${d.why ? ` Why: ${JSON.stringify(d.why)}.` : ''}${d.what ? ` It is judged by ${d.what}, ${amount(d.then)} then.` : ''}
Look whether it is still so, then do it so that the same work does not come back: build what does it without hands. ${nestText(fights)}
When it is done, call finish_task with status done. If it cannot be done, call finish_task with status blocked and say what is missing.` };
}
