// Live: ready() after a fresh join. A new world starts with the crash-site cutscene (about 900 ticks) in which the game answers
// no hover; ready() must wait it out and then report ok, and the first hover afterwards must be answered at normal speed.
// Own server and client (never a1, a2 or dev), made here and removed at the end; needs about 2 GB of memory and 2 minutes.
import '../../src/live-guard.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TURN_MS } from '../../src/lab-turns.ts';
import { Player } from '../../src/player.ts';
import { clientDir, serverDir } from '../../src/paths.ts';
import { startServer } from '../../src/server.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const tag = String(process.pid % 10000);
const server = 'rdy-s' + tag, client = 'rdy-c' + tag;
const swarm = (args: string[], timeoutMs: number) => execFileSync(root + 'swarm', args, { cwd: root, timeout: timeoutMs, encoding: 'utf8' });
let p: Player | undefined;
after(() => {
  p?.close();
  for (const a of [['client', 'stop', client], ['server', 'stop', server]]) { try { swarm(a, 60_000); } catch { /* already stopped */ } }
  fs.rmSync(serverDir(server), { recursive: true, force: true });
  fs.rmSync(clientDir(client), { recursive: true, force: true });
});

// The server may wait for its turn: startServer counts its own limit (60 s) from the moment the server runs.
before(async () => {
  swarm(['server', 'create', server, '--seed', '111730', '--no-auto-pause'], 200_000);
  await startServer(server, false);
}, { timeout: TURN_MS + 300_000 });

test('a client that joined a fresh world is ready within 60 s, and then the game answers a hover at normal speed', { timeout: 300_000 }, async () => {
  swarm(['client', 'start', client, '--server', server], 100_000);
  p = await Player.connect(clientDir(client) + '/bridge.sock', client);
  const t0 = Date.now();
  const up = await p.ready(60_000);
  assert.ok(up.ok, up.ok ? '' : up.reason);
  assert.ok(Date.now() - t0 < 60_000);
  const cands = (await p.nearby(7, { limit: 30 })).filter((e) => e.type !== 'character');
  assert.ok(cands.length > 0, 'nothing in view to hover');
  const views = await p.view();
  let answered = false;
  for (const e of cands) {
    const s = p.toScreen(e.position, views);
    if (!p.onScreen(s)) continue;
    const tick0 = (await p.self()).tick;
    await p.moveMouse(s);
    const end = Date.now() + 3000;
    for (; Date.now() < end;) {
      const x = await p.self();
      if (x.selected?.name === e.name) { answered = x.tick - tick0 <= 10; break; }
      if (x.tick - tick0 > 10) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    if (answered) break;
  }
  assert.ok(answered, 'no entity in view selected within 10 ticks after ready() said ok');
});
