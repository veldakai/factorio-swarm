// Live: regressions for the hand and sense defects the seed study found (docs/environment.md, hands).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import * as senses from '../../src/senses.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.closeGui().catch(() => {}); await p.closeMap().catch(() => {}); p.close(); ctx.rcon.close(); });
await arena(truth);

test('senses do not throw while the character is missing; ready() says why, then succeeds', async () => {
  // A client that has just joined has no character. The server can take it away the same way (spectator).
  await truth('storage.test_char = P.character P.set_controller{type = defines.controllers.spectator} return true');
  try {
    await p.until(() => senses.self(p.bridge, p.name).then((s) => s.reach, () => 'threw'), (r) => r !== 'threw' && r === null, 3000);
    const s = await p.self(); // used to throw "senses: lua: No manual crafter."
    assert.equal(s.reach, null);
    assert.equal(s.health, null);
    assert.deepEqual(s.crafting, []);
    const r = await p.ready(1200);
    assert.ok(!r.ok);
    assert.match((r as { reason: string }).reason, /not ready after .*character has not appeared/);
  } finally {
    await truth('P.set_controller{type = defines.controllers.character, character = storage.test_char} return true');
  }
  const r = await p.ready(10_000);
  assert.ok(r.ok, JSON.stringify(r));
});
