// The A/B summary and the playbook variants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairedSummary, runAb, variantsOf } from '../../src/eval/ab.ts';
import type { Episode } from '../../src/eval/run.ts';

const ep = (seed: number, pass: boolean, calls: number, usd: number, wallS: number, ticks: number, verdict = pass ? 'pass' : 'fail'): Episode =>
  ({ seed, pass, verdict, modelCalls: calls, costUsd: usd, wallMs: wallS * 1000, ticks } as unknown as Episode);

test('variants: off drops the playbook, on adds it once', () => {
  assert.deepEqual(variantsOf(['a', 'b'], 'b'), { off: ['a'], on: ['a', 'b'] });
  assert.deepEqual(variantsOf(['a'], 'b'), { off: ['a'], on: ['a', 'b'] });
});

test('a case whose charter lists playbooks is refused', async () => {
  // budget 0: without the refusal the budget check stops it, so no game is started
  await assert.rejects(runAb({ caseId: 'ms-electric-start-1', playbook: 'burner-city', slots: ['ev1'], budget: 0, billing: 'subscription' }), /charter electric-start-1 lists its own playbooks/);
});

test('paired summary: deltas on minus off per seed, a pass beats a fail, infra pairs are left out', () => {
  const off = [ep(1, true, 40, 0.01, 200, 10000), ep(2, false, 50, 0.02, 300, 20000), ep(3, true, 30, 0.01, 100, 9000), ep(4, true, 30, 0.01, 100, 9000, 'infra')];
  const on = [ep(1, true, 30, 0.008, 150, 8000), ep(2, true, 45, 0.02, 310, 21000), ep(3, true, 35, 0.012, 120, 9500), ep(4, true, 1, 0.01, 1, 1)];
  const l = pairedSummary(off, on);
  assert.equal(l.length, 4 + 3);
  assert.match(l[4], /passes: off 3\/4, on 4\/4/);
  assert.match(l[5], /median over 3 seed\(s\)\): calls -5,/);
  assert.match(l[6], /better on 2 seed\(s\), worse on 1, equal on 0/);
});
