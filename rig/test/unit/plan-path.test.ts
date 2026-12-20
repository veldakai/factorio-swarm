// Unit: the walking planner passes a one-tile gap and names what blocks a walk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPath, describeBlock, enclosedBy } from '../../src/player.ts';

const gap = { boxes: [[-30, -1, -0.5, 1], [0.5, -1, 30, 1]], water: [] as number[][] }; // wider than the search area

test('a one tile gap between two machines is a way through', () => {
  const path = planPath({ x: 0, y: 4 }, { x: 0, y: -4 }, 0.5, gap, { x: 0, y: 0 }, 12, 0.21);
  assert.ok(path, 'no path with the real half width');
  assert.ok(planPath({ x: 0, y: 4 }, { x: 0, y: -4 }, 0.5, gap, { x: 0, y: 0 }, 12) === null, 'the generous clearance keeps closing it');
});

test('a solid wall has no path, and the reason names what is there', () => {
  const solid = { boxes: [[-20, -1, 20, 1]], water: [] as number[][], names: ['stone-furnace'] };
  assert.equal(planPath({ x: 0, y: 4 }, { x: 0, y: -4 }, 0.5, solid, { x: 0, y: 0 }, 12), null);
  assert.match(describeBlock(solid, { x: 0, y: -1 }, 3, ' near the target'), /blocked by near the target: 1 stone-furnace/);
  assert.match(describeBlock({ boxes: [], water: [[0, 0]] }, { x: 0, y: 0 }, 3, ''), /water/);
  assert.match(describeBlock({ boxes: [], water: [] }, { x: 0, y: 0 }, 3, ''), /no known obstacle/);
  assert.equal(describeBlock(null, { x: 0, y: 0 }, 3, ''), '');
});

// Pinned start: a drill, a furnace and a chest leave a 0.7 tile real gap on the east side; the padded margins close it.
const pinned = {
  boxes: [[-1.5, -1.5, -0.3, 1.5], [-1.5, -1.5, 2, -0.35], [-1.5, 0.35, 2, 1.5]],
  water: [] as number[][], names: ['burner-mining-drill', 'stone-furnace', 'wooden-chest', 'stone-furnace'],
};

test('a start inside the margins of machines steps out through the real gap', () => {
  const path = planPath({ x: 0.3, y: 0.1 }, { x: 20, y: 0 }, 1, pinned, { x: 10, y: 0 }, 14, 0.21);
  assert.equal(planPath({ x: 0.3, y: 0.1 }, { x: 20, y: 0 }, 1, pinned, { x: 10, y: 0 }, 14, 0.21, true), null, 'without the step-out the margins close it');
  assert.ok(path, 'no path from the pinned start');
  assert.ok(path!.length >= 1);
  assert.ok(Math.hypot(path![path!.length - 1].x - 20, path![path!.length - 1].y) <= 1.6);
  assert.equal(enclosedBy({ x: 0.3, y: 0.1 }, pinned), null);
});

test('a start walled in on all sides is enclosed and names what encloses it', () => {
  const cage = { boxes: [[-1, -1, -0.3, 1], [0.3, -1, 1, 1], [-1, -1, 1, -0.3], [-1, 0.3, 1, 1]], water: [] as number[][],
    names: ['stone-furnace', 'wooden-chest', 'burner-mining-drill', 'stone-furnace'] };
  assert.equal(planPath({ x: 0, y: 0 }, { x: 20, y: 0 }, 1, cage, { x: 10, y: 0 }, 14, 0.21), null);
  const who = enclosedBy({ x: 0, y: 0 }, cage);
  assert.deepEqual(who!.sort(), ['burner-mining-drill', 'stone-furnace', 'wooden-chest']);
});
