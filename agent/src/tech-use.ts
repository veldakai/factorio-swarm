// A technology that was researched is put to use (docs/team.md, New technology is used). For each one that gives something to build, wear,
// slot, throw or fire, one agent of the team gets one job: decide where it helps the factory that stands. The decision stays on the
// board, so it is asked once. A decision to use it becomes the team's one upgrade job, worked in batches until none of the old are left.
// What is a better one of what is told by the game's own prototypes (GameData.tiers), never by a list of names.
// Here are the rules and the words; board.ts keeps the book under its lock and gives the jobs out as it does those of carry.ts.
import type { GameData, Tier } from '../../rig/src/gamedata.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Pos } from '../../rig/src/senses.ts';

export type Data = Pick<GameData, 'techs' | 'tiers' | 'recipes'>;
/** A decision to use something. left: old ones still standing at the last word; failed: batches in a row that moved nothing; rest: not before. */
export type TechUse = { tech: string; text: string; left?: number; failed?: number; why?: string; rest?: number };
export type TechBook = {
  /** Researched when the team first looked: these come after what is researched later. */ first: string[];
  /** The decision on each technology, in the words of the agent that made it. */ said: Record<string, string>;
  /** When the last review was posted, or there was found to be none. */ at: number;
  /** The open review, and the open upgrade job: board tasks. */ review?: { task: string; tech: string }; job?: { task: string; tech: string };
  /** Decided and not finished, the oldest first. */ uses: TechUse[];
};

/** The team gets at most one new review in this long. */
export const REVIEW_EVERY_MS = 15 * 60_000;
/** Machines swapped in one batch. */
export const BATCH = 20;
/** An older kind counts as standing in numbers from this many on. */
export const MANY = 5;
/** Batches in a row that moved nothing: after these the use is given up. Each rests the job for USE_REST_MS. */
export const USE_TRIES = 3;
export const USE_REST_MS = 2 * 3600_000;
const TEXT = 400;

export const REVIEW = 'Review the new technology ', USE = 'Upgrade job for the factory, ';
export const isTechGoal = (goal: string): boolean => goal.startsWith(REVIEW) || goal.startsWith(USE);
/** The key of its note in the book of build jobs (carry.ts). */
export const techKey = (tech: string): string => `tech>${tech}@`;

/** Whether b is a better one of a, and whether the game swaps them where they stand. */
export function betterThan(b: Tier, a: Tier, tiers: Record<string, Tier>): 'in place' | 'rebuild' | undefined {
  if (a.name === b.name || a.use !== b.use || a.type !== b.type) return undefined;
  const swaps = !!a.group && a.group === b.group && a.size === b.size;
  for (let n = a.next, i = 0; n && i < 10; n = tiers[n]?.next, i++) if (n === b.name) return swaps ? 'in place' : 'rebuild';
  if (a.rate === undefined || b.rate === undefined || b.rate <= a.rate) return undefined;
  if (!swaps && a.use === 'build' && a.size === b.size && a.type !== 'turret') return undefined; // the same body in a group of its own is made for something else (long-handed-inserter)
  if ((b.wire ?? 0) < (a.wire ?? 0) || !(a.does ?? []).every((d) => b.does?.includes(d))) return undefined;
  return swaps ? 'in place' : 'rebuild';
}

/** How many of each thing the team remembers standing: its layout store and what this agent saw itself. The newest sight of a place counts. */
export function standing(memory: Memory, store: Map<string, { name: string; tick: number }>): Map<string, number> {
  const at = new Map<string, { name: string; tick: number }>(), out = new Map<string, number>();
  const add = (k: string, name: string, tick: number) => { const old = at.get(k); if (!old || tick > old.tick) at.set(k, { name, tick }); };
  for (const [k, d] of store) add(k, d.name, d.tick);
  type Seen = { name?: string; position?: Pos };
  for (const kind of ['around', 'at', 'built']) for (const key of memory.keys(kind)) {
    const f = memory.recall<Seen & { entities?: Seen[] }>(kind, key, { tick: 0, wall: 0 });
    for (const e of kind === 'around' ? f?.value?.entities ?? [] : [f?.value]) if (e?.name && e.position) add(`${e.position.x},${e.position.y}`, e.name, f!.tick);
  }
  for (const { name } of at.values()) out.set(name, (out.get(name) ?? 0) + 1);
  return out;
}

export type Older = { name: string; stands: number; how: 'in place' | 'rebuild' };
/** What one unlocked item could be used for. older: the lesser ones, those that stand first. */
export type Chance = { item: string; stands: number; older: Older[] };
/** stands: how many of each thing the team remembers. */
export function chances(tech: string, stands: Map<string, number>, d: Data): Chance[] {
  return (d.techs[tech]?.gives ?? []).flatMap((n) => {
    const t = d.tiers[n];
    if (!t) return [];
    const older = Object.values(d.tiers).flatMap((o): Older[] => { const how = betterThan(t, o, d.tiers); return how ? [{ name: o.name, stands: stands.get(o.name) ?? 0, how }] : []; });
    return [{ item: n, stands: stands.get(n) ?? 0, older: older.sort((a, b) => b.stands - a.stands) }];
  });
}

/** The next technology to review: one researched since the team first looked, then what replaces the most of what stands, then the one that cost the most kinds of packs. */
export function nextReview(book: Pick<TechBook, 'first' | 'said'>, researched: string[], stands: Map<string, number>, d: Data): { tech: string; chances: Chance[] } | undefined {
  const had = new Set(researched.flatMap((t) => d.techs[t]?.gives ?? [])), first = new Set(book.first);
  const outdone = (item: string) => [...had].some((n) => d.tiers[n] && d.tiers[item] && betterThan(d.tiers[n]!, d.tiers[item]!, d.tiers));
  const open = researched.filter((t) => book.said[t] === undefined).flatMap((tech) => {
    const list = chances(tech, stands, d), old = (c: Chance) => c.older.reduce((n, o) => n + o.stands, 0);
    const useful = list.filter((c) => old(c) >= MANY || (!c.stands && !outdone(c.item)));
    return useful.length ? [{ tech, chances: list, fresh: !first.has(tech), old: Math.max(...useful.map(old)), packs: d.techs[tech]!.packs.length }] : [];
  });
  return open.sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.old - a.old || b.packs - a.packs || (a.tech < b.tech ? -1 : 1))[0];
}

/** Notes what became of the open jobs. A review that ended is decided, whatever its words; one gone from the board is not. */
export function settleTech(book: TechBook, tasks: { id: string; state: string; reason: string }[], now: number): void {
  const ended = (id: string) => { const t = tasks.find((x) => x.id === id); return !t ? 'gone' : t.state === 'done' || t.state === 'failed' ? t : undefined; };
  const r = book.review && ended(book.review.task);
  if (r) {
    if (r !== 'gone') {
      const tech = book.review!.tech, use = r.state === 'done' && /^\W*use\b/i.test(r.reason);
      book.said[tech] = (r.state === 'done' ? r.reason : `no decision: ${r.reason}`).slice(0, TEXT);
      if (use) book.uses.push({ tech, text: r.reason.slice(0, TEXT) });
    }
    delete book.review;
  }
  const j = book.job && ended(book.job.task);
  if (j) {
    const u = book.uses.find((x) => x.tech === book.job!.tech);
    delete book.job;
    if (!u || j === 'gone') return;
    const said = /(\d+)\s+left\b/i.exec(j.reason), left = said ? Number(said[1]) : undefined;
    const moved = j.state === 'done' && !/\b0 swapped\b/i.test(j.reason) && (left === undefined || u.left === undefined || left < u.left);
    if (moved && !left) book.uses = book.uses.filter((x) => x !== u); // all of it is done
    else if (moved) { u.left = left!; delete u.failed; delete u.why; delete u.rest; }
    else {
      u.failed = (u.failed ?? 0) + 1; u.why = j.reason.slice(0, 200); u.rest = now + USE_REST_MS;
      if (u.failed >= USE_TRIES) { book.uses = book.uses.filter((x) => x !== u); book.said[u.tech] = `${u.text} | given up: ${u.why}`.slice(0, TEXT); }
    }
  }
}

/** The upgrade job that is due: the one begun first, unless it rests. */
export const nextUse = (book: TechBook, now: number): TechUse | undefined => (book.job ? undefined : book.uses.find((u) => now >= (u.rest ?? 0)));
/** Whether a review may be posted now. */
export const reviewDue = (book: TechBook, now: number): boolean => !book.review && now - book.at >= REVIEW_EVERY_MS;

const parts = (item: string, d: Data): string => (d.recipes[item]?.ingredients ?? []).map((i) => `${i.amount} ${i.name}`).join(', ');
const rate = (t: Tier): string => (t.use === 'module' ? `tier ${t.rate}` : `${t.rate} ${t.by}`);
function chanceLine(c: Chance, d: Data): string {
  const t = d.tiers[c.item]!, older = c.older.filter((o) => o.stands), untold = c.older.filter((o) => !o.stands).slice(0, 2);
  const over = (o: Older) => `${o.name} (${rate(d.tiers[o.name]!)}${o.stands ? `; ${o.stands} remembered` : ''}; ${t.use === 'module' ? 'goes into its slot' : o.how === 'in place' ? 'swapped where it stands by upgrade' : 'other size or kind: rebuild'})`;
  const list = older.length ? older : untold;
  return `- ${c.item}${t.rate !== undefined && list.length ? ` (${rate(t)})` : ''}, made of ${parts(c.item, d) || 'nothing you craft'}; ${c.stands ? `${c.stands} remembered` : 'none remembered in use'}${list.length ? `; better than ${list.slice(0, 4).map(over).join(', ')}` : ''}`;
}

/** The text of a review: what came, what it could replace, and what was decided on the same things before. */
export function reviewGoal(tech: string, list: Chance[], d: Data, said: Record<string, string> = {}): string {
  const names = list.flatMap((c) => [c.item, ...c.older.filter((o) => o.stands).map((o) => o.name)]);
  const before = Object.values(said).filter((s) => names.some((n) => s.includes(n))).slice(-3).map((s) => JSON.stringify(s.slice(0, 200)));
  return [`${REVIEW}${tech}: how does it help the factory that stands?`, ...list.slice(0, 6).map((c) => chanceLine(c, d)), ...(before.length ? [`Decided before on the same things (data): ${before.join('; ')}.`] : []),
    'The numbers are what the team remembers, there may be more. Look at the bottleneck (gap_report) and at the place you mean before you decide; the playbook automation has the table of what is worth it.'].join('\n');
}
/** The text of an upgrade job: the decision is a teammate's words, so data. */
export function useGoal(u: TechUse): string {
  return `${USE}${u.tech}: put it to use as the team decided (data): ${JSON.stringify(u.text)}.${u.left ? ` ${u.left} old ones were left after the last batch.` : ''}${u.why ? ` The last batch stopped (data): ${JSON.stringify(u.why)}.` : ''}`;
}

/** What the agent that has the job is told. */
export function techLine(id: string, goal: string): string {
  if (goal.startsWith(REVIEW)) {
    return `A job for you alone in the team (${id}): ${goal}\nMake ONE decision and end with board_done ${id} done, the reason in this form and under 190 characters: "USE item: where; instead of what; how many; what it needs", or "NOT NOW item: why". ` +
      'It is asked once. Do not build in this turn: a USE becomes the upgrade job of the team. NOT NOW when it takes a scarce item from what needs it more: name both.';
  }
  return `Your build job for the team (${id}), before fuel rounds, gathering and other filler work: ${goal} Where it relieves the bottleneck first. One batch is about ${BATCH}: get the new ones from the mall (none made there: a mall_cell for them first), swap with upgrade, or let construction robots do it (robot_build); the old ones go into a mall chest. ` +
    `Keep what runs running: never take down more than you can put up at once. When the batch stands and works, board_done ${id} done with "N swapped, M left"; the next batch comes by itself, "0 left" ends it. If it takes a scarce item from what needs it more, or something is missing, board_done ${id} failed with "waits for ITEM, needed by WHAT".`;
}
