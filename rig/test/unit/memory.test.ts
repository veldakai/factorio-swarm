// Unit: the memory of looked-at facts (freshness windows, age, invalidation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../src/memory.ts';

const at = (tick: number) => ({ tick, wall: tick * 1000 / 60 });

test('recall of something never seen is undefined', () => {
  assert.equal(new Memory().recall('inventory', 'me', at(0)), undefined);
});

test('a fact is fresh inside its window and stale after it, with its age', () => {
  const m = new Memory({ inventory: 100 });
  m.remember('inventory', 'me', [{ name: 'coal', count: 3 }], at(1000));
  const fresh = m.recall<{ name: string }[]>('inventory', 'me', at(1060))!;
  assert.equal(fresh.stale, false);
  assert.equal(fresh.ageTicks, 60);
  assert.equal(fresh.ageMs, 1000);
  assert.equal(fresh.value[0].name, 'coal');
  assert.equal(m.recall('inventory', 'me', at(1100))!.stale, false);
  assert.equal(m.recall('inventory', 'me', at(1101))!.stale, true);
});

test('kinds have their own windows; unknown kinds use a default', () => {
  const m = new Memory({ short: 10, long: 1000 });
  m.remember('short', 'k', 1, at(0));
  m.remember('long', 'k', 2, at(0));
  m.remember('other', 'k', 3, at(0));
  assert.equal(m.recall('short', 'k', at(50))!.stale, true);
  assert.equal(m.recall('long', 'k', at(50))!.stale, false);
  assert.equal(m.recall('other', 'k', at(50))!.stale, false);
  assert.equal(m.recall('other', 'k', at(100000))!.stale, true);
});

test('keys are separate and a new look replaces the old fact', () => {
  const m = new Memory({ at: 100 });
  m.remember('at', 'a', 1, at(0));
  m.remember('at', 'b', 2, at(0));
  m.remember('at', 'a', 3, at(50));
  assert.equal(m.recall('at', 'a', at(60))!.value, 3);
  assert.equal(m.recall('at', 'a', at(60))!.ageTicks, 10);
  assert.equal(m.recall('at', 'b', at(60))!.value, 2);
});

test('invalidate marks stale but keeps the value; a new look makes it fresh again', () => {
  const m = new Memory({ inventory: 1000 });
  m.remember('inventory', 'me', 1, at(0));
  m.remember('inventory', 'other', 2, at(0));
  m.invalidate('inventory', 'me');
  assert.equal(m.recall('inventory', 'me', at(1))!.stale, true);
  assert.equal(m.recall('inventory', 'me', at(1))!.value, 1);
  assert.equal(m.recall('inventory', 'other', at(1))!.stale, false);
  m.invalidate('inventory');
  assert.equal(m.recall('inventory', 'other', at(1))!.stale, true);
  m.remember('inventory', 'me', 5, at(2));
  assert.equal(m.recall('inventory', 'me', at(3))!.stale, false);
  m.invalidate('nothing'); // harmless
});

test('forget drops a key, a kind or everything', () => {
  const m = new Memory();
  m.remember('a', 'x', 1, at(0));
  m.remember('a', 'y', 1, at(0));
  m.remember('b', 'x', 1, at(0));
  m.forget('a', 'x');
  assert.deepEqual(m.keys('a'), ['y']);
  m.forget('a');
  assert.equal(m.recall('a', 'y', at(0)), undefined);
  m.forget();
  assert.equal(m.recall('b', 'x', at(0)), undefined);
});

test('a clock that runs backwards gives age 0, not negative', () => {
  const m = new Memory();
  m.remember('a', 'x', 1, at(100));
  assert.equal(m.recall('a', 'x', at(50))!.ageTicks, 0);
});
