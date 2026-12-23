// Tests for the lead's commands: orders on a board in a temp directory, and a candidate built on a scratch repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, MAX_HUMAN_PLANS } from '../../../agent/src/board.ts';
import { LEAD, orderLines, postOrders } from '../../src/orders.ts';
import { buildCandidate, itemOf, moveSession } from '../../src/candidate.ts';
import { LAND_NOTES } from '../../src/land.ts';
import { parseMatrix, setLoadable, type Item, type Matrix } from '../../src/matrix.ts';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lead-')));
process.env.FSWARM_LOCKS_ROOT = path.join(tmp, 'locks');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const board = () => new Board(path.join(tmp, 'b' + n++));
const texts = async (b: Board) => (await b.plans()).map((p) => p.text);

test('orders replace the agent\'s open ones in the order given; --add keeps them; drawings and other agents stay', async () => {
  const b = board();
  await postOrders(b, 'kit', ['old'], false);
  await postOrders(b, 'mira', ['hers'], false);
  await postOrders(b, undefined, ['MILITARY A: a drawing'], false);
  await postOrders(b, 'kit', ['one', 'two'], false);
  assert.deepEqual(await texts(b), ['NOW mira: hers', 'MILITARY A: a drawing', 'NOW kit: one', 'NOW kit: two']);
  await postOrders(b, 'kit', ['three'], true);
  assert.deepEqual((await b.orders('kit')).map((p) => p.text), ['NOW kit: one', 'NOW kit: two', 'NOW kit: three']);
  const lines = orderLines(await b.plans(), Date.now());
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^p\d+ kit \ds open: one$/);
});

test('a text over 200 characters names its length and changes nothing; 200 passes', async () => {
  const b = board();
  await postOrders(b, 'kit', ['x'.repeat(200 - 'NOW kit: '.length)], false);
  const before = fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8');
  await assert.rejects(postOrders(b, 'kit', ['fine', 'y'.repeat(192)], false), /text 2 is 201 characters; the limit is 200.*nothing was changed/);
  assert.equal(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8'), before);
});

test('more orders than the board keeps is an error, not a silent drop', async () => {
  const b = board();
  const many = Array.from({ length: MAX_HUMAN_PLANS }, (_, i) => 'step ' + i);
  await postOrders(b, 'kit', many, false);
  await assert.rejects(postOrders(b, 'mira', ['one more'], false), /nothing was changed/);
  assert.equal((await b.plans()).length, MAX_HUMAN_PLANS);
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20_000 }).trim();
function repo() {
  const main = path.join(tmp, 'r' + n++);
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main'); git(main, 'config', 'user.name', 't'); git(main, 'config', 'user.email', 't@t');
  const commit = (file: string, text: string, branch?: string): string => {
    fs.writeFileSync(path.join(main, file), text); git(main, 'add', '--', file); git(main, 'commit', '-q', '-m', 'change ' + file);
    const h = git(main, 'rev-parse', 'HEAD');
    if (branch) git(main, 'notes', `--ref=${LAND_NOTES}`, 'add', '-m', branch, h);
    return h;
  };
  return { main, commit, tree: main + '-candidate', session: main + '-session' };
}
const item = (id: string, loadable?: boolean): Item => ({ id, title: 'title of ' + id, state: 'done', loadable });
const OK = [{ cmd: 'true', args: [] as string[] }];

test('candidate leaves out uncleared items, reports the rest, and brings them back once cleared', () => {
  const r = repo();
  const running = r.commit('a', '1\n');
  r.commit('good', 'g\n', 'good-fix');
  r.commit('bad', 'b\n', 'bad');
  fs.writeFileSync(path.join(r.main, 'status'), 's'); git(r.main, 'add', '.'); git(r.main, 'commit', '-q', '-m', 'Status: live matrix and work log at landing of old-way');
  r.commit('old', 'o\n');
  git(r.main, 'commit', '-q', '--allow-empty', '-m', 'Status: live matrix and work log at landing of old-way');
  const items = [item('good', true), item('bad'), item('old-way', true)];
  const c = buildCandidate({ main: r.main, tree: r.tree, running, items, checks: OK });
  assert.equal(fs.existsSync(path.join(r.tree, 'good')), true);
  assert.equal(fs.existsSync(path.join(r.tree, 'bad')), false);
  assert.deepEqual(c.left.map((l) => l.item), ['bad']);
  assert.deepEqual(c.fresh.map((l) => l.split(':')[0]), ['good', 'old-way']);
  // the candidate now runs; bad is cleared: it is new against it, the others are not
  const next = buildCandidate({ main: r.main, tree: r.tree, running: c.hash, items: [item('good', true), item('bad', true), item('old-way', true)], checks: OK });
  assert.equal(fs.existsSync(path.join(r.tree, 'bad')), true);
  assert.deepEqual(next.fresh.map((l) => l.split(':')[0]), ['bad']);
  assert.throws(() => buildCandidate({ main: r.main, tree: r.tree, running: c.hash, items, without: ['good'], checks: OK }), /--without good/);
});

test('a revert conflict names the file; a failed check is an error; a fix landed after clearing is left out', () => {
  const r = repo();
  const running = r.commit('a', '1\n');
  const first = r.commit('a', '2\n', 'x');
  r.commit('a', '3\n', 'y');
  assert.throws(() => buildCandidate({ main: r.main, tree: r.tree, running, items: [item('x'), item('y', true)], checks: OK }), /revert conflict: .* of x .* in a;/);
  assert.throws(() => buildCandidate({ main: r.main, tree: r.tree, running, items: [], checks: [{ cmd: 'false', args: [] }] }), /false\s+failed on the candidate/);
  const c = buildCandidate({ main: r.main, tree: r.tree, running: first, items: [{ ...item('y', true), loadableAt: first }], checks: OK });
  assert.deepEqual(c.left.map((l) => l.why), ['landed after it was cleared']);
});

test('the session worktree moves only to the tested hash, and never the main checkout', () => {
  const r = repo();
  const one = r.commit('a', '1\n'), two = r.commit('a', '2\n');
  git(r.main, 'worktree', 'add', '-q', '--detach', r.session, one);
  assert.throws(() => moveSession(r.session, r.main, two, one), /not tested/);
  assert.throws(() => moveSession(r.session, r.main, undefined, two), /not tested/);
  assert.throws(() => moveSession(r.main, r.main, two, two), /main checkout/);
  assert.equal(moveSession(r.session, r.main, two, two.slice(0, 12)), one);
  assert.equal(git(r.session, 'rev-parse', 'HEAD'), two);
});

test('the item of a branch, and the loadable mark', () => {
  const items = [item('turret'), item('turret-ammo')];
  assert.equal(itemOf('turret-ammo-2', items)?.id, 'turret-ammo');
  assert.equal(itemOf('turrets', items), undefined);
  const m: Matrix = parseMatrix(JSON.stringify({ project: 'p', updated: '', states: [], stages: [{ id: 's', title: 't', goal: 'g' }], tracks: [{ id: 't', title: 't' }], cells: [{ track: 't', stage: 's', items: [item('x')] }] }));
  assert.equal(setLoadable(m, 'x', true, 'abc').loadableAt, 'abc');
  assert.equal(setLoadable(m, 'x', false, 'abc').loadableAt, undefined);
  assert.throws(() => setLoadable(m, 'nope', true, 'abc'), /unknown item/);
});
