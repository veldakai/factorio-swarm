// Live: build_mine on a narrow iron patch with 14 drills (two belts joined by a splitter). Afterwards every drill works and both lanes of
// the output tile carry ore. The patch and the power source are fixtures (RCON).
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';
import { buildMine, type MineOptions } from '../../src/routines/mine.ts';
import { lanesAt } from '../../src/routines/smelter.ts';
import { Looks } from '../../src/looks.ts';

const ctx = await connect();
const { p, truth } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));
// A fresh server answers the first command with an achievements warning and no result: ask until it answers.
for (let i = 0; ; i++) if (await truth('return true').then(() => true, (e) => { if (i >= 4) throw e; return false; })) break;
const short = (r: object) => JSON.stringify({ ...r, built: undefined });

test('14 drills on a narrow patch: powered, ore on both lanes of the output tile; a second call only looks', async (t) => {
  const o = { x: 300, y: 200 };
  // Flat grass, a patch 12 x 24, a powered substation-free grid: an energy interface and a pole west of where the mine's poles stand.
  await truth(`local s = P.surface s.peaceful_mode = true s.request_to_generate_chunks({${o.x}, ${o.y}}, 3) s.force_generate_chunk_requests()
    local box = {{${o.x - 50}, ${o.y - 50}}, {${o.x + 50}, ${o.y + 50}}}
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 50}, ${o.x + 50} do for y = ${o.y - 50}, ${o.y + 50} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    for x = ${o.x - 6}, ${o.x + 5} do for y = ${o.y - 12}, ${o.y + 11} do s.create_entity{name = 'iron-ore', position = {x + 0.5, y + 0.5}, amount = 5000} end end
    -- trees and a rock on the patch, as a forest edge has them
    for x = -6, 5, 2 do for y = -12, 11, 2 do s.create_entity{name = 'tree-01', position = {${o.x} + x + 0.5 + (y % 4) / 4, ${o.y} + y + 0.5}} end end
    s.create_entity{name = 'big-rock', position = {${o.x} + 2, ${o.y} + 2}}
    P.teleport({${o.x - 16}, ${o.y}}) P.force.chart(s, box)
    for n, c in pairs{['electric-mining-drill'] = 14, ['transport-belt'] = 120, ['underground-belt'] = 4, splitter = 2, ['small-electric-pole'] = 20} do P.insert{name = n, count = c} end
    return true`);
  await settle(1500);
  const want: MineOptions = { ore: 'iron-ore', at: { x: o.x, y: o.y }, side: 'east', drills: 14 };
  const dry = await buildMine(hands, { ...want, dryRun: true });
  assert.ok(dry.ok, short(dry));
  t.diagnostic('dry run: ' + short(dry));
  assert.ok(dry.oreTotal! > 0 && dry.hours! > 0, short(dry)); // amounts were read by hovering
  const r = await buildMine(hands, want);
  t.diagnostic(short(r));
  assert.ok(r.ok, short(r));
  assert.equal(r.drills, 14);
  // Power: a source joined to the westmost pole, by fixture (the tool leaves connecting to the player).
  await truth(`local s, f = P.surface, P.force
    local west for _, e in ipairs(s.find_entities_filtered{name = 'small-electric-pole', area = {{${o.x - 50}, ${o.y - 50}}, {${o.x + 50}, ${o.y + 50}}}}) do if not west or e.position.x < west.position.x then west = e end end
    s.create_entity{name = 'small-electric-pole', position = {west.position.x - 5, west.position.y}, force = f}
    s.create_entity{name = 'electric-energy-interface', position = {west.position.x - 7, west.position.y}, force = f} return true`);
  await settle(20_000);
  const again = await buildMine(hands, want);
  t.diagnostic(short(again));
  assert.ok(again.ok, short(again));
  assert.equal(Object.keys(again.placed).length, 0);
  assert.equal(again.already, r.built.length);
  assert.deepEqual(again.check!.wrong, [], short(again)); // the output is a dead end: full drills wait for space
  assert.equal((again.check!.status.working ?? 0) + (again.check!.status.waiting_for_space_in_destination ?? 0), 14, short(again));
  const lanes = (await lanesAt(hands, [again.output!.position]))[0];
  assert.ok(lanes.left.includes('iron-ore') && lanes.right.includes('iron-ore'), JSON.stringify(lanes));
});
