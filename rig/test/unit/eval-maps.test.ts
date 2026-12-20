// Map profiles of the evaluation slots: default is the game's own settings, peaceful is the named exception.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAP_GEN, MAP_SETTINGS, mapFiles, mapMatches, profileOf } from '../../src/eval/slots.ts';

test('default passes no map files, peaceful passes both', () => {
  assert.deepEqual(mapFiles('default'), {});
  assert.deepEqual(mapFiles('peaceful'), { mapGenSettings: MAP_GEN, mapSettings: MAP_SETTINGS });
});

test('a slot server made before profiles existed counts as peaceful', () => {
  assert.equal(profileOf(undefined), 'peaceful');
  assert.equal(profileOf({}), 'peaceful');
  assert.equal(profileOf({ map: 'default' }), 'default');
});

test('the running game must match the profile: expansion on and not peaceful, or the reverse', () => {
  assert.equal(mapMatches('default', true, false), true);
  assert.equal(mapMatches('default', false, true), false);
  assert.equal(mapMatches('default', true, true), false);
  assert.equal(mapMatches('peaceful', false, true), true);
  assert.equal(mapMatches('peaceful', true, false), false);
  assert.equal(mapMatches('default', undefined, undefined), false);
});
