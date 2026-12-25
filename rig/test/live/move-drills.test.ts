// Live: move_drills. Ten drills on the mined-out edge of a field, a belt to a chest: they are taken up and stand again on the rich ground, and
// coal arrives in the chest. On Nauvis with electric drills and a cliff in the field, on Vulcanus with big drills and lava in it, and on a field
// that is used up. Needs a server of its own: it makes the land it needs, and reads the whole game's checksum at the end.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';
import { moveDrills } from '../../src/routines/move-drills.ts';
import { emptyFields, readDrills } from '../../src/dry-drills.ts';
import { Looks } from '../../src/looks.ts';
import { seedNests } from '../../src/threats.ts';
import { readPlace } from '../../src/place.ts';
import type { Step } from '../../src/bridge.ts';

const ctx = await connect();
const { p, truth, rcon } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
after(async () => { await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Presses of keys and mouse buttons sent. */
let keys = 0, clicks = 0;
const raw = p.bridge.raw.bind(p.bridge);
const count = (s: Step & { down?: boolean; steps?: Step[] }): void => { if (s.op === 'seq') { for (const x of s.steps ?? []) count(x); return; } if (s.down === false) return; if (s.op === 'key') keys++; if (s.op === 'mouse_button') clicks++; };
p.bridge.raw = ((req: Step, ...a: []) => { count(req); return raw(req, ...a); }) as typeof p.bridge.raw;

type Site = { planet: string; o: { x: number; y: number }; kind: string; /** Lua on x, y relative to the row: the ore on a tile, or nil. */ ore: string; more?: string };
/** Flat land, ten drills without ore on both sides of a belt that runs east to the origin, an inserter and a chest at its end, power. */
async function make(s: Site): Promise<void> {
  const size = s.kind === 'big-mining-drill' ? 5 : 3, { x, y } = s.o;
  await truth(`P.force.research_all_technologies() local s = game.planets['${s.planet}'].surface or game.planets['${s.planet}'].create_surface() s.peaceful_mode = true
    P.opened = nil P.clear_cursor() s.request_to_generate_chunks({${x}, ${y}}, 4) s.force_generate_chunk_requests() P.teleport({${x}, ${y + 12}}, s) return true`);
  await truth(`local s, f = P.surface, P.force
    local box = {{${x - 70}, ${y - 70}}, {${x + 70}, ${y + 40}}}
    P.get_main_inventory().clear()
    local tiles, land = {}, '${s.planet}' == 'vulcanus' and 'volcanic-ash-flats' or 'grass-1'
    for a = -70, 70 do for b = -70, 40 do tiles[#tiles + 1] = {name = land, position = {${x} + a, ${y} + b}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = box}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    local start, half = -${5 * size}, ${(size - 1) / 2}
    for a = start, -1 do s.create_entity{name = 'transport-belt', position = {${x} + a + 0.5, ${y} + 0.5}, direction = defines.direction.east, force = f} end
    s.create_entity{name = 'fast-inserter', position = {${x} + 0.5, ${y} + 0.5}, direction = defines.direction.west, force = f}
    s.create_entity{name = 'steel-chest', position = {${x} + 1.5, ${y} + 0.5}, force = f}
    for i = 0, 4 do for _, k in ipairs{-1, 1} do
      s.create_entity{name = '${s.kind}', position = {${x} + start + i * ${size} + half + 0.5, ${y} + 0.5 + k * (half + 1)}, direction = k < 0 and defines.direction.south or defines.direction.north, force = f}
    end end
    for a = start, 5, 7 do for _, b in ipairs{-${size} - 0.5, ${size} + 1.5} do s.create_entity{name = 'medium-electric-pole', position = {${x} + a + 0.5, ${y} + b}, force = f} end end
    for b = -2.5, ${size} + 1.5, 4 do s.create_entity{name = 'medium-electric-pole', position = {${x} + 3.5, ${y} + b}, force = f} end
    s.create_entity{name = 'medium-electric-pole', position = {${x} + 1.5, ${y} - 1.5}, force = f}
    s.create_entity{name = 'medium-electric-pole', position = {${x} + 5.5, ${y} - 3.5}, force = f}
    s.create_entity{name = 'electric-energy-interface', position = {${x} + 8, ${y} - 3}, force = f}
    ${s.more ?? ''}
    for a = -60, 60 do for b = -60, 30 do local n = (function(x, y) ${s.ore} end)(a, b)
      local q = {${x} + a + 0.5, ${y} + b + 0.5}
      if n and s.get_tile(q).name == land then s.create_entity{name = 'coal', position = q, amount = n, enable_cliff_removal = false} end end end
    f.chart(s, box)
    for n, c in pairs{['transport-belt'] = 200, ['underground-belt'] = 10, ['medium-electric-pole'] = 40} do P.insert{name = n, count = c} end return true`);
  await settle(s.planet === 'nauvis' ? 3000 : 6000); // a look at the areas of demolishers holds for 5 s
}
const chest = (s: Site): Promise<number> => truth(`return P.surface.find_entities_filtered{name = 'steel-chest', position = {${s.o.x} + 1.5, ${s.o.y} + 0.5}}[1].get_item_count('coal')`);
/** The client ran the reads and is still in the game after the server compared the whole state. */
async function sameGame(): Promise<void> {
  await truth('game.force_crc() return true');
  await settle(6000);
  assert.equal(await truth('return P.connected'), true, 'the client left the game');
  assert.ok((await p.self()).reach);
}

/** Cliffs and lava tiles in the field. */
const inTheWay = (s: Site): Promise<number> => truth(`local box = {{${s.o.x - 60}, ${s.o.y - 60}}, {${s.o.x + 60}, ${s.o.y}}} return P.surface.count_entities_filtered{type = 'cliff', area = box} + P.surface.count_tiles_filtered{name = 'lava', area = box}`);

async function moves(s: Site, t: { diagnostic(m: string): void }): Promise<void> {
  await make(s);
  const blocked = await inTheWay(s);
  assert.equal(blocked > 0, !!s.more, 'the cliffs or the lava of the site');
  const here = async () => emptyFields(await readDrills(p.bridge, p.name)).filter((f) => Math.hypot(f.at.x - s.o.x, f.at.y - s.o.y) < 60); // other sites leave theirs
  const fields = await here();
  assert.equal(fields.length, 1, JSON.stringify(fields));
  assert.equal(fields[0]!.drills.length, 10);
  assert.equal(fields[0]!.ore, 'coal');
  const want = { ore: 'coal', at: fields[0]!.at };
  const dry = await moveDrills(hands, { ...want, dryRun: true });
  t.diagnostic('dry run: ' + JSON.stringify({ ...dry, built: undefined }));
  assert.ok(dry.ok, dry.reason);
  assert.equal(dry.picked_up, 0);
  assert.deepEqual(dry.missing, {});
  keys = clicks = 0;
  const began = Date.now();
  let first: number | undefined;
  const watch = setInterval(() => { void chest(s).then((n) => { if (n > 0) first ??= Date.now() - began; }).catch(() => {}); }, 1000);
  try {
    const r = await moveDrills(hands, want);
    t.diagnostic(JSON.stringify({ ...r, built: undefined }));
    t.diagnostic(`${s.planet} ${s.kind}: ${r.seconds} s, ${keys} key presses, ${clicks} mouse presses`);
    assert.ok(r.ok, r.reason);
    assert.equal(r.picked_up, 10);
    for (let i = 0; i < 90 && first === undefined; i++) await settle(1000);
    assert.ok(first !== undefined, 'no coal arrived');
    await settle(20_000);
    t.diagnostic(`first coal in the chest after ${Math.round(first / 1000)} s, ${await chest(s)} coal 20 s later`);
    assert.deepEqual(r.wrong, []);
  } finally { clearInterval(watch); }
  const states: Record<string, number> = await truth(`local o = {} for _, e in ipairs(P.surface.find_entities_filtered{name = '${s.kind}', position = {${s.o.x}, ${s.o.y}}, radius = 90}) do for k, v in pairs(defines.entity_status) do if v == e.status then o[k] = (o[k] or 0) + 1 end end end return o`);
  t.diagnostic('drills: ' + JSON.stringify(states));
  assert.equal((states.working ?? 0) + (states.waiting_for_space_in_destination ?? 0), 10);
  assert.equal((await here()).length, 0);
  assert.equal(await inTheWay(s), blocked, 'cliffs and lava are as before');
  await sameGame();
}

test('Nauvis, electric drills: the ore lies 9 tiles north', (t) => moves({ planet: 'nauvis', o: { x: 300, y: 300 }, kind: 'electric-mining-drill', ore: 'if x >= -40 and x <= 10 and y >= -40 and y <= -9 then return 3000 end' }, t));
test('Nauvis, a row of cliffs inside the field', (t) => moves({ planet: 'nauvis', o: { x: 300, y: 600 }, kind: 'electric-mining-drill', ore: 'if x >= -30 and x <= 6 and y >= -36 and y <= -9 then return 3000 end',
  more: "for i = 0, 5 do s.create_entity{name = 'cliff', position = {300 - 22 + i * 4, 600 - 18}, cliff_orientation = 'west-to-east', force = 'neutral'} end" }, t));
/** No demolisher lives where the next site is made. */
const PLANET = "for a = 5, 13 do for b = 5, 13 do local t = s.get_territory_for_chunk{a, b} if t then for _, u in ipairs(t.get_segmented_units()) do u.destroy() end end end end";
test('Vulcanus, the field in the area of a living demolisher: nothing is touched', async (t) => {
  const s: Site = { planet: 'vulcanus', o: { x: 900, y: 900 }, kind: 'big-mining-drill', ore: 'if x >= -50 and x <= 20 and y >= -44 and y <= -12 then return 9000 end' };
  await make(s);
  assert.ok(await truth('local t = P.surface.get_territory_for_chunk{27, 27} return t ~= nil and #t.get_segmented_units() > 0'), 'no demolisher lives there');
  const r = await moveDrills(hands, { ore: 'coal', at: { x: 878, y: 900 } });
  t.diagnostic(JSON.stringify(r));
  assert.match(r.reason!, /in the area of a living demolisher/);
  assert.equal(r.picked_up, 0);
});
test('Vulcanus, big drills, lava inside the field', (t) => moves({ planet: 'vulcanus', o: { x: 300, y: 300 }, kind: 'big-mining-drill', ore: 'if x >= -50 and x <= 20 and y >= -44 and y <= -12 then return 9000 end',
  more: PLANET + " local lava = {} for a = -22, -12 do for b = -34, -22 do lava[#lava + 1] = {name = 'lava', position = {300 + a, 300 + b}} end end s.set_tiles(lava)" }, t));
test('a field used up: nothing is touched and the next field is named', async (t) => {
  const s: Site = { planet: 'nauvis', o: { x: 300, y: 900 }, kind: 'electric-mining-drill', ore: 'if x >= -30 and x <= 6 and y >= -12 and y <= -9 then return 1 end' };
  await make(s);
  await truth(`local s = P.surface s.request_to_generate_chunks({460, 900}, 2) s.force_generate_chunk_requests()
    for _, e in ipairs(s.find_entities_filtered{area = {{420, 860}, {500, 940}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    for a = 450, 470 do for b = 890, 910 do s.create_entity{name = 'coal', position = {a + 0.5, b + 0.5}, amount = 5000} end end
    P.force.chart(s, {{420, 860}, {500, 940}}) return true`);
  await settle(2000);
  await readPlace(p.bridge, p.name); // nests are kept by planet, and the case before was on another
  seedNests(p.bridge, [{ x: 380, y: 930, worm: false }, { x: 385, y: 935, worm: true }, { x: 380, y: 1100, worm: false }]); // as remembered from an earlier look
  const r = await moveDrills(hands, { ore: 'coal', at: { x: s.o.x - 8, y: s.o.y } });
  t.diagnostic(JSON.stringify(r));
  assert.equal(r.ok, false);
  assert.match(r.reason!, /no place for these drills/);
  assert.equal(r.picked_up, 0);
  assert.ok(r.next_field, r.next);
  assert.deepEqual(r.next_field.nests_on_the_way, ['2 at 380, 930']);
  await sameGame();
});
