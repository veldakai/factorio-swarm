// Unit tests: the price table, cost arithmetic and the rolling spend cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Budget, costUsd, PRICES } from '../../src/budget.ts';
import { fakeClock } from './helpers.ts';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);

test('cost adds input, output, cache read and cache write at their own rates', () => {
  // Sonnet 5.5: $2 in, $10 out, $0.10 cache read, $2.50 cache write per million.
  close(costUsd('claude-sonnet-5-5', { input: 1000, output: 500, cacheRead: 10_000, cacheWrite: 2000 }), (2000 + 5000 + 1000 + 5000) / 1e6);
  close(costUsd('claude-haiku-5-5', { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }), 0.6);
  close(costUsd('claude-opus-5-5', { input: 0, output: 0, cacheRead: 1_000_000, cacheWrite: 1_000_000 }), 5.2);
  close(costUsd('claude-fable-5-2', { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }), 48);
});

test('a model missing from the table is billed at the dearest rate', () => {
  const u = { input: 1000, output: 1000, cacheRead: 1000, cacheWrite: 1000 };
  assert.equal(costUsd('claude-unheard-of', u), costUsd('claude-fable-5-2', u));
});

test('the price table has the models named in docs/agents.md', () => {
  for (const m of ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2']) assert.ok(PRICES[m], m);
});

test('budget allows spend under the cap and pauses at it, with a reason', () => {
  const c = fakeClock();
  const b = new Budget({ capUsdPerHour: 1, now: c.now });
  assert.equal(b.check().ok, true);
  b.spend(0.4);
  assert.equal(b.check().ok, true);
  b.spend(0.6);
  const r = b.check();
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.match(r.reason, /spend cap reached.*\$1\.0000.*cap \$1\.00 per hour.*can continue at/);
    assert.equal(r.resumeAtMs, c.now() + 3_600_000);
  }
});

test('the window rolls: old spend ages out and the budget resumes at the computed time', () => {
  const c = fakeClock();
  const b = new Budget({ capUsdPerHour: 1, now: c.now });
  b.spend(0.6);
  c.advance(600_000);
  b.spend(0.6);
  const first = c.now() - 600_000;
  const r = b.check();
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.resumeAtMs, first + 3_600_000); // once the first 0.6 leaves, 0.6 < cap
  c.advance(3_600_000 - 600_000 - 1);
  assert.equal(b.check().ok, false);
  c.advance(2);
  const ok = b.check();
  assert.equal(ok.ok, true);
  close(ok.spent, 0.6);
});

test('a cap of zero never allows a call; a bad cap is refused', () => {
  assert.equal(new Budget({ capUsdPerHour: 0 }).check().ok, false);
  assert.throws(() => new Budget({ capUsdPerHour: -1 }));
  assert.throws(() => new Budget({ capUsdPerHour: NaN }));
});

test('the cap survives a restart: a second Budget on the same file sees the first one\'s spend', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-spend-'));
  try {
    const file = path.join(dir, 'agents', 'a1', 'spend.json');
    const c = fakeClock();
    const first = new Budget({ capUsdPerHour: 1, now: c.now, file });
    first.spend(0.7);
    c.advance(1_000_000);
    first.spend(0.4);
    const second = new Budget({ capUsdPerHour: 1, now: c.now, file });
    close(second.spent(), 1.1);
    assert.equal(second.check().ok, false);
    second.spend(0.01);
    assert.equal(new Budget({ capUsdPerHour: 1, now: c.now, file }).spent() > 1.1, true);
    // Old entries are pruned on load and the cap opens again.
    c.advance(3_600_000 - 1_000_000 + 1);
    const third = new Budget({ capUsdPerHour: 1, now: c.now, file });
    close(third.spent(), 0.41);
    assert.equal(third.check().ok, true);
    // A different agent's file is separate; a corrupt file stops the run instead of lifting the cap.
    assert.equal(new Budget({ capUsdPerHour: 1, now: c.now, file: path.join(dir, 'agents', 'a2', 'spend.json') }).spent(), 0);
    fs.writeFileSync(file, '{oops');
    assert.throws(() => new Budget({ capUsdPerHour: 1, now: c.now, file }), /unreadable/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
