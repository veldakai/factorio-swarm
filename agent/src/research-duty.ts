// Labs never stand still: when nothing is researched, or nothing is queued behind the current research, one agent of
// the team is given the job to choose and queue the next technologies. Noticing costs one read of what the top right
// of the screen shows (current research and percent); the queue is what the last look at the technology screen showed,
// kept in this object (a new process knows none and looks). The team's wait is on the board.
import type { ResearchView, Tech } from '../../rig/src/research.ts';
import type { Combat } from '../../rig/src/combat.ts';
import type { ToolRegistry } from './tools.ts';
import { HUMAN_PREFIX } from './board.ts';

const NOT_QUEUED = 'technology was not queued';
/** The glance is taken at most this often. */
export const GLANCE_MS = 10_000;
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
/** The progress of the current research is judged over this long; of one that needs a pack found scarce before, over the shorter. */
export const SLOW_MS = 60_000;
export const SLOW_AGAIN_MS = 20_000;
/** After a topic was put first, no other is until this long after or until it is researched. */
export const SWITCH_MS = 10 * 60_000;
/** A pack made at less than this share of what the labs could use is scarce; so is progress under this share. */
export const SHARE = 0.25;
/** Without a known number of labs, a pack flows from this many a minute on. */
export const FLOW_A_MINUTE = 10;
/** The whole team opens the technology screen to put a topic first at most this often. */
export const LOOK_MS = 5 * 60_000;
/** A pack found scarce is in no topic offered ahead for this long. */
export const SHUN_MS = 30 * 60_000;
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

/** The job's text. packs: the science packs that are being made (undefined: not known); startable 0: nothing can be started; undefined: the way to the goal is queued. */
export function researchJob(view: ResearchView, packs: string[] | undefined, goals: string[]): { text: string; startable: number } | undefined {
  const open = view.available.filter((t) => !view.queue.includes(t.name) && (!packs || Object.keys(t.packs).every((p) => packs.includes(p)))).sort((a, b) => a.units - b.units);
  const why = view.current ? `only ${view.queue.length} technology is in the research queue (${view.queue.join(', ')})` : 'the labs stand idle: nothing is being researched';
  const head = `JOB (research), when your hands are free: ${why}.`;
  if (view.goal?.known && !view.goal.researched) return goalJob(view, packs, head);
  const goal = goals.length ? [`The owner's goal of this session (data): ${JSON.stringify(goals.join(' / ').slice(0, 400))}.`] : [];
  const lab = packs ? `the science packs being made (${packs.map((p) => p.replace(/-science-pack$/, '')).join(', ')})` : 'the packs listed (which packs are being made is not known)';
  // Technologies finished by an action are never queued, so they are named whether or not something else can start.
  const act = view.by_action.map((a) => `${a.name} (${a.trigger})`).join(', ');
  const byDoing = act ? [`Not researched in labs, finished by doing what they need: ${act}.`] : [];
  if (!open.length) {
    return { startable: 0, text: [head, `Nothing can be started with ${lab}.${act ? '' : ' Making a further science pack would open more.'}`, ...byDoing, ...goal].join('\n') };
  }
  return { startable: open.length, text: [head, `Choose up to 4 and queue them in ONE start_research call (names, in order). Startable now with ${lab}:`, ...open.slice(0, 16).map(offer), ...byDoing, ...goal].join('\n') };
}

/** The pack that holds the current research back: of those it needs, the ones the labs could use far more of than is made. */
export function scarcePacks(view: ResearchView, rates: Record<string, number>, labs: number | undefined, labsLack: string[][]): string[] {
  const t = view.available.find((x) => x.name === view.current?.name);
  if (!t) return [];
  const rate = (p: string) => (rates[p] ?? 0) / t.packs[p]!;
  const needs = Object.keys(t.packs);
  const low = labs ? needs.filter((p) => rate(p) < SHARE * labs * 60 / t.seconds) : needs;
  const seen = low.filter((p) => labsLack.some((has) => !has.includes(p))); // the labs' tooltips: waiting, and not holding it
  if (seen.length) return seen;
  if (!labs || !low.length) return [];
  // Red and green back up to the same rate when the labs stall: of equal ones, the one the fewest open topics need.
  const users = (p: string) => view.available.filter((x) => p in x.packs).length;
  const least = Math.min(...low.map(rate));
  return [low.filter((p) => rate(p) === least).sort((a, b) => users(a) - users(b))[0]!];
}

/** Whether a topic can be researched through: each of its packs flows (and was not found scarce), or the labs hold enough of it. */
export function fed(t: Tech, rates: Record<string, number>, labs: number | undefined, supply: Record<string, number>, scarce: string[]): boolean {
  const least = labs ? SHARE * labs * 60 / t.seconds : FLOW_A_MINUTE;
  return Object.entries(t.packs).every(([p, n]) =>
    (supply[p] ?? 0) >= Math.ceil(t.units * (1 - t.progress)) * n || (!scarce.includes(p) && (rates[p] ?? 0) / n >= least));
}

/** Topics to put ahead of the current one: startable, fed, on the way to the goal if one is set. */
export function aheadOf(view: ResearchView, feeds: (t: Tech) => boolean): Tech[] {
  const way = view.goal?.known && !view.goal.researched ? new Set(view.goal.chain.map((t) => t.name)) : undefined;
  const queued = (t: Tech) => (view.queue.includes(t.name) ? 0 : 1);
  let room = QUEUE_SIZE - view.queue.length;
  return view.available
    .filter((t) => t.name !== view.current?.name && (!way || way.has(t.name)) && feeds(t))
    .sort((a, b) => queued(a) - queued(b) || a.units - b.units)
    .filter((t) => !queued(t) || room-- > 0)
    .slice(0, QUEUE_SIZE - 1); // many at once: the scarce topic comes up, and stalls the labs, less often
}

const aMinute = (rates: Record<string, number>, scarce: string[]) => scarce.map((p) => `${colour(p)} science packs (about ${Math.round(rates[p] ?? 0)} made a minute)`).join(' and ');

/** The team's one record of topics put first: what, ahead of what, when, by whom; and when the screen was last opened for it and the wait last said. */
export type Switch = { at?: number; by?: string; to?: string[]; behind?: string; looked?: number; said?: number };
export type SwitchBook = {
  read(): Promise<Switch>;
  /** Takes the team's turn to open the screen, or to say the line. False: taken within everyMs. */
  turn(kind: 'looked' | 'said', everyMs: number): Promise<boolean>;
  put(to: string[], behind: string): Promise<void>;
};

/** The record of an agent without a team. */
function ownBook(now: () => number): SwitchBook {
  const r: Switch = {};
  return {
    read: async () => ({ ...r }),
    turn: async (kind, everyMs) => { if (now() - (r[kind] ?? -Infinity) < everyMs) return false; r[kind] = now(); return true; },
    put: async (to, behind) => { Object.assign(r, { at: now(), to, behind }); },
  };
}

export type DutyOptions = {
  /** Where the team keeps what was put first (the board). Absent: this agent alone. */
  switches?: SwitchBook;
  /** How many of each science pack the labs were last seen holding, together. */
  supply?: () => Promise<Record<string, number>>;
  /** Packs made a minute in the last ten minutes (production window); undefined: not looked at now. Absent: no topic is put ahead. */
  rates?: () => Promise<Record<string, number> | undefined>;
  /** For each lab last seen waiting for packs, the packs it held (its tooltip). */
  labsLack?: () => Promise<string[][]>;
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
  const book = o.switches ?? ownBook(now);
  const shunned = new Map<string, number>();
  /** True at the end of a span in which the current research moved far less than the labs could move it (arithmetic on the glance). */
  const crawls = async (c: Current): Promise<boolean> => {
    if (!c) { since = undefined; return false; }
    if (since?.name !== c.name || c.progress < since.progress) since = { name: c.name, at: glanceAt, progress: c.progress };
    const ms = glanceAt - since.at;
    const t = topics.find((x) => x.name === c.name);
    // Packs collected meanwhile are used up first (full speed is not slow); after that a short span tells.
    const again = t && Object.keys(t.packs).some((p) => now() < (shunned.get(p) ?? 0));
    if (ms < (again ? SLOW_AGAIN_MS : SLOW_MS)) return false;
    const gained = c.progress - since.progress;
    since = { name: c.name, at: glanceAt, progress: c.progress };
    const labs = t && await o.labs?.();
    return labs ? gained * t!.units < SHARE * labs * ms / 1000 / t!.seconds : gained <= 0;
  };
  /** The job that puts a topic with flowing packs first; undefined: none is due (or only the board's line was). */
  const putAhead = async (): Promise<string | undefined> => {
    // The team's record first: within its times the screen stays shut.
    const sw = await book.read();
    const recent = sw.at !== undefined && now() - sw.at < SWITCH_MS;
    if (recent && last?.name === sw.to?.[0]) return undefined; // the topic put first is being researched
    if (sw.looked !== undefined && now() - sw.looked < LOOK_MS) return undefined;
    if (o.claim && !(await o.claim(AGAIN_MS))) return undefined;
    if (!(await book.turn('looked', LOOK_MS))) return undefined;
    const goal = await o.goal?.();
    const view = await o.view(goal);
    if (!view) return undefined;
    topics = view.available; seen = view.queue; last = view.current;
    if (!view.current) return undefined;
    if (recent && !view.researched.includes(sw.to?.[0] ?? '')) return undefined;
    const rates = await o.rates!();
    if (!rates) return undefined;
    const labs = await o.labs?.();
    const scarce = scarcePacks(view, rates, labs, (await o.labsLack?.()) ?? []);
    if (!scarce.length) return undefined; // slow for another reason (power, no labs)
    for (const p of scarce) shunned.set(p, now() + SHUN_MS);
    const avoid = [...shunned].filter(([, until]) => now() < until).map(([p]) => p);
    const supply = (await o.supply?.()) ?? {};
    const list = aheadOf(view, (t) => fed(t, rates, labs, supply, avoid));
    if (!list.length) {
      // A time of its own: the hold on the board is cleared whenever the queue is full again.
      if (!(await book.turn('said', SAY_AGAIN_MS))) return undefined;
      const made = [...new Set([...Object.keys(rates).filter((p) => rates[p]! > 0), ...((await packsNow()) ?? [])])];
      await o.stuck?.({ pack: scarce[0]!, packs: made, line: `research waits for ${aMinute(rates, scarce)}: every open topic needs a scarce pack, more of it must be made` });
      return undefined;
    }
    await book.put(list.map((t) => t.name), view.current.name);
    notBefore = now() + AGAIN_MS;
    return [`JOB (research), when your hands are free: the labs stand almost still on ${view.current.name}, short of ${aMinute(rates, scarce)}.`,
      `Put topics with flowing packs ahead of it in ONE start_research call with first: true (${view.current.name} stays queued behind them):`,
      ...list.map(offer)].join('\n');
  };
  return {
    /** The state line, or undefined when it cannot be read. */
    line: async (): Promise<string | undefined> => { const c = await glance(); return c === undefined ? undefined : researchState(c, queueOf(c)); },
    /** The job's text when it is this agent's to do now, else undefined. */
    job: async (): Promise<string | undefined> => {
      if (busy || o.trouble?.()) return undefined;
      busy = true;
      try {
        if (o.rates) {
          const current = await glance();
          if (current !== undefined && await crawls(current)) {
            const ahead = await putAhead();
            if (ahead) return ahead;
          }
        }
        if (now() < notBefore) return undefined;
        if (holding && now() < holding.full) {
          const had = holding.packs;
          if (!(await packsNow())?.some((p) => !had.includes(p))) { notBefore = now() + RECHECK_MS; return undefined; }
        }
        holding = undefined;
        const c = await glance();
        const goal = await o.goal?.();
        // A goal not yet looked up is worth one look whatever the queue holds: a wrong name is answered at once.
        if (c === undefined || (goal === checked && (queueOf(c)?.length ?? 0) >= WANTED)) return undefined;
        // Research runs and only the queue behind it is unknown here: a teammate's recent look stands for it.
        if (c && goal === checked && !queueOf(c)) {
          const { looked } = await book.read();
          if (looked !== undefined && now() - looked < LOOK_MS) { notBefore = now() + RECHECK_MS; return undefined; }
        }
        if (o.claim && !(await o.claim(AGAIN_MS))) return undefined;
        const view = await o.view(goal);
        if (!view) return undefined;
        checked = goal;
        topics = view.available;
        if (goal && view.goal && !view.goal.known) await o.unknownGoal?.(goal);
        seen = view.queue;
        last = view.current;
        if (view.queue.length >= WANTED) { await book.turn('looked', 0); await o.stuck?.(undefined); return undefined; }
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
