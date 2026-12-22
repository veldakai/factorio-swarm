// Live: the clear_nest tool as an agent calls it: dry run, then a small nest, through the agent's hands.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { clean, setup } from '../../../rig/test/live/nest-fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { nestTool } from '../../src/nest-tool.ts';

const { p, rcon, truth } = await connect();
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
after(async () => { await p.releaseAll().catch(() => {}); await clean(truth).catch(() => {}); p.close(); rcon.close(); });

test('clear_nest tool: dry run reads the map, then the nest is cleared', { timeout: 300_000 }, async () => {
  const at = await setup(truth, 2, 3);
  await new Promise((r) => setTimeout(r, 1500));
  const dry = await nestTool().run(hands, { ...at, max_seconds: 240, dry_run: true });
  console.log('dry', JSON.stringify(dry));
  assert.equal(dry.ok, true);
  assert.equal(dry.spawners, 2);
  assert.equal(dry.worms, 3);
  assert.deepEqual(dry.lacking, []);
  const r = await nestTool().run(hands, { ...at, max_seconds: 240, dry_run: false });
  console.log('run', JSON.stringify(r));
  assert.equal(r.cleared, true, String(r.reason));
});
