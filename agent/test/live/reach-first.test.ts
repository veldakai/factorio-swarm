// Live: look_at, insert_into and take_from on a furnace 60 tiles away walk within reach first, then do their job (real Player and Looks).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'stone-furnace', position = P.position, radius = 120}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
const hands = Object.assign(p, { looks: new Looks(p) });
const run = (name: string, input: Record<string, unknown>) => defaultTools().get(name)!.run(hands as any, input) as Promise<any>;
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

await arena(truth);
await clean();
const furnace = await truth(`
  local s, base = P.surface, P.position
  for _, d in ipairs({{60,0},{-60,0},{0,60},{0,-60},{45,45},{-45,45}}) do
    local pos = {base.x + d[1], base.y + d[2]}
    local at = s.find_non_colliding_position('stone-furnace', pos, 10, 1)
    if at and s.can_place_entity{name = 'stone-furnace', position = at} then
      s.request_to_generate_chunks(at, 2) s.force_generate_chunk_requests()
      local f = s.create_entity{name = 'stone-furnace', position = at, force = P.force}
      if f then P.insert{name = 'coal', count = 20} return f.position end
    end
  end
  error('no room for a furnace')`);
await new Promise((r) => setTimeout(r, 500));
const here = (await p.self()).position;
const spot = { name: 'stone-furnace', x: furnace.x, y: furnace.y };

test('the furnace is far away at the start', () => assert.ok(dist(here, furnace) > 40, String(dist(here, furnace))));

test('look_at walks within reach, then hovers it', async () => {
  const r = await run('look_at', spot);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.name, 'stone-furnace');
  assert.ok(r.walked.tiles > 30, JSON.stringify(r.walked));
  assert.ok(dist((await p.self()).position, furnace) <= 5);
});

test('insert_into after walking away again walks and inserts', async () => {
  await truth(`P.teleport({P.position.x - 60, P.position.y}) return true`);
  await new Promise((r) => setTimeout(r, 800));
  assert.ok(dist((await p.self()).position, furnace) > 40);
  const r = await run('insert_into', { ...spot, item: 'coal', count: 5 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.walked.tiles > 30, JSON.stringify(r.walked));
  assert.ok(dist((await p.self()).position, furnace) <= 10);
  const fuel = await truth(`local f = P.surface.find_entities_filtered{name = 'stone-furnace', position = {${furnace.x}, ${furnace.y}}, radius = 1}[1] return f.get_fuel_inventory().get_item_count('coal')`);
  assert.ok(fuel >= 5, 'coal in furnace: ' + fuel);
});
