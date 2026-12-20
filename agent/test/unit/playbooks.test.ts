// Unit tests: playbook format, loader errors, stable system prompt and the versions on the task span.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeSystem, listPlaybooks, loadPlaybook, playbookId, PLAYBOOKS_DIR } from '../../src/playbooks.ts';
import { parseRunArgs } from '../../src/args.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { OPERATOR_PROMPT } from '../../src/prompt.ts';
import { fakeHands } from './helpers.ts';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'playbooks');

const pb = (name: string, version = 1, body = 'Do the thing.') => `---\nname: ${name}\nversion: ${version}\ndescription: when to use ${name}\napplies: early, builder\n---\n${body}\n`;

function tmp(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-pb-'));
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n + '.md'), t);
  return dir;
}

test('the format example is a test fixture and is never in the real playbooks directory', () => {
  assert.ok(!listPlaybooks().some((x) => x.name === 'example'));
  assert.throws(() => loadPlaybook('example'), /no such file/);
  assert.ok(!fs.existsSync(path.join(PLAYBOOKS_DIR, 'example.md')));
});

test('the example playbook parses', () => {
  const p = loadPlaybook('example', FIXTURES);
  assert.equal(p.name, 'example');
  assert.equal(p.version, 1);
  assert.deepEqual(p.applies, ['any-phase', 'any-role']);
  assert.match(p.description, /example/i);
  assert.match(p.body, /^This file shows/);
  assert.match(p.hash, /^[0-9a-f]{8}$/);
  assert.deepEqual(listPlaybooks(FIXTURES).map((x) => x.name), ['example']);
  assert.ok(PLAYBOOKS_DIR.endsWith('playbooks'));
});

test('hash follows content, id has name, version and hash', () => {
  const dir = tmp({ a: pb('a', 1, 'one'), b: pb('b', 1, 'one') });
  try {
    const a = loadPlaybook('a', dir);
    fs.writeFileSync(path.join(dir, 'a.md'), pb('a', 1, 'two'));
    const a2 = loadPlaybook('a', dir);
    assert.notEqual(a.hash, a2.hash);
    assert.equal(playbookId(a2), `a@1#${a2.hash}`);
    assert.deepEqual(listPlaybooks(dir).map((p) => p.name), ['a', 'b']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('each error is one clear line', () => {
  const dir = tmp({
    nofm: 'just text', noversion: '---\nname: noversion\ndescription: d\n---\nx', badversion: pb('badversion', 1).replace('version: 1', 'version: 1.5'),
    mismatch: pb('other'), nodesc: '---\nname: nodesc\nversion: 1\n---\nx', badline: '---\nname badline\n---\nx',
  });
  try {
    const err = (n: string) => { try { loadPlaybook(n, dir); } catch (e) { return (e as Error).message; } return ''; };
    assert.match(err('missing'), /^playbook "missing": no such file/);
    assert.match(err('nofm'), /front matter missing/);
    assert.match(err('noversion'), /no version/);
    assert.match(err('nodesc'), /no description/);
    assert.match(err('badversion'), /version must be a whole number/);
    assert.match(err('mismatch'), /does not match the file name/);
    assert.match(err('badline'), /not "key: value"/);
    assert.match(err('../x'), /lowercase letters/);
    for (const n of ['missing', 'nofm', 'noversion', 'nodesc', 'badversion', 'mismatch', 'badline']) assert.ok(!err(n).includes('\n'), n);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the system prompt is the same bytes for the same set, whatever the order', () => {
  const dir = tmp({ b: pb('b', 2), a: pb('a', 1) });
  try {
    const all = listPlaybooks(dir);
    const s1 = composeSystem('BASE', [loadPlaybook('b', dir)], all);
    const s2 = composeSystem('BASE', [loadPlaybook('b', dir)], [...all].reverse());
    assert.equal(s1, s2);
    assert.ok(s1.startsWith('BASE\n\nPlaybooks available'));
    assert.ok(s1.includes('- a: when to use a') && !s1.includes('- b: when'));
    const both1 = composeSystem('BASE', [loadPlaybook('b', dir), loadPlaybook('a', dir)], all);
    const both2 = composeSystem('BASE', [loadPlaybook('a', dir), loadPlaybook('b', dir)], all);
    assert.equal(both1, both2);
    assert.ok(both1.indexOf('# Playbook: a (version 1)') < both1.indexOf('# Playbook: b (version 2)'));
    assert.equal(composeSystem('BASE', [], []), 'BASE');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--playbook repeats and the task span records name@version#hash', async () => {
  const pdir = tmp({ b: pb('b', 2), a: pb('a', 1) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const a = parseRunArgs(['a1', '--goal', 'g', '--playbook', 'b', '--playbook', 'a']);
    assert.deepEqual(a.playbooks, ['b', 'a']);
    assert.deepEqual(parseRunArgs(['a1', '--goal', 'g']).playbooks, undefined);
    assert.throws(() => parseRunArgs(['a1', '--goal', 'g', '--playbook']), /needs a value/);
    const run = async (names: string[], r: string) => {
      const model = new ScriptedModel([say('ok')]);
      await executeRun({ ...a, playbooks: names }, {
        model, run: r, tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), playbooksDir: pdir,
        connect: async () => ({ hands: fakeHands().hands, close() {} }),
      });
      const spans = fs.readFileSync(path.join(dir, 'traces', r, 'a1.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      return { system: (model.requests[0] as any).system as string, task: spans.find((s) => s.name === 'task') };
    };
    const x = await run(['b', 'a'], 'r1');
    const y = await run(['a', 'b'], 'r2');
    assert.equal(x.system, y.system);
    assert.ok(x.system.startsWith('You are a1, one of the players on this team.'));
    assert.ok(x.system.includes(OPERATOR_PROMPT));
    assert.deepEqual(x.task.attributes['swarm.playbooks'], [playbookId(loadPlaybook('a', pdir)), playbookId(loadPlaybook('b', pdir))]);
    assert.deepEqual(y.task.attributes['swarm.playbooks'], x.task.attributes['swarm.playbooks']);
    assert.deepEqual((await run([], 'r3')).task.attributes['swarm.playbooks'], []);
    await assert.rejects(run(['nope'], 'r4'), /playbook "nope": no such file/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(pdir, { recursive: true, force: true });
  }
});

test('a missing closing fence has its own message', () => {
  const dir = tmp({ open: '---\nname: open\nversion: 1\ndescription: d\nBody with no closing fence', nofm: 'plain text' });
  try {
    const err = (n: string) => { try { loadPlaybook(n, dir); } catch (e) { return (e as Error).message; } return ''; };
    assert.match(err('open'), /^playbook "open": front matter is not closed \(no closing --- line\)$/);
    assert.match(err('nofm'), /front matter missing/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the catalogue skips a broken file with one warning; loading it explicitly still fails', () => {
  const dir = tmp({ good: pb('good'), bad: 'no front matter', open: '---\nname: open\n' });
  try {
    const warnings: string[] = [];
    assert.deepEqual(listPlaybooks(dir, (l) => warnings.push(l)).map((p) => p.name), ['good']);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /^playbook "bad": /);
    assert.throws(() => listPlaybooks(dir), /playbook "bad"/); // strict without a warn callback
    assert.throws(() => loadPlaybook('bad', dir), /front matter missing/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the catalogue lists only playbooks that are not loaded, and is left out when empty', () => {
  const dir = tmp({ a: pb('a'), b: pb('b') });
  try {
    const all = listPlaybooks(dir);
    const a = loadPlaybook('a', dir), b = loadPlaybook('b', dir);
    const one = composeSystem('BASE', [a], all);
    assert.ok(one.includes('Playbooks available to the operator:\n- b: '));
    assert.ok(!one.includes('- a: '));
    const both = composeSystem('BASE', [a, b], all);
    assert.ok(!both.includes('Playbooks available'));
    assert.equal(both, composeSystem('BASE', [a, b], []));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a run survives a broken playbook file: one warning on stderr line, the run goes on; an explicit --playbook for it fails', async () => {
  const pdir = tmp({ good: pb('good'), bad: 'no front matter' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const warnings: string[] = [];
    const base = { run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), playbooksDir: pdir, warn: (l: string) => warnings.push(l), connect: async () => ({ hands: fakeHands().hands, close() {} }) };
    const model = new ScriptedModel([say('ok')]);
    const lines = await executeRun(parseRunArgs(['a1', '--goal', 'g']), { ...base, model });
    assert.match(lines[0], /^done/);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^warning: playbook "bad": .*skipped in the catalogue\)$/);
    assert.ok((model.requests[0] as any).system.includes('- good: '));
    await assert.rejects(executeRun(parseRunArgs(['a1', '--goal', 'g', '--playbook', 'bad']), { ...base, model: new ScriptedModel([say('x')]) }), /playbook "bad": front matter missing/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(pdir, { recursive: true, force: true });
  }
});
