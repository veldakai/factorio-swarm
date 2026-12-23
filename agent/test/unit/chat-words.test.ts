// The lines the code types into game chat: exact text, and no internal ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_DONE_LINE, MODEL_BACK_LINE, MODEL_DOWN_LINE, MODEL_SPENT_LINE, WAITING_RESPAWN_LINE, charterTitle, claimLine, deathLine, planSpentLine, plainWords, stageDoneLine, stageOpenLine, stuckLine } from '../../src/chat-words.ts';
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

test('the stage line with goals left open, exactly', () => {
  assert.equal(stageOpenLine('electric-start-1', 'science-line-1', ['Drills with 5 coal']), 'Moving on to Science line. Still open from Electric start: Drills with 5 coal; I keep an eye on it.');
  assert.equal(stageOpenLine('electric-start-1', 'science-line-1', ['Drills with 5 coal', 'B', 'C']), 'Moving on to Science line. Still open from Electric start: Drills with 5 coal and 2 more; I keep an eye on it.');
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
  assert.equal(MODEL_SPENT_LINE, 'My AI has used up its allowance for this hour. I keep the base fuelled, and answer you when it is back.');
  const now = new Date(2026, 11, 23, 12, 0).getTime();
  assert.equal(planSpentLine(new Date(2026, 11, 23, 18, 5).getTime(), now), 'My AI has used up its share for now and is back at 18:05. I keep the base fuelled, and answer you then.');
  assert.equal(planSpentLine(new Date(2026, 11, 27, 9, 0).getTime(), now), 'My AI has used up its share for now and is back on 27 December at 09:00. I keep the base fuelled, and answer you then.');
  assert.equal(MODEL_BACK_LINE, 'My AI answers again, back to work.');
});

test('no coded line holds an id pattern, a charter name or a leading speaker name', () => {
  const lines = [ALL_DONE_LINE, WAITING_RESPAWN_LINE, MODEL_DOWN_LINE, MODEL_SPENT_LINE, planSpentLine(0), MODEL_BACK_LINE, deathLine(false, { x: 1, y: 2 }), claimLine({ x: 1, y: 2 }, 3, 4, 'a drill'),
    stuckLine('Drills', 'no coal'), stageOpenLine('electric-start-1', 'burner-city-2', ['Drills']), ...CHARTERS.slice(1).map((n, i) => stageDoneLine(CHARTERS[i]!, n))];
  for (const l of lines) {
    assert.doesNotMatch(l, ID, l);
    for (const c of CHARTERS) assert.ok(!l.includes(c), l);
    assert.doesNotMatch(l, /^(a1|juno|pax|mira|kit):/, l);
  }
});

test('stuck line: one clean line naming the goal by title and its count', () => {
  assert.equal(stuckLine('Aim an electric mining drill at a chest, furnace or belt', 'I cannot confirm it: 0 of 1'), 'Stuck: "Aim an electric mining drill at a chest, furnace or belt" does not hold (0 of 1). I will look again in a few minutes; tell me if you see why.');
  assert.equal(stuckLine('Drills with 5 coal', 'no coal'), 'Stuck: "Drills with 5 coal" does not hold (no coal). I will look again in a few minutes; tell me if you see why.');
  assert.equal(stuckLine('A; B', ''), 'Stuck: "A" and 1 more does not hold. I will look again in a few minutes; tell me if you see why.');
});

test('regression: the real stuck lines of the lab13 session read cleanly', () => {
  const known = new Map([['lab', 'Steam power and a working lab'], ['power', 'Steam power'], ['drill-feeds-belt', 'Aim an electric mining drill so its output lands in a chest, a stone furnace or on a transport belt']]);
  const why = plainWords('I cannot confirm it: 0 of 1 drill-feeds-belt; a labeled electric-mining-drill is powered', known);
  assert.equal(why, 'I cannot confirm it: 0 of 1 Aim an electric mining drill so its output lands in a chest, a stone furnace or on a transport belt; a labeled electric mining drill is powered');
  const line = stuckLine('Aim an electric mining drill so its output lands in a chest, a stone furnace or on a transport belt', why);
  assert.equal(line, 'Stuck: "Aim an electric mining drill so its output lands in a chest, a stone furnace or on a transport belt" does not hold (0 of 1). I will look again in a few minutes; tell me if you see why.');
  // no title or reason is cut in the middle of a word, and the whole line fits a chat line
  const long = stuckLine('Aim an electric mining drill so its output lands in a chest, a stone furnace or on a transport belt and keep it working for a long time '.repeat(3), 'x '.repeat(100));
  assert.ok(long.length <= 250, String(long.length));
  assert.doesNotMatch(long, /\.\.\./);
  assert.match(long, /^Stuck: "[^"]*[a-z]" does not hold/);
  // the failed-units line named nothing: it is now a goal title with its reason
  assert.equal(stuckLine('Steam power and a working lab', 'its attempts ran out'), 'Stuck: "Steam power and a working lab" does not hold. I will look again in a few minutes; tell me if you see why.');
});

test('plainWords replaces whole hyphenated ids only; entity names become words', () => {
  const known = new Map([['drill-placed', 'A drill stands'], ['drill', 'Drills'], ['lab', 'Lab title']]);
  assert.equal(plainWords('drill-placed and drill-placed-2 and lab labed laboratory iron-ore', known), 'A drill stands and drill-placed-2 and lab labed laboratory iron ore');
});
