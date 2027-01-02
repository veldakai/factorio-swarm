// The Gleba watch, no model call and no look of its own: the egg loop stopped on 2027-01-02 and nobody saw it for hours. It goes by the made and
// used numbers the supply watch reads every few minutes (supply-duty.ts) and gives the agent on Gleba one job per fall.
import fs from 'node:fs';
import path from 'node:path';
import type { Board } from './board.ts';

const EGG = 'pentapod-egg', PACK = 'agricultural-science-pack', FOOD = 'nutrients';
/** Nutrients used below this share of the earlier look is a fall. */
export const FOOD_SHARE = 0.25;

type Flow = { item: string; made: number; used: number };
type Sign = { item: string; what: 'made' | 'used'; share: number };
/** A share of 0: a fall is 0. */
const SIGNS: Sign[] = [{ item: EGG, what: 'made', share: 0 }, { item: PACK, what: 'made', share: 0 }, { item: FOOD, what: 'used', share: FOOD_SHARE }];
/** was: the last look that showed no fall, by item. */
type State = { game: string; was: Record<string, { n: number; at: number }>; told?: true };

const fallen = (s: Sign, n: number, was: number) => was > 0 && (s.share ? n < was * s.share : n === 0);

export function eggText(item: string, what: string, n: number, was: { n: number; at: number }): string {
  const num = (x: number) => Math.round(x * 10) / 10;
  return `Egg loop on gleba stopped: ${item} ${what} ${num(n)} in 10 minutes (was ${num(was.n)} at ${new Date(was.at).toISOString().slice(11, 16)}). `
    + 'Trace from the egg chamber back: feed chests full of spoilage, nutrients, power; playbook gleba-eggs.';
}

export type GlebaOptions = { agent: string; board: Pick<Board, 'message'>; /** The team's directory. */ dir: string; game: string; surface: () => string; tick: () => Promise<number>; now?: () => number };

export function glebaWatch(o: GlebaOptions) {
  const now = o.now ?? Date.now, file = path.join(o.dir, 'gleba-watch.json');
  let pending: string | undefined;
  const read = (): State => {
    try { const s = JSON.parse(fs.readFileSync(file, 'utf8')) as State; if (s.game === o.game && s.was) return s; } catch { /* none yet */ }
    return { game: o.game, was: {} };
  };

  /** A 10-minute reading of this surface, per minute; an item not listed was neither made nor used. */
  async function flows(surface: string, rows: Flow[]): Promise<void> {
    if (surface !== 'gleba') return;
    const s = read(), at = now();
    let first: string | undefined;
    for (const sign of SIGNS) {
      const n = rows.find((r) => r.item === sign.item)?.[sign.what] ?? 0, was = s.was[sign.item];
      if (was && fallen(sign, n, was.n)) first ??= eggText(sign.item, sign.what, n, was);
      else if (n > 0) s.was[sign.item] = { n, at };
    }
    if (!first) delete s.told;
    else if (!s.told) {
      await o.board.message(o.agent, 'all', first, await o.tick(), true);
      pending = first;
      s.told = true;
    }
    fs.writeFileSync(`${file}.${o.agent}`, JSON.stringify(s));
    fs.renameSync(`${file}.${o.agent}`, file);
  }

  /** The job found and not yet handed to this agent. */
  const take = (): string | undefined => {
    if (o.surface() !== 'gleba') return undefined;
    const text = pending;
    pending = undefined;
    return text;
  };
  return { flows, take, /** As a job for an agent that waits. */ job: () => { const text = take(); return text === undefined ? undefined : { text, done: async () => {} }; }, moved: () => { pending = undefined; } };
}
