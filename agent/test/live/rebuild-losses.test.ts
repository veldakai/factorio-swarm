// Live: a small line is built with build_plan, destroyed as by biters (RCON, so the alerts are raised), and rebuild_losses
// brings it back as it stood, from what its builder knew. Env as rig/test/live/fixture.ts.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { buildPlan, type PlanEntry } from '../../../rig/src/routines/build-plan.ts';
import { DIR_NUM } from '../../../rig/src/build.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readLosses } from '../../../rig/src/losses.ts';
import { Board } from '../../src/board.ts';
import { lossTracker, QUIET_MS } from '../../src/losses.ts';
import { HIT_MS, rebuildTool } from '../../src/rebuild.ts';

const ctx = await connect();
const { p, truth } = ctx;
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebuild-live-'));
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const settle = (ms = 1000) => new Promise((r) => setTimeout(r, ms));

const PLAN: PlanEntry[] = [
  { name: 'transport-belt', x: 2.5, y: 2.5, direction: 'east' }, { name: 'transport-belt', x: 3.5, y: 2.5, direction: 'south' }, // a corner
  { name: 'transport-belt', x: 3.5, y: 3.5, direction: 'south' },
  { name: 'underground-belt', x: 3.5, y: 4.5, direction: 'south', underground: 'input' }, { name: 'underground-belt', x: 3.5, y: 7.5, direction: 'south', underground: 'output' },
  { name: 'transport-belt', x: 3.5, y: 8.5, direction: 'south' },
  { name: 'inserter', x: 4.5, y: 2.5, direction: 'west' }, { name: 'assembling-machine-1', x: 6.5, y: 2.5, recipe: 'iron-gear-wheel' }, { name: 'inserter', x: 8.5, y: 2.5, direction: 'west' },
];

test('destroyed and rebuilt: direction, underground ends and recipe as before, and the belt carries again', async (t) => {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  const area = `{{${o.x - 20}, ${o.y - 20}}, {${o.x + 20}, ${o.y + 20}}}`;
  await truth(`local s = P.surface
    P.force.chart(s, ${area}) P.force.technologies['automation'].researched = true P.force.technologies['electronics'].researched = true
    for _, e in ipairs(s.find_entities_filtered{area = ${area}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 20}, ${o.x + 20} do for y = ${o.y - 20}, ${o.y + 20} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    P.insert{name = 'transport-belt', count = 8} P.insert{name = 'underground-belt', count = 4} P.insert{name = 'inserter', count = 4} P.insert{name = 'assembling-machine-1', count = 2}
    return true`);
  await settle(1500);
  const state = (): Promise<string[]> => truth(`local r = {} for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, force = P.force}) do
    if e.type ~= 'character' then local rc = e.type == 'assembling-machine' and e.get_recipe()
      r[#r + 1] = e.name .. '@' .. e.position.x .. ',' .. e.position.y .. ',' .. e.direction .. (e.type == 'underground-belt' and ',' .. e.belt_to_ground_type or '') .. (rc and ',' .. rc.name or '') end end
    return #r > 0 and r or {'nothing'}`).then((l: string[]) => l.sort());
  const wanted = PLAN.map((e) => `${e.name}@${o.x + e.x},${o.y + e.y},${DIR_NUM[e.direction ?? 'north']}${e.underground ? ',' + e.underground : ''}${e.recipe ? ',' + e.recipe : ''}`).sort();

  const built = await buildPlan(hands, { entities: PLAN, anchor: o });
  assert.ok(built.ok, JSON.stringify(built));
  assert.deepEqual(await state(), wanted);
  // the recipe is changed by hand: the new one is what comes back
  const at = { x: o.x + 6.5, y: o.y + 2.5 };
  await p.walkTo({ x: at.x, y: at.y + 4 });
  const set = await looks.setRecipe({ name: 'assembling-machine-1', position: at }, 'copper-cable');
  assert.ok(set.ok, JSON.stringify(set));
  const changed = wanted.map((w) => w.replace(/,iron-gear-wheel$/, ',copper-cable'));
  assert.deepEqual(await state(), changed.slice().sort());

  let ahead = 0;
  const board = new Board(dir, { now: () => Date.now() + ahead });
  const tracker = lossTracker({ board, agent: p.name, memory: looks.memory, read: (l) => readLosses(p.bridge, p.name, l), now: () => Date.now() + ahead });
  await tracker.scan(); // what was built goes into the team's store
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{area = ${area}, force = P.force}) do if e.type ~= 'character' then e.die('enemy') end end return true`);
  await settle(1500);
  assert.deepEqual(await state(), ['nothing']);
  ahead += 6000;
  await tracker.scan();
  const open = await board.losses(p.name, (b) => b.list.filter((l) => !l.done));
  assert.equal(open.length, PLAN.length, JSON.stringify(open));

  ahead += QUIET_MS;
  // somebody puts the last belt back facing another way: it stays so and its loss is done
  await truth(`P.surface.create_entity{name = 'transport-belt', position = {${o.x + 3.5}, ${o.y + 8.5}}, direction = defines.direction.east, force = P.force} return true`);
  await settle();
  const last = `transport-belt@${o.x + 3.5},${o.y + 8.5},`;
  const after = changed.map((w) => (w.startsWith(last) ? `${last}${DIR_NUM.east}` : w)).sort();
  await settle(HIT_MS + 1000); // the game's own alerts are on its clock, which `ahead` does not move
  const r = await rebuildTool(board, p.name).run(hands, { x: o.x + 5, y: o.y + 5, radius: 12 });
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.ok, JSON.stringify(r));
  await settle();
  assert.deepEqual(await state(), after);
  assert.deepEqual(await board.losses(p.name, (b) => b.list.filter((l) => !l.done)), []);

  // working: an item put on the first belt comes out past the corner and the underground pair
  await truth(`P.surface.find_entities_filtered{name = 'transport-belt', position = {${o.x + 2.5}, ${o.y + 2.5}}}[1].get_transport_line(1).insert_at_back({name = 'iron-ore'}) return true`);
  await settle(5000);
  const count = await truth(`local e = P.surface.find_entities_filtered{name = 'transport-belt', position = {${o.x + 3.5}, ${o.y + 8.5}}}[1]
    return e.get_transport_line(1).get_item_count() + e.get_transport_line(2).get_item_count()`);
  assert.equal(count, 1);
});
