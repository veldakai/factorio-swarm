// Live: an inserter that stands says why, in look_at, look_around, look_by_hand's rows and the place check of `swarm play order`, and the
// rocket silo beside it names it (2026-12-25: a filter left over from an earlier job kept 43 processing units out for half an hour).
// Every reason is set up by RCON beside the player; a full checksum at the end shows that the reads changed nothing. Env as rig/test/live/fixture.ts.
import '../../../rig/src/live-guard.ts';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { arena, connect, env } from '../../../rig/test/live/fixture.ts';
import { feedBack, heldUpLines } from '../../../rig/src/feed-chest.ts';
import { parsePlaces, placeLine, readPlaces } from '../../../rig/src/order-places.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { lookAround, lookAt } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
const looks = new Looks(p), hands = noBoardHands(Object.assign(p, { looks }) as never);
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog], from = logs.map((f) => fs.statSync(f).size);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const me = await arena(truth), X = Math.floor(me.x), Y = Math.floor(me.y);
const clean = `for _, e in ipairs(P.surface.find_entities_filtered{area = {{${X} - 24, ${Y} - 16}, {${X} + 24, ${Y} + 16}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end`;
after(async () => { await truth(`${clean} return true`).catch(() => {}); p.close(); rcon.close(); });

await truth(`local X, Y, s = ${X}, ${Y}, P.surface
  ${clean}
  local tiles = {} for x = X - 24, X + 24 do for y = Y - 16, Y + 16 do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
  ${clean}
  P.teleport({X + 0.5, Y + 0.5})
  P.force.technologies['rocket-silo'].researched = true
  P.force.recipes['copper-cable'].enabled = true
  local function put(name, x, y, dir) return assert(s.create_entity{name = name, position = {X + x, Y + y}, direction = dir, force = P.force}, name) end
  -- an inserter that takes from the west (1) or the east (-1) side
  local function hand(x, y, from)
    for _, d in ipairs{4, 12} do local i = put('inserter', x, y, d) if (i.pickup_position.x < i.position.x) == (from ~= -1) then return i end i.destroy() end
  end
  local function chest(x, y, items, name) local c = put(name or 'iron-chest', x, y) for n, k in pairs(items) do c.insert{name = n, count = k} end return c end
  local function only(i, mode, item) i.use_filters = true i.inserter_filter_mode = mode if item then i.set_filter(1, item) end end
  put('electric-energy-interface', -10, 0) put('substation', -8, 0) put('substation', 4, -7)
  put('rocket-silo', 9.5, -4.5) chest(3.5, -4.5, {['processing-unit'] = 43}) only(hand(4.5, -4.5), 'whitelist', 'plastic-bar')
  put('assembling-machine-1', -4.5, -5.5).set_recipe('copper-cable') chest(-7.5, -5.5, {['iron-plate'] = 50}) hand(-6.5, -5.5)
  put('assembling-machine-1', -13.5, -5.5).set_recipe('copper-cable') chest(-10.5, -5.5, {['copper-plate'] = 100}) hand(-11.5, -5.5, -1)
  chest(-10.5, 3.5, {['iron-plate'] = 100}) hand(-9.5, 3.5) chest(-8.5, 3.5, {['iron-plate'] = 100}).get_inventory(defines.inventory.chest).set_bar(2)
  hand(-9.5, 5.5) put('iron-chest', -8.5, 5.5)
  local c, i = chest(-10.5, 7.5, {['iron-plate'] = 100}), hand(-9.5, 7.5) put('iron-chest', -8.5, 7.5)
  c.get_wire_connector(defines.wire_connector_id.circuit_red, true).connect_to(i.get_wire_connector(defines.wire_connector_id.circuit_red, true))
  local b = i.get_or_create_control_behavior() b.circuit_enable_disable = true b.circuit_condition = {first_signal = {type = 'item', name = 'iron-plate'}, comparator = '<', constant = 10}
  chest(-5.5, 3.5, {['iron-plate'] = 100}) only(hand(-4.5, 3.5), 'whitelist') put('iron-chest', -3.5, 3.5)
  chest(-5.5, 5.5, {['iron-plate'] = 100}) only(hand(-4.5, 5.5), 'blacklist', 'iron-plate') put('iron-chest', -3.5, 5.5)
  chest(-5.5, 7.5, {['iron-plate'] = 3000}, 'steel-chest') only(hand(-4.5, 7.5), 'whitelist', 'iron-plate') put('steel-chest', -3.5, 7.5)
  chest(7.5, 5.5, {['iron-plate'] = 100}) hand(8.5, 5.5) put('iron-chest', 9.5, 5.5)
  local sp = put('splitter', 3, 5.5, 0) sp.splitter_output_priority = 'left' sp.splitter_filter = 'coal' sp.splitter_input_priority = 'right'
  -- a powered roboport, a buffer chest with packs, requester chests; a requester far from it
  P.force.technologies['logistic-system'].researched = true
  local port = put('roboport', -14, 4) port.insert{name = 'logistic-robot', count = 5}
  local function ask(name, x, y, item, n) local r = put(name, x, y) r.get_logistic_sections().get_section(1).set_slot(1, {value = {type = 'item', name = item, quality = 'normal'}, min = n}) return r end
  ask('buffer-chest', -16.5, -1.5, 'utility-science-pack', 42).insert{name = 'utility-science-pack', count = 42}
  ask('requester-chest', -12.5, -1.5, 'utility-science-pack', 100)
  ask('requester-chest', -12.5, 0.5, 'uranium-235', 5)
  ask('requester-chest', 11.5, 2.5, 'uranium-235', 5)
  return true`);
await sleep(12_000); // the first cycles run out

const look = async (name: string, x: number, y: number) => { const r = await lookAt.run(hands, { name, x: X + x, y: Y + y, refresh: true }) as any; assert.equal(r.ok, true, JSON.stringify(r)); return r; };
const FILTER = 'its filter takes only plastic-bar, the chest holds 43 processing-unit';

test('look_at says why each inserter stands, and the filter also of one that works', async (t) => {
  const say = async (x: number, y: number) => { const r = await look('inserter', x, y); t.diagnostic(`${x},${y}: ${r.status} | ${r.filter ?? '-'} | ${r.stands ?? '-'}`); return r; };
  assert.equal((await say(4.5, -4.5)).stands, FILTER);
  assert.equal((await say(-6.5, -5.5)).stands, 'the assembling-machine-1 does not want iron-plate');
  assert.equal((await say(-11.5, -5.5)).stands, 'the assembling-machine-1 has enough copper-plate: its own output is full');
  assert.match((await say(-9.5, 3.5)).stands, /^the chest it puts into is full up to its red bar, set at 1 slot: 100 iron-plate$/);
  assert.equal((await say(-9.5, 5.5)).stands, 'nothing stands where it takes from');
  assert.equal((await say(-9.5, 7.5)).stands, 'stock limit reached (10 iron-plate)');
  assert.equal((await say(-4.5, 3.5)).stands, 'its filter is on but empty: it takes nothing, the chest holds 100 iron-plate');
  assert.equal((await say(-4.5, 5.5)).stands, 'its filter takes all but iron-plate, the chest holds 100 iron-plate');
  assert.equal((await say(8.5, 5.5)).stands, 'no pole reaches it');
  const works = await say(-4.5, 7.5);
  assert.deepEqual([works.status, works.filter, works.stands], ['working', 'takes only iron-plate', undefined]);
  assert.equal((await look('splitter', 3, 5.5)).filter, 'coal goes to the left output, all else to the right; input priority right');
});

test('look_at of a requester chest says why its request is not filled, and nothing once the box is ticked', async (t) => {
  const say = async (x: number, y: number) => { const r = await look('requester-chest', x, y); t.diagnostic(`${x},${y}: ${r.unfilled_requests ?? '-'}`); return r.unfilled_requests; };
  assert.equal(await say(-12.5, -1.5), 'asks for 100 utility-science-pack (has 0): 42 lie in buffer chests, but this chest does not take from them: chest_request sets the tick');
  assert.equal(await say(-12.5, 0.5), 'asks for 5 uranium-235 (has 0): nothing of it in this network');
  assert.equal(await say(11.5, 2.5), 'asks for 5 uranium-235 (has 0): no roboport covers it');
  const place = parsePlaces(`the chest at ${X - 12.5},${Y - 1.5}`);
  assert.match(placeLine(place[0]!, (await readPlaces(p.bridge, p.name, place))[0], []), /requester-chest .*this chest does not take from them: chest_request sets the tick/);
  await truth(`P.surface.find_entity('requester-chest', {${X - 12.5}, ${Y - 1.5}}).request_from_buffers = true return true`);
  await sleep(700);
  assert.equal(await say(-12.5, -1.5), undefined, 'robots are on the way');
  const held = () => truth(`return P.surface.find_entity('requester-chest', {${X - 12.5}, ${Y - 1.5}}).get_item_count('utility-science-pack')`);
  for (const end = Date.now() + 90_000; Date.now() < end && await held() < 42;) await sleep(1000); // five robots, one pack each
  await sleep(1000);
  assert.match(String(await say(-12.5, -1.5)), /^asks for 100 utility-science-pack \(has 42\): nothing of it in this network$/);
});

test('the silo names the inserter that keeps the processing units out', async (t) => {
  const r = await look('rocket-silo', 9.5, -4.5);
  t.diagnostic(`${r.status}: ${r.held_up}`);
  assert.match(r.held_up, new RegExp(`^the rocket-silo at ${X + 9.5},${Y - 4.5} waits for .*processing-unit.*; the inserter ${X + 4.5},${Y - 4.5} that feeds it stands: ${FILTER}$`));
  const rows = heldUpLines(await feedBack(p.bridge, p.name, { box: { left_top: { x: X - 20, y: Y - 12 }, right_bottom: { x: X + 20, y: Y + 12 } } }));
  t.diagnostic(rows.join(' || '));
  assert.ok(rows.some((l) => l.includes(FILTER)) && rows.some((l) => l.includes('does not want iron-plate')) && !rows.some((l) => /has enough/.test(l)));
});

test('look_around names a few faults and where the others are; the place check says the same', async (t) => {
  const r = await lookAround.run(hands, { limit: 50, refresh: true }) as any;
  const told = r.entities.filter((e: any) => e.stands);
  t.diagnostic(`${JSON.stringify(told.map((e: any) => e.stands))} more: ${r.more_inserters_stand}`);
  assert.equal(told.length, 5);
  assert.match(r.more_inserters_stand, /^-?[\d.]+,-?[\d.]+/);
  const places = parsePlaces(`set the filter of the inserter at ${X + 4.5},${Y - 4.5} and see the splitter at ${X + 3},${Y + 5.5}`), seen = await readPlaces(p.bridge, p.name, places);
  const lines = places.map((q, n) => placeLine(q, seen[n], []));
  t.diagnostic(lines.join(' || '));
  assert.ok(lines[0]!.includes(`stands: ${FILTER}`));
  assert.match(lines[1]!, /splitter .*coal goes to the left output/);
});

test('chests robots never fill or empty: the reason, what to put there and where it lies; quiet once something fills or empties them', async (t) => {
  await truth(`local X, Y, s = ${X}, ${Y}, P.surface
    local function put(name, x, y, dir) return assert(s.create_entity{name = name, position = {X + x, Y + y}, direction = dir, force = P.force}, name) end
    local function hand(x, y, from) for _, d in ipairs{4, 12} do local i = put('inserter', x, y, d) if (i.pickup_position.x < i.position.x) == (from ~= -1) then return i end i.destroy() end end
    put('passive-provider-chest', -18.5, -1.5).insert{name = 'processing-unit', count = 59}
    put('passive-provider-chest', -18.5, 0.5).insert{name = 'iron-stick', count = 7}
    local rail = put('assembling-machine-1', 0.5, -12.5) P.force.recipes['rail'].enabled = true rail.set_recipe('rail')
    put('passive-provider-chest', -2.5, -12.5) hand(-1.5, -12.5) put('iron-chest', 3.5, -12.5) hand(2.5, -12.5, -1)
    local m = put('assembling-machine-1', 6.5, -12.5) m.set_recipe('copper-cable') m.insert{name = 'copper-plate', count = 4}
    put('requester-chest', 9.5, -12.5) hand(8.5, -12.5) P.teleport({X + 0.5, Y - 9.5}) return true`);
  await sleep(6000);
  const say = async (x: number, y: number) => { const r = await look('inserter', x, y); t.diagnostic(`${x},${y}: ${r.status} | ${r.stands ?? '-'} | ${r.wrong_chest ?? '-'}`); return r; };
  assert.equal((await say(-1.5, -12.5)).stands, 'the chest it takes from is empty, and robots never fill a passive-provider-chest: replace it by a requester-chest that asks for stone, steel-plate, iron-stick (0 stone, 0 steel-plate, 7 iron-stick in this network)');
  assert.equal((await say(2.5, -12.5)).stands, 'the chest it takes from is empty: a requester-chest here that asks for iron-stick would be filled by robots (7 lie in this network)');
  const WRONG = 'robots do not take from the requester-chest it puts into, and nothing else does: use a passive-provider-chest there', sink = await say(8.5, -12.5);
  assert.deepEqual([sink.stands, sink.wrong_chest], [undefined, WRONG]);
  const silo = await look('rocket-silo', 9.5, -4.5);
  t.diagnostic(silo.rocket);
  assert.ok(silo.rocket.includes(`1 processing-unit (59 in the passive-provider-chest at ${X - 18.5}, ${Y - 1.5})`) && silo.rocket.includes('1 rocket-fuel (none in this network)'), silo.rocket);
  const rail = await look('assembling-machine-1', 0.5, -12.5);
  t.diagnostic(rail.held_up);
  assert.match(rail.held_up, /waits for .*iron-stick.* would be filled by robots \(7 lie in this network\)/);
  const round = await lookAround.run(hands, { limit: 50, refresh: true }) as any;
  t.diagnostic(JSON.stringify([round.entities.filter((e: any) => e.wrong_chest).length, round.more_inserters_stand]));
  await truth(`local X, Y, s = ${X}, ${Y}, P.surface
    for _, q in ipairs{{'inserter', 9.5, -13.5, 9.5, -12.5}, {'inserter', -2.5, -13.5, nil}} do for _, d in ipairs{0, 8} do
      local i = s.create_entity{name = q[1], position = {X + q[2], Y + q[3]}, direction = d, force = P.force}
      local south = i.pickup_position.y > i.position.y
      if south == (q[4] ~= nil) then break end i.destroy()
    end end return true`);
  await sleep(1500);
  assert.equal((await say(8.5, -12.5)).wrong_chest, undefined, 'an inserter takes from it now');
  assert.equal((await say(-1.5, -12.5)).stands, 'the chest it takes from is empty', 'an inserter fills it now');
  // a recycler that drops into the iron chest and has put out nothing yet; 'Trash unrequested' on the requester chest nothing else empties
  await truth(`local X, Y, s = ${X}, ${Y}, P.surface
    for _, y in ipairs{-13.5} do for _, x in ipairs{9.5, -2.5} do s.find_entity('inserter', {X + x, Y + y}).destroy() end end
    s.find_entity('requester-chest', {X + 9.5, Y - 12.5}).get_logistic_point(defines.logistic_member_index.logistic_container).trash_not_requested = true
    local into = {X + 3.5, Y - 12.5}
    for _, d in ipairs{0, 4, 8, 12} do for dx = -3, 3 do for dy = -4, 4 do
      local q = {X + 3.5 + dx / 2, Y - 12.5 + dy / 2}
      if s.can_place_entity{name = 'recycler', position = q, direction = d, force = P.force} then
        local r = s.create_entity{name = 'recycler', position = q, direction = d, force = P.force}
        if math.abs(r.drop_position.x - into[1]) <= 0.5 and math.abs(r.drop_position.y - into[2]) <= 0.5 then return true end
        r.destroy()
      end
    end end end error('no place for a recycler')`);
  await sleep(1500);
  assert.equal((await say(8.5, -12.5)).wrong_chest, undefined, 'robots take what it does not ask for');
  assert.equal((await say(2.5, -12.5)).stands, 'the chest it takes from is empty', 'a recycler fills it');
});

test('none of it desynced the client', async () => {
  const before = (await p.self()).tick;
  await truth('game.force_crc() return true');
  await sleep(4000);
  assert.deepEqual(logs.flatMap((f, n) => fs.readFileSync(f).subarray(from[n]).toString('utf8').split('\n').filter((l) => /desync/i.test(l))), []);
  assert.ok((await p.self()).tick > before + 60, 'the game did not go on');
});
