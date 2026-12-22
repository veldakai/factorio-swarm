// Unit: the map seed leaves no trace: only its hash is kept, and state files from before still belong to their game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeRun, hideSeed, hideStoredSeeds } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';
import { readResume, readEarsState, writeEarsState, EARS_FILE, RESUME_FILE, RESUME_VERSION } from '../../src/resume.ts';
import { Memory } from '../../../rig/src/memory.ts';

test('a game identity keeps a hash of the seed, the same every time, and hiding twice changes nothing', () => {
  const id = hideSeed('localhost:34197|seed 3141592653|rv');
  assert.match(id, /^localhost:34197\|map [0-9a-f]{16}\|rv$/);
  assert.ok(!id.includes('3141592653'));
  assert.equal(hideSeed(id), id);
  assert.notEqual(hideSeed('h:1|seed 1'), hideSeed('h:1|seed 2'));
});

test('state saved with a plain seed is rewritten and still resumes as the same game', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  try {
    const old = 'localhost:34197|seed 42';
    fs.writeFileSync(path.join(dir, RESUME_FILE), JSON.stringify({ version: RESUME_VERSION, identity: old, tick: 100, savedAt: Date.now(), facts: {} }));
    fs.writeFileSync(path.join(dir, 'rulebook.json'), JSON.stringify({ heardUntil: 5, game: old, rules: [] }));
    writeEarsState(path.join(dir, EARS_FILE), [7], old);
    const inode = fs.statSync(path.join(dir, 'rulebook.json')).ino;
    hideStoredSeeds(dir);
    assert.notEqual(fs.statSync(path.join(dir, 'rulebook.json')).ino, inode, 'replaced by rename, not rewritten in place');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
    for (const f of [RESUME_FILE, 'rulebook.json', EARS_FILE]) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes('seed 42'), f);
    const warned: string[] = [];
    assert.ok(readResume(path.join(dir, RESUME_FILE), hideSeed(old), 200, new Memory(), (l) => warned.push(l)), warned.join());
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'rulebook.json'), 'utf8')).game, hideSeed(old));
    assert.deepEqual(readEarsState(path.join(dir, EARS_FILE), hideSeed(old)), [7]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run with an agent directory rewrites a rulebook with a plain seed and keeps its rules', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-run-'));
  try {
    const old = 'localhost:34197|seed 42';
    const rules = [{ id: 'r1', words: 'keep the furnaces fed', speaker: 'Boss', tick: 3, kind: 'instruction', rule: 'keep the furnaces fed', scope: { kind: 'permanent', value: '' }, state: 'active' }];
    const file = path.join(dir, 'rulebook.json');
    fs.writeFileSync(file, JSON.stringify({ heardUntil: 5, game: old, rules }));
    const model = new ScriptedModel([say('done')]);
    await executeRun({ agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2, owners: ['Boss'] },
      { model, run: 'r1', agentDir: dir, reflexProvider: {} as any, tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'),
        connect: async () => ({ hands: fakeHands().hands, close: () => {}, identity: async () => hideSeed(old) }) });
    const after = fs.readFileSync(file, 'utf8');
    assert.ok(!after.includes('seed 42'), after);
    assert.equal(JSON.parse(after).game, hideSeed(old));
    assert.deepEqual(JSON.parse(after).rules, rules);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('rulebook.json.')), [], 'same game: nothing moved aside');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
