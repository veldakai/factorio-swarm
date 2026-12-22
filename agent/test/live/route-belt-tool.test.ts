// Live: the route_belt tool through the tool guard and the guarded hands over the real Player: a waiting chat line stops it before the
// first belt, the next call builds the run round a chest row, and the belts are recorded as this agent's own.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routelive-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const own = new Ownership(dir, 'a1');
const hands = guardHands(Object.assign(p, { looks: new Looks(p) }), { board: new Board(dir), agent: 'a1', own, mode: 'norm' });
let chat = false;
const tool = guardTools(defaultTools({ interrupted: async () => chat }), new Board(dir), 'a1').get('route_belt')!;

await truth('return 1').catch(() => {}); // the first command on a fresh server only warns
const home = await arena(truth);
const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
await truth(`local s = P.surface
  local tiles = {} for x = ${o.x - 25}, ${o.x + 35} do for y = ${o.y - 25}, ${o.y + 25} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
  for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 25}, ${o.y - 25}}, {${o.x + 35}, ${o.y + 25}}}}) do if e.type ~= 'character' then e.destroy() end end
  for y = -4, 4 do s.create_entity{name = 'wooden-chest', position = {${o.x + 10.5}, ${o.y + 0.5} + y}, force = P.force} end
  P.insert{name = 'transport-belt', count = 40} return true`);
await new Promise((r) => setTimeout(r, 1000));

test('through both guards: stopped by a chat line, then built round the chests and owned', async () => {
  const input = { from_x: o.x + 3, from_y: o.y, to_x: o.x + 18, to_y: o.y, end_direction: 'south', undergrounds: false, dry_run: false, reason: '' };
  chat = true;
  const cut = (await callTool(tool, hands, input, { limitMs: 120_000 })).result as any; // the tool's watch runs as in the loop
  assert.deepEqual([cut.ok, cut.interrupted, cut.placed], [true, 'chat', {}], JSON.stringify(cut));
  chat = false;
  const r = await tool.run(hands, input) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.end, r.placed], [{ x: o.x + 18, y: o.y, faces: 'south' }, { 'transport-belt': r.tiles }]);
  assert.equal(await truth(`return P.surface.count_entities_filtered{name = 'transport-belt', area = {{${o.x}, ${o.y - 20}}, {${o.x + 25}, ${o.y + 20}}}}`), r.tiles);
  assert.equal(await truth(`return P.surface.count_entities_filtered{name = 'wooden-chest', position = P.position, radius = 30}`), 9);
  assert.ok(own.owns('transport-belt', { x: o.x + 3.5, y: o.y + 0.5 }));
});
