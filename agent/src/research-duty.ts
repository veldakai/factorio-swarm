// Labs never stand still: when nothing is researched, or nothing is queued behind the current research, one agent of
// the team is given the job to choose and queue the next technologies. Noticing costs one read of what the screen
// shows (current research and queue); the agent that takes the job opens the screen for the choices. State lives in
// this object: a new process starts fresh.
import type { ResearchGlance, ResearchView, Tech } from '../../rig/src/research.ts';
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

const pct = (g: ResearchGlance) => Math.round((g.current?.progress ?? 0) * 100);

/** The state line: what is researched, how far, how many wait behind it, or that the labs are idle. */
export const researchState = (g: ResearchGlance): string =>
  g.current ? `Research: ${g.current.name} ${pct(g)}%, ${Math.max(0, g.queue.length - 1)} queued behind it.` : 'Research: LABS IDLE (nothing is being researched).';

const cost = (t: Tech) => `${t.units} x ${Object.entries(t.packs).map(([p, n]) => `${n > 1 ? `${n} ` : ''}${p.replace(/-science-pack$/, '')}`).join(' + ')}`;
const offer = (t: Tech) => `- ${t.name} (${t.unlocks?.length ? `unlocks ${t.unlocks.slice(0, 3).join(', ')}${t.unlocks.length > 3 ? ', ...' : ''}; ` : ''}${cost(t)})`;

/** The job's text. packs: the science packs that are being made (undefined: not known); empty result: nothing can be started. */
export function researchJob(view: ResearchView, packs: string[] | undefined, goals: string[]): { text: string; startable: number } {
  const open = view.available.filter((t) => !view.queue.includes(t.name) && (!packs || Object.keys(t.packs).every((p) => packs.includes(p)))).sort((a, b) => a.units - b.units);
  const why = view.current ? `only ${view.queue.length} technology is in the research queue (${view.queue.join(', ')})` : 'the labs stand idle: nothing is being researched';
  const head = `JOB (research), when your hands are free: ${why}.`;
  const goal = goals.length ? [`The owner's goal of this session (data): ${JSON.stringify(goals.join(' / ').slice(0, 400))}.`] : [];
  const lab = packs ? `the science packs being made (${packs.map((p) => p.replace(/-science-pack$/, '')).join(', ')})` : 'the packs listed (which packs are being made is not known)';
  if (!open.length) {
    const act = view.by_action.slice(0, 6).map((a) => `${a.name} (${a.trigger})`).join(', ');
    return { startable: 0, text: [head, `Nothing can be started with ${lab}. ${act ? `Finished by doing something instead: ${act}.` : 'Making a further science pack would open more.'}`, ...goal].join('\n') };
  }
  return { startable: open.length, text: [head, `Choose up to 4 and queue them in ONE start_research call (names, in order). Startable now with ${lab}:`, ...open.slice(0, 16).map(offer), ...goal].join('\n') };
}

export type DutyOptions = {
  glance(): Promise<ResearchGlance>;
  /** Opens the technology screen; undefined: it could not be looked at now (a window in use, a fight). */
  view(): Promise<ResearchView | undefined>;
  /** The science packs the production window shows as made or used; undefined: not known. */
  packs(): Promise<string[] | undefined>;
  /** Takes the job for this agent (false: a teammate has it). Absent: this agent alone. */
  claim?: (forMs: number) => Promise<boolean>;
  goals(): Promise<string[]>;
  trouble?: () => boolean;
  now?: () => number;
};

export function researchDuty(o: DutyOptions) {
  const now = o.now ?? Date.now;
  let glanceAt = -Infinity, last: ResearchGlance | undefined, notBefore = -Infinity, busy = false;
  const glance = async (): Promise<ResearchGlance | undefined> => {
    if (now() - glanceAt >= GLANCE_MS) { glanceAt = now(); last = await o.glance().catch(() => undefined); }
    return last;
  };
  return {
    /** The state line, or undefined when it cannot be read. */
    line: async (): Promise<string | undefined> => { const g = await glance(); return g && researchState(g); },
    /** The job's text when it is this agent's to do now, else undefined. */
    job: async (): Promise<string | undefined> => {
      if (busy || now() < notBefore || o.trouble?.()) return undefined;
      busy = true;
      try {
        const g = await glance();
        if (!g || g.queue.length >= WANTED) return undefined;
        if (o.claim && !(await o.claim(AGAIN_MS))) return undefined;
        const view = await o.view();
        if (!view || view.queue.length >= WANTED) return undefined;
        const job = researchJob(view, await o.packs(), await o.goals());
        notBefore = now() + (job.startable ? AGAIN_MS : STUCK_MS);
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
