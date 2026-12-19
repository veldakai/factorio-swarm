// Live soak (2 min, opt-in with FSWARM_SOAK=1): self + nearby at ~20 Hz while walking back and
// forth must not desync the client (still connected, server tick advancing, no errors).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';

test('20 Hz reads while walking for 2 minutes', { skip: !process.env.FSWARM_SOAK, timeout: 180000 }, async () => {
  const ctx = await connect();
  const { p, truth } = ctx;
  try {
    const home = await arena(truth);
    const tick0 = await truth('return game.tick');
    const start = Date.now(), dur = 120000;
    let n = 0, errs = 0;
    const reader = (async () => {
      while (Date.now() - start < dur) {
        const t = Date.now();
        try { await p.self(); await p.nearby(32, { limit: 200 }); } catch { errs++; }
        n++;
        await new Promise((r) => setTimeout(r, Math.max(0, 50 - (Date.now() - t))));
      }
    })();
    const a = { x: home.x + 10, y: home.y }, b = { x: home.x - 10, y: home.y };
    for (let i = 0; Date.now() - start < dur; i++) await p.walkTo(i % 2 ? a : b, 0.5);
    await reader;
    assert.equal(errs, 0);
    assert.ok(n / (dur / 1000) > 15, `rate ${n / (dur / 1000)} Hz`);
    assert.equal(await truth('return P.connected'), true);
    assert.ok((await truth('return game.tick')) - tick0 > 60 * 100);
    assert.ok(close((await p.self()).position, await truth('return P.position')));
  } finally {
    p.close();
    ctx.rcon.close();
  }
  function close(a: any, b: any) { return Math.hypot(a.x - b.x, a.y - b.y) < 0.5; }
});
