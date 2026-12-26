// A wooden, iron or steel chest is nothing to the robot network: a tool that puts one behind a machine, inside the logistic square of
// a roboport, says so once, and place does not put one over a logistic chest without a reason. Reads only: nearby and the recipe lock.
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

/** Whether an inserter takes from a machine into this chest, and none takes from the chest into anything but a chest. */
function behindMachine(chest: Pos, things: Planned[]): boolean {
  let filled = false;
  for (const t of things) {
    if (!/inserter$/.test(t.name)) continue;
    const turns = typeof t.direction === 'string' ? DIRS.indexOf(t.direction) : Math.round((t.direction ?? 0) / 4) % 4;
    const [dx, dy] = SIDE[turns] ?? SIDE[0], far = t.name === 'long-handed-inserter' ? 2 : 1;
    const from = { x: t.x + dx * far, y: t.y + dy * far }, to = { x: t.x - dx * far, y: t.y - dy * far };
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
 * The line for the chests a call has just put up (planned: the rest of its plan); undefined when none is blind. A place is told once.
 * What cannot be read says nothing: the tool's own answer stands.
 */
export async function blindChestLine(h: Hands, put: Planned[], planned: Planned[] = []): Promise<string | undefined> {
  try {
    const memory = h.looks.memory as Memory | undefined, told = new Set(memory?.keys('blind_chest') ?? []);
    const found: Planned[] = [];
    for (const c of put) {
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

/** Why a plain chest is not put over a logistic chest that stands there; undefined when none does or a reason says it is wanted. */
export async function downgradeRefusal(h: Hands, item: string, pos: Pos, reason: unknown): Promise<string | undefined> {
  if (!BLIND_CHEST.test(item) || String(reason ?? '').trim()) return undefined;
  const there = ((await h.nearby(1, { center: pos, types: ['logistic-container'], resources: false, limit: 5 }).catch(() => [])) as unknown as Near[])
    .find((e) => e.type === 'logistic-container' && Math.abs(e.position.x - pos.x) < 0.75 && Math.abs(e.position.y - pos.y) < 0.75);
  return there && `not placed: the ${there.name} at ${there.position.x}, ${there.position.y} is a logistic chest and robots do not see a ${item}. Keep it; if the downgrade is wanted, call again and say why in reason`;
}
