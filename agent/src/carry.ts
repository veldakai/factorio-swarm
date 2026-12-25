// The ledger of what is carried by hand again and again, and the one build job that ends it (docs/team.md, Carried again and again).
// Every load that went into a machine by hand is kept on the board: by insert_into, feed_lab, refuel_round and the coded trips for
// ammunition and fuel. The third load of one item into one kind of machine in one cell of CELL_TILES within an hour posts a job for the
// team, unless it costs less by hand than a build would. Loads in an attack and the first load of a new machine do not count.
// Here are the rules and the words; board.ts keeps the book under its lock and writes it at most once per CARRY_WRITE_MS for the team.

import { isTechGoal, techLine } from './tech-use.ts';

export type Pos = { x: number; y: number };
/** One load by hand: at is its end, seconds what it cost with the way there. spots: the machines, when it filled several. */
export type CarryLoad = Pos & { item: string; to: string; count: number; seconds: number; at: number; spots?: Pos[] };
export type NewMachine = Pos & { name: string; at: number };
/** The loads of one item into one kind of machine in one cell; x, y: the last one. rows: [when the first of it was, loads, items, seconds], one per ROW_MS. */
export type CarryCell = Pos & { key: string; item: string; to: string; rows: [number, number, number, number][] };
/** What was posted: the board task, how many turns it had, and how it ended. */
export type CarryNote = { task: string; key: string; /** When it was posted. */ posted: number; tries?: number; ended?: number; done?: boolean; reason?: string };
export type CarryBook = { /** The last write of loads. */ at: number; cells: CarryCell[]; /** Machines placed lately; had: the items they got their first load of. */ young: (NewMachine & { had?: string[] })[]; jobs: CarryNote[] };

export const CELL_TILES = 40;
export const CARRY_WRITE_MS = 60_000;
export const CARRY_WINDOW_MS = 3600_000;
/** This many loads in the window post a job, when they cost at least CARRY_MIN_SECONDS together: under that the hand is cheaper than the build. */
export const CARRY_LOADS = 3;
export const CARRY_MIN_SECONDS = 60;
/** The first load of a machine placed less than this ago is part of its build. */
export const NEW_MACHINE_MS = 10 * 60_000;
/** Machines placed are kept for this long: a load made in time is often written later (CARRY_WRITE_MS, and a teammate may write first). */
const KEEP_YOUNG_MS = 20 * 60_000;
/** A job nobody has taken for this long goes to an agent that has work of its own. */
export const CARRY_OPEN_MS = 5 * 60_000;
/** After a job was given up none comes for the same item and kind of machine for this long. */
export const CARRY_REST_MS = 2 * 3600_000;
/** Turns one job gets before it counts as given up; it survives a restart. */
export const CARRY_TRIES = 4;
const ROW_MS = 5 * 60_000, MAX_CELLS = 60, MAX_YOUNG = 100, NOTE_MS = 24 * 3600_000, MAX_NOTES = 40;
/** Loads kept in the process until they are written. */
export const MAX_PENDING = 200;

export const emptyBook = (): CarryBook => ({ at: 0, cells: [], young: [], jobs: [] });
const cell = (n: number) => Math.floor(n / CELL_TILES);
export const keyOf = (l: Pos & { item: string; to: string }): string => `${l.item}>${l.to}@${cell(l.x)},${cell(l.y)}`;
/** The item and the kind of machine of a key, without the cell. */
const pairOf = (key: string): string => key.slice(0, key.lastIndexOf('@'));
/** Stores and vehicles are no machines: what goes in there is put away, not fed. */
export const isMachine = (name: string): boolean => !/chest|^car$|^tank$|spidertron|wagon|locomotive|character|landing-pad/.test(name);
/** What is placed by the dozen and never loaded by hand. */
export const isLoadable = (name: string): boolean => isMachine(name) && !/belt|splitter|pipe|pole|wall|gate|rail|substation|beacon|lamp|panel|accumulator|roboport/.test(name) && !(/inserter/.test(name) && name !== 'burner-inserter');

/** A coded trip or a call over several machines as loads: one per kind of machine and cell, the seconds shared out by machines. */
export function loadsOf(rows: (Pos & { name: string; item: string; count: number })[], seconds: number, at: number): CarryLoad[] {
  const out = new Map<string, CarryLoad>(), all = rows.filter((r) => r.count > 0 && isMachine(r.name));
  for (const r of all) {
    const key = keyOf({ x: r.x, y: r.y, item: r.item, to: r.name }), share = seconds / all.length, had = out.get(key);
    if (had) { had.count += r.count; had.seconds += share; had.spots!.push({ x: r.x, y: r.y }); }
    else out.set(key, { x: r.x, y: r.y, item: r.item, to: r.name, count: r.count, seconds: share, at, spots: [{ x: r.x, y: r.y }] });
  }
  return [...out.values()];
}

/** Whether every machine of this load gets its first of the item now, soon after it was placed: the load belongs to the build. */
function setsUp(book: CarryBook, l: CarryLoad): boolean {
  let all = true;
  for (const p of l.spots ?? [l]) {
    const m = book.young.find((y) => y.name === l.to && Math.hypot(y.x - p.x, y.y - p.y) < 1.5 && l.at - y.at < NEW_MACHINE_MS);
    if (!m || m.had?.includes(l.item)) all = false;
    else (m.had ??= []).push(l.item);
  }
  return all;
}

/** Writes loads into the book. attacked: the load was made while its place was attacked. */
export function addLoads(book: CarryBook, loads: CarryLoad[], placed: NewMachine[], attacked: (l: CarryLoad) => boolean, now: number): void {
  for (const p of placed) if (!book.young.some((y) => y.name === p.name && y.x === p.x && y.y === p.y && y.at >= p.at)) book.young.push({ name: p.name, x: p.x, y: p.y, at: p.at });
  for (const l of loads) {
    if (setsUp(book, l) || attacked(l)) continue;
    const key = keyOf(l);
    let c = book.cells.find((x) => x.key === key);
    if (!c) book.cells.push(c = { key, item: l.item, to: l.to, x: 0, y: 0, rows: [] });
    c.x = Math.round(l.x); c.y = Math.round(l.y);
    const last = c.rows.at(-1), s = Math.round(l.seconds * 10) / 10;
    if (last && l.at >= last[0] && l.at - last[0] < ROW_MS) { last[1]++; last[2] += l.count; last[3] = Math.round((last[3] + s) * 10) / 10; }
    else c.rows.push([l.at, 1, l.count, s]);
  }
  for (const c of book.cells) c.rows = c.rows.filter((r) => now - r[0] <= CARRY_WINDOW_MS);
  book.cells = book.cells.filter((c) => c.rows.length).sort((a, b) => b.rows.at(-1)![0] - a.rows.at(-1)![0]).slice(0, MAX_CELLS);
  book.young = book.young.filter((y) => now - y.at < KEEP_YOUNG_MS).slice(-MAX_YOUNG);
}

/** Notes which jobs ended on the board; what was carried before a job was done does not call for the next one. */
export function settle(book: CarryBook, tasks: { id: string; state: string; reason: string }[], now: number): void {
  for (const j of book.jobs) {
    if (j.ended !== undefined) continue;
    const t = tasks.find((x) => x.id === j.task);
    if (t && t.state !== 'done' && t.state !== 'failed') continue;
    j.ended = now; j.done = t?.state === 'done'; j.reason = (t?.reason ?? 'gone from the board').slice(0, 200);
    if (j.done) book.cells = book.cells.filter((c) => c.key !== j.key);
  }
  book.jobs = book.jobs.filter((j) => j.ended === undefined || now - j.ended < NOTE_MS).slice(-MAX_NOTES);
}

export type Sum = { loads: number; items: number; seconds: number };
export const sumOf = (c: CarryCell): Sum => c.rows.reduce((s, r) => ({ loads: s.loads + r[1], items: s.items + r[2], seconds: s.seconds + r[3] }), { loads: 0, items: 0, seconds: 0 });

/**
 * The cells that call for a job now, after settle: for each item and kind of machine at most one, the cell that costs the most seconds, and none
 * while a job for that pair is open or rests. before: why the last one was given up.
 */
export function due(book: CarryBook, now: number): { cell: CarryCell; sum: Sum; before?: string }[] {
  const most = new Map<string, { cell: CarryCell; sum: Sum }>();
  for (const c of book.cells) {
    const sum = sumOf(c), pair = pairOf(c.key);
    if (sum.loads >= CARRY_LOADS && sum.seconds >= CARRY_MIN_SECONDS && sum.seconds > (most.get(pair)?.sum.seconds ?? 0)) most.set(pair, { cell: c, sum });
  }
  return [...most].flatMap(([pair, d]) => {
    const last = book.jobs.filter((j) => pairOf(j.key) === pair).at(-1);
    if (last && (last.ended === undefined || (!last.done && now - last.ended < CARRY_REST_MS))) return [];
    return [{ ...d, ...(last?.reason && !last.done ? { before: last.reason } : {}) }];
  });
}

const ELECTRIC: Record<string, string> = { 'burner-mining-drill': 'electric-mining-drill', 'stone-furnace': 'electric-furnace', 'steel-furnace': 'electric-furnace', 'burner-inserter': 'inserter' };
const FUEL = /^(coal|wood|solid-fuel|carbon|spoilage|rocket-fuel|nuclear-fuel)$/;
export const LASER = 'laser-turret';
/** Laser turrets in place of gun turrets: parts (recipe of 2.1.25) and the check of power. */
export const LASER_PARTS = 'a laser-turret takes 20 steel-plate, 20 electronic-circuit and 12 battery; look first that the power has room (click a pole: satisfaction 100% and machines not slowed), as they draw much while they fire, and give them poles';

export const KEEP_GUNS = 'keep each gun turret until the laser turret beside it has power';

/** The ways to end this carrying, best first: no need, a belt, a chest, robots. */
export function ways(item: string, to: string): string[] {
  const need = to === 'gun-turret' && /magazine$/.test(item) ? `laser turrets in their place once researched: they need no ammunition (${LASER_PARTS}), and ${KEEP_GUNS}`
    : ELECTRIC[to] && FUEL.test(item) ? `${ELECTRIC[to]} in their place: no fuel to bring` : undefined;
  return [...(need ? [need] : []), `a belt that brings ${item} past them, with an inserter into each`, `a chest beside them that a machine or belt fills, with an inserter`, 'logistic robots with a requester chest and an inserter (playbook robots)'];
}

/** The text of the board task: its first words say what and where, as lists of tasks cut it. */
export function goalOf(c: CarryCell, s: Sum, before?: string): string {
  return `End the carrying of ${c.item} to ${c.to} at [gps=${c.x},${c.y}]: ${s.loads} loads by hand in the last hour, ${s.items} items, ${Math.round(s.seconds)} s. Build what makes it needless, the best that can be built now: ${ways(c.item, c.to).map((w, i) => `${i + 1}. ${w}`).join('; ')}.${before ? ` Given up before (data): ${JSON.stringify(before)}` : ''}`;
}

/** The job for items agents ask robots for and the network never has: the key of its note names them. One such job is open at a time. */
const MALL = 'mall>';
export const mallKey = (items: string[]): string => `${MALL}${items.join('+')}@`;
/** The items of a mall job's key; none for a carry job. */
export const mallItems = (key: string): string[] => (key.startsWith(MALL) ? key.slice(MALL.length, -1).split('+') : []);
export const mallGoal = (items: string[]): string => `The mall lacks: ${items.join(', ')}. Agents ask robots for them and the network has none or too few to share: build a cell for each with mall_cell, inside the network.`;

/** What the agent that has the job is told. laser: its research screen showed laser turrets researched. */
export function jobLine(id: string, goal: string, laser: boolean): string {
  if (isTechGoal(goal)) return techLine(id, goal);
  return `Your build job for the team (${id}), before fuel rounds, gathering and other filler work: ${goal}${laser && goal.includes(LASER) ? ' Laser turrets are researched: take them.' : ''} It is done when it runs and nobody carries: look that it does, then board_done ${id} done. If it cannot be built, board_done ${id} failed with what is missing. If it only needs more time, call finish_task and it goes on in your next turn.`;
}
