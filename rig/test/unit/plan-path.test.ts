// Unit: the walking planner passes a one-tile gap and names what blocks a walk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPath, describeBlock } from '../../src/player.ts';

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
