// Live: a client with the map open (a human, or an agent stopped mid look_map) is put right at the start of a run, and a stopped run leaves
// the client in the plain game view. A scripted model (no network, no spend). Run against your own server and client:
//   FSWARM_SOCK=runtime/clients/ch1/bridge.sock FSWARM_PLAYER=ch1 FSWARM_RCON=127.0.0.1:RCONPORT FSWARM_RCON_PASS=... FSWARM_LIVE=1 node --test agent/test/live/clean-handover.test.ts
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import { spawn, type ChildProcess } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from '../../../rig/test/live/fixture.ts';
import { executeRun, connectPlayer, type Connection } from '../../src/run.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const { p, rcon, truth } = await connect();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-live-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeMap().catch(() => {}); p.close(); rcon.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
for (let i = 0; i < 3; i++) { try { await truth('return true'); break; } catch { await sleep(500); } }
await arena(truth);
const agentDir = path.join(tmp, 'agents', env.player);
const deps = (model: any, connectFn: () => Promise<Connection>, extra: object = {}) => ({ model, run: 'live', tracesDir: path.join(tmp, 'traces'), spendFile: path.join(agentDir, 'spend.json'), lockFile: path.join(agentDir, 'run.lock'), agentDir, connect: connectFn, ...extra });

test('start with the map open: the run closes it, reaches its first step in the game view', async () => {
  assert.equal((await p.openMap()).ok, true);
  assert.notEqual((await p.view()).render_mode, 'game');
  const t0 = Date.now();
  let viewAtFirstStep = '', secondsToStep = 0;
  const model = new ScriptedModel([async () => { viewAtFirstStep = (await p.view()).render_mode; secondsToStep = (Date.now() - t0) / 1000; return say('looked') as any; }]);
  const out = await executeRun({ agent: env.player, goal: 'say hello', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 3, owners: [] }, deps(model, () => connectPlayer(env.player, env.sock)) as any);
  console.log(`# clean-handover live: map open at start, first model step after ${secondsToStep} s, view ${viewAtFirstStep}`);
  assert.match(out[0], /^done/);
  assert.equal(viewAtFirstStep, 'game');
});

test('SIGTERM-style stop in the middle of look_map: the view is the game and no key is held, within a few seconds', async () => {
  await arena(truth);
  const charters = path.join(tmp, 'charters');
  fs.mkdirSync(charters);
  fs.writeFileSync(path.join(charters, 'handover.json'), JSON.stringify({ name: 'handover', version: 1, text: 'x', profile: {}, goals: [{ id: 'g', title: 'a drill holds fuel', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } }] }));
  const here = await p.self();
  const far = { x1: here.position.x + 580, y1: here.position.y + 580, x2: here.position.x + 600, y2: here.position.y + 600 };
  const model = new ScriptedModel([calls([['look_map', { ...far, refresh: true }]]), calls([['look_map', { ...far, refresh: true }]]), say('x') as any]);
  let conn: Connection | undefined;
  const ctl = new AbortController();
  const running = executeRun({ agent: env.player, charter: 'handover', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 6, owners: [] },
    deps(model, async () => (conn = await connectPlayer(env.player, env.sock)), { signal: ctl.signal, chartersDir: charters }) as any);
  let sawMap = 0;
  for (let t0 = Date.now(); Date.now() - t0 < 60_000 && !sawMap; await sleep(100)) if ((await p.view()).render_mode !== 'game') sawMap = Date.now();
  assert.ok(sawMap, 'look_map opened the map');
  await sleep(1500); // mid-pan
  assert.notEqual((await p.view()).render_mode, 'game', 'the tool is still in flight with the map open');
  const t1 = Date.now();
  ctl.abort(new Error('SIGTERM'));
  await running;
  const seconds = (Date.now() - t1) / 1000;
  let v = await p.view(), s = await p.self();
  for (let i = 0; i < 6 && v.render_mode !== 'game'; i++) { await sleep(500); v = await p.view(); }
  console.log(`# clean-handover live: stop mid look_map, run ended ${seconds} s after the signal, view ${v.render_mode}, opened ${s.opened}, held ${JSON.stringify([...(conn!.hands as any).heldKeys, ...(conn!.hands as any).heldButtons])}`);
  assert.equal(v.render_mode, 'game');
  assert.equal(s.opened, 'none');
  assert.equal(s.walking.walking, false);
  assert.deepEqual([...(conn!.hands as any).heldKeys, ...(conn!.hands as any).heldButtons], []);
  assert.ok(seconds < 8, `${seconds} s`);
});

// A REAL process, as the play supervisor starts it (buildAgentArgs): SIGTERM at three different moments. Needs the real model (cap 0.05 USD per hour,
// a few steps): runs only with FSWARM_REAL_PROCESS=1. Traces go to the shared runtime/traces.
const root = path.resolve(import.meta.dirname, '../../..');
const traces = process.env.FSWARM_TRACES ?? path.join(root, 'runtime', 'traces');
const startAgent = () => spawn(path.join(root, 'swarm'), ['agent', 'run', env.player, '--charter', 'burner-city', '--stay', '--model', 'claude-haiku-5-5', '--cap', '0.05', '--max-steps', '12'],
  { cwd: root, env: { ...process.env, ANTHROPIC_PROFILE: 'swarm' }, stdio: ['ignore', 'pipe', 'pipe'] });
const exited = (c: ChildProcess, ms: number) => new Promise<{ code: number | null; signal: string | null; seconds: number }>((res, rej) => {
  const t0 = Date.now();
  const t = setTimeout(() => { c.kill('SIGKILL'); rej(new Error('did not exit')); }, ms);
  c.on('exit', (code, signal) => { clearTimeout(t); res({ code, signal, seconds: (Date.now() - t0) / 1000 }); });
});
const traceLines = (since: number): number => { // lines in this agent's trace files created since the time given
  let n = 0;
  for (const d of fs.existsSync(traces) ? fs.readdirSync(traces) : []) { const f = path.join(traces, d, env.player + '.jsonl'); if (fs.existsSync(f) && fs.statSync(f).birthtimeMs >= since) n += fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length; }
  return n;
};
const neutralNow = async () => { const v = await p.view(), s = await p.self(); return { view: v.render_mode, opened: s.opened, walking: s.walking.walking }; };

for (const [round, moment] of [['map', 'the map is open (look_map)'], ['walk', 'the character is walking'], ['any', '2 s after the first trace line']] as const) {
  test(`real process, SIGTERM when ${moment}: view game, nothing open, no key held at 1 s and 3 s; the next process reaches its first step within 20 s`, { skip: process.env.FSWARM_REAL_PROCESS !== '1', timeout: 180_000 }, async () => {
    await p.closeMap().catch(() => {}); await p.closeGui().catch(() => {}); await p.releaseAll().catch(() => {});
    const t0 = Date.now();
    const child = startAgent();
    let out = ''; child.stdout!.on('data', (d) => { out += d; }); child.stderr!.on('data', (d) => { out += d; });
    let hit = 0, firstLine = 0;
    for (; Date.now() - t0 < 100_000 && !hit && child.exitCode === null; await sleep(150)) {
      if (!firstLine && traceLines(t0 - 1000) > 0) firstLine = Date.now();
      if (round === 'map') { if ((await p.view()).render_mode !== 'game') hit = Date.now(); }
      else if (round === 'walk') { if ((await p.self()).walking.walking) hit = Date.now(); }
      else if (firstLine && Date.now() - firstLine > 2000) hit = Date.now();
    }
    assert.ok(hit, `the moment came (${out.slice(-300)})`);
    child.kill('SIGTERM');
    const ex = await exited(child, 30_000);
    const exitedAt = Date.now();
    await sleep(1000 - (Date.now() - exitedAt));
    const at1 = await neutralNow();
    await sleep(2000);
    const at3 = await neutralNow();
    console.log(`# real process ${round}: signalled ${((hit - t0) / 1000).toFixed(1)} s after start, exit code ${ex.code} ${ex.signal ?? ''} after ${ex.seconds} s; at 1 s ${JSON.stringify(at1)}, at 3 s ${JSON.stringify(at3)}`);
    for (const x of [at1, at3]) { assert.equal(x.view, 'game'); assert.equal(x.opened, 'none'); assert.equal(x.walking, false); }
    // a player's keys are held by the client only while the process holds them: walking false and view game show none is held
    const t1 = Date.now();
    const next = startAgent();
    next.stdout!.on('data', () => {}); next.stderr!.on('data', () => {});
    let seconds = -1;
    for (; Date.now() - t1 < 20_000; await sleep(200)) if (traceLines(t1 - 1000) > 0) { seconds = (Date.now() - t1) / 1000; break; }
    next.kill('SIGTERM');
    await exited(next, 30_000).catch(() => {});
    console.log(`# real process ${round}: next process first trace line after ${seconds} s`);
    assert.ok(seconds >= 0, 'the next process reached its first step within 20 s');
  });
}
