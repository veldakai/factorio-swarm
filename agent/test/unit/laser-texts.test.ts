// Once laser turrets are researched, no text sends ammunition to a gun turret; without them the texts are as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fallBackText } from '../../../rig/src/refuge.ts';
import { attackText, overAdvice, turnedBackText, turretLine } from '../../src/fight-tool.ts';
import { bringText, turretText } from '../../src/losses-lasers.ts';
import { rebuildText } from '../../src/losses.ts';
import { threatLines } from '../../src/threats-tool.ts';

/** With lasers no magazine; without them the old words. */
const both = (text: (lasers: boolean) => string, before: RegExp) => {
  assert.doesNotMatch(text(true), /magazine/i);
  assert.match(text(false), before);
};
const alert = { type: 'entity_damaged', name: 'wall', x: 0, y: 0, tick: 1 } as never, calm = { tick: 10, enemies: [] };

test('fight texts', () => {
  both((l) => attackText(alert, calm, 'kit', undefined, l), /magazines into the turrets/);
  both((l) => attackText(alert, calm, 'kit', { by: 'juno', call: false, others: false, over: true, lost: true }, l), /magazines into the turrets/);
  both((l) => turretLine({ x: 0, y: 0 }, [], l), /take gun turrets and magazines/);
  both((l) => overAdvice(true, l), /magazines into the turrets/);
  assert.doesNotMatch(turnedBackText(true), /gun turret/);
  assert.match(turnedBackText(false), /take gun turrets, or a teammate/);
  const f = { enemies: 30, limit: 15, gun: 'submachine-gun', toward: 'away', at: { x: 1, y: 2 }, turrets: 0, reached: true } as never;
  both((l) => fallBackText(f, l), /with 10 magazines each/);
});

test('threat advice', () => {
  const t = { base: { x: 0, y: 0 }, machines: true, reach: {}, omitted: 0, turrets: [],
    bases: [{ center: { x: 100, y: 0 }, nearestNest: { x: 100, y: 0 }, nearestMachine: { x: 0, y: 0 }, direction: 'east', distance: 100, spawners: 1, worms: 0, pollution: 'on' }] } as never;
  both((l) => threatLines(t, 320, 'defence', l).join('\n'), /with 10 firearm magazines each/);
});

test('rebuild job texts', () => {
  const gun = { name: 'gun-turret', kind: 'ammo-turret', x: 5, y: 5, at: 0 } as never;
  both((l) => rebuildText([gun], undefined, undefined, l), /gun turrets and magazines[\s\S]*Load 10 magazines into each/);
  // a job with a laser plan exists only with lasers researched
  const job = { n: 1, guns: 1, bag: 0, from: [{ name: 'buffer-chest', x: 1, y: 1, n: 5 }], dark: [{ x: 3, y: 3 }] } as never;
  assert.doesNotMatch(bringText(job) + turretText(job), /magazine/i);
});

const SAFE = /once a laser-turret there has power, take down with robot_remove only gun turrets that no inserter feeds/;

test('the round after an attack takes gun turrets down only behind a powered laser', () => {
  assert.match(overAdvice(true, true), SAFE);
});

test('falling back takes gun turrets down only behind a powered laser', () => {
  const f = { enemies: 30, limit: 15, gun: 'submachine-gun', toward: 'turrets', at: { x: 1, y: 2 }, turrets: 3, reached: true } as never;
  assert.match(fallBackText(f, true), SAFE);
});
