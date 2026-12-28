// Unit tests: the planet stands beside the agent's own position, in a sense result, a walk's result and the line of coded work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { glance, walkTo } from '../../src/tools.ts';
import { tellMove } from '../../src/duties.ts';
import { placeOf, standsOn } from '../../src/stand-on.ts';
import { fakeHands } from './helpers.ts';

test('glance and walk_to give the planet with the own position', async () => {
  const { hands } = fakeHands();
  const seen = await glance.run(hands, {}, {} as never) as Record<string, unknown>;
  assert.equal(seen.you_stand_on, 'NAUVIS');
  assert.ok(seen.position);
  const walked = await walkTo.run(hands, { x: 3, y: 4 }, {} as never) as Record<string, unknown>;
  assert.equal(walked.you_stand_on, 'NAUVIS');
});

test('a remote view does not change where the body stands', async () => {
  const { hands } = fakeHands();
  const me = await hands.self();
  hands.self = async () => ({ ...me, surface: 'nauvis', body_surface: 'platform-3' });
  const seen = await glance.run(hands, {}, {} as never) as Record<string, unknown>;
  assert.equal(seen.you_stand_on, 'a space platform');
  assert.equal(placeOf('platform-3', undefined, 'Ark'), 'aboard a space platform "Ark"');
});

test('the line of turn text names the planet, and says nothing it did not read', () => {
  assert.equal(placeOf('nauvis', { x: 96.4, y: 135.2 }), 'on NAUVIS at 96, 135');
  assert.equal(placeOf('platform-3', { x: 0, y: 0 }), 'aboard a space platform at 0, 0');
  assert.equal(placeOf(undefined, { x: 1, y: 2 }), 'at 1, 2');
  assert.deepEqual(standsOn(undefined), {});
});

test('coded work that moved the body says on which planet it stands', async () => {
  const stands = [{ x: 0, y: 0 }, { x: 40, y: 0 }].map((position) => ({ position, body_surface: 'vulcanus', inventory: [] }));
  const r = await tellMove(async () => undefined, async () => stands.shift()!);
  assert.match(r!.line, /You stand on VULCANUS at 40, 0 now/);
});
