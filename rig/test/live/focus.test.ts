// Focus guard: starting and stopping an agent client must never make the game the front app
// (the one with keyboard focus). Starts its own client; needs a running server and a window server.
// Env: FSWARM_FOCUS_SERVER (default dev), FSWARM_FOCUS_CLIENT (default focus1).
// A steal can only happen while the app this test was started from (Terminal, an editor) is in front,
// so run it from a terminal you are looking at; the test says which app was in front.
import '../../src/live-guard.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { startClient, stopClient } from '../../src/client.ts';
import { loadServer } from '../../src/server.ts';

const server = process.env.FSWARM_FOCUS_SERVER ?? 'dev';
const agent = process.env.FSWARM_FOCUS_CLIENT ?? 'focus1';

const front = () =>
  new Promise<string>((resolve) =>
    execFile('/bin/sh', ['-c', 'lsappinfo info -only name "$(lsappinfo front)"'], { timeout: 2000 }, (e, out) =>
      resolve(e ? '' : (/^"([^"]*)"/.exec(out.trim())?.[1] ?? ''))));

function windowServer(): boolean {
  try {
    return execFileSync('launchctl', ['managername'], { encoding: 'utf8', timeout: 2000 }).trim() === 'Aqua' && /ASN:/.test(execFileSync('lsappinfo', ['front'], { encoding: 'utf8', timeout: 2000 }));
  } catch {
    return false;
  }
}

test('client start and stop never make the game the front app', { timeout: 240_000, skip: windowServer() ? false : 'no window server in this session (lsappinfo front has no answer)' }, async (t) => {
  const s = loadServer(server);
  const seen: { at: number; app: string }[] = [];
  let watching = true;
  const watch = (async () => {
    while (watching) {
      const app = await front();
      if (app && seen.at(-1)?.app !== app) seen.push({ at: Date.now(), app });
      await new Promise((r) => setTimeout(r, 30));
    }
  })();
  try {
    await startClient(agent, `127.0.0.1:${s.port}`, { size: '1280x720', attached: false });
    await new Promise((r) => setTimeout(r, 3000));
  } finally {
    await stopClient(agent);
    await new Promise((r) => setTimeout(r, 2000));
    watching = false;
    await watch;
  }
  t.diagnostic(`front apps seen: ${seen.map((x) => x.app).join(' -> ')}`);
  assert.ok(!seen.some((x) => /factorio/i.test(x.app)), `the game became the front app: ${JSON.stringify(seen)}`);
});
