// An edited charter keeps the progress of a running game: it names its former goal hashes in `was` (goals.ts), and latchMatches takes them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Beliefs, charterSig, latchMatches, type LatchState } from '../../src/beliefs.ts';
import { CHARTERS_DIR, loadCharter, type Charter, type Goal } from '../../src/goals.ts';
import { carriedDone, resumeLine } from '../../src/resume.ts';

/**
 * The goal hashes of every charter version, oldest first. After an edit of a goal this test fails: add the new hash at the end of the line and
 * the one before it to the charter's `was` (when every kept id still means the same), or raise the version (then the saved progress is dropped).
 */
const SIGS: Record<string, string[]> = {
  'automated-base-1 v1': ['2abcc469c79bc976', 'a2fb9b217f314c13', 'cc13371146289e96'],
  'burner-city v1': ['2689560ffb098638'],
  'burner-city-2 v2': ['4a480dff7b436cee'],
  'burner-city-3 v2': ['d0eab61a24776389'],
  'electric-start-1 v9': ['b3c016a4dd8b59b5'],
  'science-line-1 v3': ['45529c6270455412'],
  'starter-base-60 v16': ['febb97e8ad5a2244'],
};

for (const f of fs.readdirSync(CHARTERS_DIR).filter((n) => n.endsWith('.json'))) {
  if (!JSON.parse(fs.readFileSync(path.join(CHARTERS_DIR, f), 'utf8')).goals?.length) continue; // an intent only: the planner makes its goals
  const c = loadCharter(f.slice(0, -5)), key = `${c.name} v${c.version}`;
  test(`${key}: its goal hash is the recorded one, and it names every former one`, () => {
    const known = SIGS[key] ?? [];
    assert.equal(known.at(-1), charterSig(c), `the goals of ${key} changed: see SIGS in this file`);
    for (const s of known.slice(0, -1)) assert.ok(c.was?.includes(s), `${key}: ${s} is missing in "was"`);
  });
}

const now = loadCharter('automated-base-1');
/** The goals as they were first: without what was added later (labs-modules, plastic-arrives). */
const before: Charter = { ...now, was: undefined, goals: now.goals.filter((g) => g.id !== 'labs-modules').map((g) => ({ ...g, ...(g.children ? { children: g.children.filter((c) => c.id !== 'plastic-arrives') } : {}) })) };
const flat = (gs: Goal[]): Goal[] => gs.flatMap((g) => [g, ...flat(g.children ?? [])]);
/** What an agent of the running game saved: these goals done. */
const saved = (ids: string[]): LatchState => ({ charter: now.name, version: now.version, sig: charterSig(before), goals: Object.fromEntries(ids.map((id) => [id, { done: true, reason: 'held then', tick: 50, attempts: 0, lookTurns: 0 }])) });

test('automated-base-1: progress saved before labs-modules was added loads, what was finished stays finished, labs-modules is open', () => {
  assert.equal(charterSig(before), '2abcc469c79bc976');
  const all = flat(before.goals).map((g) => g.id), b = new Beliefs({ charter: now, memory: new Memory(), events: [] });
  assert.equal(b.load(saved(all)), true);
  b.evaluate(100);
  assert.deepEqual(all.filter((id) => !b.everDone(id)), []);
  assert.deepEqual(all.filter((id) => b.reached().get(id)?.status !== 'done'), []);
  assert.equal(b.everDone('labs-modules'), false);
  assert.notEqual(b.reached().get('labs-modules')!.status, 'done');
  assert.equal(b.save(() => ({ attempts: 0, lookTurns: 0 }), false).sig, charterSig(now), 'the next save carries the present hash');
});

test('the resume line counts the goals carried over the edit and does not say they were dropped', () => {
  const latch = saved(['labs-all-packs', 'labs-supplied']);
  assert.equal(carriedDone(latch, now), 2);
  const line = resumeLine({ saved: { latch }, awayTicks: 60, facts: 3 } as unknown as Parameters<typeof resumeLine>[0], now);
  assert.match(line, /2 goals carried as done/);
  assert.doesNotMatch(line, /charter changed/);
});

test('a hash the charter does not name, none at all, or another version seeds nothing', () => {
  const s = saved(['labs-all-packs']);
  assert.equal(latchMatches(s, now), true);
  for (const other of [{ ...s, sig: '0123456789abcdef' }, { ...s, sig: undefined }, { ...s, version: 2 }, { ...s, charter: 'starter-base-60' }]) assert.equal(latchMatches(other, now), false);
  assert.equal(latchMatches(s, { ...now, was: undefined }), false);
});

test('was must be a list of goal hashes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'was-'));
  try {
    const load = (was: unknown) => { fs.writeFileSync(path.join(dir, 'x.json'), JSON.stringify({ name: 'x', version: 1, text: 't', was, goals: before.goals })); return loadCharter('x', dir); };
    assert.deepEqual(load(['2abcc469c79bc976']).was, ['2abcc469c79bc976']);
    for (const bad of ['2abcc469c79bc976', [7], ['v1']]) assert.throws(() => load(bad), /was must be a list of earlier goal hashes/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
