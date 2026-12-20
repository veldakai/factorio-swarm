// Unit: which facings count as correct after a build (offshore pump: the shore decides; steam engine: two ways only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { facingAccepted } from '../../src/player.ts';
import { DIRS } from '../../src/build.ts';

test('an offshore pump is accepted facing any way: the shore decides, it cannot be turned', () => {
  for (const got of DIRS) for (const want of DIRS) assert.ok(facingAccepted('offshore-pump', got, want), got + ' ' + want);
});

test('a steam engine faces two ways: south is north and west is east, north is not east', () => {
  assert.ok(facingAccepted('steam-engine', 'north', 'south'));
  assert.ok(facingAccepted('steam-engine', 'east', 'west'));
  assert.ok(facingAccepted('steam-engine', 'north', 'north'));
  assert.ok(!facingAccepted('steam-engine', 'north', 'east'));
  assert.ok(!facingAccepted('steam-engine', 'east', 'south'));
});

test('other entities must face exactly the wanted way, also half a turn away', () => {
  assert.ok(facingAccepted('boiler', 'east', 'east'));
  assert.ok(!facingAccepted('boiler', 'north', 'south'));
  assert.ok(!facingAccepted('transport-belt', 'east', 'west'));
});
