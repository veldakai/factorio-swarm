// A wooden, iron or steel chest is nothing to the robot network: a tool that puts one behind a machine, or an inserter that fills one
// from a machine, inside the logistic square of a roboport, says so once. place puts one over a logistic chest only when asked a second
// time. Reads only: nearby and the recipe lock.
import { readLocked } from '../../rig/src/routines/platform-look.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { sizeOf } from './hands-guard.ts';
import type { Hands } from './tools.ts';

export const BLIND_CHEST = /^(wooden|iron|steel)-chest$/;
/** Half the side of a roboport's logistic square, in tiles. */
const LOGISTIC_HALF = 25;
const MACHINE = /^assembling-machine|furnace$|^(rocket-silo|chemical-plant|oil-refinery|centrifuge|foundry|electromagnetic-plant|cryogenic-plant|biochamber|crusher|recycler)$/;
/** To the side an inserter takes from, by quarter turn from north. */
const SIDE = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
const DIRS = ['north', 'east', 'south', 'west'];
const ADVICE = 'for what others need take passive-provider-chest in the same tile, it is a fast replace';

type Pos = { x: number; y: number };
/** A thing that stands, is a ghost or is planned. direction: the game's number or its name; for an inserter the side it takes from. */
export type Planned = { name: string; x: number; y: number; direction?: number | string };
type Near = { name: string; type?: string; ghost?: string; position: Pos; direction?: number };

const covers = (t: Planned, p: Pos) => Math.abs(t.x - p.x) < sizeOf(t.name) / 2 && Math.abs(t.y - p.y) < sizeOf(t.name) / 2;

/** Where an inserter takes from and drops to. */
function ends(t: Planned): { from: Pos; to: Pos } {
  const turns = typeof t.direction === 'string' ? DIRS.indexOf(t.direction) : Math.round((t.direction ?? 0) / 4) % 4;
  const [dx, dy] = SIDE[turns] ?? SIDE[0], far = t.name === 'long-handed-inserter' ? 2 : 1;
  return { from: { x: t.x + dx * far, y: t.y + dy * far }, to: { x: t.x - dx * far, y: t.y - dy * far } };
}

/** Whether an inserter takes from a machine into this chest, and none takes from the chest into anything but a chest. */
function behindMachine(chest: Pos, things: Planned[]): boolean {
  let filled = false;
  for (const t of things) {
    if (!/inserter$/.test(t.name)) continue;
    const { from, to } = ends(t);
    const is = (p: Pos) => Math.abs(p.x - chest.x) < 0.5 && Math.abs(p.y - chest.y) < 0.5;
    if (is(to) && things.some((m) => MACHINE.test(m.name) && covers(m, from))) filled = true;
    // it feeds a machine, a turret or a belt: no stock for others
    if (is(from) && !things.some((c) => /chest$/.test(c.name) && covers(c, to))) return false;
  }
  return filled;
}

/** Standing or drawn, near the place. */
const around = async (h: Hands, center: Pos): Promise<Planned[]> => ((await h.nearby(8, { center, resources: false, limit: 300 })) as unknown as Near[])
  .map((e) => ({ name: e.ghost ?? e.name, x: e.position.x, y: e.position.y, ...(e.direction === undefined ? {} : { direction: e.direction }) }));

const inNet = async (h: Hands, p: Pos): Promise<boolean> => ((await h.nearby(LOGISTIC_HALF * 1.5, { center: p, names: ['roboport'], resources: false, limit: 20 })) as unknown as Near[])
  .some((r) => r.name === 'roboport' && Math.abs(r.position.x - p.x) <= LOGISTIC_HALF && Math.abs(r.position.y - p.y) <= LOGISTIC_HALF);

/**
 * The standing chests that newly placed inserters fill from a machine. One look covers the inserters close to each other.
 * What cannot be read gives none.
 */
export async function filledChests(h: Hands, inserters: Planned[]): Promise<Planned[]> {
  const looked: { at: Pos; things: Planned[] }[] = [], found: Planned[] = [];
  try {
    for (const t of inserters) {
      let area = looked.find((a) => Math.hypot(a.at.x - t.x, a.at.y - t.y) <= 4);
      if (!area) looked.push(area = { at: t, things: await around(h, t) });
      const { from, to } = ends(t);
      const chest = area.things.find((c) => BLIND_CHEST.test(c.name) && covers(c, to));
      if (chest && area.things.some((m) => MACHINE.test(m.name) && covers(m, from))) found.push(chest);
    }
  } catch { return []; }
  return found;
}

/** The same for one inserter whose two ends were read when it was placed (place_inserter): no further look. */
export const filledChest = (from: string | undefined, into: string | undefined, drop: Pos): Planned[] =>
  from && into && MACHINE.test(from) && BLIND_CHEST.test(into) ? [{ name: into, x: drop.x + 0.5, y: drop.y + 0.5 }] : [];

/**
 * The line for the chests a call has just put up (planned: the rest of its plan); undefined when none is blind. A place is told once.
 * What cannot be read says nothing: the tool's own answer stands.
 */
export async function blindChestLine(h: Hands, put: Planned[], planned: Planned[] = []): Promise<string | undefined> {
  try {
    const memory = h.looks.memory as Memory | undefined, told = new Set(memory?.keys('blind_chest') ?? []);
    const found: Planned[] = [];
    for (const c of new Map(put.map((p) => [`${p.x},${p.y}`, p])).values()) {
      if (!BLIND_CHEST.test(c.name) || told.has(`${c.x},${c.y}`) || !await inNet(h, c)) continue;
      if (behindMachine(c, [...await around(h, c), ...planned])) found.push(c);
    }
    const eyes = (h.looks as unknown as { p?: Parameters<typeof readLocked>[0] }).p;
    if (!found.length || !eyes || (await readLocked(eyes, ['passive-provider-chest'])).length) return undefined;
    const clock = { tick: (await h.self()).tick, wall: Date.now() };
    for (const c of found) memory?.remember('blind_chest', `${c.x},${c.y}`, c.name, clock);
    const c = found[0]!;
    return `robots do not see the ${c.name} at ${c.x}, ${c.y}${found.length > 1 ? ` (nor ${found.length - 1} more of this plan)` : ''}; ${ADVICE}`;
  } catch { return undefined; }
}

/** A plain chest over a logistic chest is told first: the same item on the same tile again within this time goes through. */
const DOWNGRADE_AGAIN_MS = 5 * 60_000;
/** By the agent's memory object: one per agent, gone with its process. */
const downgradeAsked = new WeakMap<object, Map<string, number>>();

/** Why a plain chest is not put over a logistic chest that stands there; undefined when none does or this is the call again. */
export async function downgradeRefusal(h: Hands, item: string, pos: Pos): Promise<string | undefined> {
  if (!BLIND_CHEST.test(item)) return undefined;
  const who = (h.looks.memory ?? h.looks) as object, key = `${item}@${Math.floor(pos.x)},${Math.floor(pos.y)}`;
  const asked = downgradeAsked.get(who) ?? new Map<string, number>();
  downgradeAsked.set(who, asked);
  if (Date.now() - (asked.get(key) ?? -Infinity) <= DOWNGRADE_AGAIN_MS) return undefined;
  const there = ((await h.nearby(1, { center: pos, types: ['logistic-container'], resources: false, limit: 5 }).catch(() => [])) as unknown as Near[])
    .find((e) => e.type === 'logistic-container' && Math.abs(e.position.x - pos.x) < 0.75 && Math.abs(e.position.y - pos.y) < 0.75);
  if (!there) return undefined;
  asked.set(key, Date.now());
  return `not placed yet: the ${there.name} at ${there.position.x}, ${there.position.y} is a logistic chest and robots do not see a ${item}. Keep it; for what others need take passive-provider-chest. To put the ${item} there all the same, make the same call again within 5 minutes`;
}
