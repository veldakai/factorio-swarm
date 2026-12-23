// Unit: where the hands walk in (between two engines, past a pole, to a boiler), the planner finds the way out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPath, planWays, enclosedBy, type Waypoint } from '../../src/player.ts';
import type { Pos } from '../../src/senses.ts';

const obs = { water: [] as number[][], boxes: [
  [-0.79, -58.79, 1.79, -57.21], // boiler
  [3.21, -58.79, 5.79, -57.21], // the next boiler
  [2.01, -57.79, 2.99, -57.21], // pipe between them
  [-0.75, -63.85, 1.75, -59.15], [3.25, -63.85, 5.75, -59.15], // steam engines
  [2.35, -63.65, 2.65, -63.35], // small pole in the middle of the gap
] };
const inside = { x: 1.99, y: -57.99 };

// What player.plan does: the generous clearance, then the real half width, over a square holding both ends.
function plan(from: Pos, to: Pos): Waypoint[] | null {
  const center = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const radius = Math.min(96, Math.max(Math.abs(from.x - to.x), Math.abs(from.y - to.y)) / 2 + 12);
  return planPath(from, to, 0.5, obs, center, radius, 0.3) ?? planPath(from, to, 0.5, obs, center, radius, 0.21);
}
// No step of a path goes through a box. The half-tile grid lets a straightened leg graze a corner (the game slides along).
function walkable(from: Pos, path: Waypoint[]) {
  let a = from;
  for (const b of path) {
    for (let t = 0.02; t <= 1; t += 0.02) {
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      for (const [ax, ay, bx, by] of obs.boxes) assert.ok(!(x > ax - 0.1 && x < bx + 0.1 && y > ay - 0.1 && y < by + 0.1), `through a box at ${x},${y} from ${a.x},${a.y} to ${b.x},${b.y} of ${JSON.stringify(path)}`);
    }
    a = b;
  }
}
const far = [{ x: 6, y: -72 }, { x: 20, y: -58 }, { x: -12, y: -61 }, { x: 2.5, y: -80 }, { x: 0, y: -40 }, { x: 30.3, y: -75.7 }];

test('walking in between the engines has a path', () => {
  for (const from of far.slice(0, 4)) {
    const path = plan(from, inside);
    assert.ok(path, `no way in from ${from.x},${from.y}`);
    walkable(from, path!);
  }
});

test('walking out from beside the boiler has a path to anywhere', () => {
  assert.equal(enclosedBy(inside, obs), null);
  for (const to of far) {
    const path = plan(inside, to);
    assert.ok(path, `no way out to ${to.x},${to.y}`);
    walkable(inside, path!);
    const last = path![path!.length - 1];
    assert.ok(Math.hypot(last.x - to.x, last.y - to.y) <= 0.5);
  }
});

test('a wide way that ends beside the target gives way to a shorter one through the narrow gap', () => {
  const wall = { water: [] as number[][], boxes: [[-8, -0.5, 0, 0.5], [0.5, -0.5, 8, 0.5], [-2, -3.5, 4, -2.5]] };
  const from = { x: 0, y: 4 }, to = { x: 0, y: -2.25 };
  const wide = planPath(from, to, 0.5, wall, { x: 0, y: 0 }, 16, 0.3)!, both = planWays(from, to, 0.5, wall, { x: 0, y: 0 }, 16)!;
  const length = (path: Waypoint[]) => path.reduce((s, p, i) => s + Math.hypot(p.x - (path[i - 1] ?? from).x, p.y - (path[i - 1] ?? from).y), 0);
  assert.notEqual(wide.at(-1)!.offTarget, undefined);
  assert.ok(length(both) < length(wide) - 5, `${length(both)} against ${length(wide)}`);
});
