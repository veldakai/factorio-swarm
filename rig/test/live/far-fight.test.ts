// Live: a fight over 100 tiles off keeps off a known nest on the straight line, hands over near 40 tiles and shoots;
// a near fight goes straight. Positions are printed once a second. Needs a server and a client (see fixture.ts).
import '../../src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { fight } from '../../src/routines/fight.ts';
import type { Pos } from '../../src/senses.ts';

const { p, rcon, truth } = await connect();
await truth(`return true`).catch(() => {}); // the first command on a fresh server is eaten by the achievements warning
const clean = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{force = 'enemy'}) do e.destroy() end return true`);
after(async () => { await p.releaseAll().catch(() => {}); await clean().catch(() => {}); p.close(); rcon.close(); });
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const xy = (a: Pos) => `${a.x.toFixed(1)},${a.y.toFixed(1)}`;

async function run(far: number, nestAt: number | undefined, biters: number) {
  const home = await arena(truth);
  const target = { x: home.x + far, y: home.y }, nest = nestAt === undefined ? undefined : { x: home.x + nestAt, y: home.y };
  await truth(`local s, hx, hy = P.surface, ${home.x}, ${home.y}
    s.request_to_generate_chunks({hx + 70, hy}, 6) s.force_generate_chunk_requests()
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    local area = {{hx - 32, hy - 96}, {hx + 180, hy + 96}}
    for _, e in ipairs(s.find_entities_filtered{area = area, type = {'tree', 'simple-entity', 'cliff'}}) do e.destroy() end
    local tiles = {} for dx = -32, 180 do for dy = -96, 96 do tiles[#tiles + 1] = {name = 'grass-1', position = {math.floor(hx) + dx, math.floor(hy) + dy}} end end
    s.set_tiles(tiles)
    P.force.chart(s, area)
    game.forces.enemy.set_evolution_factor(0, s)
    P.character.health = P.character.max_health
    for _, i in ipairs{defines.inventory.character_guns, defines.inventory.character_ammo} do P.get_inventory(i).clear() end
    P.get_inventory(defines.inventory.character_guns)[1].set_stack{name = 'submachine-gun', count = 1}
    P.get_inventory(defines.inventory.character_ammo)[1].set_stack{name = 'firearm-magazine', count = 50}
    ${nest ? `s.create_entity{name = 'biter-spawner', position = {${nest.x}, ${nest.y}}, force = 'enemy'}` : ''}
    for i = 0, ${biters - 1} do
      local at = s.find_non_colliding_position('small-biter', {${target.x} + i % 5, ${target.y} - 3 + math.floor(i / 5) * 2}, 10, 0.5)
      s.create_entity{name = 'small-biter', position = at, force = 'enemy'}
    end
    return true`);
  await new Promise((r) => setTimeout(r, 3000)); // the client and its map see it
  const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1);
  const walkTo = p.walkTo.bind(p);
  p.walkTo = (async (to: Pos, ...rest: any[]) => {
    const journey = rest.length === 2;
    const from = (await p.self()).position;
    if (journey) console.log(`  ${at()}s journey starts ${xy(from)} -> ${xy(to)}`);
    const r = await (walkTo as any)(to, ...rest);
    if (journey) { const end = (await p.self()).position; console.log(`  ${at()}s journey ends ${xy(end)}, ${dist(end, target).toFixed(1)} off the target`); }
    return r;
  }) as typeof p.walkTo;
  let done = false, nearest = Infinity, shotAt: number | undefined;
  const running = fight(p, { target, maxSeconds: 90 }).finally(() => { done = true; });
  console.log(`start ${xy(home)} target ${xy(target)}${nest ? ` nest ${xy(nest)}` : ''}`);
  while (!done) {
    const s = await truth(`return {x = P.position.x, y = P.position.y, shoot = P.shooting_state.state ~= defines.shooting.not_shooting, hp = P.character.health, left = P.surface.count_entities_filtered{position = {${target.x}, ${target.y}}, radius = 60, force = 'enemy', type = 'unit'}}`);
    const n = nest ? dist(s, nest) : Infinity, d = dist(s, target);
    nearest = Math.min(nearest, n);
    if (s.shoot) shotAt ??= d;
    console.log(`  ${at()}s at ${xy(s)} target ${d.toFixed(1)}${nest ? ` nest ${n.toFixed(1)}` : ''} hp ${Math.round(s.hp)} units ${s.left}${s.shoot ? ' SHOOTING' : ''}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  const r = await running;
  p.walkTo = walkTo;
  const left = await truth(`return P.surface.count_entities_filtered{position = {${target.x}, ${target.y}}, radius = 60, force = 'enemy', type = 'unit'}`);
  console.log('result', JSON.stringify({ seconds: at(), nearestNest: nest ? +nearest.toFixed(1) : undefined, firstShotFromTarget: shotAt?.toFixed(1), left, r }));
  return { r, nearest, shotAt, left };
}

test('fight: a far place with a nest on the straight line', { timeout: 200_000 }, async () => {
  const { r, nearest, shotAt, left } = await run(140, 70, 15);
  assert.ok(r.ok, r.reason);
  assert.ok(nearest >= 43, `came within ${nearest.toFixed(1)} of the nest`);
  assert.ok(shotAt !== undefined, 'never shot');
  assert.equal(left, 0);
});

test('fight: a near place', { timeout: 150_000 }, async () => {
  const { r, left } = await run(30, undefined, 5);
  assert.ok(r.ok, r.reason);
  assert.equal(left, 0);
});
