// Live: what a look shows of a machine's fluid connections (compared with where the server joins a pipe), set_recipe on a refinery and a
// chemical plant through their windows, and build_plan with a turned refinery.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { buildPlan } from '../../src/routines/build-plan.ts';
import { Looks } from '../../src/looks.ts';

const ctx = await connect();
const { p, truth } = ctx;
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
await truth('return 1').catch(() => {});

test('a turned refinery and a chemical plant: built, recipe set by the window, connections read as a pipe joins them', async (t) => {
  const home = await arena(truth, { x: 0, y: 100 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    P.force.research_all_technologies()
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 15}, ${o.y - 15}}, {${o.x + 25}, ${o.y + 15}}}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 15}, ${o.x + 25} do for y = ${o.y - 15}, ${o.y + 15} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    P.force.chart(s, {{${o.x - 40}, ${o.y - 40}}, {${o.x + 40}, ${o.y + 40}}})
    P.insert{name = 'oil-refinery', count = 1} P.insert{name = 'chemical-plant', count = 1}
    return true`);
  await new Promise((r) => setTimeout(r, 1500));
  const refinery = { x: o.x + 5.5, y: o.y + 0.5 }, plant = { x: o.x - 4.5, y: o.y + 0.5 };
  const built = await buildPlan(hands, { entities: [{ name: 'oil-refinery', ...refinery, direction: 'west' }, { name: 'chemical-plant', ...plant, direction: 'south' }] });
  assert.ok(built.ok && built.placed.length === 2, JSON.stringify(built));
  for (const [name, at, recipe] of [['oil-refinery', refinery, 'advanced-oil-processing'], ['chemical-plant', plant, 'sulfur']] as const) {
    const set = await looks.setRecipe({ name, position: at }, recipe);
    assert.ok(set.ok, JSON.stringify(set));
    const seen = await looks.at({ name, position: at }, { refresh: true });
    assert.ok(seen.ok, JSON.stringify(seen));
    assert.equal(seen.value.recipe, recipe);
    const ports = seen.value.fluid_connections ?? [];
    t.diagnostic(name + ' ' + JSON.stringify(ports));
    // server truth: put each named fluid in by RCON; the game files it in its own box, and that box's connection must be where the look said
    const server: string[] = await truth(`local e = P.surface.find_entity('${name}', {${at.x}, ${at.y}}) local out = {}
      local r = e.get_recipe()
      for _, list in ipairs{r.ingredients, r.products} do for _, x in ipairs(list) do if x.type == 'fluid' then e.insert_fluid{name = x.name, amount = 50} end end end
      for i = 1, e.fluids_count do local f = e.get_fluid(i) for _, c in ipairs(e.get_fluid_box_pipe_connections(i)) do
        local pipe = P.surface.create_entity{name = 'pipe', position = c.target_position, force = P.force}
        local joins = false for _, k in ipairs(e.get_fluid_box_pipe_connections(i)) do if k.target == pipe then joins = true end end
        out[#out + 1] = c.flow_direction .. ' ' .. tostring(f and f.name) .. ' ' .. pipe.position.x .. ',' .. pipe.position.y .. ' ' .. tostring(joins)
        pipe.destroy()
      end end return out`);
    t.diagnostic('server ' + JSON.stringify(server));
    assert.deepEqual(Object.keys(ports[0]).sort(), ['flow', 'fluid', 'pipe_tile']); // nothing joined, nothing else told
    assert.deepEqual(ports.map((c) => `${c.flow} ${c.fluid} ${c.pipe_tile.x},${c.pipe_tile.y} true`).sort(), server.sort());
  }
  // a pumpjack gives what it stands on; a pipe on its arrow shows the fluid in it
  const jack = { x: o.x + 0.5, y: o.y - 5.5 };
  await truth(`P.surface.create_entity{name = 'crude-oil', position = {${jack.x}, ${jack.y}}, amount = 300000}
    P.surface.create_entity{name = 'pumpjack', position = {${jack.x}, ${jack.y}}, direction = defines.direction.east, force = P.force} return true`);
  await new Promise((r) => setTimeout(r, 700));
  const seen = await looks.at({ name: 'pumpjack', position: jack }, { refresh: true });
  assert.ok(seen.ok, JSON.stringify(seen));
  const out = seen.value.fluid_connections![0];
  assert.deepEqual([out.flow, out.fluid], ['output', 'crude-oil']);
  await truth(`local q = P.surface.create_entity{name = 'pipe', position = {${out.pipe_tile.x}, ${out.pipe_tile.y}}, force = P.force} q.insert_fluid{name = 'crude-oil', amount = 10} return true`);
  await new Promise((r) => setTimeout(r, 700));
  const pipe = await looks.at({ name: 'pipe', position: out.pipe_tile }, { refresh: true });
  assert.equal(pipe.ok && pipe.value.fluid?.name, 'crude-oil', JSON.stringify(pipe));
  const joined = await looks.at({ name: 'pumpjack', position: jack }, { refresh: true });
  assert.equal(joined.ok && joined.value.fluid_connections?.[0].joined, 'pipe', JSON.stringify(joined));
});
