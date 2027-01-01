// Labs never stand still: when nothing is researched, or nothing is queued behind the current research, one agent of
// the team is given the job to choose and queue the next technologies. Noticing costs one read of what the top right
// of the screen shows (current research and percent); the queue is what the last look at the technology screen showed,
// kept in this object (a new process knows none and looks). The team's wait is on the board.
// When the labs stand still for want of a pack, the duty itself puts first what can run (research-order.ts), without a model.
import type { ResearchView, Tech } from '../../rig/src/research.ts';
import type { Combat } from '../../rig/src/combat.ts';
import type { ToolRegistry } from './tools.ts';
import { HUMAN_PREFIX } from './board.ts';
import { afterAct } from './after-act.ts';
import type { Running, TeamFlow } from './science-team.ts';
import { CHANGE_MS, comesBack, headBlocked, isDry, SOME_STOCK, scarcest, shortOf, standIn, standsOn, there, type First, type Stood, type Supply, type Wish, type Wished } from './research-order.ts';

const NOT_QUEUED = 'technology was not queued';
/** The glance is taken at most this often. */
export const GLANCE_MS = 10_000;
/** The level rule for packs that spoil: the robot store is looked at this often (the team's rate, the map opens). */
export const LAND_MS = 60_000;
/** Packs that spoil: while they are there, the queued research that needs them is first (`level`). */
export const PERISHABLE = ['agricultural-science-pack'];
/** The same agent is given the job again this much later at the earliest; a teammate's claim lasts as long. */
export const AGAIN_MS = 90_000;
/** While nothing can be started, the job comes at most this often. */
export const STUCK_MS = 5 * 60_000;
/** While a pack holds research back: how often the production window is looked at for a new one (waits last at most 30 s, so within a minute). */
export const RECHECK_MS = 30_000;
/** The queue is about to end below this many entries. */
export const WANTED = 2;
/** "No research left" is said at most this often, by the whole team. */
export const SAY_AGAIN_MS = 20 * 60_000;
/** The progress of the current research is judged over this long. */
export const SLOW_MS = 30_000;
/** A topic is put first when it is this many times as fast as the current one. */
export const FASTER = 2;
/** After a switch there is no other for this long, unless the current research stands at speed 0. */
export const SWITCH_MS = 10 * 60_000;
/** Packs seen lying in labs and the chests feeding them count as supply spread over this many minutes. */
export const SPREAD_MIN = 10;
/** The team opens the technology screen to judge the topics once in this long (one look more in between: at most 12 an hour). */
export const LOOK_MS = 6 * 60_000;
/** A teammate's look at the technology screen stands for this agent's own this long. */
export const STAND_MS = LOOK_MS + 60_000;
/** The screen is looked at once more after a technology is over, when the last look of the team is this old: at most four an hour. */
export const FINISHED_MS = 15 * 60_000;
/** A pack with an empty store that was found to be made (belt-fed) is not asked about again by the team for this long. */
export const NOT_DRY_MS = 30 * 60_000;
/** Packs a start_research found (First.found) count this long: by then the team has read the store again. */
export const FOUND_MS = 10 * 60_000;
/** While nothing changes, the goal is read from the board at most this often. */
export const GOAL_MS = 60_000;
/** A technology name the screen's search did not find is not tried again for this long, by anybody. */
export const NAME_HOLD_MS = 20 * 60_000;
/** An enemy this near ends a nearOnly tool. */
export const CLOSE_TILES = 25;
const READ_MS = 500;
const QUEUE_SIZE = 7; // rig/src/research.ts QUEUE_MAX

/** The technology a line names as the goal: "research goal rocket-silo", also with is, to, a colon or quotes. */
export const goalIn = (text: string): string | undefined =>
  /research goal(?:\s+(?:is|to)\b|\s*[:=])*[\s"'`“‘]*([a-z][a-z0-9-]*[a-z0-9])/i.exec(text)?.[1]?.toLowerCase();

/** The technology a human's newest plan or order on the board names as the goal. */
export function researchGoal(plans: { by: string; text: string; at: number }[]): string | undefined {
  const said = plans.filter((p) => p.by.startsWith(HUMAN_PREFIX)).sort((a, b) => b.at - a.at).map((p) => goalIn(p.text));
  return said.find((n) => n);
}

/** The job while a goal is set: only what is on the way to it, in order. undefined: all of that is queued already. */
function goalJob(view: ResearchView, packs: string[] | undefined, head: string): { text: string; startable: number } | undefined {
  const g = view.goal!;
  const have = new Set([...view.researched, ...view.queue]);
  const onWay = new Set(g.chain.map((t) => t.name));
  const open: typeof g.chain = [];
  for (const t of g.chain) { // in order: a prerequisite comes before what needs it
    if (have.has(t.name) || t.trigger || (packs && !Object.keys(t.packs).every((p) => packs.includes(p)))) continue;
    if (!t.prerequisites.every((n) => have.has(n) || !onWay.has(n))) continue;
    have.add(t.name); open.push(t);
  }
  const acts = g.chain.filter((t) => t.trigger).map((t) => `${t.name} (${t.trigger})`).join(', ');
  const byDoing = acts ? [`On the way but not researched in labs, finished by doing what they need: ${acts}.`] : [];
  const goal = `The research goal is ${g.name}: queue nothing that is not on the way to it.`;
  if (!open.length) {
    if (g.chain.every((t) => view.queue.includes(t.name))) return undefined;
    return { startable: 0, text: [head, goal, 'Nothing further on the way can be queued now (packs not made yet, or an action first).', ...byDoing].join('\n') };
  }
  const list = open.slice(0, Math.max(1, QUEUE_SIZE - view.queue.length));
  const first = view.queue.some((n) => !onWay.has(n)) ? ' with first: true (the queue holds other technologies)' : '';
  return { startable: list.length, text: [head, goal, `Queue these in ONE start_research call, in this order${first}:`, ...list.map((t) => offer({ ...t, seconds: 0, progress: 0 })), ...byDoing].join('\n') };
}

type Current = ResearchView['current'];
const pct = (c: NonNullable<Current>) => Math.round(c.progress * 100);

/** The state line: what is researched, how far, how many wait behind it, or that the labs are idle. */
export const researchState = (current: Current, queue: string[] | undefined): string =>
  current ? `Research: ${current.name} ${pct(current)}%${queue ? `, ${Math.max(0, queue.length - 1)} queued behind it` : ''}.` : 'Research: LABS IDLE (nothing is being researched).';

const cost = (t: Tech) => `${t.units} x ${Object.entries(t.packs).map(([p, n]) => `${n > 1 ? `${n} ` : ''}${p.replace(/-science-pack$/, '')}`).join(' + ')}`;
const offer = (t: Tech) => `- ${t.name} (${t.unlocks?.length ? `unlocks ${t.unlocks.slice(0, 3).join(', ')}${t.unlocks.length > 3 ? ', ...' : ''}; ` : ''}${cost(t)})`;

const COLOUR: Record<string, string> = { 'automation-science-pack': 'red', 'logistic-science-pack': 'green' };
const colour = (p: string) => COLOUR[p] ?? p.replace(/-science-pack$/, '');

/** A further pack is what holds research back: the pack that opens the most, and the line that says so. */
export type Stuck = { pack: string; line: string; /** The packs the labs get, kept on the board for a new process. */ packs?: string[] };
/** Nothing on the screen can be started with the packs: which single further pack opens what. undefined: something can be started, or no one pack would open anything. */
export function stuckOn(view: ResearchView, packs: string[], labs?: number): Stuck | undefined {
  const opens = new Map<string, number>();
  for (const t of view.available) {
    const lack = Object.keys(t.packs).filter((p) => !packs.includes(p));
    if (!lack.length) return undefined;
    if (lack.length === 1) opens.set(lack[0]!, (opens.get(lack[0]!) ?? 0) + 1);
  }
  const next = [...opens].sort((a, b) => b[1] - a[1]);
  if (!next.length) return undefined;
  const list = next.slice(0, 2).map(([p, n], i) => `${colour(p)} (${i ? n : `opens ${n} technologies`})`).join(', ');
  return { pack: next[0]![0], line: `no research left with ${packs.map(colour).join(' and ')}: ${labs ? `${labs} labs` : 'labs'} idle; next pack: ${list}` };
}

/** The job's text. packs: the science packs to be had (undefined: not known); startable 0: nothing can be started; undefined: the way to the goal is queued. */
export function researchJob(view: ResearchView, packs: string[] | undefined, goals: string[]): { text: string; startable: number } | undefined {
  const open = view.available.filter((t) => !view.queue.includes(t.name) && (!packs || Object.keys(t.packs).every((p) => packs.includes(p)))).sort((a, b) => a.units - b.units);
  const why = view.current ? `only ${view.queue.length} technology is in the research queue (${view.queue.join(', ')})` : 'the labs stand idle: nothing is being researched';
  const head = `JOB (research), when your hands are free: ${why}.`;
  if (view.goal?.known && !view.goal.researched) return goalJob(view, packs, head);
  const goal = goals.length ? [`The owner's goal of this session (data): ${JSON.stringify(goals.join(' / ').slice(0, 400))}.`] : [];
  const lab = packs ? `the science packs to be had (${packs.map((p) => p.replace(/-science-pack$/, '')).join(', ')})` : 'the packs listed (which packs are to be had is not known)';
  // Technologies finished by an action are never queued, so they are named whether or not something else can start.
  const act = view.by_action.map((a) => `${a.name} (${a.trigger})`).join(', ');
  const byDoing = act ? [`Not researched in labs, finished by doing what they need: ${act}.`] : [];
  if (!open.length) {
    return { startable: 0, text: [head, `Nothing can be started with ${lab}.${act ? '' : ' Making a further science pack would open more.'}`, ...byDoing, ...goal].join('\n') };
  }
  return { startable: open.length, text: [head, `Choose up to 4 and queue them in ONE start_research call (names, in order). Startable now with ${lab}:`, ...open.slice(0, 16).map(offer), ...byDoing, ...goal].join('\n') };
}

/** Packs of each kind a minute that the labs can be fed with: made (production window) and seen in stock. */
export function supplyOf(made: Record<string, number>, stock: Record<string, number>): Record<string, number> {
  const s = { ...made };
  for (const [p, n] of Object.entries(stock)) s[p] = (s[p] ?? 0) + n / SPREAD_MIN;
  return s;
}

/** Units of a topic a minute that the supply feeds: what its scarcest pack allows. */
export const speedOf = (t: Tech, supply: Record<string, number>): number =>
  Math.min(...Object.entries(t.packs).map(([p, n]) => (supply[p] ?? 0) / n));

/** The line while every startable topic stands: the packs there are none of, those most topics lack first. */
function waitsFor(topics: Tech[], supply: Record<string, number>): { pack: string; line: string } | undefined {
  const lack = new Map<string, number>();
  for (const t of topics) for (const p of Object.keys(t.packs)) if (!supply[p]) lack.set(p, (lack.get(p) ?? 0) + 1);
  const top = [...lack].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([p]) => p);
  if (!top.length) return undefined;
  return { pack: top[0]!, line: `research waits: every open topic lacks a pack; no ${top.map(colour).join(' or ')} science packs made lately or in stock, make them` };
}

/** The team's one record (a small file beside the board). */
export type Switch = {
  /** When a topic was last put first. */ at?: number;
  /** When an agent last set out to judge the topics. */ looked?: number;
  /** When the technology screen was last read. */ seen?: number;
  /** Spaces those looks: each adds LOOK_MS, one may run ahead. */ tat?: number;
  /** When the wait was last said. */ said?: number;
  /** What any agent saw inside a lab, by "x,y" (run.ts teamPacks). */ labs?: Record<string, { tick: number; items: Record<string, number> }>;
  /** What the holder of an order put first. */ wish?: Wish;
  /** Found researched when it was to go first: no agent tries it again. */ gone?: string[];
  /** Packs with an empty store that were found to be made, and when. */ fed?: Record<string, number>;
  /** The technology that waits for its packs behind the one that runs in its place. */ waits?: string;
  /** How the waiting one came to be first: so it stands again when it is back. */ waitsNow?: First;
  /** The one the duty put first. */ put?: Tech;
  /** What the duty put in only to fill in (endless, or not queued before): whatever way one comes to be first, a queued one that can run goes ahead of it. */ fill?: string[];
  /** The queue when last seen, and when that was. */ queue?: string[]; queueAt?: number;
  /** What could be researched when a teammate last looked: an agent that never looked checks with it. */ topics?: Tech[];
  /** The first technology, and who put it there. */ first?: First;
  /** What the labs stood still on lately. */ stood?: Record<string, Stood>;
  /** When it was last looked whether the packs suffice again. */ checked?: number;
  /** No look at a standstill before this: nothing can run. */ rest?: number;
  /** The head of the queue that cannot run: when the network was last read for it, and the job already given (headBlocked). */ head?: { at?: number; net?: Record<string, number>; /** Each job given, by key: when its fact was last seen. */ said?: Record<string, number> };
  /** The level rule's last look; name: the research that is to be first while spoiling packs are there; none: none were. */ level?: { at: number; name?: string; none?: boolean; /** The networks at that look. */ net?: Record<string, number>; /** The hold was released: what spoiling packs labs hold are leftovers until more land. */ left?: boolean };
  /** For the science line of all agents (science-team.ts): the newest ten minutes of production on Nauvis, and the research that runs. */ flow?: TeamFlow; run?: Running;
};
/** Reads and changes the record in one step. */
export type SwitchRecord = <T>(f: (r: Switch) => T) => Promise<T>;

export type DutyOptions = {
  /** The team's record of switching (the board). Absent: this agent alone. */
  record?: SwitchRecord;
  /** The board of that record: with it a write after an act that finds the record busy is kept and made later (after-act.ts). */
  board?: object;
  /** Each science pack the team saw lying in labs and chests. Also shares what this agent saw. */
  stock?: () => Promise<Record<string, number>>;
  /** Science packs in store on the planet with the labs, as the team last read it (supply-duty.ts): counts where it shows more than stock. */
  store?: () => Promise<Record<string, number>>;
  /** These packs in the robot networks of the labs' planet, looked at with the map open; undefined: not now, no screen opened; null: a screen was opened, nothing read. */
  arrived?: (packs: string[]) => Promise<Record<string, number> | null | undefined>;
  /** For the trace: a look of the level rule that came to nothing, and at which step; it is tried again at the next turn. */
  missed?: (why: string) => void;
  /** After stock: has anyone seen inside a lab? If not, a pack neither made nor in stock is unknown, not 0. Absent: yes. */
  labsSeen?: () => Promise<boolean>;
  /** Packs made a minute in the last ten minutes (production window); undefined: not looked at now. Absent: no topic is put ahead. */
  rates?: () => Promise<Record<string, number> | undefined>;
  /** The research shown at the top right of the screen; null: none. */
  glance(): Promise<Current>;
  /** Opens the technology screen; undefined: it could not be looked at now (a window in use, a fight). */
  view(goal?: string): Promise<ResearchView | undefined>;
  /** The technology a human named as the research goal (researchGoal). */
  goal?: () => Promise<string | undefined>;
  /** The goal is no technology of this game: called at the look that finds that out. */
  unknownGoal?: (name: string) => Promise<void>;
  /** The science packs the production window shows as made or used; undefined: not known. */
  packs(): Promise<string[] | undefined>;
  /** The packs noted with the team's hold, for a process that has seen none yet. */
  known?: () => Promise<string[] | undefined>;
  /** Takes the job for this agent, or sets anew how long it holds (false: a teammate has it). Absent: this agent alone. */
  claim?: (forMs: number) => Promise<boolean>;
  goals(): Promise<string[]>;
  /** Puts a technology first by hand (behind: the queued one that stands second; keep: never taken out of a full queue). undefined: not now (a fight, a window in use). Absent: the model gets the job. */
  start?: (name: string, behind: string | undefined, keep: string[]) => Promise<{ ok: boolean; queue: string[]; reason?: string } | undefined>;
  /** What humans want first (research-order.ts wished). researched: names that are done. */
  wishes?: (known: string[], researched?: string[]) => Promise<Wished>;
  /** A technology with endless levels. */
  endless?: (name: string) => boolean;
  /** The labs have no or too little power, as last seen: no pack helps. */
  dark?: () => Promise<boolean>;
  /** The machine that makes this pack, in words; undefined: none is known. */
  maker?: (pack: string) => Promise<string | undefined>;
  /** For the trace: what was put first and why. */
  put?: (e: { name: string; instead: string; ok: boolean; reason: string }) => void;
  trouble?: () => boolean;
  now?: () => number;
  /** How many labs this agent knows of. */
  labs?: () => Promise<number | undefined>;
  /** Tells the team what holds research back (undefined: nothing does). True: the line is due to be said now. Absent: this agent alone. */
  stuck?: (s: Stuck | undefined) => Promise<boolean>;
};

export function researchDuty(o: DutyOptions) {
  const now = o.now ?? Date.now;
  let glanceAt = -Infinity, last: Current | undefined, notBefore = -Infinity, busy = false, saidAt = -Infinity;
  let checked: string | undefined; // the goal the technology screen was last asked about
  let seen: string[] | undefined; // the queue at the last look at the technology screen
  const glance = async (): Promise<Current | undefined> => {
    if (now() - glanceAt >= GLANCE_MS) { glanceAt = now(); last = await o.glance().catch(() => undefined); }
    return last;
  };
  /** The queue as far as known: from the current research on in the queue last seen; undefined: not known. */
  const queueOf = (c: Current): string[] | undefined => {
    if (!c) return [];
    const i = seen?.indexOf(c.name) ?? -1;
    return i < 0 ? undefined : seen!.slice(i);
  };
  let finishedAt = -Infinity;
  /** A technology of the queue is over, and nobody looked at the screen for FINISHED_MS: one look shows the team what was researched (tech-use.ts). */
  const finished = async (c: Current): Promise<boolean> => {
    if (!c || (seen?.indexOf(c.name) ?? -1) < 1 || now() - finishedAt < AGAIN_MS) return false;
    finishedAt = now();
    return now() - ((await record((r) => r.seen)) ?? -Infinity) >= FINISHED_MS;
  };
  let known: string[] | undefined; // the last packs seen: still true when the window shows none (idle labs use nothing)
  let holding: { packs: string[]; full: number } | undefined; // while held: the packs then, and when the screen is looked at again anyway
  const packsNow = async (): Promise<string[] | undefined> => {
    const p = await o.packs();
    if (p?.length) return (known = p);
    if (!known) { const k = await o.known?.(); if (k?.length) known = k; } // none noted: not known
    return known;
  };
  // The current research since when and how far, to see whether it moves; the last view's topics give units and unit time.
  let since: { name: string; at: number; progress: number } | undefined;
  let topics: Tech[] = [];
  let pace: number | undefined; // units a minute of the current research over the last span, when its size is known
  let checkAt = -Infinity;
  const own: Switch = {};
  const record: SwitchRecord = o.record ?? (async (f) => f(own));
  let goal: string | undefined, goalAt = -Infinity;
  const goalNow = async () => {
    if (now() - goalAt >= GOAL_MS) { goal = await o.goal?.(); goalAt = now(); }
    return goal;
  };
  /** Packs found in store after the team's last reading of it, by the start_research that put the first one first. */
  const found = async (): Promise<Record<string, number>> => {
    const f = await record((r) => r.first);
    return f?.found && now() - f.at < FOUND_MS ? f.found : {};
  };
  /** The packs to be had besides those made: what was seen lying (stock), and what stands in store. */
  const stockNow = async (): Promise<Record<string, number>> => {
    const all = { ...(await o.stock?.()) };
    for (const [p, n] of [...Object.entries((await o.store?.().catch(() => undefined)) ?? {}), ...Object.entries(await found())]) all[p] = Math.max(all[p] ?? 0, n);
    return all;
  };
  /** The store's counts, without a 0 for a pack a lab holds: it is not at 0 (as research-order.ts does). */
  const storeNow = async (): Promise<Record<string, number>> => {
    const store = { ...((await o.store?.().catch(() => undefined)) ?? {}) };
    for (const [p, n] of Object.entries(await found())) if (store[p] === 0) store[p] = n;
    if (!Object.values(store).includes(0)) return store;
    const labs = Object.values((await record((r) => r.labs)) ?? {});
    return Object.fromEntries(Object.entries(store).filter(([p, n]) => n !== 0 || !labs.some((l) => (l.items[p] ?? 0) > 0)));
  };
  /** The current one needs a pack the store holds none of: whether it is made is looked at before anything changes (instead). */
  const emptyStore = async (c: NonNullable<Current>): Promise<boolean> => {
    const store = await storeNow();
    if (!Object.values(store).includes(0)) return false;
    const t = topics.find((x) => x.name === c.name) ?? (await record((r) => r.topics))?.find((x) => x.name === c.name);
    if (!t) return false;
    const fed = (await record((r) => r.fed)) ?? {};
    return Object.keys(t.packs).some((p) => store[p] === 0 && now() - (fed[p] ?? -Infinity) >= NOT_DRY_MS);
  };
  /** True at the end of a span in which the current research moved so little that another topic could be FASTER times as fast. */
  const crawls = async (c: Current): Promise<boolean> => {
    if (!c) { since = undefined; return false; }
    if (since?.name !== c.name || c.progress < since.progress) since = { name: c.name, at: glanceAt, progress: c.progress };
    const ms = glanceAt - since.at;
    if (ms < SLOW_MS) return false;
    const gained = c.progress - since.progress;
    since = { name: c.name, at: glanceAt, progress: c.progress };
    // A new process has looked at nothing yet: that one lab of 29 moves it is only to be seen with the size a teammate noted.
    const t = topics.find((x) => x.name === c.name) ?? (gained > 0 ? (await record((r) => r.topics))?.find((x) => x.name === c.name) : undefined);
    pace = t && (gained * t.units * 60_000) / ms;
    const labs = t && await o.labs?.();
    return labs ? gained * t!.units < labs * ms / 1000 / t!.seconds / FASTER : gained <= 0;
  };
  /** Puts one first by hand. False: not done; the team waits CHANGE_MS, or nothing when it was only not the moment. */
  const putFirst = async (tech: Tech, instead: string, behind: string | undefined, keep: string[], reason: string, noted: (r: Switch) => void, atOnce = false): Promise<boolean | undefined> => {
    const before = await record((r) => { if (!atOnce && now() - (r.at ?? -Infinity) < CHANGE_MS) return undefined; const at = r.at ?? 0; r.at = now(); return { at }; });
    if (!before) return undefined; // a teammate was quicker
    const got = await o.start!(tech.name, behind, keep).catch((e: unknown) => ({ ok: false, queue: [] as string[], reason: (e as Error).message }));
    if (!got) { await record((r) => { r.at = before.at; }); return undefined; }
    const done = got.queue[0] === tech.name;
    o.put?.({ name: tech.name, instead, ok: done, reason: done ? reason : got.reason ?? 'not first in the queue' });
    if (!done) {
      if (/already researched|unknown technology/.test(got.reason ?? '')) { // the last look is older than that
        topics = topics.filter((t) => t.name !== tech.name);
        await record((r) => { r.gone = [...(r.gone ?? []), tech.name]; delete r.stood?.[tech.name]; if (r.waits === tech.name) delete r.waits; });
      }
      return false;
    }
    const at = now();
    await afterAct(o.board ?? record, 'research put first', () => record((r) => {
      if (r.first && r.first.at > at && (r.first.by || r.first.name !== tech.name)) return; // written late: somebody put another one first since
      r.put = tech; r.first = { name: tech.name, at, by: 'duty' }; r.queue = got.queue; r.queueAt = at; noted(r);
    }));
    seen = got.queue; last = { name: tech.name, progress: tech.progress }; since = undefined; pace = undefined;
    await o.stuck?.(undefined);
    return true;
  };
  const NONE: Wished = { names: [], at: 0, ordered: [] };
  /** Who put the current technology first. One nobody noted stands there by hand, or because its turn came (at 0: any order goes ahead); after: not known which. */
  const firstOf = (r: Switch, c: NonNullable<Current>): First => {
    if (r.first?.name === c.name) return r.first;
    if (r.first && r.first.at >= glanceAt) return { name: c.name, at: r.first.at }; // changed since this agent's glance
    return (r.first = r.first ? { name: c.name, at: now(), after: r.first.name } : { name: c.name, at: 0 });
  };
  /** The labs stand still on the current technology: what can run goes first. A text: the hands failed, the model gets the job. */
  const instead = async (c: NonNullable<Current>, byStore = false): Promise<string | undefined> => {
    if (await o.dark?.()) return undefined;
    const stock = await stockNow(), inside = (await o.labsSeen?.()) ?? true;
    const due = await record((r) => {
      if (now() - (r.looked ?? -Infinity) < AGAIN_MS || now() - (r.at ?? -Infinity) < CHANGE_MS || now() < (r.rest ?? -Infinity)) return false;
      r.looked = now();
      return true;
    });
    if (!due) return undefined;
    const made = await o.rates!();
    if (!made) return undefined;
    const store = await storeNow(), labs = await o.labs?.();
    if (byStore) {
      const t = topics.find((x) => x.name === c.name) ?? (await record((r) => r.topics))?.find((x) => x.name === c.name);
      if (!t || !isDry(t, made, store, labs)) { // a standstill may still be seen
        await record((r) => { delete r.looked; for (const p of Object.keys(t?.packs ?? {})) if (store[p] === 0) (r.fed ??= {})[p] = now(); });
        return undefined;
      }
    }
    const view = await o.view(goal);
    if (!view) return undefined;
    topics = view.available; seen = view.queue; last = view.current;
    const cur = view.available.find((t) => t.name === view.current?.name);
    if (!cur || cur.name !== c.name) return undefined;
    const supply: Supply = { made, stock }, queue = view.queue;
    const want = (await o.wishes?.([...queue, ...topics.map((t) => t.name)], view.researched)) ?? NONE;
    const wishes = [...want.names, ...(view.goal?.known && !view.goal.researched ? view.goal.chain.map((t) => t.name) : [])];
    const stood = await record((r) => {
      r.seen = r.queueAt = now(); r.topics = topics; r.queue = queue;
      r.fill = (r.fill ?? []).filter((n) => queue.includes(n));
      for (const n of Object.keys(r.stood ?? {})) if (!topics.some((t) => t.name === n)) delete r.stood![n]; // researched since
      (r.stood ??= {})[cur.name] = standsOn(cur, supply, now(), labs, r.put?.name === cur.name && r.first?.name === cur.name && r.first.by === 'duty' && now() - (r.at ?? -Infinity) < CHANGE_MS + 2 * SLOW_MS);
      return { ...r.stood };
    });
    const { waits, was, fill } = await record((r) => { const f = firstOf(r, cur); return { fill: r.fill, ...(r.waits && f.by === 'duty' && queue.includes(r.waits) ? { waits: r.waits, was: r.waitsNow } : { waits: cur.name, was: f }) }; });
    const seenLabs = Object.values((await record((r) => r.labs)) ?? {});
    const held = seenLabs.length ? Object.fromEntries(Object.keys(cur.packs).map((p) => [p, seenLabs.filter((l) => (l.items[p] ?? 0) > 0).length / seenLabs.length])) : undefined;
    const known = inside ? undefined : await packsNow(), keep = [...new Set([...want.ordered, ...wishes, waits])];
    const best = standIn({ view, current: cur.name, supply, store, now: now(), ...(pace && !isDry(cur, made, store, labs) ? { pace } : {}), ...(labs ? { labs } : {}), wishes, stood, ...(known ? { known } : {}), queueMax: QUEUE_SIZE, keep, ...(fill ? { fill } : {}), ...(o.endless ? { endless: o.endless } : {}) });
    if (!best) {
      await record((r) => { r.rest = now() + LOOK_MS; });
      const none = Object.keys(cur.packs).filter((p) => !there(p, supply));
      const pack = scarcest(none.length ? { ...cur, packs: Object.fromEntries(none.map((p) => [p, cur.packs[p]!])) } : cur, supply, held);
      // nobody saw inside a lab: which of several unseen packs holds it is not known, so all are named
      const named = !inside && none.length > 1 ? none.map(colour).join(' or ') : colour(pack);
      const short = (made[pack] ?? 0) > 0 || (stock[pack] ?? 0) > 0 ? `too few ${named} science packs are made, make more` : `no ${named} science packs made lately or in stock, make them`;
      const wait = { pack, line: `research waits: ${cur.name} stands and nothing queued can run: ${short}` };
      const say = await record((r) => { if (now() - (r.said ?? -Infinity) < SAY_AGAIN_MS) return false; r.said = now(); return true; });
      if (!say) return undefined;
      const by = await o.maker?.(wait.pack).catch(() => undefined);
      await o.stuck?.({ pack: wait.pack, line: `${wait.line}; ${by ?? `no machine that makes ${colour(wait.pack)} packs is known: build one`}`, packs: Object.keys(supply.made).filter((p) => supply.made[p]! > 0) });
      return undefined;
    }
    const lack = colour(scarcest(cur, supply, held));
    const ok = await putFirst(best, cur.name, waits === best.name ? undefined : waits, keep, `the labs stood still, short of ${lack} science packs`, (r) => {
      if (waits === best.name) { delete r.waits; delete r.waitsNow; if (was) r.first = { ...was, name: best.name }; } else { r.waits = waits; if (was) r.waitsNow = was; else delete r.waitsNow; }
      if (!queue.includes(best.name) || o.endless?.(best.name)) r.fill = [...new Set([...(r.fill ?? []), best.name])];
      delete r.stood?.[best.name];
    });
    if (ok !== false) return undefined;
    notBefore = now() + AGAIN_MS;
    return [`JOB (research), when your hands are free: the labs stand almost still on ${cur.name}, short of ${lack} science packs.`,
      `Put a faster topic ahead of it in ONE start_research call with first: true (${cur.name} stays queued behind it):`, offer(best)].join('\n');
  };
  type Kept = { fill: string[]; waits?: string; stood: Record<string, Stood>; gone: string[] };
  /** What goes ahead of the current one when its packs suffice. What was put first by hand stays while the labs work: only a later order goes ahead of it. */
  const ahead = (c: NonNullable<Current>, first: First, r: Kept, want: Wished, all: Tech[], queue: string[]) => {
    const duty = first.by === 'duty', turn = !first.by && !first.at, only = (duty || turn) && r.fill.includes(c.name);
    const wishes = duty || first.by === 'own' || want.at > first.at ? want.names : [];
    const order = [...new Set([...wishes, ...(duty && r.waits ? [r.waits] : []), ...(only ? queue.filter((n) => !r.fill.includes(n) && !o.endless?.(n)) : [])])], at = order.indexOf(c.name);
    const targets = (at < 0 ? order : order.slice(0, at)).flatMap((n) => {
      if (r.gone.includes(n)) return [];
      const stood = r.stood[n], tech = all.find((t) => t.name === n) ?? stood?.tech;
      return tech && Object.keys(tech.packs).length ? [{ tech, ...(stood ? { stood, fresh: want.at > stood.at && want.names.includes(n) } : {}) }] : [];
    });
    return { only, targets, wanted: [...wishes, ...(r.waits ? [r.waits] : [])] };
  };
  /**
   * The level rule, once a LAND_MS: while packs that spoil are in the labs' robot network or in the labs, the first queued
   * research that needs them and has its other packs is first. 'first': it was put there now. 'hold': it is first, or it
   * could not be looked at: nothing else the duty does moves another ahead. Only a try that opened no screen leaves the
   * minute unused. A held research that crawls is released or said (released).
   */
  const level = async (c: NonNullable<Current>): Promise<'first' | 'hold' | undefined> => {
    const got = await record((r) => ({ was: r.level, topics: r.topics ?? [], queue: r.queue ?? [], queueAt: r.queueAt ?? -Infinity }));
    const joined = (x: Tech[]) => [...x, ...got.topics.filter((t) => !x.some((y) => y.name === t.name))];
    const spoils = (t?: Tech) => !!t && PERISHABLE.some((p) => p in t.packs);
    let all = joined(topics), queue = got.queue;
    const cur = all.find((t) => t.name === c.name);
    const holds = got.was?.name === c.name ? 'hold' : undefined;
    if (!all.some(spoils) || await o.dark?.()) return holds; // nothing known needs one: no look
    const before = await record((r) => { if (now() - (r.level?.at ?? -Infinity) < LAND_MS) return undefined; const at = r.level?.at ?? 0; r.level = { ...r.level, at: now() }; return { at }; });
    if (!before) return holds;
    const miss = async (why: string, opened = true) => {
      const held = holds ?? (spoils(cur) && !got.was?.none ? 'hold' as const : undefined);
      // the minute kept, the hold also stands for the turns until the next try
      await record((r) => { r.level = { ...r.level, ...(opened ? (held ? { name: c.name } : {}) : { at: before.at }) } as Switch['level']; });
      o.missed?.(why);
      return held;
    };
    const net = await o.arrived!([...new Set([...PERISHABLE, ...all.flatMap((t) => Object.keys(t.packs))])]);
    if (!net) return miss('store not looked at', net === null);
    const left = !!got.was?.left && !PERISHABLE.some((p) => (net[p] ?? 0) > SOME_STOCK);
    /** What this look came to, with what it read. */
    const noted = (x: { name?: string; none?: boolean }) => record((r) => { r.level = { at: now(), net, ...(left ? { left } : {}), ...x }; });
    await record((r) => { r.level = { ...r.level!, net, left }; });
    await o.stock?.(); // brings the record of what lies in the labs up to date
    const labs = Object.values((await record((r) => r.labs)) ?? {});
    const inLabs = (p: string) => labs.some((l) => (l.items[p] ?? 0) > 0);
    const here = PERISHABLE.filter((p) => (net[p] ?? 0) > SOME_STOCK || (!left && inLabs(p)));
    if (!here.length) { await noted({ none: true }); return undefined; }
    if (!cur || now() - got.queueAt >= LOOK_MS) { // others may have queued something since
      const view = await o.view(goal);
      if (!view) return miss('technology screen not looked at');
      topics = view.available; seen = view.queue; last = view.current; queue = view.queue; all = joined(topics);
      await record((r) => { r.topics = view.available; r.queue = view.queue; r.queueAt = now(); });
      if (view.current?.name !== c.name) return undefined;
    }
    const store = await storeNow(), gone = (await record((r) => r.gone)) ?? [];
    const have = (p: string) => here.includes(p) || inLabs(p) || (net[p] ?? 0) > SOME_STOCK || (store[p] ?? 0) > SOME_STOCK;
    let made: Record<string, number> | undefined, chosen: Tech | undefined;
    for (const name of [c.name, ...queue.filter((n) => n !== c.name)]) {
      const t = gone.includes(name) ? undefined : all.find((x) => x.name === name);
      if (!t || !here.some((p) => p in t.packs)) continue;
      const lack = Object.keys(t.packs).filter((p) => !have(p));
      if (lack.length) {
        made ??= await o.rates!();
        if (!made) return miss('production not looked at');
        if (!lack.every((p) => there(p, { made: made!, stock: {} }))) continue;
      }
      chosen = t;
      break;
    }
    await noted(chosen ? { name: chosen.name } : {});
    if (!chosen) return undefined;
    if (chosen.name === c.name) return 'hold';
    const want = (await o.wishes?.([...queue, ...all.map((t) => t.name)])) ?? NONE;
    const waits = await record((r) => r.waits);
    const name = chosen.name;
    const ok = await putFirst(chosen, c.name, undefined, [...want.ordered, ...(waits ? [waits] : [])], 'its spoiling packs are here', (r) => {
      if (r.waits === name) { delete r.waits; delete r.waitsNow; }
      delete r.stood?.[name];
    }, true);
    if (ok === undefined) return miss('not put first');
    return ok ? 'first' : spoils(cur) ? 'hold' : undefined;
  };
  /**
   * The level rule holds the current research and it crawls. With every spoiling pack used up in the networks the hold is
   * released (true): what the labs still hold, or a record of them says, are leftovers. Else the team is told which pack
   * the labs lack, at most once in SAY_AGAIN_MS.
   */
  const released = async (c: NonNullable<Current>): Promise<boolean> => {
    if (await o.dark?.()) return false;
    const r = await record((x) => ({ net: x.level?.net, topics: x.topics ?? [], labs: Object.values(x.labs ?? {}) }));
    const net = r.net;
    if (!net) return false; // the networks were never read
    if (!PERISHABLE.some((p) => (net[p] ?? 0) > SOME_STOCK)) {
      await record((x) => { x.level = { at: x.level!.at, none: true, net, left: true }; });
      return true;
    }
    const t = topics.find((x) => x.name === c.name) ?? r.topics.find((x) => x.name === c.name);
    const holding = (p: string) => r.labs.filter((l) => (l.items[p] ?? 0) > 0).length;
    const pack = Object.keys(t?.packs ?? {}).filter((p) => !PERISHABLE.includes(p)).sort((a, b) => holding(a) - holding(b) || (net[a] ?? 0) - (net[b] ?? 0))[0];
    if (!pack) return false;
    const say = await record((x) => { if (now() - (x.said ?? -Infinity) < SAY_AGAIN_MS) return false; x.said = now(); return true; });
    if (say) await o.stuck?.({ pack, line: `research waits: ${c.name} hardly moves while spoiling packs wait: too few ${colour(pack)} science packs reach the labs, bring or make more` });
    return false;
  };
  /** The labs work: an ordered technology, or the one that waits, goes first again once its packs suffice for some minutes. */
  const backAgain = async (c: NonNullable<Current>): Promise<void> => {
    if (now() - checkAt < SLOW_MS) return;
    checkAt = now();
    const listed = await record((r) => r.topics ?? []);
    let all = [...topics, ...listed.filter((t) => !topics.some((x) => x.name === t.name))];
    const want = (await o.wishes?.([...(seen ?? []), ...all.map((t) => t.name)])) ?? NONE;
    const r = await record((x) => {
      if (x.waits === c.name) { delete x.waits; delete x.waitsNow; delete x.put; }
      const first = { ...firstOf(x, c) };
      if (first.by === 'own' || first.by === 'order') x.fill = x.fill?.filter((n) => n !== c.name); // chosen by now
      return { first, fill: x.fill ?? [], queue: x.queue ?? [], queueAt: x.queueAt ?? -Infinity, waits: x.waits, was: x.waitsNow, put: x.put, stood: { ...x.stood }, gone: x.gone ?? [], free: now() - (x.at ?? -Infinity) >= CHANGE_MS && now() - (x.checked ?? -Infinity) >= CHANGE_MS };
    });
    const unsure = r.first.after !== undefined;
    let first: First = unsure ? { name: c.name, at: 0 } : r.first, plan = ahead(c, first, r, want, all, r.queue); // unsure: as if its turn came
    const old = plan.only && now() - r.queueAt >= LOOK_MS; // others may have queued something since
    if ((!plan.targets.length && !old) || !r.free || await o.dark?.()) return;
    if (!(await record((x) => { if (now() - (x.checked ?? -Infinity) < CHANGE_MS) return false; x.checked = now(); return true; }))) return;
    const made = await o.rates!();
    if (!made) { await record((x) => { x.checked = 0; }); return; } // not the moment
    /** Reads the queue, and whether the turn of the current one came or somebody put it before the one that was first. False: not now, or it changed. */
    const look = async (): Promise<boolean> => {
      const view = await o.view(goal);
      if (!view) { await record((x) => { x.checked = 0; }); return false; }
      topics = all = view.available; seen = view.queue; last = view.current;
      if (view.current?.name !== c.name) return false;
      if (unsure) first = view.queue.includes(r.first.after!) ? { name: c.name, at: r.first.at } : { name: c.name, at: 0 };
      await record((x) => {
        x.topics = view.available; x.queue = view.queue; x.queueAt = now();
        if (unsure && x.first?.name === c.name && !x.first.by) { x.first = first; if (first.at) x.fill = x.fill?.filter((n) => n !== c.name); }
      });
      plan = ahead(c, first, r, want, all, view.queue);
      return true;
    };
    const looked = unsure || old;
    if (looked && !(await look())) return;
    const stock = await stockNow(), store = await storeNow(), labs = await o.labs?.();
    const pick = () => { const current = all.find((t) => t.name === c.name) ?? (r.put?.name === c.name ? r.put : undefined); return comesBack(plan.targets, { supply: { made, stock }, store, now: now(), ...(labs ? { labs } : {}), ...(current ? { current } : {}) }); };
    let back = pick();
    if (back && !looked && !plan.wanted.includes(back.name)) back = (await look()) ? pick() : undefined; // is it still queued?
    if (!back) return;
    const chosen = back;
    await putFirst(chosen, c.name, undefined, [...want.ordered, ...(r.waits ? [r.waits] : [])], 'its packs suffice for some minutes', (x) => {
      if (x.waits === chosen.name) { delete x.waits; delete x.waitsNow; if (r.was) x.first = { ...r.was, name: chosen.name }; }
    });
  };
  /**
   * The labs stand still and the duty moved nothing: when the head lacks a pack the network holds none of and a later entry
   * can run, that is the job. Given once for the whole team, again when the head, its lack or the entries change, or the same
   * fact comes back after SAY_AGAIN_MS unseen (a count going between 0 and 1 gives it no second time). None within CHANGE_MS
   * of a switch: a teammate may be reordering. A pack a lab holds is not missing (it may come by belt, past the network).
   */
  const blockedHead = async (c: NonNullable<Current>): Promise<string | undefined> => {
    const got = await record((r) => ({ at: r.at, level: r.level, head: r.head, topics: r.topics ?? [], queue: r.queue ?? [], queueAt: r.queueAt ?? -Infinity }));
    let all = [...topics, ...got.topics.filter((t) => !topics.some((x) => x.name === t.name))], queue = got.queue;
    const look = async (): Promise<boolean> => {
      const view = await o.view(goal);
      if (!view) return false;
      topics = all = view.available; seen = queue = view.queue; last = view.current;
      await record((r) => { r.topics = view.available; r.queue = view.queue; r.queueAt = now(); });
      return view.current?.name === c.name;
    };
    const switching = (at?: number) => now() - (at ?? -Infinity) < CHANGE_MS;
    if (switching(got.at)) return undefined;
    const old = now() - got.queueAt >= LOOK_MS || !all.some((t) => t.name === c.name);
    if (old && !(await look())) return undefined;
    // the level rule's reading where it is fresh, else one of our own, once a LAND_MS
    let net = got.level?.net && now() - got.level.at < LAND_MS ? got.level.net : got.head?.at !== undefined && now() - got.head.at < LAND_MS ? got.head.net : undefined;
    if (!net) {
      if (now() - (got.head?.at ?? -Infinity) < LAND_MS) return undefined;
      const read = await o.arrived!([...new Set(all.flatMap((t) => Object.keys(t.packs)))]);
      if (read === undefined) return undefined; // no screen opened: the next turn tries
      // a screen was opened: also with nothing read the next try waits
      await record((r) => { r.head = { ...(r.head?.said ? { said: r.head.said } : {}), at: now(), ...(read ? { net: read } : {}) }; });
      if (!read) return undefined;
      net = read;
    }
    await o.stock?.(); // brings the record of what lies in the labs up to date
    const labs = Object.values((await record((r) => r.labs)) ?? {});
    const held = all.flatMap((t) => Object.keys(t.packs)).filter((p) => labs.some((l) => (l.items[p] ?? 0) > 0));
    const job = headBlocked(c.name, queue, all, { ...net, ...Object.fromEntries(held.map((p) => [p, Math.max(net![p] ?? 0, 1)])) });
    if (!job) return undefined;
    const due = await record((r) => {
      if (switching(r.at)) return false; // one started while this agent looked
      const said = Object.fromEntries(Object.entries(r.head?.said ?? {}).filter(([, at]) => now() - at < SAY_AGAIN_MS));
      const fresh = said[job.key] === undefined;
      r.head = { ...r.head, said: { ...said, [job.key]: now() } };
      return fresh;
    });
    return due ? job.text : undefined;
  };
  /** The job that puts faster topics first; undefined: none is due (or only the team's line was). */
  const putAhead = async (): Promise<string | undefined> => {
    const stock = await stockNow(); // every stalled agent, so that the one that looks has what the others saw
    const inside = (await o.labsSeen?.()) ?? true;
    const due = await record((r) => {
      if (now() - (r.looked ?? -Infinity) < AGAIN_MS || (r.tat ?? 0) - now() > LOOK_MS) return false;
      r.looked = now(); // a look that fails holds the team back no longer than this
      return true;
    });
    if (!due) return undefined;
    const made = await o.rates!();
    const view = made && await o.view(goal);
    if (!view) return undefined;
    await record((r) => { r.seen = now(); r.tat = Math.max(r.tat ?? 0, now()) + LOOK_MS; });
    topics = view.available; seen = view.queue; last = view.current;
    const cur = view.available.find((t) => t.name === view.current?.name);
    if (!cur) return undefined;
    const supply = supplyOf(made, stock), store = await storeNow();
    // No lab seen inside: a pack neither made nor in stock is unknown, not 0. The topic counts as slow: no line says the
    // pack is missing, but a topic whose packs are known may go first, SWITCH_MS after the last switch at the earliest.
    const speed = speedOf(cur, supply), unknown = !inside && speed === 0;
    const way = view.goal?.known && !view.goal.researched ? new Set(view.goal.chain.map((t) => t.name)) : undefined;
    const startable = view.available.filter((t) => Object.keys(t.packs).length && (!way || way.has(t.name)));
    if (!unknown && [cur, ...startable].every((t) => speedOf(t, supply) === 0)) {
      const wait = waitsFor(startable, supply);
      const say = wait && await record((r) => {
        if (now() - (r.said ?? -Infinity) < SAY_AGAIN_MS) return false;
        r.said = now();
        return true;
      });
      if (say) await o.stuck?.({ ...wait, packs: Object.keys(supply).filter((p) => supply[p]! > 0) });
      return undefined;
    }
    const queued = (t: Tech) => view.queue.includes(t.name);
    let room = QUEUE_SIZE - view.queue.length;
    const list = startable
      .filter((t) => t !== cur && !isDry(t, made, store) && speedOf(t, supply) > 0 && speedOf(t, supply) >= FASTER * speed)
      .sort((a, b) => speedOf(b, supply) - speedOf(a, supply) || Number(queued(b)) - Number(queued(a)) || a.units - b.units)
      .filter((t) => queued(t) || room-- > 0)
      .slice(0, QUEUE_SIZE - 1); // several, so that the labs go on with a fast one when the first is done
    if (!list.length) return undefined;
    const take = await record((r) => {
      if ((speed > 0 || unknown) && now() - (r.at ?? -Infinity) < SWITCH_MS) return false;
      r.at = now();
      return true;
    });
    if (!take) return undefined;
    notBefore = now() + AGAIN_MS;
    const slow = Object.keys(cur.packs).sort((a, b) => (supply[a] ?? 0) / cur.packs[a]! - (supply[b] ?? 0) / cur.packs[b]!)[0]!;
    return [`JOB (research), when your hands are free: the labs stand almost still on ${cur.name}, short of ${colour(slow)} science packs (about ${Math.round(made[slow] ?? 0)} made a minute).`,
      `Put faster topics ahead of it in ONE start_research call with first: true (${cur.name} stays queued behind them):`,
      ...list.map(offer)].join('\n');
  };
  return {
    /** The state line, or undefined when it cannot be read. */
    line: async (): Promise<string | undefined> => { const c = await glance(); return c === undefined ? undefined : researchState(c, queueOf(c)); },
    /** The name of the current research as last glanced at; null: none; undefined: not to be read. */
    current: async (): Promise<string | null | undefined> => { const c = await glance(); return c && c.name; },
    /** The job's text when it is this agent's to do now, else undefined. */
    job: async (): Promise<string | undefined> => {
      if (busy || o.trouble?.()) return undefined;
      busy = true;
      try {
        if (o.rates) {
          const current = await glance();
          const rule = current && o.start && o.arrived ? await level(current) : undefined;
          if (rule === 'first') return undefined;
          const crawling = current !== undefined && await crawls(current);
          const held = rule === 'hold' && !(crawling && await released(current!)); // no stand-in, no comes-back
          const slow = !held && crawling;
          const empty = !held && !slow && !!current && !!o.start && await emptyStore(current);
          if (slow || empty) {
            const ahead = o.start ? await instead(current!, empty) : await putAhead();
            if (ahead) return ahead;
            const blocked = slow && o.arrived && last?.name === current!.name ? await blockedHead(current!) : undefined;
            if (blocked) return blocked;
          } else if (!held && current && o.start) await backAgain(current);
        }
        if (now() < notBefore) return undefined;
        if (holding && now() < holding.full) {
          const had = holding.packs;
          if (!(await packsNow())?.some((p) => !had.includes(p))) { notBefore = now() + RECHECK_MS; return undefined; }
        }
        holding = undefined;
        const c = await glance();
        const goal = await goalNow();
        // A goal not yet looked up is worth one look whatever the queue holds: a wrong name is answered at once.
        if (c === undefined || (goal === checked && (queueOf(c)?.length ?? 0) >= WANTED && !(await finished(c)))) return undefined;
        // Research runs and only the queue behind it is unknown here: a teammate's recent look stands for it.
        if (c && goal === checked && !queueOf(c)) {
          const at = await record((r) => r.seen);
          if (at !== undefined && now() - at < STAND_MS) { notBefore = now() + RECHECK_MS; return undefined; }
        }
        if (o.claim && !(await o.claim(AGAIN_MS))) return undefined;
        const view = await o.view(goal);
        if (!view) return undefined;
        checked = goal;
        topics = view.available;
        if (goal && view.goal && !view.goal.known) await o.unknownGoal?.(goal);
        seen = view.queue;
        last = view.current;
        if (o.start) await record((r) => { r.topics = topics; r.queue = view.queue; r.queueAt = now(); });
        if (view.queue.length >= WANTED) { await record((r) => { r.seen = now(); }); await o.stuck?.(undefined); return undefined; }
        const packs = await packsNow();
        const held = !view.current && !view.queue.length && packs ? stuckOn(view, packs, await o.labs?.()) : undefined;
        const due = await o.stuck?.(held && { ...held, packs: packs! });
        if (held) {
          holding = { packs: packs!, full: now() + STUCK_MS };
          notBefore = now() + RECHECK_MS;
          if (o.claim) await o.claim(STUCK_MS);
          if (!(due ?? now() - saidAt >= SAY_AGAIN_MS)) return undefined;
          saidAt = now();
          const act = view.by_action.map((a) => `${a.name} (${a.trigger})`).join(', ');
          return `${held.line}${act ? `\nNot researched in labs, finished by doing what they need: ${act}.` : ''}`;
        }
        const job = researchJob(view, packs, await o.goals());
        notBefore = now() + (job?.startable ? AGAIN_MS : STUCK_MS);
        if (!job?.startable && o.claim) await o.claim(STUCK_MS); // the whole team waits, not only this agent
        return job?.text;
      } catch {
        return undefined; // the screen or the board cannot be read: a later step tries again
      } finally { busy = false; }
    },
  };
}

/** For RunTaskOptions.near: an enemy within CLOSE_TILES, or health lower than at the last read of this call. */
export function closeAlarm(read: () => Promise<Combat>, now: () => number = Date.now): () => () => Promise<boolean> {
  return () => {
    let at = -Infinity, health: number | undefined, close = false;
    return async () => {
      if (close || now() - at < READ_MS) return close;
      at = now();
      const c = await read().catch(() => undefined);
      if (!c || c.health === null) return false;
      close = (health !== undefined && c.health < health - 1) || c.enemies.some((e) => e.distance <= CLOSE_TILES);
      health = c.health;
      return close;
    };
  };
}

type NameHolds = { heldResearch(): Promise<string[]>; holdResearch(names: string[], forMs: number): Promise<void> };

/** start_research with a memory of the team: a name the screen's search did not find is not typed again for NAME_HOLD_MS. */
export function withResearchHold(reg: ToolRegistry, board: NameHolds): ToolRegistry {
  const t = reg.get('start_research');
  if (!t) return reg;
  return reg.replace({
    ...t,
    run: async (h, input, ...rest) => {
      const names = input.names as string[];
      const held = new Set(await board.heldResearch().catch(() => []));
      const skipped = names.filter((n) => held.has(n));
      const why = skipped.length ? `${skipped.join(', ')}: the screen's search did not find it lately, not tried again for ${NAME_HOLD_MS / 60_000} minutes: choose another` : '';
      const left = names.filter((n) => !held.has(n));
      if (skipped.length && !left.length) return { ok: false as const, reason: why };
      const r = await t.run(h, { ...input, names: left }, ...rest);
      // Each failed search is held under its own name (also a prerequisite's). A single name has none before it,
      // unless a chain came with it; then the name asked for is held too, so it does not search again.
      const failed = new Set<string>();
      for (const part of r.ok ? [] : (r.reason ?? '').split('; ')) {
        const named = /^([a-z0-9-]+): (.*)$/.exec(part);
        if (named?.[2]!.startsWith(NOT_QUEUED)) failed.add(named[1]!);
        if (left.length === 1 && (named?.[2] ?? part).startsWith(NOT_QUEUED)) failed.add(left[0]!);
      }
      if (failed.size) await board.holdResearch([...failed], NAME_HOLD_MS).catch(() => {});
      return why ? { ...r, ok: false as const, reason: [why, r.ok ? '' : r.reason].filter(Boolean).join('; ') } : r;
    },
  });
}
