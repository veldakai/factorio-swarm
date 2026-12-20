// Live: a client with the map open (a human, or an agent stopped mid look_map) is put right at the start of a run, and a stopped run leaves
// the client in the plain game view. A scripted model (no network, no spend). Run against your own server and client:
//   FSWARM_SOCK=runtime/clients/ch1/bridge.sock FSWARM_PLAYER=ch1 FSWARM_RCON=127.0.0.1:RCONPORT FSWARM_RCON_PASS=... node --test agent/test/live/clean-handover.test.ts
import { test, after } from 'node:test';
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
