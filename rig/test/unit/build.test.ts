// Unit: building geometry (directions, fluid connections from prototype data) with no game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIRS, DIR_NUM, boxAt, connections, dirBetween, dirOf, joinTo, opposite, overlaps, snap, target, turn, turnsFor, vec, type Proto } from '../../src/build.ts';

// Prototype facts as 2.1.25 reports them (measured through the client's prototype data).
const P = (x: number, y: number) => ({ x, y });
const rot = (a: [number, number][]) => a.map(([x, y]) => P(x, y));
const box = (x0: number, y0: number, x1: number, y1: number) => ({ left_top: P(x0, y0), right_bottom: P(x1, y1) });
const pump: Proto = { name: 'offshore-pump', item: 'offshore-pump', supportsDirection: true, box: box(-0.6, -1.05, 0.6, 0.3),
  fluidboxes: [{ production: 'output', conns: [{ positions: rot([[0, 0], [0, 0], [0, 0], [0, 0]]), dir: 'south', flow: 'output' }] }] };
const boiler: Proto = { name: 'boiler', item: 'boiler', supportsDirection: true, tileWidth: 3, tileHeight: 2, box: box(-1.29, -0.79, 1.29, 0.79),
  fluidboxes: [
    { production: 'input', conns: [
      { positions: rot([[-1, 0.5], [-0.5, -1], [1, -0.5], [0.5, 1]]), dir: 'west', flow: 'input-output' },
      { positions: rot([[1, 0.5], [-0.5, 1], [-1, -0.5], [0.5, -1]]), dir: 'east', flow: 'input-output' }] },
    { production: 'output', conns: [{ positions: rot([[0, -0.5], [0.5, 0], [0, 0.5], [-0.5, 0]]), dir: 'north', flow: 'output' }] }] };
const engine: Proto = { name: 'steam-engine', item: 'steam-engine', supportsDirection: true, tileWidth: 3, tileHeight: 5, box: box(-1.35, -2.35, 1.35, 2.35),
  fluidboxes: [{ production: 'input', conns: [
    { positions: rot([[0, 2], [-2, 0], [0, -2], [2, 0]]), dir: 'south', flow: 'input-output' },
    { positions: rot([[0, -2], [2, 0], [0, 2], [-2, 0]]), dir: 'north', flow: 'input-output' }] }] };

test('directions: clockwise order, opposite, vectors, game numbers', () => {
  assert.deepEqual(DIRS.map((d) => DIR_NUM[d]), [0, 4, 8, 12]);
  assert.equal(dirOf(8), 'south');
  assert.equal(dirOf(2), null);
  assert.equal(opposite('east'), 'west');
  assert.deepEqual(vec('north'), { x: 0, y: -1 });
  assert.equal(turn('west', 1), 'north');
  assert.equal(turn('north', -1), 'west');
  assert.equal(dirBetween({ x: 0, y: 0 }, { x: 3, y: 1 }), 'east');
  assert.equal(dirBetween({ x: 0, y: 0 }, { x: 0, y: 0 }), null);
});

test('turnsFor counts R presses, boundaries included', () => {
  assert.equal(turnsFor('north', 'north'), 0);
  assert.equal(turnsFor('north', 'east'), 1);
  assert.equal(turnsFor('north', 'west'), 3); // one counter-clockwise step costs three presses
  assert.equal(turnsFor('west', 'north'), 1);
  for (const a of DIRS) for (const b of DIRS) assert.equal(turn(a, turnsFor(a, b)), b);
});

test('connections turn with the entity; the pump outputs away from the water it faces', () => {
  const c = connections(pump, P(57.5, 29.5), 'south');
  assert.equal(c.length, 1);
  assert.equal(c[0].dir, 'north'); // faces water to the south, outputs north (measured: placed at 57.5,29.5 facing south)
  assert.deepEqual(target(c[0]), P(57.5, 28.5));
  const b = connections(boiler, P(0, 0), 'north');
  assert.deepEqual(b.map((x) => [x.fluidbox, x.dir]), [[0, 'west'], [0, 'east'], [1, 'north']]);
});

test('the measured layout: pump, boiler and engine join exactly where the live game connected them', () => {
  const pc = connections(pump, P(57.5, 29.5), 'south')[0];
  const options = joinTo(pc, boiler, { fluidbox: 0 });
  const o = options.find((x) => x.direction === 'east')!;
  assert.deepEqual(o.position, P(58, 27.5)); // steam 200 arrived in the engine here, measured over RCON
  const steam = o.conns.find((c) => c.fluidbox === 1)!;
  const e = joinTo(steam, engine).find((x) => x.direction === 'east')!;
  assert.deepEqual(e.position, P(61.5, 27.5));
  assert.ok(joinTo(steam, engine).every((x) => x.direction === 'east' || x.direction === 'west'), 'an engine joins along its long axis');
});

test('snap: odd sizes sit on tile centres, even on tile corners; boxes turn with direction', () => {
  assert.deepEqual(snap(boiler, 'north', P(10.2, 7.9)), P(10.5, 8));
  assert.deepEqual(snap(boiler, 'east', P(10.2, 7.9)), P(10, 7.5));
  assert.deepEqual(snap(engine, 'south', P(3.9, 3.1)), P(3.5, 3.5));
  const b = boxAt(boiler, P(0, 0), 'east');
  assert.ok(Math.abs(b.right_bottom.x - 0.79) < 1e-9 && Math.abs(b.right_bottom.y - 1.29) < 1e-9);
});

test('overlap boundary: boxes that only touch do not overlap', () => {
  const a = box(0, 0, 1, 1);
  assert.ok(!overlaps(a, box(1, 0, 2, 1)));
  assert.ok(overlaps(a, box(0.9, 0, 2, 1)));
});
