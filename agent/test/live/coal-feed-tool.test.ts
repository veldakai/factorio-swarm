// Live: the build_coal_feed tool through the tool guard and the guarded hands over the real Player: the bill, a chat line that stops it
// before the first piece, then a small feed (2 drills, coal 25 tiles away) that brings coal into the boiler; the pieces are this agent's own.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedlive-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const own = new Ownership(dir, 'a1');
const hands = guardHands(Object.assign(p, { looks: new Looks(p) }), { board: new Board(dir), agent: 'a1', own, mode: 'norm' });
let chat = false;
const tool = guardTools(defaultTools({ interrupted: async () => chat }), new Board(dir), 'a1').get('build_coal_feed')!;

await truth('return 1').catch(() => {});
const home = await arena(truth);
const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
await truth(`local s = P.surface
  s.request_to_generate_chunks({${o.x + 20}, ${o.y}}, 3) s.force_generate_chunk_requests() P.force.chart(s, {{${o.x - 40}, ${o.y - 60}}, {${o.x + 90}, ${o.y + 60}}})
  for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 30}, ${o.y - 45}}, {${o.x + 100}, ${o.y + 45}}}}) do if e.type ~= 'character' then e.destroy() end end
  local tiles = {} for x = ${o.x - 30}, ${o.x + 100} do for y = ${o.y - 45}, ${o.y + 45} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
  for x = -5, 5 do for y = -5, 5 do s.create_entity{name = 'coal', position = {${o.x + 30.5} + x, ${o.y + 0.5} + y}, amount = 1000} end end
  s.create_entity{name = 'boiler', position = {${o.x + 5.5}, ${o.y - 6}}, direction = 0, force = P.force}
  return true`);
await new Promise((r) => setTimeout(r, 1200));

test('through both guards: the bill, stopped by a chat line, then built, owned, and coal in the boiler (RCON)', { timeout: 500_000 }, async (t) => {
  const run = (more: object = {}) => callTool(tool, hands, { x: o.x + 5.5, y: o.y - 6, patch: 'nearest', drills: 2, dry_run: false, reason: '', ...more }, { limitMs: 390_000 }).then((c) => c.result as any); // the tool's watch runs as in the loop
  const dry = await run({ dry_run: true });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual([dry.dry_run, dry.missing], [true, dry.needs]);
  await truth(`${Object.entries(dry.needs).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')} return true`);
  await new Promise((r) => setTimeout(r, 800));
  chat = true;
  const cut = await run();
  assert.deepEqual([cut.ok, cut.interrupted, cut.placed], [true, 'chat', {}], JSON.stringify(cut));
  chat = false;
  const r = await run();
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  t.diagnostic(JSON.stringify(r));
  const [x, y] = r.drills_at.split(',').map(Number);
  assert.ok(own.owns('burner-mining-drill', { x, y }), 'recorded as its own');
  assert.ok(await truth("return P.surface.find_entities_filtered{name = 'boiler', force = P.force}[1].get_fuel_inventory().get_item_count('coal')") > 0);
});
