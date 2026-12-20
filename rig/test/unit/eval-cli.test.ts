// Flag checking and slot expansion of the swarm eval commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../../src/proc.ts';
import { onlyFlags, slotsOf } from '../../src/eval/cli.ts';

test('--slots N expands to ev1..evN for run, gate and ab alike; --slot lists; default is 3 slots', () => {
  assert.equal(slotsOf(parseArgs(['--slots', '8'])).length, 8);
  assert.deepEqual(slotsOf(parseArgs(['--slots', '3'])), ['ev1', 'ev2', 'ev3']);
  assert.deepEqual(slotsOf(parseArgs(['--slot', 'ev2,ev4'])), ['ev2', 'ev4']);
  assert.deepEqual(slotsOf(parseArgs([])), ['ev1', 'ev2', 'ev3']);
  assert.throws(() => slotsOf(parseArgs(['--slots', '9'])), /1 to 8/);
  assert.throws(() => slotsOf(parseArgs(['--slots', '2', '--slot', 'ev1'])), /not both/);
});

test('an unknown flag is an error that names it; known flags pass', () => {
  const ok = parseArgs(['--level', 'milestone', '--slots', '8', '--keep'], ['keep']);
  onlyFlags(ok, ['level', 'slots', 'keep'], 'eval run');
  const typo = parseArgs(['--level', 'milestone', '--slotz', '8']);
  assert.throws(() => onlyFlags(typo, ['level', 'slots'], 'eval run'), /eval run: unknown flag --slotz/);
});
