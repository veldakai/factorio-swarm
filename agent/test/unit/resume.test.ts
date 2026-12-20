// Unit: resume (agent/src/resume.ts and the Memory snapshot): same game carries facts with their ticks, another game or a corrupt file does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { readResume, resumeLine, ResumeKeeper, RESUME_FILE } from '../../src/resume.ts';
import { parseRunArgs } from '../../src/args.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import type { Charter } from '../../src/goals.ts';
import { fakeHands } from './helpers.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-resume-'));
const ID = 'localhost:34197|seed 42';
const filled = () => {
  const m = new Memory();
  m.remember('at', 'a', { name: 'burner-mining-drill', position: { x: 1, y: 2 } }, { tick: 1000, wall: 5 });
  m.remember('placed', 'p', { name: 'stone-furnace', position: { x: 3, y: 4 } }, { tick: 1200, wall: 6 });
  m.remember('map', 'iron', [{ name: 'iron-ore', x: 9, y: 9 }], { tick: 900, wall: 4 });
  m.remember('production_1m', 'history', [1, 2, 3], { tick: 900, wall: 4 });
  m.invalidate('placed', 'p');
  return m;
};
const noWarn = (l: string[] = []) => (x: string) => { l.push(x); };

test('save then load in a new Memory gives the same facts, ticks and staleness', async () => {
  const dir = tmp(), file = path.join(dir, RESUME_FILE);
  try {
    const m = filled();
    const k = new ResumeKeeper({ file, identity: ID, memory: m, tick: async () => 2000, warn: noWarn(), doing: { goal: 'make iron', finished: false } });
    await k.stop();
    const m2 = new Memory();
    const got = readResume(file, ID, 2600, m2, noWarn())!;
    assert.equal(got.awayTicks, 600);
    assert.equal(got.facts, 3); // the production history is left out
    for (const now of [{ tick: 2600, wall: 100 }, { tick: 20000, wall: 100 }]) {
      for (const [kind, key] of [['at', 'a'], ['placed', 'p'], ['map', 'iron']]) assert.deepEqual(m2.recall(kind, key, now), m.recall(kind, key, now));
    }
    assert.equal(m2.recall('at', 'a', { tick: 1100, wall: 0 })!.tick, 1000); // the original tick
    assert.equal(m2.recall('at', 'a', { tick: 1000 + 7201, wall: 0 })!.stale, true); // an old look is stale as if the process had lived on
    assert.equal(m2.recall('placed', 'p', { tick: 1201, wall: 0 })!.stale, true);
    assert.equal(m2.recall('production_1m', 'history', { tick: 2600, wall: 0 }), undefined);
    assert.match(resumeLine(got), /away 10 s of game time, 3 remembered facts.*you were working on: make iron/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a file of another game, or with a later tick than the game, is ignored with one line', () => {
  const dir = tmp(), file = path.join(dir, RESUME_FILE);
  try {
    const k = new ResumeKeeper({ file, identity: ID, memory: filled(), tick: async () => 2000, warn: noWarn() });
    return k.stop().then(() => {
      const w: string[] = [];
      const m = new Memory();
      assert.equal(readResume(file, 'other:34197|seed 42', 3000, m, noWarn(w)), undefined);
      assert.equal(readResume(file, ID, 1999, m, noWarn(w)), undefined); // the game is earlier than the file
      assert.equal(w.length, 2);
      assert.equal(m.keys('at').length, 0);
      assert.ok(readResume(file, ID, 2000, m, noWarn(w))); // exactly the same tick is the same game
    });
  } finally { /* dir removed below */ setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 200).unref(); }
});

test('a corrupt or foreign file is ignored, never a crash; a missing one is silent', () => {
  const dir = tmp(), file = path.join(dir, RESUME_FILE);
  try {
    const w: string[] = [];
    assert.equal(readResume(file, ID, 5, new Memory(), noWarn(w)), undefined);
    assert.equal(w.length, 0);
    for (const text of ['{not json', '[]', 'null', '{"version":9}', JSON.stringify({ version: 1, identity: ID, tick: 1, facts: 'x' })]) {
      fs.writeFileSync(file, text);
      assert.equal(readResume(file, ID, 5, new Memory(), noWarn(w)), undefined, text);
    }
    assert.equal(w.length, 5);
    // damaged facts inside a good file are skipped one by one
    fs.writeFileSync(file, JSON.stringify({ version: 1, identity: ID, tick: 1, savedAt: 0, facts: { at: { ok: { value: 1, tick: 1, wall: 1, invalid: false }, bad: { value: 2, tick: 'x' }, worse: null }, junk: 7 } }));
    const m = new Memory();
    assert.equal(readResume(file, ID, 5, m, noWarn(w))!.facts, 1);
    assert.deepEqual(m.keys('at'), ['ok']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the keeper writes only when memory changed, atomically, and at stop', async () => {
  const dir = tmp(), file = path.join(dir, RESUME_FILE);
  try {
    const m = new Memory();
    const k = new ResumeKeeper({ file, identity: ID, memory: m, tick: async () => 77, warn: noWarn() });
    await k.flush(false);
    assert.equal(fs.existsSync(file), true); // first change counter differs from "never saved"
    const t0 = fs.statSync(file).mtimeMs;
    fs.rmSync(file);
    await k.flush(false);
    assert.equal(fs.existsSync(file), false); // nothing changed: no write
    m.remember('at', 'a', { name: 'x', position: { x: 0, y: 0 } }, { tick: 5, wall: 5 });
    await k.flush(false);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tick, 77);
    assert.equal(fs.existsSync(`${file}.tmp`), false);
    assert.ok(t0 > 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--resume is on for --stay runs and off otherwise; --no-resume wins', () => {
  assert.equal(parseRunArgs(['a1', '--charter', 'c']).resume, undefined);
  assert.equal(parseRunArgs(['a1', '--charter', 'c', '--stay']).resume, true);
  assert.equal(parseRunArgs(['a1', '--charter', 'c', '--stay', '--no-resume']).resume, undefined);
  assert.equal(parseRunArgs(['a1', '--charter', 'c', '--resume']).resume, true);
});

const charter: Charter = {
  name: 'tiny', version: 3, text: 'Collect a little.', profile: { speed: 'relaxed', preferences: ['near start', 'by hand'] },
  goals: [{ id: 'root', title: 'Collect', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }],
};
async function runWith(dir: string, resume: boolean, tickNow: number, seed = '42', server = 'localhost:34197') {
  fs.mkdirSync(path.join(dir, 'charters'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'charters', 'tiny.json'), JSON.stringify(charter));
  const h = fakeHands();
  const model = new ScriptedModel(Array.from({ length: 8 }, () => say('I looked, nothing yet')));
  const args = { agent: 'a1', charter: 'tiny', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3, ...(resume ? { resume: true } : {}) };
  const d = { model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: path.join(dir, 'charters'), agentDir: path.join(dir, 'agent'),
    connect: async () => ({ hands: h.hands, close() {}, memory: h.memory, tick: async () => tickNow, identity: async () => `${server}|seed ${seed}` }) };
  await executeRun(args, d);
  return { h, model };
}

test('executeRun with resume: the second process knows what the first saw, and its first prompt says it resumed; without resume it starts clean', async () => {
  const dir = tmp();
  try {
    const first = await runWith(dir, true, 1000);
    first.h.memory.remember('at', 'z', { name: 'stone-furnace', position: { x: 5, y: 5 } }, { tick: 900, wall: 0 });
    // the first run ended without a file for this fact: write what a run that saw it would have left
    const keeper = new ResumeKeeper({ file: path.join(dir, 'agent', RESUME_FILE), identity: 'localhost:34197|seed 42', memory: first.h.memory, tick: async () => 1000, warn: noWarn(), doing: { goal: 'place furnace', finished: true, note: 'furnace at 5,5' } });
    await keeper.stop();
    const resumed = await runWith(dir, true, 1600);
    assert.ok(resumed.h.memory.keys('at').includes('z'));
    const prompt = JSON.stringify(resumed.model.requests[0].messages[0]);
    assert.match(prompt, /You resumed after a restart \(away 10 s of game time/);
    assert.match(prompt, /last task finished: place furnace/);
    const clean = await runWith(dir, false, 1600);
    assert.equal(clean.h.memory.keys('at').includes('z'), false);
    assert.doesNotMatch(JSON.stringify(clean.model.requests[0]?.messages[0] ?? ''), /resumed/);
    const other = await runWith(dir, true, 1600, '43'); // another map seed
    assert.equal(other.h.memory.keys('at').includes('z'), false);
    const sameSeed = await runWith(dir, true, 1600, '42', 'elsewhere:34198'); // same seed, another server
    assert.equal(sameSeed.h.memory.keys('at').includes('z'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a failed tick read saves nothing; the first successful read saves', async () => {
  const dir = tmp(), file = path.join(dir, RESUME_FILE);
  try {
    let ok = false;
    const k = new ResumeKeeper({ file, identity: ID, memory: filled(), tick: async () => { if (!ok) throw new Error('no tick'); return 50; }, warn: noWarn() });
    await k.flush(true);
    assert.equal(fs.existsSync(file), false);
    ok = true;
    await k.flush(true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tick, 50);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a game further ahead than the wall time allows is ignored; within it, and exactly at the bound, is accepted', async () => {
  const dir = tmp(), file = path.join(dir, RESUME_FILE);
  try {
    const k = new ResumeKeeper({ file, identity: ID, memory: filled(), tick: async () => 1000, warn: noWarn() });
    await k.stop();
    const savedAt = JSON.parse(fs.readFileSync(file, 'utf8')).savedAt as number;
    const at = (secs: number) => savedAt + secs * 1000;
    const allowed = 10 * 60 * 1.1 + 600; // 10 s: 660 + 600 ticks
    const w: string[] = [];
    assert.ok(readResume(file, ID, 1000 + 600, new Memory(), noWarn(w), at(10)), 'a game that ran in real time');
    assert.ok(readResume(file, ID, 1000 + Math.floor(allowed), new Memory(), noWarn(w), at(10)), 'the bound');
    assert.equal(readResume(file, ID, 1000 + Math.floor(allowed) + 1, new Memory(), noWarn(w), at(10)), undefined, 'one tick over');
    assert.equal(readResume(file, ID, 1000 + 100000, new Memory(), noWarn(w), at(10)), undefined, 'a re-created or older-save game played on');
    assert.equal(w.length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
