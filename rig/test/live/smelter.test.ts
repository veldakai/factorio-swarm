// Live: build_smelter between the ends of an ore belt and a coal belt. The column runs by itself: after 10 game minutes in which nobody
// touches it every furnace works and the plates lie in the chests (RCON). Ore and coal come from bottomless chests through loaders.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, env } from './fixture.ts';
import { buildSmelter, layoutSmelter, type SmelterOptions } from '../../src/routines/smelter.ts';
import { DIR_NUM, vec, opposite, type Dir } from '../../src/build.ts';
import { Looks } from '../../src/looks.ts';

const ctx = await connect();
const { p, truth } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
after(async () => { await ctx.rcon.lua('game.speed = 1').catch(() => {}); await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));
type P = { x: number; y: number };
const SPEED = 5; // game speed while nobody acts

/** Flat empty grass of 110 x 110 tiles around o, the player standing at o with exactly these items. */
async function ground(o: P, items: Record<string, number>) {
  await truth(`local s = P.surface s.peaceful_mode = true s.request_to_generate_chunks({${o.x}, ${o.y}}, 3) s.force_generate_chunk_requests()
    local box = {{${o.x - 55}, ${o.y - 55}}, {${o.x + 55}, ${o.y + 55}}}
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 55}, ${o.x + 55} do for y = ${o.y - 55}, ${o.y + 55} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    P.teleport({${o.x}, ${o.y}}) P.force.chart(s, box)
    ${Object.entries(items).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle(1500);
}
/** A belt of 4 tiles that ends at e running d, fed without end by item. Outside the player's bag and hands. */
const supply = (item: string, e: P, d: Dir) => { const b = vec(opposite(d)); return truth(`local s, f = P.surface, P.force
  for k = 0, 3 do s.create_entity{name = 'transport-belt', position = {${e.x} + ${b.x} * k, ${e.y} + ${b.y} * k}, direction = ${DIR_NUM[d]}, force = f} end
  s.create_entity{name = 'loader', position = {${e.x} + ${b.x} * 4.5, ${e.y} + ${b.y} * 4.5}, direction = ${DIR_NUM[d]}, type = 'output', force = f}
  s.create_entity{name = 'infinity-chest', position = {${e.x} + ${b.x} * 6, ${e.y} + ${b.y} * 6}, force = f}.set_infinity_container_filter(1, {name = '${item}', count = 200, mode = 'at-least'}) return true`); };
const grid = (at: P) => truth(`local s = P.surface s.create_entity{name = 'electric-energy-interface', position = {${at.x}, ${at.y}}, force = P.force} s.create_entity{name = 'small-electric-pole', position = {${at.x + 2.5}, ${at.y + 0.5}}, force = P.force} return true`);
const short = (r: object) => JSON.stringify({ ...r, built: undefined, site: undefined });
type State = { furnaces: Record<string, number>; hands: Record<string, number>; plates: number; belts: string[] };
const state = (o: P): Promise<State> => truth(`local box = {{${o.x - 55}, ${o.y - 55}}, {${o.x + 55}, ${o.y + 55}}} local names = {} for k, v in pairs(defines.entity_status) do names[v] = k end
  local r = {furnaces = {}, hands = {}, plates = 0}
  for _, e in ipairs(P.surface.find_entities_filtered{area = box, type = {'furnace', 'inserter'}}) do local t = e.type == 'furnace' and r.furnaces or r.hands local n = names[e.status] or '?' t[n] = (t[n] or 0) + 1 end
  for _, e in ipairs(P.surface.find_entities_filtered{area = box, name = 'wooden-chest'}) do r.plates = r.plates + e.get_item_count('iron-plate') end
  return r`);
const minutes = async (n: number) => {
  const t0 = await truth('return game.tick');
  await ctx.rcon.lua('game.speed = ' + SPEED);
  for (const end = Date.now() + (n * 60_000 / SPEED) * 3; Date.now() < end && (await truth('return game.tick')) < t0 + n * 3600;) await settle(1000);
  await ctx.rcon.lua('game.speed = 1');
  assert.ok((await truth('return game.tick')) >= t0 + n * 3600, 'the game ran for ' + n + ' minutes');
};
const bag = (n: number, side: 'right' | 'both', inserter: 'electric' | 'burner') => { const b = { ...layoutSmelter({ furnaces: n, side, inserter }).bill }; b['transport-belt'] += 40; if (inserter === 'electric') b['small-electric-pole'] += 6; return b; };

const A = { x: 400, y: 0 };
for (const kind of ['electric', 'burner'] as const) {
  test(`${kind}: 8 furnaces between two belt ends, untouched for 10 game minutes: every furnace works, plates in the chests`, async (t) => {
    await ground(A, bag(8, 'right', kind));
    await supply('iron-ore', { x: A.x - 9.5, y: A.y - 7.5 }, 'south');
    await supply('coal', { x: A.x - 20.5, y: A.y + 12.5 }, 'east'); // from another side: the routine leads it to the feed belt
    if (kind === 'electric') await grid({ x: A.x - 20, y: A.y - 4 });
    await settle();
    const want: SmelterOptions = { furnaces: 8, inserter: 'auto', ore: { position: { x: A.x - 9.5, y: A.y - 7.5 }, direction: 'south' }, coal: { position: { x: A.x - 20.5, y: A.y + 12.5 }, direction: 'east' } };
    const r = await buildSmelter(hands, want);
    assert.ok(r.ok && !r.next, short(r));
    assert.equal(r.site!.inserter, kind);
    assert.deepEqual([r.flow!.ore, r.flow!.coal, r.flow!.plates, r.flow!.broken], [true, true, true, undefined]);
    t.diagnostic(`${r.built.length} parts and the check in ${r.seconds} s, the check ${r.flow!.seconds} s`);
    const before = await state(A);
    await minutes(10);
    const s = await state(A);
    t.diagnostic(JSON.stringify(s));
    assert.deepEqual(s.furnaces, { working: 8 });
    assert.ok(!s.hands.no_fuel && !s.hands.no_power, JSON.stringify(s.hands));
    assert.ok(s.plates - before.plates > 0.9 * 8 * 600 / 3.2, `${s.plates - before.plates} plates in 10 minutes`);
    const hand = r.built.find((e) => /inserter/.test(e.name))!, feed = r.built.find((e) => e.name === 'transport-belt')!;
    for (const e of [hand, feed]) {
      await hands.walkTo({ x: e.x, y: e.y }, 4, 20000);
      const seen = await hands.looks.at({ name: e.name, position: { x: e.x, y: e.y } }, { refresh: true });
      assert.ok(seen.ok && seen.value.direction === DIR_NUM[e.direction!], e.name + ' direction: ' + JSON.stringify(seen));
    }
    const again = await buildSmelter(hands, want);
    assert.ok(again.ok && !again.next && Object.keys(again.placed).length === 0 && again.already === r.built.length, 'a second call only looks: ' + short(again));
  });
}
