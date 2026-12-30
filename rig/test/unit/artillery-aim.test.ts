import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeAim, MAX_SHOTS, type Gun } from '../../src/routines/artillery-aim.ts';

const gun = (over: Partial<Gun> = {}): Gun => ({ x: 0, y: 0, d: 360, min: 32, max: 560, auto: 224, shells: 15, ...over });
const refusal = (r: ReturnType<typeof judgeAim>) => ('refuse' in r ? r.refuse : '');
const shots = (r: ReturnType<typeof judgeAim>) => ('shots' in r ? r.shots : 0);

test('refuses an uncharted target, no gun in range and no shells', () => {
  assert.match(refusal(judgeAim({ charted: false, guns: [gun()] })), /not charted/);
  assert.match(refusal(judgeAim({ charted: true, guns: [] })), /no artillery has the target in range/);
  assert.match(refusal(judgeAim({ charted: true, guns: [gun({ d: 561 })] })), /in range.*560/);
  assert.match(refusal(judgeAim({ charted: true, guns: [gun({ d: 31 })] })), /in range/);
  assert.match(refusal(judgeAim({ charted: true, guns: [gun({ shells: 0 })] })), /holds no shells/);
  assert.match(refusal(judgeAim({ charted: true, guns: [gun({ shells: undefined })] })), /can be seen/);
});

test('shots: 3 unless given, at most MAX_SHOTS and the shells seen; the range limits are in', () => {
  const r = (n?: number, g = gun()) => judgeAim({ charted: true, guns: [g] }, n);
  assert.equal(shots(r()), 3);
  assert.equal(shots(r(MAX_SHOTS, gun({ d: 560 }))), 10);
  assert.equal(shots(r(99)), MAX_SHOTS);
  assert.equal(shots(r(5, gun({ shells: 2, d: 32 }))), 2);
  assert.match(refusal(r(1.5)), /whole number/);
  assert.match(refusal(r(-1)), /whole number/);
});
