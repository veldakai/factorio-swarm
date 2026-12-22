// Live: each look agrees with the server's ground truth (RCON), makes its gesture, and is remembered.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { connect, arena, env } from './fixture.ts';
import { Looks } from '../../src/looks.ts';

const ctx = await connect();
const { p, truth } = ctx;
const looks = new Looks(p);
const made: string[] = []; // fixtures to remove
after(async () => {
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = {'iron-chest', 'stone-furnace'}, position = P.position, radius = 80}) do e.destroy() end`);
  p.close();
  ctx.rcon.close();
});
await arena(truth);

// Input = anything that is not a read-only query or a ping.
let inputs = 0;
const raw = p.bridge.raw.bind(p.bridge);
(p.bridge as any).raw = (req: { op: string }) => { if (req.op !== 'lua' && req.op !== 'ping' && req.op !== 'console') inputs++; return raw(req as any); };
const counted = async <T>(f: () => Promise<T>) => { const before = inputs; const v = await f(); return { v, input: inputs - before }; };

const chest = (dx: number, items: Record<string, number>) => truth(`
  local p = P.position
  local at = P.surface.find_non_colliding_position('iron-chest', {p.x + ${dx}, p.y}, 8, 0.5)
  local c = P.surface.create_entity{name = 'iron-chest', position = at, force = P.force}
  for n, k in pairs({${Object.entries(items).map(([n, k]) => `['${n}'] = ${k}`).join(',')}}) do c.insert{name = n, count = k} end
  return c.position`);
const count = (xs: any) => Object.fromEntries((Array.isArray(xs) ? xs : []).map((i: any) => [i.name, i.count]));

test('inventory: opens E, reads it, closes it again; a second look inside the window makes no input', async () => {
  await truth(`P.insert{name = 'iron-plate', count = 40} P.insert{name = 'coal', count = 12}`);
  looks.changed('inventory');
  const first = await counted(() => looks.inventory());
  assert.ok(first.v.ok);
  if (!first.v.ok) return;
  const t = await truth(`return P.get_main_inventory().get_contents()`);
  assert.deepEqual(count(first.v.value), count(t));
  assert.equal(first.v.remembered, false);
  assert.ok(first.input > 0, 'a look makes its gesture');
  assert.equal((await p.self()).opened, 'none', 'closed again');
  const second = await counted(() => looks.inventory());
  assert.ok(second.v.ok && second.v.remembered);
  assert.equal(second.input, 0, 'no input for a remembered fact');
  // the agent changes its own inventory: the memory is stale, the next look sees the new state
  await truth(`P.insert{name = 'coal', count = 5}`);
  looks.changed('inventory');
  const third = await counted(() => looks.inventory());
  assert.ok(third.v.ok && !third.v.remembered && third.input > 0);
  if (third.v.ok) assert.equal(count(third.v.value)['coal'], 17);
  const forced = await looks.inventory({ refresh: true });
  assert.ok(forced.ok && !forced.remembered);
});

test('inventory: leaves the character screen open when it was open already', async () => {
  assert.ok((await p.openInventory()).ok);
  const r = await looks.inventory({ refresh: true });
  assert.ok(r.ok);
  assert.equal((await p.self()).opened, 'controller');
  await p.closeGui();
});

test('around: entities and ore inside the viewport only, as on the server', async () => {
  const near = await chest(4, {});
  const far = await chest(45, {});
  const r = await looks.around({ refresh: true });
  assert.ok(r.ok);
  if (!r.ok) return;
  const { rect, entities, resources } = r.value;
  const names = entities.map((e) => `${e.name}@${e.position.x},${e.position.y}`);
  assert.ok(names.includes(`iron-chest@${near.x},${near.y}`), 'the chest on screen is seen');
  assert.ok(!names.includes(`iron-chest@${far.x},${far.y}`), 'the chest off screen is not');
  const t = await truth(`
    local r, out, tiles = A_RECT, {}, {}
    local box = {{${rect.left_top.x}, ${rect.left_top.y}}, {${rect.right_bottom.x}, ${rect.right_bottom.y}}}
    for _, e in ipairs(P.surface.find_entities_filtered{area = box}) do
      if P.force.is_chunk_charted(P.surface, {math.floor(e.position.x / 32), math.floor(e.position.y / 32)}) then
        if e.type == 'resource' then tiles[e.name] = (tiles[e.name] or 0) + 1
        else out[#out+1] = e.name .. '@' .. e.position.x .. ',' .. e.position.y end
      end
    end
    return {out = out, tiles = tiles}`.replace('local r, out, tiles = A_RECT, {}, {}', 'local out, tiles = {}, {}'));
  const seenNames = names.filter((n) => !n.startsWith('character@'));
  const truthNames = (t.out ?? []).filter((n: string) => !n.startsWith('character@'));
  assert.deepEqual([...seenNames].sort(), [...truthNames].sort());
  const mine: Record<string, number> = {};
  for (const x of resources) mine[x.resource] = (mine[x.resource] ?? 0) + x.tiles;
  assert.deepEqual(mine, t.tiles ?? {});
  assert.ok(resources.every((x) => !('amount' in x)), 'ore amount is not visible from afar');
  const w = rect.right_bottom.x - rect.left_top.x;
  assert.ok(w > 20 && w < 60, 'the rectangle is the window, not a fixed radius: ' + w);
});

test('at: the hover panel shows name, status and contents of a chest, and the amount of an ore tile', async () => {
  const c = await chest(3, { 'iron-plate': 50, 'copper-plate': 7 });
  const r = await looks.at({ name: 'iron-chest', position: c }, { refresh: true });
  assert.ok(r.ok, JSON.stringify(r));
  if (!r.ok) return;
  assert.equal(r.value.name, 'iron-chest');
  assert.equal(r.value.type, 'container');
  assert.deepEqual(count(r.value.contents), { 'iron-plate': 50, 'copper-plate': 7 });
  assert.equal(r.value.status, 'normal');
  const again = await counted(() => looks.at({ name: 'iron-chest', position: c }));
  assert.ok(again.v.ok && again.v.remembered && again.input === 0);
  // ore: stand next to a tile (fixture), then hover it
  const tile = await truth(`
    local best, bd
    for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 120, type = 'resource', limit = 400}) do
      local d = (e.position.x - P.position.x)^2 + (e.position.y - P.position.y)^2
      if not bd or d < bd then best, bd = e, d end
    end
    local at = P.surface.find_non_colliding_position('character', {best.position.x + 3, best.position.y}, 10, 0.5)
    P.teleport(at)
    return {name = best.name, position = best.position, amount = best.amount}`);
  await new Promise((r) => setTimeout(r, 400));
  const o = await looks.at({ name: tile.name, position: tile.position });
  assert.ok(o.ok, JSON.stringify(o));
  if (o.ok) { assert.equal(o.value.amount, tile.amount); assert.equal(o.value.type, 'resource'); }
  const empty = await looks.at({ position: { x: 1e6, y: 1e6 } });
  assert.ok(!empty.ok, 'off screen is not seen');
});

test('at: returns exactly the fields the hover panel shows, nothing else', async () => {
  await arena(truth);
  const fx = await truth(`
    local s, p = P.surface, P.position
    local function mk(n, dx, dy) return s.create_entity{name = n, position = s.find_non_colliding_position(n, {p.x + dx, p.y + dy}, 6, 0.5), force = P.force} end
    local asm = mk('assembling-machine-1', 0, -5)
    asm.set_recipe('iron-gear-wheel')
    asm.get_inventory(defines.inventory.crafter_input).insert{name = 'iron-plate', count = 6}
    asm.get_inventory(defines.inventory.crafter_output).insert{name = 'iron-gear-wheel', count = 2}
    local tur = mk('gun-turret', 7, -3)
    tur.insert{name = 'firearm-magazine', count = 10}
    local drill = mk('burner-mining-drill', -7, 3)
    drill.insert{name = 'coal', count = 4}
    local fur = mk('stone-furnace', -7, -3)
    fur.get_inventory(defines.inventory.crafter_input).insert{name = 'iron-ore', count = 9}
    fur.get_inventory(defines.inventory.fuel).insert{name = 'coal', count = 5}
    return {asm = asm.position, tur = tur.position, drill = drill.position, fur = fur.position}`);
  await new Promise((r) => setTimeout(r, 500));
  const get = async (name: string, position: any) => {
    const r = await looks.at({ name, position }, { refresh: true });
    assert.ok(r.ok, name + ' ' + JSON.stringify(r));
    return r.ok ? r.value : (null as never);
  };
  const ALLOWED = ['name', 'type', 'position', 'status', 'health', 'amount', 'contents', 'fuel', 'ammo'];
  const asm = await get('assembling-machine-1', fx.asm);
  const tur = await get('gun-turret', fx.tur);
  const drill = await get('burner-mining-drill', fx.drill);
  const fur = await get('stone-furnace', fx.fur);
  for (const h of [asm, tur, drill, fur]) assert.ok(Object.keys(h).every((k) => ALLOWED.includes(k)), JSON.stringify(Object.keys(h)));
  assert.deepEqual(count(asm.contents), { 'iron-plate': 6, 'iron-gear-wheel': 2 }, 'a crafting machine shows ingredients and products together');
  assert.equal(asm.fuel, undefined);
  assert.equal(asm.health?.max, 300);
  // a turret shows its ammo, a drill only its fuel: no inventory the panel does not show
  assert.deepEqual(count(tur.ammo), { 'firearm-magazine': 10 });
  assert.equal(tur.contents, undefined);
  assert.equal(tur.fuel, undefined);
  assert.equal(drill.contents, undefined);
  assert.equal(drill.ammo, undefined);
  assert.ok(drill.fuel && drill.fuel[0].name === 'coal' && drill.fuel[0].count <= 4);
  assert.equal(fur.ammo, undefined);
  assert.ok(fur.fuel && fur.fuel[0].name === 'coal');
  assert.ok(fur.contents && fur.contents.some((i) => i.name === 'iron-ore'));
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 20, name = {'assembling-machine-1', 'gun-turret', 'burner-mining-drill', 'stone-furnace'}}) do e.destroy() end`);
});

test('around: the viewport edge is where zoom and window size put it (fixtures just inside and just outside)', async () => {
  await arena(truth);
  const s = await p.self();
  const k = (32 * s.zoom * s.density) / p.window.pxPerPt; // points per tile, worked out here, not by looks.ts
  const hw = p.window.w / 2 / k, hh = p.window.h / 2 / k;
  assert.ok(Math.abs(hw / hh - 16 / 9) < 0.01 && hw > 5 && hw < 40, `half viewport ${hw} x ${hh} (zoom ${s.zoom}, whatever an earlier test left it at)`);
  const px = s.position.x, py = s.position.y;
  const spots = { inE: [px + hw - 1.5, py], outE: [px + hw + 2, py], inW: [px - hw + 1.5, py], outW: [px - hw - 2, py],
    inS: [px, py + hh - 1.5], outS: [px, py + hh + 2], inN: [px, py - hh + 1.5], outN: [px, py - hh - 2] };
  const placed: Record<string, any> = await truth(`
    local out = {}
    for k, at in pairs({${Object.entries(spots).map(([k, v]) => `${k} = {${v[0]}, ${v[1]}}`).join(', ')}}) do
      local e = P.surface.create_entity{name = 'iron-chest', position = {math.floor(at[1]) + 0.5, math.floor(at[2]) + 0.5}, force = P.force}
      if e then out[k] = e.position end
    end
    return out`);
  assert.equal(Object.keys(placed).length, 8, 'all fixtures placed: ' + Object.keys(placed));
  await new Promise((r) => setTimeout(r, 400));
  const r = await looks.around({ refresh: true });
  assert.ok(r.ok);
  if (!r.ok) return;
  const seen = new Set(r.value.entities.filter((e) => e.name === 'iron-chest').map((e) => `${e.position.x},${e.position.y}`));
  for (const [k, pos] of Object.entries(placed)) {
    const has = seen.has(`${pos.x},${pos.y}`);
    assert.equal(has, k.startsWith('in'), `${k} at ${JSON.stringify(pos)}: seen=${has}`);
  }
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30, name = 'iron-chest'}) do e.destroy() end`);
});

test('around: a remembered answer costs no input, even with the character screen open', async () => {
  await arena(truth);
  const first = await looks.around({ refresh: true });
  assert.ok(first.ok);
  assert.ok((await p.openInventory()).ok);
  const again = await counted(() => looks.around());
  assert.ok(again.v.ok && again.v.remembered);
  assert.equal(again.input, 0);
  await p.closeGui();
});

test('map: the game itself resets the map to the character at default zoom on every open (nothing to restore)', async () => {
  await arena(truth);
  assert.ok((await p.openMap()).ok);
  const base = await p.view();
  await p.closeMap();
  const area = { left_top: { x: base.position.x + 60, y: base.position.y + 40 }, right_bottom: { x: base.position.x + 90, y: base.position.y + 60 } };
  const m = await looks.map(area, { refresh: true });
  assert.ok(m.ok && m.value.zoom !== base.zoom);
  assert.ok((await p.openMap()).ok);
  const after = await p.view();
  await p.closeMap();
  assert.equal(after.zoom, base.zoom);
  assert.ok(Math.hypot(after.position.x - base.position.x, after.position.y - base.position.y) < 0.1);
});

test('map: patches inside the visible part only, none for a patch outside the viewport, no amounts', async () => {
  await arena(truth);
  const seed = await truth(`
    local best, bd
    for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 120, type = 'resource', limit = 400}) do
      local d = (e.position.x - P.position.x)^2 + (e.position.y - P.position.y)^2
      if not bd or d < bd then best, bd = e, d end
    end
    return {name = best.name, position = best.position}`);
  const here = (await p.self()).position;
  const area = { left_top: { x: seed.position.x - 20, y: seed.position.y - 15 }, right_bottom: { x: seed.position.x + 20, y: seed.position.y + 15 } };
  const first = await counted(() => looks.map(area, { refresh: true }));
  assert.ok(first.v.ok, JSON.stringify(first.v));
  if (!first.v.ok) return;
  assert.ok(first.input > 0);
  const m = first.v.value;
  assert.equal((await p.self()).render_mode, 'game', 'map closed again');
  assert.ok(Math.hypot((await p.self()).position.x - here.x, (await p.self()).position.y - here.y) < 0.1, 'character did not move');
  const cx = (m.rect.left_top.x + m.rect.right_bottom.x) / 2, cy = (m.rect.left_top.y + m.rect.right_bottom.y) / 2;
  assert.ok(Math.abs(cx - (area.left_top.x + area.right_bottom.x) / 2) < 4 && Math.abs(cy - (area.left_top.y + area.right_bottom.y) / 2) < 4, 'map centred on the area');
  assert.ok(m.patches.some((x) => x.resource === seed.name), 'the patch in the area is seen');
  assert.ok(m.patches.every((x) => !('amount' in x)));
  const R = m.rect;
  const t = await truth(`
    local box = {{${R.left_top.x}, ${R.left_top.y}}, {${R.right_bottom.x}, ${R.right_bottom.y}}}
    local tiles = {}
    for _, e in ipairs(P.surface.find_entities_filtered{area = box, type = 'resource'}) do
      if P.force.is_chunk_charted(P.surface, {math.floor(e.position.x / 32), math.floor(e.position.y / 32)}) then tiles[e.name] = (tiles[e.name] or 0) + 1 end
    end
    local outside
    for ch in P.surface.get_chunks() do
      local a = ch.area
      if P.force.is_chunk_charted(P.surface, ch) and (a.left_top.x > ${R.right_bottom.x} or a.right_bottom.x < ${R.left_top.x} or a.left_top.y > ${R.right_bottom.y} or a.right_bottom.y < ${R.left_top.y}) then
        local e = P.surface.find_entities_filtered{area = a, type = 'resource', limit = 1}[1]
        if e then outside = outside or {name = e.name, position = e.position} end
      end
    end
    return {tiles = tiles, outside = outside}`);
  const mine: Record<string, number> = {};
  for (const x of m.patches) mine[x.resource] = (mine[x.resource] ?? 0) + x.tiles;
  assert.deepEqual(mine, t.tiles);
  assert.ok(t.outside, 'fixture: some charted ore exists outside the viewport');
  const o = t.outside;
  assert.ok(!m.patches.some((x) => x.resource === o.name && o.position.x >= x.box.left_top.x && o.position.x <= x.box.right_bottom.x
    && o.position.y >= x.box.left_top.y && o.position.y <= x.box.right_bottom.y), 'ore outside the viewport is not reported');
  assert.ok(m.patches.every((x) => x.box.left_top.x >= R.left_top.x - 0.5 && x.box.right_bottom.x <= R.right_bottom.x + 0.5
    && x.box.left_top.y >= R.left_top.y - 0.5 && x.box.right_bottom.y <= R.right_bottom.y + 0.5), 'every patch lies inside the viewport');
  // the whole-map query would have shown more
  const whole = await p.resources();
  assert.ok(whole.length >= m.patches.length);
  // second look inside the window: no input
  const second = await counted(() => looks.map(area));
  assert.ok(second.v.ok && second.v.remembered);
  assert.equal(second.input, 0);
});

test('richness: hovering the patch in map view reveals the ore amount', async () => {
  const seed = await truth(`
    local best, bd
    for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 120, type = 'resource', limit = 400}) do
      local d = (e.position.x - P.position.x)^2 + (e.position.y - P.position.y)^2
      if not bd or d < bd then best, bd = e, d end
    end
    return {name = best.name, position = best.position}`);
  const here = (await p.self()).position;
  const r = await counted(() => looks.richness({ resource: seed.name, centroid: seed.position }, { refresh: true }));
  assert.ok(r.v.ok, JSON.stringify(r.v));
  if (!r.v.ok) return;
  assert.ok(r.input > 0);
  const amount = await truth(`
    for _, e in ipairs(P.surface.find_entities_filtered{position = {${r.v.value.position.x}, ${r.v.value.position.y}}, radius = 0.4, type = 'resource'}) do return e.amount end`);
  assert.equal(r.v.value.amount, amount);
  assert.equal((await p.self()).render_mode, 'game');
  assert.ok(Math.hypot((await p.self()).position.x - here.x, (await p.self()).position.y - here.y) < 0.1);
  const again = await counted(() => looks.richness({ resource: seed.name, centroid: seed.position }));
  assert.ok(again.v.ok && again.v.remembered && again.input === 0);
});

test('crafting and research glances match the server and need no input in game view', async () => {
  await arena(truth);
  await truth(`P.insert{name = 'iron-plate', count = 20} P.begin_crafting{recipe = 'iron-gear-wheel', count = 3}`);
  await p.until(() => p.self(), (s) => s.crafting.length > 0, 3000); // the client learns of the server-side craft a moment later
  const q = await counted(() => looks.crafting({ refresh: true }));
  assert.ok(q.v.ok);
  assert.equal(q.input, 0);
  const tq = await truth(`local o = {} for _, it in ipairs(P.crafting_queue or {}) do o[#o+1] = {recipe = it.recipe, count = it.count} end return o`);
  if (q.v.ok) assert.deepEqual(q.v.value.map((x) => x.recipe), (tq ?? []).map((x: any) => x.recipe));
  assert.ok((q.v.ok ? q.v.value : []).length > 0);
  const r = await looks.research({ refresh: true });
  assert.ok(r.ok);
  const tr = await truth(`return P.force.current_research and P.force.current_research.name or ''`);
  if (r.ok) assert.equal(r.value?.name ?? '', tr);
  await arena(truth);
});

test('no key or button is left held and the server saw no desync', async () => {
  const s = await p.self();
  assert.equal(s.walking.walking, false);
  assert.equal(s.mining.mining, false);
  assert.equal(s.opened, 'none');
  const log = fs.readFileSync(env.serverLog, 'utf8');
  assert.ok(!/desync/i.test(log), 'server log has a desync line');
});
