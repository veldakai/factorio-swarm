// Tests for the lead's commands: orders on a board in a temp directory, and a candidate built on a scratch repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, MAX_HUMAN_PLANS } from '../../../agent/src/board.ts';
import { parseAreas, roleCommand, roleLines, zoneCommand } from '../../src/lead-cmd.ts';
import { LEAD, orderLines, postOrders } from '../../src/orders.ts';
import { buildCandidate, candidateLines, itemOf, loadableLine, moveSession, recordCandidate, treeRestorer } from '../../src/candidate.ts';
import { handover, type HandoverDeps } from '../../src/play.ts';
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

test('an order over 900 characters names its length and changes nothing; 900 passes; a drawing keeps 200', async () => {
  const b = board();
  await postOrders(b, 'kit', ['x'.repeat(900)], false);
  const before = fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8');
  await assert.rejects(postOrders(b, 'kit', ['fine', 'y'.repeat(901)], false), /text 2 is 901 characters; the limit is 900; nothing was changed/);
  await assert.rejects(postOrders(b, undefined, ['y'.repeat(201)], false), /text 1 is 201 characters; the limit is 200/);
  assert.equal(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8'), before);
});

test('more orders than the board keeps is an error, not a silent drop', async () => {
  const b = board();
  const many = Array.from({ length: MAX_HUMAN_PLANS }, (_, i) => 'step ' + i);
  await postOrders(b, 'kit', many, false);
  await assert.rejects(postOrders(b, 'mira', ['one more'], false), /nothing was changed/);
  assert.equal((await b.plans()).length, MAX_HUMAN_PLANS);
});

test('zone AGENT off also takes back the set zone of an agent that has left the session', async () => {
  const b = board(), s = { name: 'first', agents: ['kit', 'mira'] };
  await b.switchZones(true);
  await b.setZone('juno', { x1: 0, y1: 0, x2: 50, y2: 50 });
  await assert.rejects(zoneCommand(b, s, ['juno', 'x', '<', '-150']), /no agent juno in session first \(kit, mira\); nothing was changed/);
  assert.equal(b.zones().length, 1);
  assert.deepEqual(await zoneCommand(b, s, ['juno', 'off']), ['zones: on (none now: every agent answers everywhere)']);
  assert.deepEqual(b.zones(), []);
  await assert.rejects(zoneCommand(b, s, ['juno', 'off']), /no agent juno in session first \(kit, mira\) and no set zone of that name; nothing was changed/);
  assert.deepEqual(await zoneCommand(b, s, ['kit', 'x < -150']), ['zones: on', 'kit: x < -150 (set)']);
});

test('role AGENT combat|off: an unknown agent or word changes nothing; the holder and its phase are shown', async () => {
  const b = board(), s = { name: 'first', agents: ['kit', 'mira'] };
  assert.deepEqual(await roleCommand(b, s, []), ['combat role: nobody']);
  await assert.rejects(roleCommand(b, s, ['juno', 'combat']), /no agent juno in session first \(kit, mira\); nothing was changed/);
  await assert.rejects(roleCommand(b, s, ['kit', 'fighter']), /not a role: "fighter" \(combat or off\); nothing was changed/);
  await assert.rejects(roleCommand(b, s, ['kit']), /not a role/);
  await assert.rejects(roleCommand(b, s, ['kit', 'off']), /kit does not hold the combat role \(nobody does\)/);
  assert.deepEqual(await roleCommand(b, s, ['kit', 'combat']), ['kit: combat, scout (nobody else plays: it keeps the work at home)']);
  await b.noteCombat('kit', { phase: 'attack', target: { x: 10.4, y: -3 } });
  assert.deepEqual(roleLines(new Board(b.dir)), ['kit: combat, attack 10, -3 (nobody else plays: it keeps the work at home)']);
  assert.deepEqual(await roleCommand(b, { name: 'first', agents: ['mira'] }, ['kit', 'off']), ['combat role: nobody'], 'also for one that has left');
});

test('zone on|off switches; without an agent the switch is shown; while off no zone is set or taken back', async () => {
  const b = board(), s = { name: 'first', agents: ['kit', 'mira'] }, off = ['zones: off (every agent answers everywhere)'];
  assert.deepEqual(await zoneCommand(b, s, []), off, 'off is the default');
  await assert.rejects(zoneCommand(b, s, ['kit', 'x < -150']), /zones are off, .*nothing was changed\. Switch them on first: swarm play zone on/);
  await assert.rejects(zoneCommand(b, s, ['kit', 'off']), /zones are off/);
  assert.equal(b.zonesOn(), false);
  assert.deepEqual(await zoneCommand(b, s, ['on']), ['zones: on (none now: every agent answers everywhere)']);
  await zoneCommand(b, s, ['kit', 'x < -150']);
  assert.equal(new Board(b.dir).zonesOn(), true, 'survives a restart');
  assert.deepEqual(await zoneCommand(b, s, ['off']), off);
  assert.deepEqual(await zoneCommand(b, s, ['on']), ['zones: on', 'kit: x < -150 (set)'], 'what the owner set is kept');
});

test('order --alarms: several areas, shown by orders, gone with the order; bad ones change nothing', async () => {
  const b = board(), areas = parseAreas('-40,100,-150,200; 0,0,50.5,60');
  assert.deepEqual(areas, [{ x1: -150, y1: 100, x2: -40, y2: 200 }, { x1: 0, y1: 0, x2: 50.5, y2: 60 }]);
  for (const bad of ['', '1,2,3', '1,2,3,4,5', '1,2,3,x', '1,2,3,', '1,2,3,4;']) assert.throws(() => parseAreas(bad), /--alarms takes X1,Y1,X2,Y2/, bad);
  assert.match((await postOrders(b, 'kit', ['guard the west'], false, areas)).at(-1)!, /guard the west \| alarms only in x -150\.\.-40, y 100\.\.200 or x 0\.\.50\.5, y 0\.\.60$/);
  assert.match(orderLines(b.read(), Date.now())[0]!, /open: guard the west \| alarms only in x -150/);
  await assert.rejects(postOrders(b, undefined, ['a drawing'], false, areas), /alarm areas go with an order to an agent/);
  await postOrders(b, 'kit', ['something else'], false);
  assert.doesNotMatch(orderLines(b.read(), Date.now()).join(), /alarms/);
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
  assert.throws(() => buildCandidate({ main: r.main, tree: r.tree, running, items: [item('x', true), item('y', true)], checks: [{ cmd: 'false', args: [] }] }), /false\s+failed on the candidate/);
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

test('a failed reload --to puts the session worktree back before any agent is started again', async () => {
  const r = repo();
  const one = r.commit('a', '1\n'), two = r.commit('a', '2\n');
  git(r.main, 'worktree', 'add', '-q', '--detach', r.session, one);
  const run = async (restore: { tree: string; commit: string }) => {
    moveSession(r.session, r.main, two, two);
    const log: string[] = [];
    const nop = async () => {};
    const d: HandoverDeps = { // a fake supervisor whose new process dies before it is done
      step: (l) => log.push(l), restoreTree: treeRestorer(restore),
      pauseWatch: nop, resumeWatch: () => {}, stopAgents: async () => [], save: async () => 'saved', stopStream: nop, startStream: nop,
      spawnNew: nop, awaitAdopted: nop, awaitDone: async () => { throw new Error('died'); }, abandonNew: nop,
      startAgents: async () => { log.push('agents start at ' + git(r.session, 'rev-parse', 'HEAD')); },
    };
    return { res: await handover(d), log };
  };
  const ok = await run({ tree: r.session, commit: one });
  assert.equal(ok.res.ok, false);
  const said = ok.log.indexOf(`session worktree put back to ${one.slice(0, 7)}`);
  assert.ok(said >= 0 && said < ok.log.indexOf('agents start at ' + one), ok.log.join('\n'));
  const bad = await run({ tree: r.session, commit: 'f'.repeat(40) });
  assert.ok(!bad.res.ok && !bad.res.restored);
  assert.ok(!bad.log.some((l) => l.startsWith('agents start')), bad.log.join('\n'));
});

test('a candidate that fails leaves no loadable hash from the one before', () => {
  const r = repo();
  const running = r.commit('a', '1\n');
  const record = path.join(r.main + '-play', 'candidate.json');
  const build = (checks: { cmd: string; args: string[] }[]) => () => buildCandidate({ main: r.main, tree: r.tree, running, items: [], checks });
  recordCandidate(record, build(OK));
  assert.equal(fs.existsSync(record), true);
  assert.throws(() => recordCandidate(record, build([{ cmd: 'false', args: [] }])), /failed on the candidate/);
  assert.equal(fs.existsSync(record), false);
});

test('a direct commit on main is not reverted with the next landing, and is listed', () => {
  const r = repo();
  const running = r.commit('a', '1\n');
  r.commit('direct', 'd\n');
  r.commit('bad', 'b\n', 'bad');
  git(r.main, 'commit', '-q', '--allow-empty', '-m', 'Status: live matrix and work log at landing of bad');
  const c = buildCandidate({ main: r.main, tree: r.tree, running, items: [item('bad')], checks: OK });
  assert.equal(fs.existsSync(path.join(r.tree, 'direct')), true);
  assert.equal(fs.existsSync(path.join(r.tree, 'bad')), false);
  assert.equal(c.left[0].commits.length, 1);
  assert.match(candidateLines(c, 'play').join('\n'), /direct commits on main[^\n]*\n  [0-9a-f]{7} change direct/);
});

test('a landing of no matrix item stops the candidate unless --allow names it', () => {
  const r = repo();
  const running = r.commit('a', '1\n');
  r.commit('l', 'l\n', 'leftovers-1');
  const o = { main: r.main, tree: r.tree, running, items: [], checks: OK };
  assert.throws(() => buildCandidate(o), /no matrix item, not cleared:\n  leftovers-1 \(1 commit\)\nload them with --allow leftovers-1/);
  assert.throws(() => buildCandidate({ ...o, allow: ['nope'] }), /--allow nope/);
  const c = buildCandidate({ ...o, allow: ['leftovers-1'] });
  assert.equal(fs.existsSync(path.join(r.tree, 'l')), true);
  assert.match(candidateLines(c, 'play').join('\n'), /loaded by --allow:\n  leftovers-1/);
});

test('the loadable line of an accepted item with a landing', () => {
  const r = repo();
  const h = r.commit('a', '1\n', 'x-fix');
  const items = [item('x'), item('y')];
  assert.match(loadableLine(r.main, items[0], items)!, /x: landed but not marked loadable/);
  assert.match(loadableLine(r.main, { ...item('x', true), loadableAt: h }, items)!, /x: marked loadable at [0-9a-f]{7}/);
  assert.equal(loadableLine(r.main, items[1], items), undefined);
});
