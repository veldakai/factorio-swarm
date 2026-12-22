// Labs never stand still: when nothing is researched, or nothing is queued behind the current research, one agent of
// the team is given the job to choose and queue the next technologies. Noticing costs one read of what the top right
// of the screen shows (current research and percent); the queue is what the last look at the technology screen showed,
// kept in this object (a new process knows none and looks). The team's wait is on the board.
import type { ResearchView, Tech } from '../../rig/src/research.ts';
import type { Combat } from '../../rig/src/combat.ts';

/** The glance is taken at most this often. */
export const GLANCE_MS = 10_000;
/** The same agent is given the job again this much later at the earliest; a teammate's claim lasts as long. */
export const AGAIN_MS = 90_000;
/** While nothing can be started, the job comes at most this often. */
export const STUCK_MS = 5 * 60_000;
/** The queue is about to end below this many entries. */
export const WANTED = 2;
/** An enemy this near ends a nearOnly tool. */
export const CLOSE_TILES = 25;
const READ_MS = 500;

type Current = ResearchView['current'];
const pct = (c: NonNullable<Current>) => Math.round(c.progress * 100);

/** The state line: what is researched, how far, how many wait behind it, or that the labs are idle. */
export const researchState = (current: Current, queue: string[] | undefined): string =>
  current ? `Research: ${current.name} ${pct(current)}%${queue ? `, ${Math.max(0, queue.length - 1)} queued behind it` : ''}.` : 'Research: LABS IDLE (nothing is being researched).';

const cost = (t: Tech) => `${t.units} x ${Object.entries(t.packs).map(([p, n]) => `${n > 1 ? `${n} ` : ''}${p.replace(/-science-pack$/, '')}`).join(' + ')}`;
const offer = (t: Tech) => `- ${t.name} (${t.unlocks?.length ? `unlocks ${t.unlocks.slice(0, 3).join(', ')}${t.unlocks.length > 3 ? ', ...' : ''}; ` : ''}${cost(t)})`;

/** The job's text. packs: the science packs that are being made (undefined: not known); empty result: nothing can be started. */
export function researchJob(view: ResearchView, packs: string[] | undefined, goals: string[]): { text: string; startable: number } {
  const open = view.available.filter((t) => !view.queue.includes(t.name) && (!packs || Object.keys(t.packs).every((p) => packs.includes(p)))).sort((a, b) => a.units - b.units);
  const why = view.current ? `only ${view.queue.length} technology is in the research queue (${view.queue.join(', ')})` : 'the labs stand idle: nothing is being researched';
  const head = `JOB (research), when your hands are free: ${why}.`;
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

export type DutyOptions = {
  /** The research shown at the top right of the screen; null: none. */
  glance(): Promise<Current>;
  /** Opens the technology screen; undefined: it could not be looked at now (a window in use, a fight). */
  view(): Promise<ResearchView | undefined>;
  /** The science packs the production window shows as made or used; undefined: not known. */
  packs(): Promise<string[] | undefined>;
  /** Takes the job for this agent, or sets anew how long it holds (false: a teammate has it). Absent: this agent alone. */
  claim?: (forMs: number) => Promise<boolean>;
  goals(): Promise<string[]>;
  trouble?: () => boolean;
  now?: () => number;
};

export function researchDuty(o: DutyOptions) {
  const now = o.now ?? Date.now;
  let glanceAt = -Infinity, last: Current | undefined, notBefore = -Infinity, busy = false;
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
  return {
    /** The state line, or undefined when it cannot be read. */
    line: async (): Promise<string | undefined> => { const c = await glance(); return c === undefined ? undefined : researchState(c, queueOf(c)); },
    /** The job's text when it is this agent's to do now, else undefined. */
    job: async (): Promise<string | undefined> => {
      if (busy || now() < notBefore || o.trouble?.()) return undefined;
      busy = true;
      try {
        const c = await glance();
        if (c === undefined || (queueOf(c)?.length ?? 0) >= WANTED) return undefined;
        if (o.claim && !(await o.claim(AGAIN_MS))) return undefined;
        const view = await o.view();
        if (!view) return undefined;
        seen = view.queue;
        last = view.current;
        if (view.queue.length >= WANTED) return undefined;
        const job = researchJob(view, await o.packs(), await o.goals());
        notBefore = now() + (job.startable ? AGAIN_MS : STUCK_MS);
        if (!job.startable && o.claim) await o.claim(STUCK_MS); // the whole team waits, not only this agent
        return job.text;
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
