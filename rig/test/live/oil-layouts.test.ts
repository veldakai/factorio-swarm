// Live: the entity lists of playbooks/nauvis/oil-and-blue-science.md, read from the file, built with build_plan and fed by
// fixtures: plastic, sulfur and the three-ingredient machine must each give their product.
import '../../src/live-guard.ts';
import fs from 'node:fs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { buildPlan, type PlanEntry } from '../../src/routines/build-plan.ts';
import { Looks } from '../../src/looks.ts';
import { playbookPath } from '../../src/playbook-files.ts';

const ctx = await connect();
const { p, truth } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
await truth('return 1').catch(() => {});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const book = fs.readFileSync(playbookPath('oil-and-blue-science'), 'utf8');
const [plastic, sulfur, unit] = [...book.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as PlanEntry[]);

/** Clear ground, the bag with the plan's items, power north of the anchor's east side; builds the plan. */
async function build(plan: PlanEntry[]) {
  const home = await arena(truth, { x: 0, y: 140 });
  const o = { x: Math.floor(home.x) + 2, y: Math.floor(home.y) - 3 };
  const bag = plan.reduce<Record<string, number>>((n, e) => ({ ...n, [e.name]: (n[e.name] ?? 0) + 1 }), {});
  await truth(`local s = P.surface
    P.force.research_all_technologies()
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 20}, ${o.y - 15}}, {${o.x + 20}, ${o.y + 20}}}}) do if e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = ${o.x - 20}, ${o.x + 20} do for y = ${o.y - 15}, ${o.y + 20} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    P.force.chart(s, {{${o.x - 40}, ${o.y - 40}}, {${o.x + 40}, ${o.y + 40}}})
    P.clear_items_inside() ${Object.entries(bag).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await sleep(1500);
  const r = await buildPlan(hands, { entities: plan, anchor: o });
  assert.ok(r.ok && r.placed.length === plan.length, JSON.stringify(r));
  // power: a free source with a pole beside the plan's own poles
  await truth(`local s = P.surface
    s.create_entity{name = 'electric-energy-interface', position = {${o.x - 2}, ${o.y + 3}}, force = P.force}
    for _, d in ipairs{{-.5, 4.5}, {-.5, 2.5}, {-.5, 6.5}} do s.create_entity{name = 'small-electric-pole', position = {${o.x} + d[1], ${o.y} + d[2]}, force = P.force} end return true`);
  return o;
}

/** A free endless fluid on one tile. */
const source = (o: { x: number; y: number }, x: number, y: number, fluid: string) => truth(`local e = P.surface.create_entity{name = 'infinity-pipe', position = {${o.x + x}, ${o.y + y}}, force = P.force}
  e.set_infinity_pipe_filter{name = '${fluid}', percentage = 1} return true`);
/** Puts one item on a lane (1 or 2) of the belt tile at x, y. */
const lay = (o: { x: number; y: number }, x: number, y: number, lane: number, item: string) =>
  `do local b = P.surface.find_entity('transport-belt', {${o.x + x}, ${o.y + y}}) b.get_transport_line(${lane}).insert_at_back{name = '${item}'} end `;
async function until<T>(read: () => Promise<T>, good: (v: T) => boolean, feed = '', seconds = 90): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    if (feed) await truth(feed + 'return true');
    const v = await read();
    if (good(v) || Date.now() > end) return v;
    await sleep(300);
  }
}
const onBelt = (o: { x: number; y: number }, y: number, item: string): Promise<number> => truth(`local n = 0
  for _, b in ipairs(P.surface.find_entities_filtered{name = 'transport-belt', area = {{${o.x}, ${o.y + y - 0.4}}, {${o.x + 8}, ${o.y + y + 0.4}}}}) do for l = 1, 2 do n = n + b.get_transport_line(l).get_item_count('${item}') end end return n`);

test('plastic: two plants give bars onto the output belt', async () => {
  const o = await build(plastic);
  await source(o, -0.5, 0.5, 'petroleum-gas');
  const made = () => truth(`local r = {} for _, e in ipairs(P.surface.find_entities_filtered{name = 'chemical-plant', area = {{${o.x}, ${o.y}}, {${o.x + 6}, ${o.y + 4}}}}) do r[#r + 1] = e.products_finished end return r`);
  const each = await until<number[]>(made, (v) => v.every((n) => n >= 1), lay(o, 0.5, 5.5, 1, 'coal') + lay(o, 0.5, 5.5, 2, 'coal'));
  assert.ok(each.length === 2 && each.every((n) => n >= 1), JSON.stringify(each));
  assert.ok(await until(() => onBelt(o, 6.5, 'plastic-bar'), (n) => n > 0) > 0);
});

test('sulfur: water on the left stub, gas on the right, sulfur into the chest', async () => {
  const o = await build(sulfur);
  await source(o, 0.5, -0.5, 'water');
  await source(o, 2.5, -0.5, 'petroleum-gas');
  const n = await until<number>(() => truth(`return P.surface.find_entity('wooden-chest', {${o.x + 1.5}, ${o.y + 5.5}}).get_item_count('sulfur')`), (v) => v > 0);
  assert.ok(n > 0);
});

const RECIPES = [
  ['engine-unit', 'steel-plate', 'iron-gear-wheel', 'pipe'],
  ['advanced-circuit', 'plastic-bar', 'electronic-circuit', 'copper-cable'],
  ['chemical-science-pack', 'engine-unit', 'advanced-circuit', 'sulfur'],
] as const;
for (const [recipe, a, b, far] of RECIPES) {
  test(`the three-ingredient machine gives ${recipe}`, async () => {
    const o = await build(unit.map((e) => (e.recipe ? { ...e, recipe } : e)));
    const feed = lay(o, 0.5, 1.5, 1, a) + lay(o, 0.5, 1.5, 2, b) + lay(o, 0.5, 0.5, 1, far) + lay(o, 0.5, 0.5, 2, far);
    const n = await until(() => onBelt(o, 7.5, recipe), (v) => v > 0, feed, 120);
    assert.ok(n > 0);
  });
}
