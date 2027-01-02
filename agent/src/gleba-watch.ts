// The Gleba watch, no model call and no look of its own: the egg loop stopped on 2027-01-02 and nobody saw it for hours. It goes by the made and
// used numbers the supply watch reads every few minutes (supply-duty.ts) and gives the agent on Gleba one job per fall.
import fs from 'node:fs';
import path from 'node:path';
import type { Board } from './board.ts';

const EGG = 'pentapod-egg', FOOD = 'nutrients';
/** Nutrients used below this share of the earlier look is a fall. */
export const FOOD_SHARE = 0.25;

type Flow = { item: string; made: number; used: number };
type Sign = { item: string; what: 'made' | 'used'; share: number };
/** A share of 0: a fall is 0. */
const SIGNS: Sign[] = [{ item: EGG, what: 'made', share: 0 }, { item: FOOD, what: 'used', share: FOOD_SHARE }];
/** was: the last look that showed no fall; told: the fall is said and it has not recovered. Both by item. */
type State = { game: string; was: Record<string, { n: number; at: number }>; told: Record<string, true> };

const fallen = (s: Sign, n: number, was: number) => was > 0 && (s.share ? n < was * s.share : n === 0);

export function eggText(item: string, what: string, n: number, was: { n: number; at: number }): string {
  const num = (x: number) => Math.round(x * 10) / 10;
  return `Egg loop on gleba stopped: ${item} ${what} ${num(n)} a minute (was ${num(was.n)} at ${new Date(was.at).toISOString().slice(11, 16)}). ${TRACE}`;
}
const TRACE = 'Trace from the egg chamber back: feed chests full of spoilage, nutrients, power; playbook gleba-eggs.';
/** The first look after a start: the fall came before it, so there is no earlier number. */
export const NONE_TEXT = `Egg loop on gleba stopped: ${EGG} made 0 a minute, with a biochamber set to breed eggs. ${TRACE}`;

export type GlebaOptions = { agent: string; board: Pick<Board, 'message'>; /** The team's directory. */ dir: string; game: string; surface: () => string; tick: () => Promise<number>; now?: () => number;
  /** A remembered biochamber on this planet has the egg recipe. */
  breeder?: () => boolean };

export function glebaWatch(o: GlebaOptions) {
  const now = o.now ?? Date.now, file = path.join(o.dir, 'gleba-watch.json');
  let pending: string | undefined, looked = false;
  const read = (): State => {
    try { const s = JSON.parse(fs.readFileSync(file, 'utf8')) as State; if (s.game === o.game && s.was) return { ...s, told: { ...s.told } }; } catch { /* none yet */ }
    return { game: o.game, was: {}, told: {} };
  };

  /** A 10-minute reading of this surface, in numbers a minute; an item not listed was neither made nor used. */
  async function flows(surface: string, rows: Flow[]): Promise<void> {
    if (surface !== 'gleba') return;
    const s = read(), at = now();
    const due: { item: string; text: string }[] = [];
    for (const sign of SIGNS) {
      const n = rows.find((r) => r.item === sign.item)?.[sign.what] ?? 0, was = s.was[sign.item];
      if (was && fallen(sign, n, was.n)) {
        if (!s.told[sign.item]) due.push({ item: sign.item, text: eggText(sign.item, sign.what, n, was) });
      } else if (n > 0) {
        s.was[sign.item] = { n, at };
        delete s.told[sign.item];
      } else if (sign.item === EGG && !looked && !s.told[EGG] && o.breeder?.()) due.push({ item: EGG, text: NONE_TEXT });
    }
    if (due.length) {
      await o.board.message(o.agent, 'all', due[0]!.text, await o.tick(), true);
      pending = due[0]!.text;
      for (const d of due) s.told[d.item] = true;
    }
    looked = true;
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
