// The agent's own tank: where it was left (the ownership record: its drives and parkings, kept beside the board) and what lay in it when
// this agent last saw into it (its Memory, saved with the run). Both outlive a restart. A tank that is not where it was left once the
// agent is near enough to see the place is forgotten: destroyed, or somebody took it.
import { Cancelled } from '../../rig/src/cancel.ts';
import { parkedNear, readVehicle } from '../../rig/src/drive.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Player } from '../../rig/src/player.ts';
import { carUsers, FETCH_TILES, lostCars } from '../../rig/src/routines/drive-to.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { readTank, type TankState } from '../../rig/src/tank.ts';
import { kitBag } from './combat.ts';
import { carBook, driveHands } from './hands-guard.ts';
import type { Hands } from './tools.ts';

const KIND = 'own_tank';
/** The place in the record and the one the tank was seen at agree to this. */
const SAME_TANK = 5;
/** A tank last seen rolling is written off at its place once the agent stands this near to it and sees none. */
const ROLLED = FETCH_TILES - 10;
type Holds = Pick<TankState, 'position' | 'guns' | 'fuel' | 'trunk' | 'health' | 'maxHealth'>;
export type OwnTank = { position: Pos; tiles: number; /** So near that a look (lookOwnTank) shows whether it stands there. */ inSight: boolean; /** Absent: this agent never saw into it since it stands there. */ holds?: Holds; /** Wall ms of that look. */ seen?: number };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const all = (memory: Memory) => memory.keys(KIND).flatMap((key) => { const f = memory.recall<Holds>(KIND, key, { tick: 0, wall: 0 }); return f?.value?.position ? [{ key, ...f }] : []; });
/** The places of the own tanks by the record; without a board, where one was last seen. */
const places = (h: object, memory: Memory): { name: string; position: Pos; within?: number }[] => carBook(h)?.where().filter((c) => c.name === 'tank') ?? all(memory).map((f) => ({ name: 'tank', position: f.value.position }));

const inSight = (c: { position: Pos; within?: number }, me: Pos) => dist(c.position, me) + Math.min(c.within ?? 0, ROLLED) < FETCH_TILES;

/** What the tank there holds now; what is on record of places where none of the own tanks stands goes. */
function keep(h: object, memory: Memory, t: TankState): void {
  const own = carBook(h) ? places(h, memory) : [];
  for (const f of all(memory)) if (dist(f.value.position, t.position) <= SAME_TANK || !own.some((c) => dist(c.position, f.value.position) <= SAME_TANK)) memory.forget(KIND, f.key);
  memory.remember<Holds>(KIND, `${Math.round(t.position.x)},${Math.round(t.position.y)}`, { position: t.position, guns: t.guns, fuel: t.fuel, trunk: t.trunk, health: t.health, maxHealth: t.maxHealth }, { tick: t.tick, wall: Date.now() });
}

/** Looks at the own tank it sits in or that stands near, and remembers what it holds; forgets one that is gone from its place. Says what could not be read.
 *  contents false: only whether it still stands there, what it held stays as remembered. For looks without the hand on the tank (look, then know). */
export async function lookOwnTank(h: Hands, { contents = true }: { contents?: boolean } = {}): Promise<string | undefined> {
  const p = driveHands(h) as unknown as Player, memory = (h.looks as { memory?: Memory } | undefined)?.memory, book = carBook(h);
  if (!memory || !p.bridge) return undefined;
  try {
    const seat = await readVehicle(p.bridge, p.name);
    if (seat?.name === 'tank') {
      const t = contents ? await readTank(p.bridge, p.name) : undefined;
      if (t) keep(h, memory, t);
      return undefined;
    }
    const me = (await h.self()).position, near = (await parkedNear(p.bridge, p.name, FETCH_TILES)).filter((c) => c.name === 'tank');
    const users = book ? await carUsers(p.bridge, p.name, near.map((c) => c.position)) : [];
    const mine = near.filter((c, i) => book?.owns(c.name, c.position, users[i]) ?? true);
    if (contents) for (const c of mine) { const t = await readTank(p.bridge, p.name, c.position); if (t) keep(h, memory, t); }
    const missed = places(h, memory).filter((c) => inSight(c, me) && !mine.some((n) => dist(n.position, c.position) < 1));
    for (const c of (await lostCars(p, missed)).lost) {
      book?.gone('tank', c.position);
      for (const f of all(memory)) if (dist(f.value.position, c.position) <= SAME_TANK) memory.forget(KIND, f.key);
    }
    return undefined;
  } catch (e) {
    if (e instanceof Cancelled) throw e;
    return `your own tank could not be looked at: ${(e as Error).message}`;
  }
}

/** The nearest own tank as it is remembered, with no look. */
export function ownTank(h: object, memory: Memory | undefined, me: Pos): OwnTank | undefined {
  if (!memory) return undefined;
  const own = places(h, memory).sort((a, b) => dist(a.position, me) - dist(b.position, me)), c = own[0];
  if (!c) return undefined;
  // The only tank is the one that was seen, also when it rolled or was driven on since.
  const f = all(memory).sort((a, b) => dist(a.value.position, c.position) - dist(b.value.position, c.position) || b.wall - a.wall).find((x) => own.length === 1 || dist(x.value.position, c.position) <= SAME_TANK);
  return { position: c.position, tiles: Math.round(dist(c.position, me)), inSight: inSight(c, me), ...(f ? { holds: f.value, seen: f.wall } : {}) };
}

/** The kit as it is known now, for the combat loop: the bag, and the own tank as it is remembered. */
export async function kitNow(h: Hands, memory: Memory): Promise<string> {
  await lookOwnTank(h, { contents: false });
  const { inventory, position } = await h.self(), t = ownTank(h, memory, position);
  return kitBag(inventory, t && [t.position, t.inSight, t.holds?.guns.map((g) => [g.ammo, g.count]), t.holds?.trunk], [...(t?.holds?.fuel ?? []), ...(t?.holds?.trunk ?? [])]);
}
