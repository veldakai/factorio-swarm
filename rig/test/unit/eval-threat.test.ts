// Threat folding: deaths, being hurt and enemies nearby from sampled ground truth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldThreat } from '../../src/eval/threat.ts';

const ok = (health = 250, near = 0, unit = 1) => ({ alive: true, unit, health, max: 250, near });

test('a quiet run: no deaths, not attacked, nothing near', () => {
  assert.deepEqual(foldThreat([ok(), ok(), ok()]), { deaths: 0, attacked: false, minHealthPct: 100, maxNear50: 0, samples: 3 });
});

test('health at exactly max is not an attack; one below is', () => {
  assert.equal(foldThreat([ok(250)]).attacked, false);
  assert.equal(foldThreat([ok(249)]).attacked, true);
  assert.equal(foldThreat([ok(125)]).minHealthPct, 50);
});

test('enemies near: the most seen in any sample', () => assert.equal(foldThreat([ok(250, 3), ok(250, 11), ok(250, 0)]).maxNear50, 11));

test('a death counts once however many samples are dead; a respawn body is not a second death', () => {
  const t = foldThreat([ok(), { alive: false }, { alive: false }, ok(250, 0, 2), ok(250, 0, 2)]);
  assert.equal(t.deaths, 1);
  assert.equal(t.attacked, true);
});

test('a new body between two samples is a death the samples did not catch; missing samples are skipped', () => {
  assert.equal(foldThreat([ok(250, 0, 1), null, undefined, ok(250, 0, 2)]).deaths, 1);
  assert.equal(foldThreat([null, undefined]).samples, 0);
});
