// charterSig includes duty only for a goal that has it: the signature of every other goal is what it was before duty existed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { charterSig } from '../../src/driver.ts';
import { loadCharter, type Goal } from '../../src/goals.ts';

// The formula before duty, copied from the old driver.ts.
const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, stable(x)])) : v;
const oldGoal = (g: Goal): unknown => ({ id: g.id, kind: g.kind, check: g.check, sustainMinutes: g.sustainMinutes, deadlineHours: g.deadlineHours, later: g.later, children: g.children?.map(oldGoal) });
const oldSig = (c: { goals: Goal[] }): string => createHash('sha256').update(JSON.stringify(stable(c.goals.map(oldGoal)))).digest('hex').slice(0, 16);
const flat = (gs: Goal[]): Goal[] => gs.flatMap((g) => [g, ...flat(g.children ?? [])]);

for (const name of ['burner-city-2', 'burner-city-3']) {
  test(`${name}: the signature of the charter and of every goal is the old one`, () => {
    const c = loadCharter(name);
    assert.equal(flat(c.goals).some((g) => g.duty !== undefined), false);
    assert.equal(charterSig(c), oldSig(c));
    for (const g of flat(c.goals)) assert.equal(charterSig({ goals: [g] }), oldSig({ goals: [g] }), g.id);
  });
}

test('a duty goal changes the signature; duty false or absent does not', () => {
  const c = loadCharter('electric-start-1');
  const inserter = flat(c.goals).find((g) => g.id === 'inserter-working')!;
  assert.equal(inserter.duty, true);
  assert.notEqual(charterSig({ goals: [inserter] }), oldSig({ goals: [inserter] }));
  const plain = { ...inserter, duty: undefined };
  assert.equal(charterSig({ goals: [plain] }), oldSig({ goals: [plain] }));
  assert.equal(charterSig({ goals: [{ ...inserter, duty: false }] }), oldSig({ goals: [plain] }));
});
