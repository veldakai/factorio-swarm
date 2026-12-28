// Live: the route_pipe tool behind the board guard lays a short pipe, and look_at reads it (server and client as for the other live tests).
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
import { defaultTools } from '../../src/tools.ts';
import { callTool } from '../../src/loop.ts';

const ctx = await connect();
const { p, truth } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-pipe-'));
after(async () => { await p.releaseAll().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
await truth('return 1').catch(() => {});

test('route_pipe lays 30 tiles through the guarded hands', async () => {
  const home = await arena(truth, { x: 0, y: 140 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 5}, ${o.y - 8}}, {${o.x + 40}, ${o.y + 8}}}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 5}, ${o.x + 40} do for y = ${o.y - 8}, ${o.y + 8} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    P.force.chart(s, {{${o.x - 40}, ${o.y - 40}}, {${o.x + 70}, ${o.y + 40}}})
    P.insert{name = 'pipe', count = 20} P.insert{name = 'pipe-to-ground', count = 10} return true`);
  await new Promise((r) => setTimeout(r, 1500));
  const tool = guardTools(defaultTools({ interrupted: async () => false }), new Board(dir), p.name).get('route_pipe')!;
  const r = await callTool(tool, hands, { from_x: o.x + 2.5, from_y: o.y + 0.5, to_x: o.x + 32.5, to_y: o.y + 0.5, fluid: '', dry_run: false }, { limitMs: 200_000 });
  assert.equal(r.result.ok, true, JSON.stringify(r.result));
  const n = await truth(`return #P.surface.find_entities_filtered{name = {'pipe', 'pipe-to-ground'}, area = {{${o.x}, ${o.y}}, {${o.x + 34}, ${o.y + 1}}}}`);
  assert.equal(n, Object.values(r.result.needs as Record<string, number>).reduce((a, b) => a + b, 0));
});
