// The Gleba watch, no model call: two things that ended Gleba's science unseen on 2027-01-02. A chest that feeds a machine and fills with spoilage
// that nothing takes out, and an egg loop with no pentapod egg left. It works from what agents looked into (team chests, own looks), looks again
// on the map, and hands each finding to the agent on Gleba once as a job; a jammed chest is told again only when it holds more.
import fs from 'node:fs';
import path from 'node:path';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import type { Board } from './board.ts';
import type { Chest } from './chests.ts';

/** How often it looks, how often one agent asks for the turn, and the shortest time between two lines about one chest. */
export const WATCH_MS = 3 * 60_000, ASK_MS = 60_000, AGAIN_MS = 10 * 60_000;
/** With a way out a chest counts as filling only from this much more than at the last look. */
export const GROWN = 10;
/** Chests and egg holders looked at in one turn. */
const CHESTS = 2, HOLDERS = 8;
const EGG = 'pentapod-egg', SPOILED = 'spoilage';
const MAKER = /^(biochamber|assembling-machine-\d|chemical-plant|.*furnace|biolab|lab)$/;
const SIDES = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;

type Seen = { count: number; at: number; said?: { count: number; at: number } };
type State = { game: string; at: number; chests: Record<string, Seen>; eggless?: true };

export type GlebaOptions = {
  agent: string; board: Pick<Board, 'claimFuel' | 'message'>; /** The team's directory. */ dir: string; game: string;
  surface: () => string; tick: () => Promise<number>; now?: () => number;
  /** False: hands or screen are taken (a routine, a fight, a waiting order line). */
  free: () => Promise<boolean>;
  /** What agents saw in chests of this planet. */
  chests: () => Promise<Chest[]>;
  /** What this agent's own looks showed, of any age. */
  known: () => Hovered[];
  /** A look on the map at one place. null: nothing stands there; undefined: it could not be seen. */
  look: (at: Pos, name?: string) => Promise<Hovered | null | undefined>;
  bag: () => Promise<{ name: string; count: number }[]>;
  /** Eggs in the robots' store and plain chests; undefined: not to be read. */
  stored: () => Promise<number | undefined>;
};

const count = (h: { contents?: { name: string; count: number }[] }, item: string) => (h.contents ?? []).filter((c) => c.name === item).reduce((n, c) => n + c.count, 0);
const same = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y) < 0.6;
const at = (p: Pos) => `${p.x}, ${p.y}`;

/** Whether this inserter takes spoilage off the chest it picks from: its filter lets it through; without one a machine only takes what it needs. */
export function takesSpoilage(i: Hovered): boolean {
  const items = i.filter?.items ?? [];
  if (items.length && i.filter?.mode !== 'blacklist') return items.includes(SPOILED);
  return !items.includes(SPOILED) && !MAKER.test(i.ends?.drop.name ?? '') && !!i.ends?.drop.name;
}

export function jamText(c: Pos, n: number, before: number | undefined, wayOut: boolean): string {
  return `Feed chest at ${at(c)} on gleba holds ${n} spoilage${wayOut ? ` and fills (${before} at the last look): what takes it out stands or is too slow` : ' and nothing takes it out'}. `
    + `Before your goal: add an inserter from this chest into a heating-tower, set_filter spoilage${wayOut ? ', or repair the one there' : ''}, and look that the count falls.`;
}

export function egglessText(chamber: Pos): string {
  return `No pentapod egg anywhere in the egg loop on gleba (egg chambers, egg chests, your bag): every minute from now is lost, this goes before everything. `
    + `Get a seed egg first (gleba-eggs, "No egg left: sources in this order"), then put 1 egg and 30 nutrients into the biochamber at ${at(chamber)}.`;
}

export function glebaWatch(o: GlebaOptions) {
  const now = o.now ?? Date.now, file = path.join(o.dir, 'gleba-watch.json');
  let asked = -Infinity;
  const pending: string[] = [];
  const read = (): State => {
    try { const s = JSON.parse(fs.readFileSync(file, 'utf8')) as State; if (s.game === o.game) return s; } catch { /* none yet */ }
    return { game: o.game, at: -Infinity, chests: {} };
  };
  const write = (s: State) => { fs.writeFileSync(`${file}.${o.agent}`, JSON.stringify(s)); fs.renameSync(`${file}.${o.agent}`, file); };
  const tell = async (text: string) => {
    await o.board.message(o.agent, 'all', text, await o.tick(), true);
    pending.push(text);
  };

  /** The inserters that pick from the chest: the four tiles beside it and those seen before (a long-handed one stands two off). undefined: not all seen. */
  async function inserters(c: Pos): Promise<Hovered[] | undefined> {
    const places: Pos[] = SIDES.map(([x, y]) => ({ x: c.x + x, y: c.y + y }));
    for (const h of o.known()) if (h.ends && same(h.ends.pickup.position, c) && !places.some((p) => same(p, h.position))) places.push(h.position);
    const out: Hovered[] = [];
    for (const p of places) {
      const h = await o.look(p);
      if (h === undefined) return undefined;
      if (h?.ends?.pickup.name && same(h.ends.pickup.position!, c)) out.push(h);
    }
    return out;
  }

  async function jams(s: State): Promise<void> {
    const all = (await o.chests()).filter((c) => (c.items[SPOILED] ?? 0) > 0 || s.chests[`${c.x},${c.y}`]);
    const due = all.sort((a, b) => (s.chests[`${a.x},${a.y}`]?.at ?? 0) - (s.chests[`${b.x},${b.y}`]?.at ?? 0)).slice(0, CHESTS);
    for (const c of due) {
      const key = `${c.x},${c.y}`, had = s.chests[key];
      const seen = await o.look(c, c.name);
      if (seen === undefined) continue;
      const n = seen ? count(seen, SPOILED) : 0;
      if (!n) { delete s.chests[key]; continue; }
      const round = await inserters(c);
      if (!round) continue;
      const row: Seen = { ...had, count: n, at: now() };
      s.chests[key] = row;
      if (!round.some((i) => MAKER.test(i.ends?.drop.name ?? ''))) continue; // it feeds no machine: a store of spoilage is fine
      const wayOut = round.some(takesSpoilage), grew = had !== undefined && n >= had.count + (wayOut ? GROWN : 1);
      if (wayOut && !grew) continue;
      if (row.said && (n <= row.said.count || now() - row.said.at < AGAIN_MS)) continue;
      await tell(jamText(c, n, had?.count, wayOut));
      row.said = { count: n, at: now() };
    }
  }

  async function eggs(s: State): Promise<void> {
    const known = o.known(), breeders = known.filter((h) => h.recipe === EGG);
    if (!breeders.length) return; // no egg loop seen: nothing to say
    const found = () => { delete s.eggless; };
    if ((await o.bag()).some((i) => i.name === EGG && i.count > 0) || ((await o.stored()) ?? 0) > 0) return found();
    const holders: { at: Pos; name: string; breeder: boolean }[] = [
      ...breeders.map((h) => ({ at: h.position, name: h.name, breeder: true })),
      ...known.filter((h) => h.recipe === 'agricultural-science-pack').map((h) => ({ at: h.position, name: h.name, breeder: false })),
      ...(await o.chests()).filter((c) => (c.items[EGG] ?? 0) > 0).map((c) => ({ at: c, name: c.name, breeder: false })),
    ];
    let unseen = holders.length > HOLDERS;
    for (const x of holders.slice(0, HOLDERS)) {
      const h = await o.look(x.at, x.name);
      if (h === undefined) { unseen = true; continue; }
      // a working breeder has its egg in the craft, not in the slot
      if (h && (count(h, EGG) > 0 || (x.breeder && h.recipe === EGG && h.status === 'working'))) return found();
    }
    if (unseen || s.eggless) return;
    await tell(egglessText(breeders[0]!.position));
    s.eggless = true;
  }

  /** One look when one is due and this agent has the turn. */
  async function watch(): Promise<void> {
    if (o.surface() !== 'gleba' || now() - asked < ASK_MS) return;
    asked = now();
    if (now() - read().at < WATCH_MS) return;
    if (!(await o.board.claimFuel(o.agent, ['gleba-watch'], WATCH_MS)).length) return;
    if (!(await o.free())) { await o.board.claimFuel(o.agent, ['gleba-watch'], 0); return; }
    const s = read();
    s.at = now();
    try {
      await eggs(s); // first: it is the more urgent
      await jams(s);
    } finally { write(s); }
  }

  /** What was found and not yet handed to this agent. */
  const take = (): string | undefined => (o.surface() === 'gleba' && pending.length ? pending.splice(0).join(' ') : undefined);
  return { watch, take, /** As a job for an agent that waits. */ job: () => { const text = take(); return text === undefined ? undefined : { text, done: async () => {} }; }, moved: () => { asked = -Infinity; pending.length = 0; } };
}
