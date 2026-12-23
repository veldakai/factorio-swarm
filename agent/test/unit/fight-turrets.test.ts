// Unit: turrets a screen showed are kept in the agent's memory, and the line of a large attack names the nearest group.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { knownTurrets, noteTurrets, turretLine } from '../../src/fight-tool.ts';

test('loaded turrets are kept, one seen empty is dropped, and the nearest group is named', () => {
  const m = new Memory();
  noteTurrets(m, { tick: 100, turrets: [{ x: 50, y: 0, loaded: true }, { x: 52, y: 2, loaded: true }, { x: -60, y: 0, loaded: true }] });
  noteTurrets(m, { tick: 200, turrets: [{ x: -60, y: 0, loaded: false }] });
  assert.equal(knownTurrets(m, 200).length, 2);
  assert.equal(turretLine({ x: 0, y: 0 }, knownTurrets(m, 200)), ' Nearest loaded turrets you know: 2 at 51, 1, 51 tiles from it. Call fight there, not at a place among the enemy.');
  assert.match(turretLine({ x: -200, y: 0 }, knownTurrets(m, 200)), /No loaded gun turret is known near it/);
});
