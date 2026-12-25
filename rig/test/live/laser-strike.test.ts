// Live: laser_strike on a surface of its own. A nest like the owner's southern one falls back before one block and the pole lines carry the loss of
// any one pole; every refusal names what is missing; when the power is cut in the middle the call ends and leaves no ghost; lasers come back
// into the chests; the northern nest is refused without laser research and held off with it. No desync afterwards. RCON is for the
// fixture, the full checksum and the truth. Takes about 8 minutes and 100 construction robots.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, env } from './fixture.ts';
import { NORTH, powerIs, SOUTH, strikeGround, type Base, type Nest } from './strike-fixture.ts';
import { Looks } from '../../src/looks.ts';
import { laserStrike, readStrikeSite, type StrikeOptions, type StrikeResult } from '../../src/routines/laser-strike.ts';
import { removeGhosts } from '../../src/routines/remove-ghosts.ts';
import { forgetNests, readThreats } from '../../src/threats.ts';
import { smoke } from '../../src/sense-smoke.ts';

const { p, rcon, truth } = await connect();
const hands = Object.assign(p, { looks: new Looks(p) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const name = `strike-${Date.now() % 1e6}`, AIM = { x: 14, y: 0 };
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog], from = logs.map((f) => fs.statSync(f).size);
const home = await truth('return {surface = P.surface.name, x = P.position.x, y = P.position.y}');
after(async () => {
  await truth(`P.teleport({${home.x}, ${home.y}}, '${home.surface}') if game.surfaces['${name}'] then game.delete_surface('${name}') end return true`).catch(() => {});
  p.close(); rcon.close();
});
const ground = async (nest: Nest, base: Base = {}) => { forgetNests(p.bridge, () => true); await strikeGround(truth, name, nest, base); await p.until(() => p.self(), (s) => s.surface === name, 10_000); };
const call = async (o: Partial<StrikeOptions> = {}): Promise<StrikeResult> => {
  const r = await laserStrike(hands, { ...AIM, action: 'strike', ...o });
  assert.equal((await p.view()).render_mode, 'game', 'the map stayed open');
  assert.equal(await truth('return P.cursor_ghost == nil and not P.cursor_stack.valid_for_read'), true, 'something is left in the hand');
  return r;
};
const ghosts = () => truth(`local n = 0 for _, g in ipairs(P.surface.find_entities_filtered{type = 'entity-ghost', area = {{-44, -60}, {60, 60}}}) do n = n + 1 end return n`) as Promise<number>;
const chest = (item: string, n: number) => truth(`local c = P.surface.find_entities_filtered{name = 'passive-provider-chest'}[1] c.remove_item{name = '${item}', count = 10000} if ${n} > 0 then c.insert{name = '${item}', count = ${n}} end return true`);
/** The refusal whose list has this line; nothing is drawn. */
const refuses = async (why: RegExp, o: Partial<StrikeOptions> = {}) => {
  await sleep(700); // the client has the fixture's change
  const r = await call({ dryRun: true, ...o });
  assert.equal(r.ok, false, r.line);
  assert.match([...(r.missing ?? []), r.reason].join(' | '), why);
  assert.equal(await ghosts(), 0);
  return r;
};

test('every refusal names what is missing, and nothing is drawn', async () => {
  await ground(SOUTH);
  const good = await call({ dryRun: true });
  assert.equal(good.ok, true, good.reason);
  assert.match(good.rule!, /^23 lasers for /);
  await chest('laser-turret', 15);
  await refuses(/bring in one trip into the passive-provider-chest at -56\.5, 0\.5: \d+ laser-turret \(15 of \d+\)/);
  await chest('laser-turret', 60); await chest('medium-electric-pole', 12);
  await refuses(/medium-electric-pole \(12 of \d+\)/);
  await chest('medium-electric-pole', 100); await chest('repair-pack', 0);
  await refuses(/\d+ repair-pack \(0 of \d+\)/);
  await chest('repair-pack', 100);
  await truth(`local s = P.surface ${powerIs(10)} return true`);
  await refuses(/MW power \((9\.9|10) MW to spare, 20 lasers draw 24 MW/);
  // Panels that make 200 MW at noon are no power for a strike; full accumulators are, for as long as they last.
  await truth("local s = P.surface s.find_entities_filtered{name = 'electric-energy-interface'}[1].destroy() s.solar_power_multiplier = 200 / 0.06 s.create_entity{name = 'solar-panel', position = {-72.5, -10.5}, force = P.force} return true");
  const noon = await refuses(/MW power \(0 MW to spare, 20 lasers draw 24 MW/);
  assert.match(noon.notes!.join(), /the (199|200)(\.\d)? MW of the solar panels do not count/);
  await truth(`local s = P.surface s.find_entities_filtered{name = 'solar-panel'}[1].destroy() ${powerIs(200)} return true`);
  await truth("local r = P.surface.find_entities_filtered{name = 'roboport'}[1] r.get_inventory(defines.inventory.roboport_robot).remove{name = 'construction-robot', count = 40} return true");
  await refuses(/idle construction robots \(20 of \d+/);
  await truth("local r = P.surface.find_entities_filtered{name = 'roboport'}[1] r.insert{name = 'construction-robot', count = 40} return true");
  await chest('laser-turret', 0); // the robots leave the ghosts alone
  await truth(`for i = 0, 4 do P.surface.create_entity{name = 'entity-ghost', inner_name = 'laser-turret', position = {-60 + 3 * i, 30}, force = P.force} end return true`);
  await refuses(/5 old ghosts of laser-turret in the network would take the parts, the first at -?\d+, 30: let the robots finish them; those nobody needs go with remove_ghosts/); // they lie west of the block, outside the count
  const cleared = await removeGhosts(hands, { x1: -64, y1: 26, x2: -44, y2: 34 });
  assert.deepEqual([cleared.ok, cleared.removed], [true, { 'laser-turret': 5 }], cleared.reason);
  await chest('laser-turret', 60);
  await truth(`P.character.get_inventory(defines.inventory.character_armor).clear() P.teleport({-46, 12}) return true`);
  await refuses(/you stand at -46, 12 without armour: go back or gear_up first/);
  await truth(`P.teleport({-150, 0}) return true`);
  assert.equal((await call({ dryRun: true })).ok, true, 'far away nobody needs armour');
});

test('no roboport in reach: the answer names a free place 35 to 50 tiles off, out of the worms\' reach; a wide water: the pole line does not join', async () => {
  // Nothing gives sight there: the nest is known from a look at the threats, as look_threats keeps it, and then lies under fog.
  await ground(SOUTH, { port: false });
  await truth('P.force.chart(P.surface, {{-40, -40}, {60, 60}}) return true');
  await p.until(() => readThreats(p.bridge, p.name, { left_top: { x: -40, y: -40 }, right_bottom: { x: 60, y: 60 } }), (t) => t.nests.length >= 11, 10_000);
  await p.until(() => readStrikeSite(hands, AIM, []), (s) => !s.seen && !s.foes.length, 60_000);
  const at = (await refuses(/no working roboport reaches .* build a roboport at -?\d+, -?\d+, outside every worm's reach/)).roboport_at!;
  const d = await truth(`local o, ok = {}, P.surface.can_place_entity{name = 'roboport', position = {${at.x}, ${at.y}}, force = P.force} for _, w in ipairs(P.surface.find_entities_filtered{type = 'turret', force = 'enemy'}) do o[#o + 1] = {d = math.sqrt((w.position.x - ${at.x}) ^ 2 + (w.position.y - ${at.y}) ^ 2), range = w.prototype.attack_parameters.range} end return {ok = ok, worms = o}`);
  assert.equal(d.ok, true);
  assert.ok(d.worms.every((w: { d: number; range: number }) => w.d > w.range) && Math.min(...d.worms.map((w: { d: number }) => w.d)) <= 50 && Math.min(...d.worms.map((w: { d: number }) => w.d)) >= 35, JSON.stringify(d.worms));
  await ground(SOUTH, { moat: true });
  await refuses(/the pole line does not join the network: .* one wire reaches 9/);
});

test('the southern nest: one block stands, its front falls, any one pole may be lost; the lasers come back into the chests', async () => {
  await ground(SOUTH, { robots: 100 });
  const r = await call();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.lasers!.with_power >= 16 && r.nest!.killed !== 'nothing', r.line);
  assert.match(r.next!, /laser_strike at .* take_back at/);
  const dark = await truth(`local s, bad = P.surface, {}
    for _, e in ipairs(s.find_entities_filtered{type = {'unit', 'turret', 'unit-spawner'}, force = 'enemy'}) do e.destroy() end
    local port = s.find_entities_filtered{name = 'roboport'}[1]
    local function lit() local n = 0 for _, l in ipairs(s.find_entities_filtered{name = 'laser-turret'}) do if l.electric_network_id == port.electric_network_id then n = n + 1 end end return n end
    local all = #s.find_entities_filtered{name = 'laser-turret'}
    for _, q in ipairs(s.find_entities_filtered{name = 'medium-electric-pole', area = {{-45, -60}, {20, 60}}}) do
      local at, wires = q.position, {}
      local c = q.get_wire_connector(defines.wire_connector_id.pole_copper, true)
      for _, w in ipairs(c.connections) do wires[#wires + 1] = w.target end
      c.disconnect_all()
      local n = lit()
      if n < all - 3 then bad[#bad + 1] = at.x .. ', ' .. at.y .. ': ' .. n .. ' of ' .. all end
      for _, w in ipairs(wires) do c.connect_to(w, false) end
    end
    return {all = all, bad = bad}`);
  assert.deepEqual(Object.values(dark.bad), [], 'the loss of one pole darkens the block');
  const before = await truth("return P.surface.count_entities_filtered{name = 'laser-turret'}");
  const back = await call({ ...r.block!, action: 'take_back' });
  assert.deepEqual([back.ok, back.taken], [true, before], JSON.stringify(back));
  assert.equal(await truth("return P.surface.count_entities_filtered{name = 'laser-turret'}"), 0);
  assert.ok(await truth("return P.surface.count_entities_filtered{name = 'medium-electric-pole', area = {{-45, -60}, {20, 60}}}") > 8, 'the poles stay');
});

test('the power is cut while the lasers go up: the call gives up after 25 s, no ghost is left', async () => {
  await ground(SOUTH, { robots: 100 });
  let over = false;
  const cut = (async () => {
    while (!over && await truth("return P.surface.count_entities_filtered{name = 'laser-turret'}") < 5) await sleep(300);
    await truth("P.surface.find_entities_filtered{name = 'electric-energy-interface'}[1].destroy() return true");
  })();
  const r = await call();
  over = true;
  await cut;
  assert.equal(r.ok, false, r.line);
  assert.match(r.line ?? '', /given up: 2\d s after the drawing only \d+ of 23 lasers stood with power/, JSON.stringify(r));
  await sleep(1000);
  assert.equal(await truth(`local n = 0 for _, g in ipairs(P.surface.find_entities_filtered{type = 'entity-ghost', area = {{-44, -60}, {60, 60}}}) do if g.ghost_name == 'laser-turret' then n = n + 1 end end return n`), 0, JSON.stringify(r));
});

test('the northern nest: refused without laser research, held off with it', async () => {
  await ground(NORTH, { robots: 100 });
  await refuses(/too strong for one block: 51 lasers .* Next: action creep at the same place, .* research laser damage/, { y: 2 });
  await ground(NORTH, { robots: 100, research: [4, 3] });
  const r = await call({ y: 2 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.lasers!.with_power >= 19, r.line);
});

test('every sense reads beside it, and the client stays in the game over a full checksum', async () => {
  assert.deepEqual((await smoke(p.bridge, p.name)).filter((o) => !o.ok).map((o) => `${o.name}: ${o.error}`), []);
  await truth('game.force_crc() return true');
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(500)) assert.deepEqual(logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l))).slice(0, 3), []);
  await p.self();
});
