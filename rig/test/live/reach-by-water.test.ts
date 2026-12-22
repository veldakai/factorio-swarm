// Live: the boiler on a lake shore is reached and fuelled on foot from four starts: across the lake (the far side), along the
// shore, inside a shore water square (the game lets a character stand up to a tile into the model's square), and near by.
// The lake is found by fixture (the longest line of water with free land at its start), nothing is seed specific.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Pt = { x: number; y: number };

/** The lake: a shore tile (water below, land above), and where a line south through the water comes out on land again. */
const lake: { shore: Pt; far: Pt; side: Pt; wets: Pt[] } = await truth(`
  local s = P.surface
  s.request_to_generate_chunks({0, 0}, 6) s.force_generate_chunk_requests()
  local function water(x, y) return s.get_tile(x, y).collides_with('player') end
  local best
  for x = -120, 120, 2 do for y = -120, 120, 2 do
    if water(x, y) and not water(x, y - 1) and not water(x, y - 2) and not water(x, y - 3) and not water(x - 2, y - 2) and not water(x + 2, y - 2) then
      local n = 0
      while n < 70 and water(x, y + n) do n = n + 1 end
      if n >= 12 and n < 70 and not water(x, y + n + 2) and (not best or n > best.n) then best = {x = x, y = y, n = n} end
    end
  end end
  if not best then return nil end
  local function free(x, y) return s.find_non_colliding_position('character', {x, y}, 4, 0.5) end
  local far = free(best.x + 0.5, best.y + best.n + 3)
  local side = free(best.x - 14, best.y + best.n / 2)
  -- spots the game allows inside the model's tile squares: a water tile with land to its west, south-west and south (a
  -- diagonal shore corner), the character deepest in its land corner
  local wets = {}
  for dy = 1, best.n - 2 do for ix = -60, 60 do
    local tx, ty = best.x + ix, best.y + dy
    if #wets < 12 and water(tx, ty) and not water(tx - 1, ty) and not water(tx, ty + 1) and not water(tx - 1, ty + 1) then
      local bestd, at = -9, nil
      for fx = 0.9, 0.1, -0.1 do for fy = 0.9, 0.1, -0.1 do
        if fx - fy > bestd and s.can_place_entity{name = 'character', position = {tx + fx, ty + fy}} then at = {x = tx + fx, y = ty + fy} bestd = fx - fy end
      end end
      if at and at.x - tx >= 0.5 then wets[#wets + 1] = at end
    end
  end end
  for _, e in ipairs(s.find_entities_filtered{area = {{best.x - 6, best.y - 8}, {best.x + 6, best.y + 1}}, type = {'tree', 'simple-entity', 'cliff', 'fish', 'boiler'}}) do e.destroy() end
  return {shore = {x = best.x, y = best.y}, far = far, side = side, wets = wets}`);
console.log('lake', JSON.stringify(lake));
assert.ok(lake?.shore && lake.far && lake.side, 'a lake was found: ' + JSON.stringify(lake));
const boiler: Pt = { x: lake.shore.x + 0.5, y: lake.shore.y - 1.5 };
await truth(`
  local b = P.surface.create_entity{name = 'boiler', position = {${boiler.x}, ${boiler.y}}, direction = defines.direction.north, force = P.force}
  if not b then error('no boiler') end return true`);

const fuel = (): Promise<number> => truth(`local b = P.surface.find_entities_filtered{name = 'boiler', position = {${boiler.x}, ${boiler.y}}, radius = 1}[1] return b.get_fuel_inventory().get_item_count('coal')`);
const from = async (at: Pt) => {
  await p.releaseAll(); await p.closeGui();
  await truth(`P.get_main_inventory().clear() P.get_main_inventory().insert{name = 'coal', count = 20} local b = P.surface.find_entities_filtered{name = 'boiler', position = {${boiler.x}, ${boiler.y}}, radius = 1}[1] b.get_fuel_inventory().clear() P.teleport({${at.x}, ${at.y}}) return true`);
  await sleep(2500); // the client charts what is around the new place
};

/** What the agent's tools do: walk to within 4 tiles of the boiler, then act on it. */
const reach = async (at: Pt, label: string) => {
  await from(at);
  const t0 = Date.now();
  const w = await p.walkTo(boiler, 4);
  assert.ok(w.ok, label + ': walk ' + JSON.stringify(w));
  const open = await p.openEntity({ name: 'boiler', position: boiler });
  assert.ok(open.ok, label + ': open_entity ' + JSON.stringify(open));
  await p.closeGui();
  const ins = await p.insertInto({ name: 'boiler', position: boiler }, 'coal', 5);
  assert.ok(ins.ok, label + ': insert_into ' + JSON.stringify(ins));
  assert.ok((await fuel()) >= 5, label + ': fuel in the boiler');
  const secs = (Date.now() - t0) / 1000;
  console.log(`reach-by-water ${label}: ${secs.toFixed(1)} s`);
  assert.ok(secs < 90, label + ' took ' + secs);
};

test('the boiler on the shore is reached and fuelled from across the lake', async () => reach(lake.far, 'far side'));
test('the boiler is reached and fuelled from the side of the lake', async () => reach(lake.side, 'side'));
test('from inside shore water squares the walk is planned (not enclosed) and the boiler is reached and fuelled', async (t) => {
  if (!Array.isArray(lake.wets) || !lake.wets.length) return t.skip('no shore corner with a spot inside a water square on this lake');
  for (const at of lake.wets as Pt[]) {
    await from(at);
    const v = await p.view();
    assert.ok(await p.plan(v.position, boiler, 4), 'a path from inside the shore square at ' + JSON.stringify(v.position));
  }
  await reach((lake.wets as Pt[])[0], 'in a shore square');
});
test('the boiler is reached and fuelled from 12 tiles away on the same shore', async () => reach({ x: boiler.x - 12, y: boiler.y - 2 }, 'near'));
