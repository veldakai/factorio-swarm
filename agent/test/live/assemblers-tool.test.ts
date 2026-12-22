// Live: the build_assemblers tool through the tool guard and the guarded hands over the real Player: a row of gears feeds a row of red
// science, which feeds labs. Nobody touches them for 5 game minutes and the packs are counted by the server (RCON). Then a row with three
// ingredients into chests, a row that starts from chests filled by hand, a row made longer, and links broken on purpose that it must name.
// Plates come from bottomless chests through loaders.
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { DIR_NUM, opposite, vec, type Dir } from '../../../rig/src/build.ts';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, truth, rcon } = await connect();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rowlive-'));
after(async () => { await rcon.lua('game.speed = 1').catch(() => {}); await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const own = new Ownership(dir, 'a1'), looks = new Looks(p);
const hands = guardHands(Object.assign(p, { looks }), { board: new Board(dir), agent: 'a1', own, mode: 'norm' });
const tool = guardTools(defaultTools(), new Board(dir), 'a1').get('build_assemblers')!;
const build = (input: object) => tool.run(hands, { machine: 'assembling-machine-1', input_b: 'none', input_c: 'none', output: 'belt', labs: 0, power_from: 'nearest', dry_run: false, reason: '', ...input }) as Promise<any>;
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));
type P = { x: number; y: number };
const SPEED = 2; // game speed while nobody acts

/** Flat empty grass of 120 x 120 tiles round o, the player at o with exactly these items, power near o and only the technologies a team has when it starts on rows. */
async function ground(o: P, items: Record<string, number>, power: P) {
  await truth(`local s, f = P.surface, P.force s.peaceful_mode = true s.request_to_generate_chunks({${o.x}, ${o.y}}, 3) s.force_generate_chunk_requests()
    for _, t in ipairs{'electronics', 'steam-power', 'automation-science-pack', 'automation'} do if f.technologies[t] then f.technologies[t].researched = true end end
    local box = {{${o.x - 60}, ${o.y - 60}}, {${o.x + 60}, ${o.y + 60}}}
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    local tiles = {} for x = ${o.x - 60}, ${o.x + 60} do for y = ${o.y - 60}, ${o.y + 60} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    P.teleport({${o.x}, ${o.y}}) f.chart(s, box)
    s.create_entity{name = 'electric-energy-interface', position = {${power.x}, ${power.y}}, force = f} s.create_entity{name = 'small-electric-pole', position = {${power.x + 2.5}, ${power.y + 0.5}}, force = f}
    ${Object.entries(items).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle(1500);
}
/** A belt of 4 tiles that ends at e running d, fed without end by item. */
const supply = (item: string, e: P, d: Dir) => { const b = vec(opposite(d)); return truth(`local s, f = P.surface, P.force
  for k = 0, 3 do s.create_entity{name = 'transport-belt', position = {${e.x} + ${b.x} * k, ${e.y} + ${b.y} * k}, direction = ${DIR_NUM[d]}, force = f} end
  s.create_entity{name = 'loader', position = {${e.x} + ${b.x} * 4.5, ${e.y} + ${b.y} * 4.5}, direction = ${DIR_NUM[d]}, type = 'output', force = f}
  s.create_entity{name = 'infinity-chest', position = {${e.x} + ${b.x} * 6, ${e.y} + ${b.y} * 6}, force = f}.set_infinity_container_filter(1, {name = '${item}', count = 200, mode = 'at-least'}) return true`); };
/** Counted by the server: packs made and packs used up in labs so far, and what machines, inserters and labs show. */
const state = (item: string): Promise<{ made: number; used: number; status: Record<string, Record<string, number>> }> => truth(`local names = {} for k, v in pairs(defines.entity_status) do names[v] = k end
  local st, r = P.force.get_item_production_statistics(P.surface), {status = {}}
  r.made = st.get_input_count('${item}') r.used = st.get_output_count('${item}')
  for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 90, type = {'assembling-machine', 'inserter', 'lab'}}) do local t = r.status[e.name] or {} r.status[e.name] = t local n = names[e.status] or '?' t[n] = (t[n] or 0) + 1 end
  return r`);
/** Lets the game run for n minutes; the research starts over each second, so it never ends. */
const minutes = async (n: number) => {
  const t0 = await truth('return game.tick');
  await rcon.lua('game.speed = ' + SPEED);
  for (const end = Date.now() + (n * 60_000 / SPEED) * 3; Date.now() < end && (await truth('if P.force.current_research then P.force.research_progress = 0 end return game.tick')) < t0 + n * 3600;) await settle(1000);
  await rcon.lua('game.speed = 1');
  const t1 = await truth('return game.tick');
  assert.ok(t1 >= t0 + n * 3600, 'the game ran for ' + n + ' minutes');
  return (t1 - t0) / 3600;
};
const PARTS = { 'assembling-machine-1': 14, lab: 10, inserter: 70, 'long-handed-inserter': 6, 'transport-belt': 330, 'small-electric-pole': 40, 'wooden-chest': 10 };
const at = (e: { at: string; runs: string }) => e.at + ', ' + e.runs;

test('gears feed red science, red science feeds labs: 5 game minutes untouched', async (t) => {
  const O = { x: 400, y: 0 };
  await ground(O, {}, { x: O.x - 36, y: O.y - 14 });
  await supply('iron-plate', { x: O.x - 34.5, y: O.y - 24.5 }, 'east');
  await supply('copper-plate', { x: O.x - 34.5, y: O.y + 14.5 }, 'east');
  await settle();
  const gears = { recipe: 'iron-gear-wheel', machines: 2, start_x: O.x - 20.5, start_y: O.y - 20.5, grows: 'east', side: 'right', input_a: (O.x - 34.5) + ', ' + (O.y - 24.5) + ', east' };
  const dry = await build({ ...gears, dry_run: true });
  t.diagnostic('dry run ' + JSON.stringify(dry));
  assert.ok(dry.ok && dry.missing['assembling-machine-1'] === 2 && dry.per_minute === 96, JSON.stringify(dry));
  const short = await build(gears);
  assert.ok(!short.ok && /short of/.test(short.reason), JSON.stringify(short));
  await truth(`${Object.entries(PARTS).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')} return true`);
  await truth("P.force.research_queue = {} P.force.technologies['steel-processing'].researched = false P.force.add_research('steel-processing') return true");
  await settle();
  const g = await build(gears);
  t.diagnostic('gears ' + JSON.stringify(g));
  assert.ok(g.ok && g.running, JSON.stringify(g));
  const red = { recipe: 'automation-science-pack', machines: 10, start_x: O.x - 20.5, start_y: O.y + 0.5, grows: 'east', side: 'right', input_a: (O.x - 34.5) + ', ' + (O.y + 14.5) + ', east', input_b: at(g.output_end), output: 'labs', labs: 10 };
  t.diagnostic('call ' + JSON.stringify(red));
  const r = await build(red);
  t.diagnostic('science ' + JSON.stringify(r));
  assert.ok(r.ok && r.running, JSON.stringify(r));
  assert.ok(own.owns('assembling-machine-1', { x: Number(r.first_machine.split(', ')[0]), y: Number(r.first_machine.split(', ')[1]) }), 'recorded as its own');
  await minutes(2); // machines and labs fill up
  const a = await state('automation-science-pack'), n = await minutes(5), b = await state('automation-science-pack');
  t.diagnostic('packs a minute: made ' + ((b.made - a.made) / n).toFixed(1) + ', used in labs ' + ((b.used - a.used) / n).toFixed(1) + '; ' + JSON.stringify(b.status));
  assert.ok((b.made - a.made) / n > 0.9 * r.per_minute, 'packs made');
  assert.ok(!Object.values(b.status).some((s) => s.no_power || s.no_recipe), JSON.stringify(b.status));
  const again = await build(red);
  assert.ok(again.ok && again.running && Object.keys(again.placed).length === 0, JSON.stringify(again));
});

test('three ingredients into chests; the same row one machine longer', async (t) => {
  const O = { x: 400, y: 160 };
  await ground(O, PARTS, { x: O.x - 30, y: O.y + 6 });
  for (const [k, item] of ['iron-plate', 'iron-gear-wheel', 'electronic-circuit'].entries()) await supply(item, { x: O.x - 24.5, y: O.y - 14.5 + 5 * k }, 'east');
  await settle();
  const end = (k: number) => (O.x - 24.5) + ', ' + (O.y - 14.5 + 5 * k) + ', east';
  const row = { recipe: 'inserter', machines: 2, start_x: O.x - 10.5, start_y: O.y + 0.5, grows: 'east', side: 'right', input_a: end(0), input_b: end(1), input_c: end(2), output: 'chest' };
  const r = await build(row);
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.ok && r.running && r.chests.length === 4, JSON.stringify(r));
  const longer = await build({ ...row, machines: 3 });
  t.diagnostic('longer ' + JSON.stringify(longer));
  assert.ok(longer.ok && longer.running && longer.placed['assembling-machine-1'] === 1, JSON.stringify(longer));
  await minutes(1);
  const a = await state('inserter'), n = await minutes(2), b = await state('inserter');
  t.diagnostic('inserters a minute ' + ((b.made - a.made) / n).toFixed(1) + ' of ' + longer.per_minute + '; ' + JSON.stringify(b.status));
  assert.ok((b.made - a.made) / n > 0.8 * longer.per_minute, 'inserters made');
});

test('from chests filled by hand, growing north with the machines on the left; an empty chest, then no power are named', async (t) => {
  const O = { x: 400, y: 320 };
  await ground(O, PARTS, { x: O.x + 14, y: O.y + 8 });
  const row = { recipe: 'automation-science-pack', machines: 3, start_x: O.x + 0.5, start_y: O.y + 4.5, grows: 'north', side: 'left', input_a: 'chest', input_b: 'chest' };
  const r = await build(row);
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.ok && r.running === false && /the chest at .* has no copper-plate: put some in it/.test(r.broken), JSON.stringify(r));
  await truth(`for _, i in ipairs{${r.inputs.map((x: any) => `{'${x.item}', ${x.from.replace('chest at ', '')}}`).join(', ')}} do P.surface.find_entity('wooden-chest', {i[2], i[3]}).insert{name = i[1], count = 100} end return true`);
  const full = await build(row);
  t.diagnostic(JSON.stringify(full));
  assert.ok(full.ok && full.running, JSON.stringify(full));
  await truth("for _, e in ipairs(P.surface.find_entities_filtered{name = 'electric-energy-interface', position = P.position, radius = 60}) do e.destroy() end return true");
  await settle(3000);
  const dark = await build(row);
  t.diagnostic(JSON.stringify(dark));
  assert.ok(dark.ok && dark.running === false && /^no power/.test(dark.broken), JSON.stringify(dark));
});
