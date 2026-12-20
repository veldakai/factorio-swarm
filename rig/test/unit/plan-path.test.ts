// Unit: the walking planner passes a one-tile gap and names what blocks a walk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planPath, describeBlock, enclosedBy, Player } from '../../src/player.ts';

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

// Fix 1: a start with open neighbours inside a pocket whose only way out is a 0.6 gap the margins close.
const room = { boxes: [[-1.6, -1.6, -1, 1.6], [-1.6, -1.6, 1.6, -1], [-1.6, 1, 1.6, 1.6], [1, -1.6, 1.6, -0.3], [1, 0.3, 1.6, 1.6]], water: [] as number[][] };

test('a start in a dead-end pocket with open neighbours steps out through the real gap', () => {
  const at = { x: 0, y: 0 }, goal = { x: 20, y: 0 };
  assert.equal(planPath(at, goal, 1, room, { x: 10, y: 0 }, 14, 0.21, true), null, 'inside the pocket the margins close the way');
  const path = planPath(at, goal, 1, room, { x: 10, y: 0 }, 14, 0.21);
  assert.ok(path, 'no path from the pocket');
  assert.ok(path!.some((p) => p.x > 1.6), 'the path leaves the room');
  assert.ok(Math.hypot(path![path!.length - 1].x - 20, path![path!.length - 1].y) <= 1.6);
});

// Fix 2: targets in a margin. Two furnaces leave a 0.6 tile lane (the character, 0.4 wide, fits); the margins close it.
const lane = { boxes: [[7.3, -0.7, 8.7, 0.7], [7.3, 1.3, 8.7, 2.7]], water: [] as number[][] };

test('a target inside a margin but free by the real boxes is reached within the tolerance', () => {
  const target = { x: 8, y: 1 };
  const path = planPath({ x: 8, y: -4 }, target, 0.5, lane, { x: 8, y: 0 }, 12, 0.3);
  assert.ok(path, 'no path to the lane');
  const last = path![path!.length - 1];
  assert.ok(Math.hypot(last.x - target.x, last.y - target.y) <= 0.5, 'ends within the tolerance');
  assert.ok((last.offTarget ?? 0) <= 0.5);
});

test('a target inside a machine ends at the nearest free spot and says how far that is', () => {
  const furnace = { boxes: [[9.3, -0.7, 10.7, 0.7]], water: [] as number[][] };
  const path = planPath({ x: 0, y: 0 }, { x: 10, y: 0 }, 0.5, furnace, { x: 5, y: 0 }, 12, 0.3);
  assert.ok(path, 'no path to the furnace side');
  const last = path![path!.length - 1];
  assert.ok(last.offTarget! > 0.5 && last.offTarget! <= 1.5, 'offTarget ' + last.offTarget);
  assert.ok(last.x <= 9.1001 || last.x >= 10.8999 || Math.abs(last.y) >= 0.8999, 'the end stands free of the furnace');
});

test('a target deep inside a wall keeps no path', () => {
  const wall = { boxes: [[-30, -3, 30, 3]], water: [] as number[][] };
  assert.equal(planPath({ x: 0, y: 6 }, { x: 0, y: 0 }, 0.5, wall, { x: 0, y: 3 }, 12), null);
});

// Fix 3
test('enclosedBy names the nearest boxes within 3 tiles when none is within 1 tile', () => {
  const far = { boxes: [[-2.6, -2.6, -2, 2.6], [2, -2.6, 2.6, 2.6], [-2.6, -2.6, 2.6, -2], [-2.6, 2, 2.6, 2.6]], water: [] as number[][],
    names: ['stone-furnace', 'wooden-chest', 'burner-mining-drill', 'stone-furnace'] };
  assert.equal(enclosedBy({ x: 0, y: 0 }, far)!.length, 3, 'all three distinct names');
  assert.ok(enclosedBy({ x: 0, y: 0 }, far)!.includes('stone-furnace'));
});

// Fix 4: the step-out hops of one walkTo share a 20 s budget (a fake clock jumps 250 ms per reading).
test('the step-out hops stop after 20 s and the reason says where', async () => {
  const p = new Player({} as never, 'cap') as any;
  const keys: string[] = [];
  p.view = async () => ({ position: { x: 0, y: 0 }, render_mode: 'game' });
  p.seq = async (steps: any[]) => { for (const s of steps) keys.push(s.key + (s.down ? '+' : '-')); };
  p.plan = async () => [0.3, 0.6, 0.9, 1.2, 1.5, 20].map((x) => ({ x, y: 0 }));
  const real = Date.now;
  let now = 1_000_000;
  Date.now = () => (now += 250);
  try {
    const r = await p.walkTo({ x: 20, y: 0 }, 0.5, 600000, 8);
    assert.equal(r.ok, false);
    assert.match(r.reason, /could not step out of the pinned start: stopped at 0\.0,0\.0 after (\d+) s, wanted/);
    assert.ok(Number(/after (\d+) s/.exec(r.reason)![1]) >= 20);
    assert.equal(keys.filter((k) => k.endsWith('+')).length, keys.filter((k) => k.endsWith('-')).length, 'every key pressed is released');
  } finally {
    Date.now = real;
  }
});

// Fix 5: the pinned case really starts pinned. Collision boxes are +-0.7 around the entity centre.
test('act-walk-from-pinned: the start is pinned by the padded margins, free by the real boxes', () => {
  const c = JSON.parse(fs.readFileSync(new URL('../../../eval/cases/action/act-walk-from-pinned.json', import.meta.url), 'utf8'));
  const boxes = c.setup.filter((s: any) => s.fx === 'place').map((s: any) => [s.at[0] - 0.7, s.at[1] - 0.7, s.at[0] + 0.7, s.at[1] + 0.7]);
  const start = c.setup.find((s: any) => s.fx === 'teleport').at;
  const obs = { boxes, water: [] as number[][] };
  const from = { x: start[0], y: start[1] }, goal = { x: 0, y: -28 };
  for (const margin of [0.3, 0.21]) {
    assert.equal(planPath(from, goal, 1, obs, { x: 0, y: -14 }, 26, margin, true), null, 'margin ' + margin + ' leaves no way without the step-out');
  }
  assert.ok(planPath(from, goal, 1, obs, { x: 0, y: -14 }, 26, 0.21), 'the real gap lets it out');
});
