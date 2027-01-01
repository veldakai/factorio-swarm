// Unit tests: playbook format, loader errors, stable system prompt and the versions on the task span.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeSystem, listPlaybooks, loadPlaybook, playbookId, playbookPath, PLAYBOOKS_DIR, roleText } from '../../src/playbooks.ts';
import { parseRunArgs } from '../../src/args.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import { OPERATOR_PROMPT } from '../../src/prompt.ts';
import { fakeHands } from './helpers.ts';
import { HAND_PER_SECOND, rowRates } from '../../../rig/src/routines/assembler-row.ts';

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
  assert.ok(!fs.existsSync(playbookPath('example')));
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
    assert.ok(!x.system.includes('You are a1')); // nothing of this agent in the text all agents share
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
    assert.ok(one.includes('Playbooks available to the operator (open_playbook opens one; open it before the first act of such work):\n- b: '));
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
    assert.match((model.requests[0] as any).system, /Other playbooks .*: good\./); // the index names it
    await assert.rejects(executeRun(parseRunArgs(['a1', '--goal', 'g', '--playbook', 'bad']), { ...base, model: new ScriptedModel([say('x')]) }), /playbook "bad": front matter missing/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(pdir, { recursive: true, force: true });
  }
});

/** Ingredients of one craft in the game's order, products of a craft and its time: Factorio 2.1 base recipes. */
const RECIPES: Record<string, [number[], number, number]> = {
  gear: [[2], 1, 0.5], belt: [[1, 1], 2, 0.5], cable: [[1], 2, 0.5], circuit: [[1, 3], 1, 0.5], inserter: [[1, 1, 1], 1, 0.5],
  magazine: [[4], 1, 1], drill: [[3, 5, 10], 1, 2], assembler: [[3, 5, 9], 1, 0.5], pipe: [[1], 1, 0.5], pole: [[1, 2], 2, 0.5],
  furnace: [[5], 1, 0.5], turret: [[10, 10, 20], 1, 8], red: [[1, 1], 1, 5], green: [[1, 1], 1, 6],
};
/** Products a minute of one assembling machine 1: with one input inserter, and as the row tool builds it. */
function perMachine(name: string): { one: number; best: number; twoHands: boolean } {
  const [amounts, out, energy] = RECIPES[name];
  const r = rowRates({ speed: 0.5, energy, ingredients: amounts.map((amount, i) => ({ name: 'i' + i, amount })), products: [{ name, amount: out }] }, 1, amounts.map(() => 'belt' as const));
  const one = amounts.length === 3 ? r.perMinute : Math.min(r.perMinute, Math.round((HAND_PER_SECOND * 600 * out) / amounts.reduce((a, b) => a + b, 0)) / 10);
  return { one, best: r.perMinute, twoHands: amounts.length < 3 };
}
const tableRow = (body: string, start: string) => body.split('\n').find((l) => l.startsWith(start))!.split('|').slice(1, -1).map((c) => c.trim());

test('the rates in the playbook tables are those of the row calculation', () => {
  const mall = loadPlaybook('mall').body;
  [['gear'], ['belt'], ['circuit'], ['inserter'], ['magazine'], ['drill'], ['assembler'], ['pipe', 'pole'], ['furnace', 'turret']].forEach((names, k) => {
    const cells = tableRow(mall, `| ${k + 1} |`);
    assert.equal(cells[2], names.map((n) => perMachine(n).one).join('; '), `mall, one input inserter: ${names}`);
    assert.equal(cells[3], names.map((n) => (perMachine(n).twoHands ? perMachine(n).best : '-')).join('; '), `mall, two input inserters: ${names}`);
  });
  const road = loadPlaybook('road-to-the-edge').body;
  const count = (name: string, need: number) => Math.ceil(need / perMachine(name).best);
  assert.match(tableRow(road, '| Gears')[2], new RegExp(`^${count('gear', 150)} `));
  assert.match(tableRow(road, '| Copper cable')[2], new RegExp(`^${count('cable', 180)} and ${count('circuit', 60)},`));
  assert.match(tableRow(road, '| Inserters')[2], new RegExp(`^${count('inserter', 60)} and ${count('belt', 60)} `));
  assert.equal(tableRow(road, '| Red science')[2], String(count('red', 60)));
  assert.equal(tableRow(road, '| Green science')[2], String(count('green', 60)));
});

/** What strict YAML refuses in a value without quotes: a reserved first character, ": " or a final ":", and " #". */
const yamlRefuses = (v: string) => /^[-?:,[\]{}#&*!|>'"%@`]|:(\s|$)|\s#/.test(v);

test('every playbook front matter value is quoted or valid plain YAML', () => {
  for (const v of ['a: b', 'ends:', 'a #b', '@x', '[x', "'x"]) assert.ok(yamlRefuses(v), v);
  for (const v of ['a:b', 'a#b', 'plain (red), text']) assert.ok(!yamlRefuses(v), v);
  for (const f of listPlaybooks().map((p) => p.name)) {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(playbookPath(f), 'utf8'))![1];
    for (const line of fm.split(/\r?\n/).filter((l) => l.trim())) {
      const v = line.slice(line.indexOf(':') + 1).trim();
      if (v.startsWith('"')) assert.doesNotThrow(() => JSON.parse(v), `${f}: ${line}`);
      else assert.ok(!yamlRefuses(v), `${f} needs double quotes: ${line}`);
    }
  }
});

test('a quoted and an unquoted description load to the same text; a broken quote is a one-line error', () => {
  const text = 'Load for this: the "first" step';
  const dir = tmp({
    plain: pb('plain').replace('when to use plain', text),
    quoted: pb('quoted').replace('when to use quoted', JSON.stringify(text)),
    broken: pb('broken').replace('when to use broken', '"no end'),
  });
  try {
    assert.equal(loadPlaybook('plain', dir).description, text);
    assert.equal(loadPlaybook('quoted', dir).description, text);
    assert.throws(() => loadPlaybook('broken', dir), /^Error: playbook "broken": front matter value of description starts with a double quote but is not a quoted string$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a playbook in a sub-folder is listed and loaded by name', () => {
  const dir = tmp({ top: pb('top') });
  try {
    fs.mkdirSync(path.join(dir, 'gleba', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'gleba', 'deep', 'low.md'), pb('low'));
    assert.equal(playbookPath('low', dir), path.join(dir, 'gleba', 'deep', 'low.md'));
    assert.equal(loadPlaybook('low', dir).name, 'low');
    fs.writeFileSync(path.join(dir, 'README.md'), 'for people');
    fs.writeFileSync(path.join(dir, 'gleba', 'README.md'), 'for people');
    assert.deepEqual(listPlaybooks(dir).map((p) => p.name), ['low', 'top']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a name that exists twice is refused, also where broken files are only warned about', () => {
  const dir = tmp({ a: pb('a') });
  try {
    fs.mkdirSync(path.join(dir, 'early'));
    fs.writeFileSync(path.join(dir, 'early', 'a.md'), pb('a'));
    assert.throws(() => loadPlaybook('a', dir), /^Error: playbook "a": two files, /);
    assert.throws(() => listPlaybooks(dir, () => {}), /playbook "a": two files/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an agent with the combat role shares the whole system prompt; its role playbook comes after it', () => {
  const all = listPlaybooks(PLAYBOOKS_DIR), shared = all.filter((p) => p.name !== 'combat').slice(0, 2), combat = loadPlaybook('combat', PLAYBOOKS_DIR);
  const other = composeSystem('BASE', shared, all.filter((p) => p.name !== 'combat'));
  const holder = composeSystem('BASE', [...shared, combat], all);
  assert.equal(holder, other);
  assert.match(roleText([...shared, combat]), /^# Playbook: combat /);
  assert.equal(roleText(shared), '');
});
