// Live: a chat line interrupts a long gather. A scripted model calls gather for 60 ore (about 2 minutes by hand); 20 s in, the
// operator side says a line (RCON plain text is chat from "<server>", as a second player would). The test measures the seconds from
// that line to the end of the routine. No credentials: the chat-line reflex is a stub. Run against your own server and client:
//   FSWARM_SOCK=runtime/clients/ci1/bridge.sock FSWARM_PLAYER=ci1 FSWARM_RCON=127.0.0.1:PORT FSWARM_RCON_PASS=... FSWARM_LIVE=1 node --test agent/test/live/chat-interrupt.test.ts
// Needs a peaceful map with iron ore (swarm server create --map-gen-settings eval/maps/eval-gen.json ...).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import type { ReflexReply, ReflexRequest } from '../../src/reflex.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ctx = await connect();
const { p, rcon, truth } = ctx;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'interrupt-live-'));
after(() => { p.close(); rcon.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const agentDir = path.join(tmp, 'agents', env.player);
const stubReflex = { id: 'claude-haiku-5-5', async complete(r: ReflexRequest): Promise<ReflexReply> {
  return { text: JSON.stringify({ kind: 'question', addressed_to: 'me', confidence: 0.9 }), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' };
} };

// The first RCON command on a fresh server can fail once (achievements warning): absorb it.
for (let i = 0; i < 3; i++) { try { await truth('return true'); break; } catch { await sleep(500); } }

test('a chat line ends a long gather within a few seconds, ok with what it has and interrupted chat', async () => {
  const ore = await truth(`local e = P.surface.find_entities_filtered{name = 'iron-ore', position = {0, 0}, radius = 400, limit = 1}[1] return e and e.position`);
  assert.ok(ore, 'iron ore on the map');
  await truth(`P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    P.teleport(P.surface.find_non_colliding_position('character', {${ore.x}, ${ore.y}}, 60, 1) or {${ore.x}, ${ore.y}}) return true`);
  await sleep(1500);
  const old = await p.heard();
  const heardUntil = old.length ? Math.max(...old.map((l) => l.tick)) : -1;
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'rulebook.json'), JSON.stringify({ heardUntil, rules: [] }));
  const t = { start: 0, chat: 0, released: 0, nextCall: 0, started: 0 };
  const hands = Object.assign(p, { looks: new Looks(p) });
  const release = p.releaseAll.bind(p);
  p.releaseAll = async () => { t.released = Date.now(); return release(); };
  const model = new ScriptedModel([
    calls([['gather', { resource: 'iron-ore', count: 60, max_seconds: 180 }]]),
    (_req) => { t.nextCall = Date.now(); return { content: [{ type: 'text', text: 'ok' }], stopReason: 'end_turn', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-sonnet-5-5' } as any; },
  ]);
  const running = executeRun({ agent: env.player, goal: 'gather iron', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 6, owners: [] },
    { model, run: 'live', tracesDir: path.join(tmp, 'traces'), spendFile: path.join(agentDir, 'spend.json'), lockFile: path.join(agentDir, 'run.lock'), agentDir, reflexProvider: stubReflex as any,
      connect: async () => ({ hands, close: () => {}, heard: (s: number) => p.heard(s) }) });
  t.start = Date.now();
  await sleep(20000);
  t.chat = Date.now();
  await rcon.command(`${env.player}, please stop and tell me how much iron you have`);
  const out = await running;
  assert.match(out[0], /^done/);
  const secondsToEnd = (t.released - t.chat) / 1000, secondsToModel = (t.nextCall - t.chat) / 1000;
  console.log(`# chat-interrupt live: gather ended ${secondsToEnd} s after the chat line; the model saw it ${secondsToModel} s after`);
  const result = JSON.stringify(model.requests[1].messages);
  assert.match(result, /interrupted/);
  assert.match(result, /please stop and tell me/); // the line is in the same prompt as the partial result
  assert.ok(secondsToEnd < 12, `gather ended ${secondsToEnd} s after the line`);
  const got = await truth("return P.get_main_inventory().get_item_count('iron-ore')");
  assert.ok(got > 0 && got < 60, `partial gain ${got}`);
});
