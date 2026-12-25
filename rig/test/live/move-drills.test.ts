// Live: move_drills. Ten drills on the mined-out edge of a field, a belt to a chest: they are taken up and stand again on the rich ground, and
// coal arrives in the chest. On Nauvis with electric drills and a cliff in the field, on Vulcanus with big drills and lava in it, and on a field
// that is used up. A working line of iron with copper nearer to its empty drills stays a line of iron. Needs a server of its own: it makes the land it needs, and reads the whole game's checksum at the end.
import '../../src/live-guard.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';
import { moveDrills, unfinishedMoves } from '../../src/routines/move-drills.ts';
import { emptyFields, noteDug, readDrills } from '../../src/dry-drills.ts';
import { Looks } from '../../src/looks.ts';
import { Memory } from '../../src/memory.ts';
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

type Site = { planet: string; o: { x: number; y: number }; kind: string; /** Lua on x, y relative to the row: the ore on a tile, or nil. */ ore: string; more?: string; /** The player never saw them dig. */ unknown?: boolean };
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
  const { memory } = hands.looks, half = (size - 1) / 2; // what this player saw them dig while there was ore
  memory.moveTo(s.planet);
  if (!s.unknown) noteDug(memory, [0, 1, 2, 3, 4].flatMap((i) => [-1, 1].map((k) => ({ x: x - 5 * size + i * size + half + 0.5, y: y + 0.5 + k * (half + 1), ore: 'coal' }))), { tick: 0, wall: 0 });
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
  const here = async () => emptyFields(await readDrills(p.bridge, p.name, [], hands.looks.memory)).filter((f) => Math.hypot(f.at.x - s.o.x, f.at.y - s.o.y) < 60); // other sites leave theirs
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
test('a working line of iron, its first drills empty, copper nearer to them than iron: the job is iron, a call for copper touches nothing, no copper comes', async (t) => {
  const s: Site = { planet: 'nauvis', o: { x: 300, y: 1200 }, kind: 'electric-mining-drill', unknown: true, ore: 'return nil', more: `
    local function lay(name, x1, y1, x2, y2, n) for a = x1, x2 do for b = y1, y2 do s.create_entity{name = name, position = {300 + a + 0.5, 1200 + b + 0.5}, amount = n} end end end
    lay('iron-ore', -8, -4, 0, 4, 20000) lay('copper-ore', -40, -14, -16, -8, 9000) lay('iron-ore', -40, -40, 10, -18, 9000)
    for _, e in ipairs(s.find_entities_filtered{type = 'mining-drill', area = {{291, 1190}, {301, 1210}}}) do -- one placed without ore does not wake for ore laid later
      local c = {name = e.name, position = e.position, direction = e.direction, force = f} e.destroy() s.create_entity(c)
    end` };
  await make(s);
  await settle(8000);
  const { memory } = hands.looks, near = (q: { x: number; y: number }) => Math.hypot(q.x - s.o.x, q.y - s.o.y) < 60;
  const drills = (await readDrills(p.bridge, p.name, [], memory)).filter(near), first = drills.filter((d) => d.empty);
  assert.deepEqual([drills.length, first.length], [10, 4]);
  assert.equal(await truth(`local n = 0 for _, d in ipairs{${first.map((d) => `{${d.drop.x + 0.5}, ${d.drop.y + 0.5}}`).join(', ')}} do local b = P.surface.find_entities_filtered{type = 'transport-belt', position = d}[1] n = n + #b.get_transport_line(1).get_contents() + #b.get_transport_line(2).get_contents() end return n`), 0, 'nothing lies where the empty drills drop');
  const [f] = emptyFields(drills);
  assert.deepEqual([f!.ore, f!.drills.length, f!.of], ['iron-ore', 4, 10]);
  for (const dryRun of [true, false]) {
    const r = await moveDrills(hands, { ore: 'copper-ore', at: f!.at, dryRun });
    t.diagnostic(JSON.stringify(r));
    assert.equal(r.ok, false);
    assert.match(r.reason!, /not of copper-ore alone: iron-ore is on it/);
    assert.match(r.next!, /check what the belt feeds/);
    assert.equal(r.picked_up, 0);
  }
  const r = await moveDrills(hands, { ore: f!.ore, at: f!.at });
  t.diagnostic(JSON.stringify({ ...r, built: undefined }));
  assert.ok(r.ok, r.reason);
  assert.deepEqual([r.picked_up, r.wrong], [4, []]);
  await settle(45_000);
  const all: Record<string, number> = await truth(`local o = {iron = 0, copper = 0} local function add(l) for _, c in ipairs(l) do if c.name == 'iron-ore' then o.iron = o.iron + c.count elseif c.name == 'copper-ore' then o.copper = o.copper + c.count end end end
    add(P.surface.find_entities_filtered{name = 'steel-chest', position = {301.5, 1200.5}}[1].get_inventory(1).get_contents())
    for _, b in ipairs(P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}, position = {300, 1200}, radius = 60}) do for i = 1, b.get_max_transport_line_index() do add(b.get_transport_line(i).get_contents()) end end return o`);
  t.diagnostic(`in the chest and on the belts: ${JSON.stringify(all)}`);
  assert.equal(all.copper, 0);
  assert.ok(all.iron! > 0);

  // The whole line runs dry: what they were seen digging tells the ore; who never saw it gets no job and no move.
  assert.ok((await readDrills(p.bridge, p.name, [], memory)).filter(near).every((d) => d.ore === 'iron-ore'));
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'iron-ore', position = {300, 1200}, radius = 70}) do e.destroy() end
    for _, b in ipairs(P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}, position = {300, 1200}, radius = 60}) do b.clear_items_inside() end return true`);
  await settle(8000);
  await truth(`for _, b in ipairs(P.surface.find_entities_filtered{type = {'transport-belt', 'underground-belt'}, position = {300, 1200}, radius = 60}) do b.clear_items_inside() end return true`);
  await settle(2000);
  const dry = (await readDrills(p.bridge, p.name, [], memory)).filter(near);
  assert.ok(dry.length === 10 && dry.every((d) => d.empty && d.ore === 'iron-ore'), JSON.stringify(dry));
  const stranger = Object.assign(Object.create(p), { looks: new Looks(p) }) as typeof hands;
  assert.equal(emptyFields((await readDrills(p.bridge, p.name, [], stranger.looks.memory)).filter(near)).length, 0);
  const no = await moveDrills(stranger, { ore: 'copper-ore', at: f!.at });
  t.diagnostic(JSON.stringify(no));
  assert.match(no.reason!, /is not known/);
  assert.equal(no.picked_up, 0);
  await sameGame();
});
test('stopped with drills in the bag, the process started again: the kept plan is known and the same call ends it', async (t) => {
  const s: Site = { planet: 'nauvis', o: { x: 300, y: 1500 }, kind: 'electric-mining-drill', ore: 'if x >= -40 and x <= 10 and y >= -40 and y <= -9 then return 3000 end' };
  await make(s);
  const want = { ore: 'coal', at: { x: s.o.x - 8, y: s.o.y } }, ctl = new AbortController();
  const bag = (): Promise<number> => truth("return P.get_main_inventory().get_item_count('electric-mining-drill')");
  const watch = setInterval(() => { void bag().then((n) => { if (n >= 3) ctl.abort(); }).catch(() => {}); }, 200);
  const cut = await moveDrills(hands, { ...want, signal: ctl.signal }).finally(() => clearInterval(watch));
  const held = await bag();
  t.diagnostic(`stopped after ${cut.picked_up} drills, ${held} in the bag: ${JSON.stringify({ interrupted: cut.interrupted, next: cut.next })}`);
  assert.ok(cut.interrupted && held >= 3);
  const memory = new Memory();
  memory.restore(JSON.parse(JSON.stringify(hands.looks.memory.snapshot()))); // as resume.ts saves and loads it
  const again = Object.assign(Object.create(p), { looks: new Looks(p, memory) }) as typeof hands;
  const [open] = unfinishedMoves(memory).filter((m) => m.ore === 'coal');
  assert.deepEqual([open!.at, open!.kind], [want.at, s.kind]);
  const r = await moveDrills(again, { ore: open!.ore, at: open!.at });
  t.diagnostic(JSON.stringify({ ...r, built: undefined }));
  assert.ok(r.ok && !r.interrupted, r.reason);
  assert.deepEqual([r.status, r.wrong], [{ working: 10 }, []]);
  assert.equal(await bag(), 0);
  assert.deepEqual(unfinishedMoves(memory).filter((m) => m.ore === 'coal'), []);
  await sameGame();
});
