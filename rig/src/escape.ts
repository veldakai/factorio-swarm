// The way out of a crowd for a vehicle that must not stand: found at once from the open ground round it, without a search of the map.
// A turn to either side and then straight on, or straight on from a stand: of all these the one on which the fewest enemies reach it,
// off the nests, and rather homewards. The long way home is planned while it drives this one (routines/drive-to.ts, run).
import { bodyOf, ROUND_BRAKE, ROUND_SPEED, turnRound, type Vehicle } from './drive.ts';
import { speeds, type Way } from './drive-path.ts';
import type { Pos } from './senses.ts';

/** So far it leads, where the ground is open. */
export const RUN_TILES = 120;
const LEAST_RUN = 25; // tiles straight on: less is taken only when there is nothing better
const TURN_STEP = Math.PI / 12;
const CLOSED_MARGIN = 5; // tiles it ends before what closes the way
const UNIT_SPEED = 14; // tiles/s, a medium or big biter
const REACH = 4; // tiles from the middle of the vehicle: so near one bites or holds it up
const PICK_UP = 5; // tiles/s2 with the gas held
const WORM_REACH = 42;
const PERSON_TILES = 3.5;
// What the ways are compared by, in seconds of one biter at the vehicle.
const NEST_COST = 3, HOME_COST = 0.02, SHORT_COST = 0.1;

export type Round = { /** Open ground, by tile. */ open: (x: number, y: number) => Promise<boolean>; units: Pos[]; nests: Pos[]; home?: Pos; people?: Pos[] };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

/** Seconds enemies are at the vehicle on this line, each counted, when all of them run at it; and those in reach of a nest. */
export function harm(name: string, speed: number, line: Pos[], arc: number, units: Pos[], nests: Pos[]): number {
  const top = bodyOf(name).top, brake = ROUND_BRAKE[name] ?? ROUND_BRAKE.car!, near = units.filter((u) => dist(u, line[0]!) <= RUN_TILES).map((u) => ({ ...u }));
  let v = Math.max(1, Math.abs(speed)), sum = 0;
  for (let i = 1; i < line.length; i++) {
    const p = line[i]!, dt = dist(line[i - 1]!, p) / v;
    v = i <= arc ? Math.max(ROUND_SPEED, v - brake * dt) : Math.min(top, v + PICK_UP * dt);
    for (const u of near) {
      const d = dist(u, p), go = Math.min(UNIT_SPEED * dt, Math.max(0, d - 1.5));
      if (d > 0) { u.x += ((p.x - u.x) / d) * go; u.y += ((p.y - u.y) / d) * go; }
      if (d - go <= REACH) sum += dt * (v < 6 ? 2 : 1); // slow, it is held up
    }
    for (const n of nests) if (dist(n, p) < WORM_REACH) sum += dt * NEST_COST;
  }
  return sum;
}

/** The best way out from here, where the vehicle will be when a key shows. straight: from a stand, whatever way it faces. */
export async function quickWay(v: Pick<Vehicle, 'name' | 'speed'>, at: { position: Pos; heading: number }, r: Round, straight = false): Promise<Way[] | undefined> {
  const lines: { arc: Pos[]; heading: number }[] = [];
  if (straight) for (let a = 0; a < 24; a++) lines.push({ arc: [{ ...at.position }], heading: at.heading + a * TURN_STEP });
  else {
    lines.push({ arc: [{ ...at.position }], heading: at.heading });
    for (const side of [1, -1] as const) {
      const turn = turnRound(v, at, side);
      for (let i = 2, next = TURN_STEP; i < turn.length; i++) {
        const heading = Math.atan2(turn[i]!.x - turn[i - 1]!.x, -(turn[i]!.y - turn[i - 1]!.y)), turned = (((heading - at.heading) * side) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        if (turned >= next && turned < 1.5 * Math.PI) { lines.push({ arc: turn.slice(0, i + 1), heading }); next += TURN_STEP; }
      }
    }
  }
  const free = async (p: Pos) => { for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) if (!(await r.open(Math.floor(p.x + dx), Math.floor(p.y + dy)))) return false; return true; };
  let best: { cost: number; line: Pos[] } | undefined;
  await Promise.all(lines.map(async ({ arc, heading }) => {
    for (const p of arc.slice(3)) if (!(await free(p))) return; // where it stands it may touch something
    const line = [...arc], from = arc.at(-1)!, dx = Math.sin(heading), dy = -Math.cos(heading);
    let run = 0;
    while (run < RUN_TILES && ((run < 2 && arc.length === 1) || await free({ x: from.x + dx * (run + 1), y: from.y + dy * (run + 1) }))) { run++; line.push({ x: from.x + dx * run, y: from.y + dy * run }); }
    if (run < RUN_TILES) { line.splice(line.length - Math.min(run, CLOSED_MARGIN)); run = Math.max(0, run - CLOSED_MARGIN); }
    if (run < 5 || r.people?.some((q) => line.some((p) => dist(p, q) < PERSON_TILES))) return;
    const cost = harm(v.name, v.speed, line, arc.length - 1, r.units, r.nests) + (r.home ? dist(line.at(-1)!, r.home) * HOME_COST : 0) + (RUN_TILES - run) * SHORT_COST * (run < LEAST_RUN ? 3 : 1);
    if (!best || cost < best.cost) best = { cost, line };
  }));
  const found = best as { line: Pos[] } | undefined, body = bodyOf(v.name);
  return found && speeds(found.line, body, () => ({ v: body.top }));
}
