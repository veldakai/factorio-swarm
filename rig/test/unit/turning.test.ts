// Turning with R (turnTo) and naming the ways a thing can face.
import test from 'node:test';
import assert from 'node:assert/strict';
import { facingName, pressesFor, turnTo } from '../../src/build.ts';
import { facingAccepted, pipeSides, Player } from '../../src/player.ts';

/** A thing whose press adds `step` of the game's 16 directions; 0: R does nothing to it. */
const thing = (step: number, from = 0) => {
  let at = from, presses = 0;
  return { press: async () => { presses++; if (!step) return null; return (at = (at + step) % 16); }, count: () => presses };
};

test('a 45 degree thing reaches a straight direction in 2 presses', async () => {
  const t = thing(2);
  assert.deepEqual(await turnTo(4, 0, t.press), { ok: true, at: 4, presses: 2 });
  assert.equal(pressesFor(0, 4, 2), 2);
});

test('a 90 degree thing takes one press a quarter', async () => {
  assert.deepEqual(await turnTo(12, 0, thing(4).press), { ok: true, at: 12, presses: 3 });
  assert.equal(pressesFor(0, 12), 3);
});

test('a thing that does not turn stops after one press', async () => {
  const t = thing(0);
  assert.deepEqual(await turnTo(4, 0, t.press), { ok: false, at: 0, presses: 1, why: 'stuck' });
  assert.equal(t.count(), 1);
});

test('a direction never reached ends within 8 presses', async () => {
  const flip = thing(8, 2); // a built flamethrower turret: R only turns it round
  assert.deepEqual(await turnTo(4, 2, flip.press), { ok: false, at: 2, presses: 2, why: 'never' });
  let n = 0; // never the same twice, never the wanted one
  const r = await turnTo(-1, 0, async () => ++n);
  assert.deepEqual([r.ok, r.why, r.presses, n], [false, 'never', 8, 8]);
});

test('the eight ways have names, and pipe sides turn with the turret', () => {
  assert.equal(facingName(2), 'north-east');
  assert.equal(facingName(14), 'north-west');
  assert.equal(facingName(3), null);
  assert.equal(facingAccepted('flamethrower-turret', 'north-east', 'east'), false);
  const pipes = [{ side: 12, x: -0.5, y: 1 }, { side: 4, x: 0.5, y: 1 }]; // the flamethrower turret's prototype, facing north
  assert.equal(pipeSides(pipes, 4), 'pipe connections on the north and south sides, at the back (west) end');
});

test('rotate leaves a standing 45 degree turret alone and names the next step', async () => {
  const entity = { name: 'flamethrower-turret', position: { x: 0, y: 0 }, direction: 0 };
  // only these two: any press, pick up or place would throw
  const hands = { inReach: async () => ({ ok: true, entity }), bridge: { raw: async () => ({ ok: true, result: '[4,true]' }) } };
  const r = await Player.prototype.rotateEntity.call(hands as unknown as Player, entity, 'east');
  assert.deepEqual(r, { ok: false, entity, reason: 'flamethrower-turret faces north, not east: R only flips a built one by 180 degrees (done when you ask for south); '
    + 'for east, first look that no enemy is near and accept that its oil is lost, then pick_up_entity and place it with direction east' });
});
