import test from 'node:test';
import assert from 'node:assert/strict';
import { STREAM_LOOK_MS, STREAM_PROFILE_TRIES, parseCaps, parsePlayStart, parseStreamFlag, statusLines, streamKeeper, withStream, type Session, type StreamKeeperDeps } from '../../src/play.ts';
import { playCommand } from '../../src/play-run.ts';
import { PROFILES } from '../../src/client.ts';

test('play start --stream: capturable watch profile by default, stream profile on request; off without the flag', () => {
  assert.deepEqual([parsePlayStart(['--owner', 'Alexa']).stream, parsePlayStart(['--owner', 'Alexa']).streamProfile], [false, 'watch']);
  const s = parsePlayStart(['--owner', 'Alexa', '--stream']);
  assert.deepEqual([s.stream, s.streamProfile], [true, 'watch']);
  assert.equal(parsePlayStart(['--owner', 'Alexa', '--stream', '--stream-profile', 'stream']).streamProfile, 'stream');
  assert.throws(() => parsePlayStart(['--owner', 'Alexa', '--stream-profile', 'stream']), /needs --stream/);
  assert.throws(() => parsePlayStart(['--owner', 'Alexa', '--stream', '--stream-profile', 'background']), /watch or stream/);
});

const session = (stream: string[] = []): Session => ({
  name: 'rl', supervisor: 999_999_1, startedAt: '2026-12-20T10:00:00.000Z', owners: ['Alexa'],
  server: { name: 'rl', port: 34200, seed: 7, bind: { mode: 'local', address: '127.0.0.1' }, autoPause: false, startedByUs: true, created: true },
  clients: [], agents: [], agentCap: 1, sessionCap: 3, model: 'm', charter: 'c', jev: false, team: true, ownership: 'norm', paused: false, humans: [], capReached: false, notes: [],
  opts: parsePlayStart(['--owner', 'Alexa', '--name', 'rl', ...stream]),
});

test('play reload --stream and --no-stream: the option of the next supervisor, beside the other flags; nothing given keeps it', () => {
  assert.deepEqual([parseStreamFlag([]), parseStreamFlag(['--name', 'rl', '--stream']), parseStreamFlag(['--no-stream'])], [undefined, true, false]);
  assert.throws(() => parseStreamFlag(['--stream', '--no-stream']), /contradict/);
  assert.deepEqual(parseCaps(['--stream', '--session-cap', '9']), { sessionCap: 9 }, 'the flag takes no value');
  const off = session(), on = withStream(off, true);
  assert.deepEqual([on.opts!.stream, on.opts!.streamProfile, off.opts!.stream], [true, 'watch', false]);
  assert.equal(withStream(off, undefined), off);
  assert.equal(withStream(on, undefined), on, 'a later reload without the flag keeps the stream');
  assert.equal(withStream(on, false).opts!.stream, false);
  const live = { alive: () => false, goals: {}, spent: 0, grafana: false, online: [] } as never;
  assert.ok(statusLines(on, live).some((l) => /^mode .*, stream on$/.test(l)));
  assert.ok(!statusLines(off, live).some((l) => /stream on/.test(l)));
});

test('the reload command takes the flags; other commands do not', async () => {
  await assert.rejects(playCommand('reload', ['--stream', '--name', 'no-such-session-x']), /no play session named no-such-session-x/);
  await assert.rejects(playCommand('reload', ['--stream', '--no-stream', '--name', 'no-such-session-x']), /contradict/);
  await assert.rejects(playCommand('status', ['--stream', '--name', 'no-such-session-x']), /usage/);
});

test('from the background to the watch profile a client keeps its graphics, so setProfile does not restart it', () => {
  assert.deepEqual(PROFILES.watch.graphics, PROFILES.background.graphics);
  assert.notEqual(PROFILES.watch.window, PROFILES.background.window);
});

function keep(over: Partial<StreamKeeperDeps> = {}) {
  const log: string[] = [], notes: string[] = [], st = { now: 0, control: undefined as { obs: boolean } | undefined, hidden: [] as string[] };
  const k = streamKeeper({
    now: () => st.now, control: async () => st.control, hidden: () => st.hidden,
    start: async () => { log.push('start'); const reused = !!st.control; st.control ??= { obs: true }; return { port: 4470, reused, stop: async () => { log.push(reused ? 'stop of a reused one' : 'stop'); st.control = undefined; } }; },
    tile: () => { log.push('tile'); return 'tile already running (pid 1)'; },
    toWatch: async (n) => { log.push('watch ' + n); st.hidden = st.hidden.filter((x) => x !== n); }, note: (t) => notes.push(t), ...over,
  });
  const look = async () => { st.now += STREAM_LOOK_MS; k.step(); for (let i = 0; i < 40; i++) await Promise.resolve(); };
  return { k, st, log, notes, look };
}

test('streamed after a reload: a control server that runs is reused and never stopped, hidden clients become capturable', async () => {
  const f = keep(); f.st.control = { obs: true }; f.st.hidden = ['mira', 'kit'];
  await f.k.begin();
  assert.deepEqual(f.log, ['tile', 'start', 'watch mira', 'watch kit']);
  assert.match(f.notes.join('\n'), /already runs on port 4470: its layout follows this session\n.*mira, kit: watch profile/);
  await f.k.stop();
  assert.ok(!f.log.some((l) => l.startsWith('stop')), 'not ours: left running');
});

test('the control server and the tile are looked at every half minute, and one that is gone is started again', async () => {
  const f = keep(); f.st.control = { obs: true };
  await f.k.begin(); f.log.length = 0;
  f.st.now += STREAM_LOOK_MS - 1; f.k.step();
  assert.equal(f.log.length, 0, 'not before half a minute');
  f.st.now += 1; f.k.step(); for (let i = 0; i < 40; i++) await Promise.resolve();
  assert.deepEqual(f.log, ['tile'], 'exactly at half a minute; the control server answers and is left alone');
  f.st.control = undefined; f.log.length = 0; await f.look();
  assert.deepEqual(f.log, ['tile', 'start']);
  await f.look();
  assert.equal(f.log.filter((l) => l === 'start').length, 1);
  await f.k.stop();
  assert.equal(f.log.at(-1), 'stop', 'the one started here is stopped here');
  f.log.length = 0; f.st.now += STREAM_LOOK_MS; f.k.step();
  assert.equal(f.log.length, 0, 'after the stop of a hand-over nothing is started');
  await f.k.begin();
  assert.ok(f.log.includes('start'), 'put back after a failed reload');
});

test('our own control server that is slow to answer is not started twice', async () => {
  const f = keep(); await f.k.begin(); f.log.length = 0; f.st.control = undefined;
  await f.look();
  assert.deepEqual(f.log, ['tile']);
});

test('a failure of the stream is a note, said once, and never throws', async () => {
  let up = 0;
  const f = keep({ start: async () => { up++; throw new Error('port 4470 is taken'); }, tile: () => { throw new Error('no log file'); }, toWatch: async () => { throw new Error('bridge does not answer'); } });
  f.st.hidden = ['kit'];
  await f.k.begin();
  for (let i = 0; i < STREAM_PROFILE_TRIES + 3; i++) await f.look();
  assert.ok(up > 3, 'tried again');
  assert.deepEqual(f.notes.map((n) => n.replace(/ \(tried.*/, '')), ['stream: the tile server did not start: no log file', 'stream control server did not start: port 4470 is taken', 'client kit is still hidden from OBS: bridge does not answer']);
});

test('a client that will not change its profile is asked a few times only', async () => {
  let asked = 0;
  const f = keep({ toWatch: async () => { asked++; throw new Error('no'); } }); f.st.hidden = ['kit'];
  await f.k.begin(); for (let i = 0; i < 9; i++) await f.look();
  assert.equal(asked, STREAM_PROFILE_TRIES);
});

test('OBS that is closed is only noted, once, and again when it went away another time', async () => {
  const f = keep(); f.st.control = { obs: false };
  await f.k.begin(); await f.look();
  assert.equal(f.notes.filter((n) => /OBS is closed/.test(n)).length, 1);
  f.st.control = { obs: true }; await f.look(); f.st.control = { obs: false }; await f.look();
  assert.equal(f.notes.filter((n) => /OBS is closed/.test(n)).length, 2);
});

test('a hand-over waits for a look under way, so no control server appears after it', async () => {
  let go: () => void = () => {};
  const f = keep({ control: () => new Promise((r) => { go = () => r(undefined); }) });
  const first = f.k.begin(); await Promise.resolve();
  let stopped = false; const stop = f.k.stop().then(() => { stopped = true; });
  await Promise.resolve(); assert.equal(stopped, false);
  go(); await first; await stop;
  assert.ok(!f.log.includes('start'));
});
