// An order of the lead comes first: other work once in 10 minutes, a parked order's retry is dropped for a newer one, and no agent is
// sent past a nest to rebuild.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nestOffWay, ROBOTS_ONLY_TILES } from '../../src/losses.ts';
import { refuseBlocked, SIDE_EVERY_TICKS, SideTurns } from '../../src/order-pace.ts';

test('beside an open order other work gets one turn in 10 minutes; without one as often as it comes', () => {
  const s = new SideTurns();
  assert.ok(s.due(true, 100));
  s.took(true, 100);
  assert.ok(!s.due(true, 100 + SIDE_EVERY_TICKS - 1));
  assert.ok(s.due(true, 100 + SIDE_EVERY_TICKS), 'exactly 10 minutes later');
  assert.ok(s.due(false, 101), 'no order open');
  assert.ok(s.due(true, 50), 'an older save');
});

test('a blocked report that leaves lines is told to do the next step', () => {
  assert.match(refuseBlocked('p1: 1. craft gears\n2. lay the belt', { status: 'blocked', reason: 'line 1 waits for iron' }, 1, 50)!, /do the next step of the order that can be done; blocked is only for when no step can be done/i);
});

test('a rebuild place near a nest, or past one, is left to the robots', () => {
  const nest = [{ x: 0, y: 0, worm: false }], far = { x: -500, y: 0 };
  assert.ok(nestOffWay(far, { x: -ROBOTS_ONLY_TILES, y: 0 }, nest), 'the place is 60 tiles from the nest');
  assert.equal(nestOffWay(far, { x: -ROBOTS_ONLY_TILES - 1, y: 0 }, nest), undefined);
  assert.ok(nestOffWay(far, { x: 500, y: 40 }, nest), 'the way there passes it');
  assert.equal(nestOffWay(far, { x: -300, y: 40 }, nest), undefined);
  assert.equal(nestOffWay({ x: -20, y: 0 }, { x: -200, y: 0 }, nest), undefined, 'away from a nest it stands by already');
  assert.equal(nestOffWay({ x: -20, y: 0 }, { x: -25, y: 0 }, nest), undefined, 'at hand: no walk');
});
