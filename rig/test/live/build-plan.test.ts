// Live: build_plan builds 20 mixed entities in one call, compared with the server's truth; the same call again builds nothing; a
// damaged plan is finished; what cannot be built is reported before anything is touched.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { buildPlan, type PlanEntry } from '../../src/routines/build-plan.ts';
import { DIR_NUM } from '../../src/build.ts';
import { Looks } from '../../src/looks.ts';

const ctx = await connect();
const { p, truth } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

/** Clear dry ground around the start, the bag with exactly these items, and 6 x 6 iron ore at tile (ox, oy) from the origin. */
async function ground(items: Record<string, number>, away = 0) {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x) + away, y: Math.floor(home.y) };
  await truth(`local s = P.surface
    P.force.chart(s, {{${o.x - 40}, ${o.y - 40}}, {${o.x + 40}, ${o.y + 40}}}) P.force.technologies['automation'].researched = true
    for _, e in ipairs(s.find_entities_filtered{area = {{${Math.min(o.x, o.x - away) - 25}, ${o.y - 25}}, {${o.x + 25}, ${o.y + 25}}}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {}
    for x = ${o.x - 25}, ${o.x + 25} do for y = ${o.y - 25}, ${o.y + 25} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for dx = 0, 3 do for dy = 0, 3 do s.create_entity{name = 'iron-ore', position = {${o.x + 0.5} + dx, ${o.y - 13 + 0.5} + dy}, amount = 5000} end end
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 25}, ${o.y - 25}}, {${o.x + 25}, ${o.y + 25}}}, type = {'tree', 'simple-entity'}}) do e.destroy() end
    ${Object.entries(items).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle(1200);
  return o;
}

/** 20 entities, relative to the origin: a drill on ore, belts, furnaces, inserters each way, poles, an underground pair, an assembler. */
const PLAN: PlanEntry[] = [
  { name: 'burner-mining-drill', x: 2, y: -11, direction: 'south' },
  ...[0, 1, 2, 3, 4].map((k) => ({ name: 'transport-belt', x: 1.5 + k, y: -8.5, direction: 'east' as const })),
  { name: 'underground-belt', x: 6.5, y: -8.5, direction: 'east', underground: 'input' }, { name: 'underground-belt', x: 10.5, y: -8.5, direction: 'east', underground: 'output' },
  ...[0, 1, 2, 3].map((k) => ({ name: 'stone-furnace', x: 1 + 3 * k, y: -5, direction: 'north' as const })),
  { name: 'inserter', x: 1.5, y: -6.5, direction: 'north' }, { name: 'inserter', x: 4.5, y: -6.5, direction: 'south' }, { name: 'inserter', x: 2.5, y: -4.5, direction: 'west' }, { name: 'inserter', x: 5.5, y: -4.5, direction: 'east' },
  { name: 'small-electric-pole', x: 2.5, y: -6.5 }, { name: 'small-electric-pole', x: 8.5, y: -6.5 }, { name: 'small-electric-pole', x: 12.5, y: -6.5 },
  { name: 'assembling-machine-1', x: 14.5, y: -3.5, recipe: 'iron-gear-wheel' },
];
const BAG = PLAN.reduce<Record<string, number>>((o, e) => ({ ...o, [e.name]: (o[e.name] ?? 0) + 1 }), {});

/** The server's list of everything built in the area, as name@x,y,direction(,end)(,recipe). */
const built = (o: { x: number; y: number }): Promise<string[]> => truth(`local r = {}
  for _, e in ipairs(P.surface.find_entities_filtered{area = {{${o.x - 25}, ${o.y - 25}}, {${o.x + 25}, ${o.y + 25}}}, force = P.force}) do
    if e.type ~= 'character' then
      local rc = e.type == 'assembling-machine' and e.get_recipe()
      r[#r + 1] = e.name .. '@' .. e.position.x .. ',' .. e.position.y .. ',' .. e.direction .. (e.type == 'underground-belt' and ',' .. e.belt_to_ground_type or '') .. (rc and ',' .. rc.name or '')
    end
  end
  return #r > 0 and r or {'nothing'}`);
const wanted = (o: { x: number; y: number }, plan = PLAN) => plan.map((e) => `${e.name}@${o.x + e.x},${o.y + e.y},${DIR_NUM[e.direction ?? 'north']}${e.underground ? ',' + e.underground : ''}${e.recipe ? ',' + e.recipe : ''}`).sort();

test('20 mixed entities in one call with two trees in the way, every one as planned (RCON); again: nothing is built', async (t) => {
  assert.equal(PLAN.length, 20);
  const o = await ground(BAG);
  await truth(`for _, d in ipairs{{4.5, -4.6}, {12.5, -6.5}} do P.surface.create_entity{name = 'tree-01', position = {${o.x} + d[1], ${o.y} + d[2]}} end return true`);
  await settle();
  const r = await buildPlan(hands, { entities: PLAN, anchor: o });
  assert.ok(r.ok, JSON.stringify(r));
  t.diagnostic(`${r.placed.length} placed in ${r.seconds} s: ${(r.seconds / r.placed.length).toFixed(2)} s each, trees cleared ${JSON.stringify(r.clear)}`);
  assert.equal(r.placed.length, 20);
  assert.deepEqual((await built(o)).sort(), wanted(o));
  const again = await buildPlan(hands, { entities: PLAN, anchor: o });
  assert.ok(again.ok, JSON.stringify(again));
  assert.deepEqual([again.placed.length, again.rotated.length, again.already.length, again.started], [0, 0, 20, false]);
  t.diagnostic(`second call: ${again.seconds} s`);

  // Damage it: three gone, a belt and an inserter turned. The same call finishes the plan and touches nothing else.
  await truth(`local s = P.surface local function at(n, x, y) return s.find_entities_filtered{name = n, position = {${o.x} + x, ${o.y} + y}, radius = 0.3}[1] end
    at('stone-furnace', 4, -5).destroy() at('underground-belt', 10.5, -8.5).destroy() at('small-electric-pole', 8.5, -6.5).destroy()
    at('transport-belt', 3.5, -8.5).direction = defines.direction.north at('inserter', 4.5, -6.5).direction = defines.direction.east
    P.insert{name = 'stone-furnace'} P.insert{name = 'underground-belt'} P.insert{name = 'small-electric-pole'} return true`);
  await settle();
  const fixed = await buildPlan(hands, { entities: PLAN, anchor: o });
  assert.ok(fixed.ok, JSON.stringify(fixed));
  assert.deepEqual([fixed.placed.length, fixed.rotated.length, fixed.already.length], [3, 2, 15]);
  assert.deepEqual((await built(o)).sort(), wanted(o));
  const me = await p.self();
  assert.deepEqual([me.cursor, me.opened], [null, 'none']);
});

test('a chest in the way, a short bag and a dry run: reported, nothing touched; partial builds the rest', async () => {
  const row: PlanEntry[] = [0, 1, 2].map((k) => ({ name: 'stone-furnace', x: 2 + 2 * k, y: -4 }));
  const o = await ground({ 'stone-furnace': 3 });
  await truth(`P.surface.create_entity{name = 'wooden-chest', position = {${o.x + 6.5}, ${o.y - 3.5}}, force = P.force} return true`);
  await settle();
  const no = await buildPlan(hands, { entities: row, anchor: o });
  assert.ok(!no.ok && /^not started: 1 of 3/.test(no.reason), JSON.stringify(no));
  assert.match(no.failed[0].reason, /wooden-chest at .* in the way/);
  assert.ok(no.shift, 'a free place nearby is named');
  assert.equal((await built(o)).length, 1);
  const moved = await buildPlan(hands, { entities: row, anchor: { x: o.x + no.shift!.x, y: o.y + no.shift!.y }, dryRun: true });
  assert.ok(moved.ok && moved.left === 3 && !moved.started, JSON.stringify(moved));
  assert.equal((await built(o)).length, 1, 'a dry run builds nothing');
  const some = await buildPlan(hands, { entities: [...row, { name: 'stone-furnace', x: 2, y: -8 }, { name: 'stone-furnace', x: 5, y: -8 }], anchor: o, partial: true });
  assert.ok(!some.ok, JSON.stringify(some));
  assert.deepEqual([some.placed.length, some.missing], [3, { 'stone-furnace': 1 }]);
  assert.equal(some.failed.length, 2);
  assert.equal((await built(o)).length, 4, 'three furnaces and the chest');
});

test('a site off the screen is looked at on the map, walked to and built', async (t) => {
  const row: PlanEntry[] = Array.from({ length: 24 }, (_, k) => ({ name: 'transport-belt', x: k + 0.5, y: 0.5, direction: 'east' as const }));
  const o = await ground({ 'transport-belt': 24 }, 35);
  const r = await buildPlan(hands, { entities: row, anchor: o });
  assert.ok(r.ok, JSON.stringify(r));
  t.diagnostic(`24 belts 35 tiles away: ${r.seconds} s`);
  assert.deepEqual((await built(o)).sort(), wanted(o, row));
});

test('a big pole, splitters and a pump land where the game puts them; positions off the grid are listed in moved', async () => {
  const plan: PlanEntry[] = [
    { name: 'big-electric-pole', x: 3, y: -4 }, { name: 'splitter', x: 6, y: -4.5, direction: 'north' },
    { name: 'splitter', x: 9.5, y: -4, direction: 'east' }, { name: 'pump', x: 12.5, y: -4, direction: 'north' },
  ];
  const o = await ground({ 'big-electric-pole': 1, splitter: 2, pump: 1 });
  const r = await buildPlan(hands, { entities: plan.map((e, k) => (k === 0 ? { ...e, x: 2.6, y: -4.4 } : e)), anchor: o });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.placed.length, 4);
  assert.deepEqual(r.moved, [{ name: 'big-electric-pole', asked: { x: o.x + 2.6, y: o.y - 4.4 }, at: { x: o.x + 3, y: o.y - 4 } }]);
  assert.deepEqual((await built(o)).sort(), wanted(o, plan));
  const again = await buildPlan(hands, { entities: plan, anchor: o });
  assert.ok(again.ok && again.already.length === 4 && !again.started && !again.moved, JSON.stringify(again));
});
