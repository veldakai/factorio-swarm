// Turns for lab servers, with fake process lists; no game is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IDLE_MS, NoTurnError, TURN_MS, heavyRuns, idleMs, labServers, labTurn, parsePs, type Proc, type TurnIo } from '../../src/lab-turns.ts';
import { BIN, ROOT } from '../../src/paths.ts';
import { startsPlay, type Play } from '../../src/priority.ts';

const MIN = 60_000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-turns-'));
process.env.FSWARM_LOCKS_ROOT = path.join(tmp, 'locks'); // children inherit it
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const serverCmd = (name: string, port: number): string => `${BIN} -c /r/servers/${name}/config/config.ini --start-server-load-latest --server-settings /r/servers/${name}/server-settings.json --port ${port} --bind 127.0.0.1`;
const server = (name: string, pid: number, ageMs = 5 * MIN): Proc => ({ pid, ppid: 1, ageMs, command: serverCmd(name, 30000 + pid) });
const land = (pid: number, child: string): Proc[] => [
  { pid, ppid: 1, ageMs: 30 * MIN, command: '/opt/homebrew/bin/node ./rig/src/cli.ts land' }, { pid: pid + 1, ppid: pid, ageMs: 4 * MIN, command: child }];
const first: Play = { name: 'first', server: { port: 30001 } };

let n = 0;
const T0 = 1_000_000;
/** A machine whose process list changes with time: at(ms since start). The clock moves only by sleeping. */
function machine(at: (ms: number) => Proc[], o: { plays?: Play[]; log?: string } = {}) {
  let now = T0;
  const lines: string[] = [];
  const io: Partial<TurnIo> = {
    procs: async () => at(now - T0), plays: () => o.plays ?? [first], serverLog: () => o.log ?? '', lock: async () => () => {}, queue: path.join(tmp, `queue-${n++}`),
    now: () => now, sleep: async (ms) => { now += ms; }, say: (l) => { lines.push(l); },
  };
  return { io, lines, time: () => now - T0 };
}

test('ps rows: age from every form of etime', () => {
  assert.deepEqual(parsePs('  12     1    01:05 a b\n 13 12 02:00:01 c\n14 1 3-01:00:00 d e\njunk\n').map((p) => [p.pid, p.ppid, p.ageMs, p.command]),
    [[12, 1, 65_000, 'a b'], [13, 12, 7_201_000, 'c'], [14, 1, 73 * 3_600_000, 'd e']]);
});

test('lab servers: not the played one, no client, no shell that only names one', () => {
  const procs = [server('first', 1), server('labx', 2), { pid: 3, ppid: 1, ageMs: 0, command: `${BIN} -c /r/clients/a/config/config.ini --mp-connect 127.0.0.1:30002 --disable-audio` },
    { pid: 4, ppid: 1, ageMs: 0, command: '/bin/zsh -c ' + serverCmd('fake', 5) }];
  assert.deepEqual(labServers(procs, [first]), [{ name: 'labx', pid: 2, port: 30002, ageMs: 5 * MIN }]);
});

test('with one lab server beside the played game the next starts at once and says nothing', async () => {
  const m = machine(() => [server('first', 1), server('a', 2)]);
  assert.equal(await labTurn('b', () => 'started', m.io), 'started');
  assert.equal(m.time(), 0); assert.deepEqual(m.lines, []);
});

test('the third waits, says once for whom and how long, and goes on when one ends', async () => {
  const m = machine((ms) => (ms < 4 * MIN ? [server('a', 2), server('b', 3, 12 * MIN)] : [server('b', 3)]));
  assert.equal(await labTurn('c', () => 7, m.io), 7);
  assert.ok(m.time() >= 4 * MIN && m.time() < 5 * MIN);
  assert.deepEqual(m.lines, [
    'lab server c waits for one of 2 running lab servers to end (at most 2 at once): a (5 min), b (12 min); waited 0 min of at most 15 min', 'lab server c: its turn after 4 min']);
});

test('after 15 minutes it fails with one clear sentence and starts nothing', async () => {
  const m = machine(() => [server('a', 2), server('b', 3)]);
  let started = 0;
  await assert.rejects(labTurn('c', () => { started++; }, m.io), (e: Error) => e instanceof NoTurnError && /^lab server c not started: it waited 15 min for one of 2 running lab servers to end .*a \(5 min\), b \(5 min\)\. Try again later$/.test(e.message));
  assert.equal(started, 0); assert.equal(m.time(), TURN_MS);
  const last = machine((ms) => (ms < TURN_MS ? [server('a', 2), server('b', 3)] : []));
  assert.equal(await labTurn('c', () => 'at the last moment', last.io), 'at the last moment');
});

test('a landing or a candidate holds lab starts up only while its checks run and its owner lives', async () => {
  for (const child of ['npm test', 'node /opt/homebrew/bin/npm test', '/r/node_modules/.bin/tsc --noEmit -p .']) assert.equal(heavyRuns(land(50, child)).length, 1, child);
  assert.deepEqual(heavyRuns(land(50, 'git rebase main')), []); // no check runs
  assert.deepEqual(heavyRuns(land(50, 'npm test').slice(0, 1)), []); // it queues for a slot
  assert.deepEqual(heavyRuns([{ ...land(50, 'npm test')[1], ppid: 1 }]), []); // the owner was killed, its tests go on
  assert.equal(heavyRuns([{ ...land(50, 'npm test')[0], command: '/bin/zsh -c node rig/src/cli.ts land' }, land(50, 'npm test')[1]]).length, 0);
  const candidate = [{ pid: 60, ppid: 1, ageMs: 0, command: 'node /m/rig/src/cli.ts play candidate --name first' }, { pid: 61, ppid: 60, ageMs: MIN, command: 'npm test' }];
  assert.deepEqual(heavyRuns(candidate), [{ what: 'swarm play candidate', pid: 60, ageMs: MIN }]);
  const m = machine((ms) => (ms < 2 * MIN ? land(50, 'npm test') : []));
  await labTurn('c', () => 0, m.io);
  assert.equal(m.lines[0], 'lab server c waits for the checks of swarm land (pid 50, 4 min); waited 0 min of at most 15 min');
  assert.ok(m.time() >= 2 * MIN);
  await assert.rejects(labTurn('c', () => 0, machine(() => land(50, 'npm test')).io), /waited 15 min for the checks of swarm land/);
});

test('the server of a running play session never waits, however full the machine is', async () => {
  const m = machine(() => [server('a', 2), server('b', 3), server('c', 4), ...land(50, 'npm test')]);
  assert.equal(await labTurn('first', () => 'up', m.io), 'up');
  assert.equal(m.time(), 0); assert.deepEqual(m.lines, []);
  // its own supervisor is known by the session file alone, without a process list
  fs.mkdirSync(path.join(tmp, 'play/first'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'play/first/session.json'), JSON.stringify({ name: 'first', supervisor: process.pid }));
  assert.equal(startsPlay('first', path.join(tmp, 'play')), true);
  fs.writeFileSync(path.join(tmp, 'play/first/session.json'), JSON.stringify({ name: 'first', supervisor: process.pid + 1 }));
  assert.equal(startsPlay('first', path.join(tmp, 'play')), false); assert.equal(startsPlay('none', path.join(tmp, 'play')), false);
});

test('a process list that cannot be read is no free place', async () => {
  let n = 0;
  const m = machine(() => { if (n++ < 2) throw new Error('ps timed out'); return []; });
  await labTurn('c', () => 0, m.io);
  assert.equal(n, 3); assert.match(m.lines[0], /process list could not be read \(ps timed out\)/);
});

test('idle time counts from the last client that left in this run; 0 while one is there or on its way', () => {
  const now = Date.parse('2026-12-25T12:00:00'), s = { name: 'a', pid: 2, port: 30002, ageMs: 180 * MIN };
  const old = '   0.0 2026-12-25 01:00:00; Factorio 2.1.28\n2026-12-25 01:05:00 [JOIN] z joined the game\n';
  const run = old + '   0.0 2026-12-25 09:00:00; Factorio 2.1.28\n';
  assert.equal(idleMs(s, [], run, now), 180 * MIN); // nobody came in this run
  const joined = run + '2026-12-25 09:10:00 [JOIN] c1 joined the game\n';
  assert.equal(idleMs(s, [], joined, now), 0);
  assert.equal(idleMs(s, [], joined + '2026-12-25 11:15:00 [LEAVE] c1 left the game\n', now), 45 * MIN);
  assert.equal(idleMs(s, [{ pid: 9, ppid: 1, ageMs: 0, command: `${BIN} -c x --mp-connect 127.0.0.1:30002 --disable-audio` }], run, now), 0);
});

test('a lab server without a client for 20 minutes is named with its age, also when nobody waits, and not one minute before', async () => {
  const at = (age: number) => machine(() => [server('old', 2, age)]);
  const m = at(IDLE_MS);
  await labTurn('c', () => 0, m.io);
  assert.deepEqual(m.lines, ['lab server c starts; old (up 20 min) has had no client for 20 min: if it is yours, ./swarm server stop old']);
  const young = at(IDLE_MS - 1000);
  await labTurn('c', () => 0, young.io);
  assert.deepEqual(young.lines, []);
  const full = machine((ms) => (ms ? [] : [server('old', 2, 200 * MIN), server('b', 3)]));
  await labTurn('c', () => 0, full.io);
  assert.match(full.lines[0], /waits for .*; old \(up 3 h 20 min\) has had no client for 3 h 20 min/);
});

test('first come, first served: a new start does not overtake one that waits, but a dead or silent one', async () => {
  const m = machine((ms) => (ms < MIN ? [server('a', 2)] : [])); // one place free, then two
  const dir = m.io.queue!, old = (pid: number, name: string) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `000000000000001-${pid}-${name}`); fs.writeFileSync(f, ''); return f; };
  const waits = old(process.pid, 'was-here');
  await labTurn('c', () => { assert.deepEqual(fs.readdirSync(dir).length, 2); }, m.io); // both still in the queue at the start
  assert.equal(m.time(), MIN); assert.match(m.lines[0], /^lab server c waits for the starts that came before it: was-here; waited 0 min/);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(waits)]); // its own ticket is gone
  const free = machine(() => [server('a', 2)]);
  fs.utimesSync(waits, new Date(), new Date(Date.now() - 31_000)); // silent
  const gone = spawn('true'); await new Promise((r) => gone.on('close', r)); old(gone.pid!, 'was-killed');
  await labTurn('d', () => 0, { ...free.io, queue: dir });
  assert.equal(free.time(), 0); assert.deepEqual(fs.readdirSync(dir), []);
  await assert.rejects(labTurn('e', () => 0, { ...machine(() => [server('a', 2), server('b', 3)]).io, queue: dir }), NoTurnError);
  assert.deepEqual(fs.readdirSync(dir), []); // nor does a failed one leave a ticket
});

test('two starts at the same moment, in one process and in two, never both take the last place', { timeout: 60_000 }, async () => {
  // the process list is a file; a start is slow to look and adds itself to it
  const run = async (tag: string, many: (list: string) => Promise<string[]>) => {
    const list = path.join(tmp, tag);
    fs.writeFileSync(list, JSON.stringify([server('a', 2)]));
    const got = await many(list);
    assert.deepEqual(got.sort(), ['no', 'no', 'started'], tag);
    assert.equal(JSON.parse(fs.readFileSync(list, 'utf8')).length, 2);
  };
  const code = `import fs from 'node:fs'; import { labTurn } from ${JSON.stringify(path.join(ROOT, 'rig/src/lab-turns.ts'))};
export const go = (list, pid) => { let late = 0; return labTurn('n' + pid, () => { const l = JSON.parse(fs.readFileSync(list, 'utf8')); l.push({ ...l[0], pid }); fs.writeFileSync(list, JSON.stringify(l)); return 'started'; },
  { procs: async () => { const l = JSON.parse(fs.readFileSync(list, 'utf8')); await new Promise((r) => setTimeout(r, 200)); return l; }, plays: () => [], serverLog: () => '', say: () => {}, sleep: async () => { late = 1e9; }, now: () => Date.now() + late }).catch(() => 'no'); };
if (process.argv[2]) console.log(await go(process.argv[2], Number(process.argv[3])));`;
  const script = path.join(tmp, 'go.ts');
  fs.writeFileSync(script, code);
  const { go } = await import(script) as { go: (list: string, pid: number) => Promise<string> };
  await run('one', (list) => Promise.all([11, 12, 13].map((p) => go(list, p))));
  await run('several', (list) => Promise.all([11, 12, 13].map((p) => new Promise<string>((res) => {
    const c = spawn(process.execPath, [script, list, String(p)], { stdio: ['ignore', 'pipe', 'inherit'], timeout: 40_000 });
    let out = ''; c.stdout.on('data', (x) => (out += x)); c.on('close', () => res(out.trim()));
  }))));
});
