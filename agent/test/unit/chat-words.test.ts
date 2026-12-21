// The lines the code types into game chat: exact text, and no internal ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_DONE_LINE, MODEL_BACK_LINE, MODEL_DOWN_LINE, WAITING_RESPAWN_LINE, charterTitle, claimLine, cutTitle, deathLine, plainWords, retiredLine, stageDoneLine, stuckAgainLine, stuckParkedLine } from '../../src/chat-words.ts';
import { deathChat } from '../../src/death.ts';

const ID = /\b[rtb]\d+\b/;
const CHARTERS = ['electric-start-1', 'science-line-1', 'burner-city', 'burner-city-2', 'burner-city-3', 'starter-intent'];

test('charter titles are words without the version number', () => {
  assert.equal(charterTitle('electric-start-1'), 'Electric start');
  assert.equal(charterTitle('science-line-1'), 'Science line');
  assert.equal(charterTitle('burner-city-2'), 'Burner city');
  assert.equal(charterTitle('starter-intent'), 'Starter intent');
});

test('the stage line, exactly', () => {
  assert.equal(stageDoneLine('electric-start-1', 'science-line-1'), 'Stage done: Electric start. Next: Science line.');
});

test('stuck and retired lines, exactly; titles are cut to about 60 characters', () => {
  assert.equal(stuckParkedLine('Drills with 5 coal', 'no coal'), 'I am stuck on Drills with 5 coal (no coal); nothing else to do, so I wait and try again when something changes.');
  assert.equal(stuckAgainLine('Drills with 5 coal', 'no coal'), 'I am stuck on Drills with 5 coal (no coal), looking again in a few minutes.');
  assert.equal(retiredLine('Drills with 5 coal', 3), 'I stopped retrying Drills with 5 coal on my own after 3 tries; tell me in chat what to do and I look again.');
  const long = cutTitle('x'.repeat(200));
  assert.ok(long.length <= 60, String(long.length));
  assert.match(stuckAgainLine('y'.repeat(200), 'z'), /^I am stuck on y{57}\.\.\. \(z\)/);
});

test('plainWords swaps goal ids for titles and drops request and task numbers', () => {
  const known = new Map([['coal-reserve', 'Keep a coal reserve'], ['inserter-working', 'Inserter working']]);
  assert.equal(plainWords('coal-reserve failed; r48 not met (t13 and u2 wait), inserter-working too', known), 'Keep a coal reserve failed; not met (and wait), Inserter working too');
});

test('death, claim and the fixed lines, exactly', () => {
  assert.equal(deathLine(true, { x: 21.4, y: -58.6 }), 'I was killed by biters at [gps=21,-59]; back in a moment.');
  assert.equal(deathChat({ at: { x: 1, y: 2 }, enemies: {}, tick: 0 } as never), 'I was killed at [gps=1,2]; back in a moment.');
  assert.equal(claimLine({ x: 25, y: 5 }, 10, 10, 'a drill'), 'Working at [gps=25,5] (10x10 tiles): a drill');
  assert.equal(ALL_DONE_LINE, 'All planned work is done: I keep improving the base; tell me if you want something else.');
  assert.equal(WAITING_RESPAWN_LINE, 'Still waiting to respawn.');
  assert.equal(MODEL_DOWN_LINE, 'My AI is not answering, I keep the base fuelled and try again.');
  assert.equal(MODEL_BACK_LINE, 'My AI answers again, back to work.');
});

test('no coded line holds an id pattern, a charter name or a leading speaker name', () => {
  const lines = [ALL_DONE_LINE, WAITING_RESPAWN_LINE, MODEL_DOWN_LINE, MODEL_BACK_LINE, deathLine(false, { x: 1, y: 2 }), claimLine({ x: 1, y: 2 }, 3, 4, 'a drill'),
    stuckParkedLine('Drills', 'no coal'), stuckAgainLine('Drills', 'no coal'), retiredLine('Drills', 3), ...CHARTERS.slice(1).map((n, i) => stageDoneLine(CHARTERS[i]!, n))];
  for (const l of lines) {
    assert.doesNotMatch(l, ID, l);
    for (const c of CHARTERS) assert.ok(!l.includes(c), l);
    assert.doesNotMatch(l, /^(a1|juno|pax|mira|kit):/, l);
  }
});
