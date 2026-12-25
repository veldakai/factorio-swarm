// Live: build_mine with move_empty through the tool guard and the guarded hands over the real Player: four drills on the mined-out edge of a
// field are listed by the dry run, moved by the same call, and remembered as the agent's own.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from '../../../rig/test/live/fixture.ts';
import { noteDug } from '../../../rig/src/dry-drills.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'movelive-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const own = new Ownership(dir, 'a1'), looks = new Looks(p);
const hands = guardHands(Object.assign(p, { looks }), { board: new Board(dir), agent: 'a1', own, mode: 'norm' });
const tool = guardTools(defaultTools(), new Board(dir), 'a1').get('build_mine')!;
const O = { x: 1200, y: 300 };
await truth(`local s, f = game.surfaces.nauvis, P.force s.peaceful_mode = true s.request_to_generate_chunks({${O.x}, ${O.y}}, 3) s.force_generate_chunk_requests()
  local box = {{${O.x - 60}, ${O.y - 60}}, {${O.x + 60}, ${O.y + 40}}}
  P.opened = nil P.clear_cursor() P.get_main_inventory().clear() P.teleport({${O.x}, ${O.y + 12}}, s)
  local tiles = {} for x = ${O.x - 60}, ${O.x + 60} do for y = ${O.y - 60}, ${O.y + 40} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
  for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
  for x = -6, -1 do s.create_entity{name = 'transport-belt', position = {${O.x} + x + 0.5, ${O.y} + 0.5}, direction = 4, force = f} end
  s.create_entity{name = 'fast-inserter', position = {${O.x} + 0.5, ${O.y} + 0.5}, direction = 12, force = f}
  s.create_entity{name = 'steel-chest', position = {${O.x} + 1.5, ${O.y} + 0.5}, force = f}
  for _, x in ipairs{-4.5, -1.5} do for _, k in ipairs{-1, 1} do s.create_entity{name = 'electric-mining-drill', position = {${O.x} + x, ${O.y} + 0.5 + 2 * k}, direction = k < 0 and 8 or 0, force = f} end end
  for _, q in ipairs{{-6.5, -3.5}, {0.5, -3.5}, {0.5, 4.5}, {-6.5, 4.5}} do s.create_entity{name = 'medium-electric-pole', position = {${O.x} + q[1], ${O.y} + q[2]}, force = f} end
  s.create_entity{name = 'electric-energy-interface', position = {${O.x} + 4, ${O.y} - 3}, force = f}
  for x = -20, 10 do for y = -30, -9 do s.create_entity{name = 'coal', position = {${O.x} + x + 0.5, ${O.y} + y + 0.5}, amount = 3000} end end
  f.chart(s, box) P.insert{name = 'transport-belt', count = 100} P.insert{name = 'medium-electric-pole', count = 20} return true`);
await new Promise((r) => setTimeout(r, 3000));
noteDug(looks.memory, [-4.5, -1.5].flatMap((x) => [-1, 1].map((k) => ({ x: O.x + x, y: O.y + 0.5 + 2 * k, ore: 'coal' }))), { tick: 0, wall: 0 }); // as this agent saw them dig

test('through both guards: the dry run lists the places, the same call moves the drills, they are its own', { timeout: 200_000 }, async (t) => {
  const input = { ore: 'coal', x: O.x - 3, y: O.y, output_side: 'south', drills: 4, move_empty: true, dry_run: true, reason: '' };
  const dry = await tool.run(hands, input) as any;
  t.diagnostic(JSON.stringify(dry));
  assert.ok(dry.ok && dry.dry_run && !dry.missing, JSON.stringify(dry));
  assert.equal(dry.drills.length, 4);
  const r = await tool.run(hands, { ...input, dry_run: false }) as any;
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.status, { working: 4 });
  for (const d of dry.drills) { const [x, y] = d.at.split(', ').map(Number); assert.ok(own.owns('electric-mining-drill', { x, y }), d.at); }
  await truth('game.force_crc() return true');
  await new Promise((q) => setTimeout(q, 6000));
  assert.equal(await truth('return P.connected'), true, 'the client left the game');
});
