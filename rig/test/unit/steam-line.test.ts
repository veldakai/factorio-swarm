// Unit: the one test whether a steam engine is on a machine's line (network ids only, no distances).
import test from 'node:test';
import assert from 'node:assert/strict';
import { steamOnLine } from '../../src/steam-line.ts';

const e = (x: number, network?: number) => ({ name: 'steam-engine', position: { x, y: 0 }, ...(network === undefined ? {} : { network }) });

test('on: only the engine seen on the line, however far; a placement without an id adds nothing to a look with one', () => {
  const r = steamOnLine([3], [e(5, 7), e(900, 3), e(5)]);
  assert.equal(r.state, 'on');
  assert.deepEqual(r.engines.map((p) => p.position.x), [900]);
  assert.deepEqual(r.unlearned, []);
});

test('off: every known engine is on another line or on none; boilers do not count', () => {
  assert.equal(steamOnLine([3], [e(5, 7), e(9, 0), { name: 'boiler', position: { x: 1, y: 1 } }]).state, 'off');
});

test('unknown: an engine never looked at, or a machine whose line is not known', () => {
  assert.deepEqual(steamOnLine([3], [e(5, 7), e(9)]).unlearned.map((p) => p.position.x), [9]);
  assert.equal(steamOnLine([3], [e(9)]).state, 'unknown');
  assert.equal(steamOnLine([0], [e(9, 0)]).state, 'unknown');
});
