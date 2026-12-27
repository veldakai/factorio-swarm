// Unit: the pace level of the plan (paceOf), its gap, its switch and its status line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noteLimit, paceLine, paceOf, paceOn, type Level, type PlanState } from '../../src/plan-limit.ts';

const NOW = 1_000_000_000_000, H = 3_600_000;
/** used and gone in percent of the window. */
const win = (hours: number, used: number, gone: number) => ({ utilization: used / 100, resetsAt: (NOW + hours * H * (1 - gone / 100)) / 1000 });
const week = (used: number, gone: number, was?: Level): PlanState => ({ at: NOW, windows: { seven_day: win(168, used, gone) }, ...(was ? { pace: { seven_day: was } } : {}) });
const level = (s: PlanState | undefined) => paceOf(s, NOW).level;

test('level 0 while the use keeps with time, 1 when it would pass 95 percent, 2 at 90 percent used', () => {
  assert.equal(level(week(30, 40)), 0);
  assert.equal(level(week(38, 40)), 0); // exactly 95 at the reset: not past it
  assert.equal(level(week(62, 40)), 1);
  assert.equal(level(week(89, 99)), 0);
  assert.equal(level(week(90, 50)), 2);
});

test('the first minutes do not decide', () => {
  assert.equal(level(week(9, 4)), 0);
  assert.equal(level(week(10, 4)), 1);
  assert.equal(level(week(5, 5)), 1);
});

test('a window about to reset counts only when 95 percent is used; the highest window counts', () => {
  const five = (used: number, left: number): PlanState => ({ at: NOW, windows: { five_hour: { utilization: used / 100, resetsAt: (NOW + left * 60_000) / 1000 } } });
  assert.equal(level(five(94, 20)), 0);
  assert.equal(level(five(95, 20)), 2);
  assert.equal(level(five(90, 21)), 2);
  assert.equal(level({ at: NOW, windows: { seven_day: win(168, 30, 40), five_hour: win(5, 80, 40) } }), 1);
});

test('the gap: a level is left only 5 percent below where it began', () => {
  assert.equal(level(week(37, 40)), 0);
  assert.equal(level(week(37, 40, 1)), 1);
  assert.equal(level(week(36, 40, 1)), 0);
  assert.equal(level(week(86, 99, 2)), 2);
  assert.equal(level(week(85, 99, 1)), 0);
});

test('a report keeps the level for the gap; no state, an old one or a window just reset is level 0', () => {
  const first = noteLimit(undefined, { unifiedWindows: { seven_day: win(168, 62, 40) } }, NOW);
  assert.deepEqual(first.pace, { seven_day: 1 });
  assert.equal(noteLimit(first, { unifiedWindows: { seven_day: win(168, 37, 40) } }, NOW).pace?.seven_day, 1);
  assert.equal(noteLimit(first, { unifiedWindows: { seven_day: win(168, 1, 0) } }, NOW).pace, undefined);
  assert.equal(level(undefined), 0);
  assert.equal(level({ at: 0, windows: { seven_day: { utilization: 0.99, resetsAt: (NOW - 1) / 1000 } } }), 0);
});

test('the status line, and the switch in pace/settings.json', () => {
  assert.equal(paceLine(week(62, 40), true, NOW), "week 62 % used with 40 % of its time gone: level 1, the strong model only for urgent orders, the owner's words and failed goals");
  assert.match(paceLine(undefined, true, NOW), /level 0, as usual/);
  assert.match(paceLine(week(95, 40), false, NOW), /switched off/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pace-'));
  try {
    assert.equal(paceOn(dir), true);
    fs.mkdirSync(path.join(dir, 'pace'));
    for (const [text, on] of [['{"on": false}', false], ['{"on": true}', true], ['{}', true], ['nonsense', false]] as const) {
      fs.writeFileSync(path.join(dir, 'pace', 'settings.json'), text);
      assert.equal(paceOn(dir), on, text);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
