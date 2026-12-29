// Live: platform_go as an agent calls it: a look, refusals of a platform that is not ready, a plan of two stops flown out and back, a pause and a
// new plan on the way, an item to wait for, a stop in the middle. RCON only sets up and checks.
import '../../../rig/src/live-guard.ts';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, HUMAN_PREFIX } from '../../src/board.ts';
import { useNests } from '../../src/losses-nests.ts';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
// The first RCON command on a fresh server may fail (achievements warning).
await truth('return 1').catch(() => truth('return 1'));
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tool = defaultTools({}).get('platform_go')!;
// The calls with go_anyway need an open order that grants it.
const orders = fs.mkdtempSync(path.join(os.tmpdir(), 'order-')), board = new Board(orders);
useNests(hands.looks.memory!, board, 'mira');
assert.equal((await board.postHuman(HUMAN_PREFIX + 'lead', 'mira', ['This once: go_anyway true.'])).ok, true);
const MAG = 'firearm-magazine';
const NAUVIS = { planet: 'nauvis', wait_seconds: 30 }, VULCANUS = { planet: 'vulcanus', wait_seconds: 30 };
/** The stop over Nauvis as the tool sets it for a ship without a layout: 35 minutes and 900 magazines. */
const HOME = `nauvis: time 126000, item_count ${MAG}≥900`;
const call = async (input: Record<string, unknown>, signals?: AbortSignal[]) => {
  const t0 = Date.now(), r = (await callTool(tool, hands, { platform: '', stops: [], start: false, min_magazines: 0, go_anyway: false, dry_run: false, ...input }, { limitMs: 200_000, ...(signals ? { signals } : {}) })).result as any;
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s`, JSON.stringify(r));
  return r;
};
const plain = async () => { const s = await p.self(); assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]); };
const Q = 'local q for _, x in pairs(P.force.platforms) do q = x end local s = q.surface ';
/** What the server holds: the plan, the switch, the place, the speed in km/s. */
const server = () => truth(Q + `local z, l = q.get_schedule(), {}
  for i, r in ipairs(z.get_records() or {}) do local c = {} for k, w in ipairs(r.wait_conditions) do c[k] = w.type .. ' ' .. (w.ticks or w.condition and w.condition.first_signal.name .. w.condition.comparator .. w.condition.constant or '') end l[i] = r.station .. ': ' .. table.concat(c, ', ') end
  return {plan = l, current = z.current, paused = q.paused, at = q.space_location and q.space_location.name or 'space', speed = q.speed * 60, way = q.distance}`);
const until = async (ok: (s: any) => boolean, ms: number) => {
  const t0 = Date.now(), r = await p.until(server, ok, ms, 500);
  assert.ok(r.held, JSON.stringify(r.value));
  console.log(`after ${((Date.now() - t0) / 1000).toFixed(0)} s: ${JSON.stringify(r.value)}`);
  return r.value;
};
/** Fluids in the tanks and the thruster, magazines in the turrets and the hub. */
const supply = (o: { fuel?: number; oxidizer?: number; turrets?: [number, number]; hub?: number }) => truth(Q + `local o = helpers.json_to_table('${JSON.stringify({ fuel: 25000, oxidizer: 25000, turrets: [20, 20], hub: 900, ...o })}')
  local v = s.find_entities_filtered{name = 'thruster'}[1]
  local tank = s.find_entities_filtered{name = 'storage-tank'}
  table.sort(tank, function(a, b) return a.position.x < b.position.x end)
  if v then v.clear_fluid_inside() end
  for _, t in ipairs(tank) do t.clear_fluid_inside() end
  for i, f in ipairs{{'thruster-fuel', o.fuel}, {'thruster-oxidizer', o.oxidizer}} do
    if f[2] > 0 then tank[i].insert_fluid{name = f[1], amount = f[2]} end
  end
  for i, t in ipairs(s.find_entities_filtered{name = 'gun-turret'}) do t.get_inventory(1).clear() if o.turrets[i] > 0 then t.insert{name = '${MAG}', count = o.turrets[i]} end end
  local h = q.hub.get_inventory(1) h.remove{name = '${MAG}', count = 100000} if o.hub > 0 then h.insert{name = '${MAG}', count = o.hub} end
  return 1`);

before(async () => {
  await p.neutral(5000);
  console.log(JSON.stringify(await truth(`local f, n = P.force, game.surfaces.nauvis
    local function r(k) local t = f.technologies[k] for x in pairs(t.prerequisites) do if not f.technologies[x].researched then r(x) end end t.researched = true end
    f.reset() f.lock_space_location('vulcanus')
    r('rocket-silo') r('space-science-pack') r('space-platform-thruster') r('planet-discovery-vulcanus')
    n.peaceful_mode = true
    for _, e in ipairs(n.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    game.map_settings.asteroids.spawning_rate = 0
    for _, q in pairs(f.platforms) do q.destroy(0) end
    local q = f.create_space_platform{name = 'Pelican', planet = 'nauvis', starter_pack = 'space-platform-starter-pack'} q.apply_starter_pack()
    local s, tiles, o = q.surface, {}, {}
    for x = -8, 7 do for y = 5, 10 do tiles[#tiles+1] = {name = 'space-platform-foundation', position = {x, y}} end end
    for x = -5, 4 do for y = -7, -6 do tiles[#tiles+1] = {name = 'space-platform-foundation', position = {x, y}} end end
    s.set_tiles(tiles)
    for _, w in ipairs{{'thruster', 0, 8.5}, {'storage-tank', -3.5, 5.5}, {'storage-tank', 3.5, 7.5}, {'gun-turret', -3, -6}, {'gun-turret', 3, -6}} do
      o[#o+1] = s.create_entity{name = w[1], position = {w[2], w[3]}, force = f} ~= nil
    end
    return o`)));
  await supply({});
  await new Promise((r) => setTimeout(r, 2000));
});
after(async () => { await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); fs.rmSync(orders, { recursive: true, force: true }); });

test('a look says place, plan, fuel, magazines and changes nothing', { timeout: 200_000 }, async () => {
  await truth(Q + `s.find_entities_filtered{name = 'gun-turret'}[1].health = 100 q.damage_tile{position = {-8, 10}, damage = 5} return 1`);
  await new Promise((d) => setTimeout(d, 500));
  const r = await call({ dry_run: true, stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.damaged.length, 2, 'the turret and a tile');
  assert.match(r.damaged[0], /^gun-turret .* 25 % health$/);
  await truth(Q + `for _, e in ipairs(s.find_entities_filtered{name = 'gun-turret'}) do e.health = e.max_health end return 1`);
  assert.deepEqual([r.at, r.plan, r.started, r.hub_magazines, r.thrusters.length, r.turrets.map((t: any) => t.magazines), r.not_ready], ['nauvis', 'no stops', false, 900, 1, [20, 20], ['1 foundation tiles are damaged']]);
  assert.ok(r.fuel > 20_000 && r.oxidizer > 20_000, 'both fluids are seen');
  assert.deepEqual((await server()).plan, {});
  await plain();
});

test('not ready: no fuel, no oxidizer, a turret short of magazines, a hub short of them; the plan is set, it stays paused', { timeout: 200_000 }, async () => {
  await supply({ fuel: 0, turrets: [20, 9], hub: 899 });
  const r = await call({ stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no thruster-fuel; the gun-turret at .* has 9 magazines, 10 are needed; the hub has 899 magazines, 900 are needed; 0 thruster-fuel and \d+ thruster-oxidizer are on board, 12000 of each are needed.*Next: .*wait about \d+ minutes/);
  const s = await server();
  assert.deepEqual([s.plan, s.paused, s.at], [['vulcanus: time 1800', HOME], true, 'nauvis']);
  await plain();
  await supply({ oxidizer: 0, turrets: [10, 10], hub: 50 });
  assert.match((await call({ stops: [NAUVIS, VULCANUS], start: true, min_magazines: 50 })).reason, /^not started: min_magazines 50 is under the 900 this ship needs over nauvis: .*Nothing was changed$/);
  assert.match((await call({ stops: [NAUVIS, VULCANUS], start: true })).reason, /^not started: the thruster at 0, 8.5 has no thruster-oxidizer; the hub has 50 magazines, 900 are needed; \d+ thruster-fuel and 0 thruster-oxidizer are on board, 12000 of each are needed/);
  await supply({ fuel: 10_000 }); // the thruster burns: it has some, the leg needs more
  const low = await call({ stops: [NAUVIS, VULCANUS], start: true });
  assert.match(low.reason, /^not started: \d+ thruster-fuel and \d+ thruster-oxidizer are on board, 12000 of each are needed\. .*Next: wait about \d minutes: /);
  assert.equal((await server()).paused, true);
});

test('no thruster: it cannot fly; a ghost of one: platform_build is the next step', { timeout: 200_000 }, async () => {
  await truth(Q + `for _, e in ipairs(s.find_entities_filtered{name = {'thruster', 'gun-turret'}}) do e.teleport({e.position.x, e.position.y}) e.destroy() end return 1`);
  const r = await call({ stops: [NAUVIS, VULCANUS], start: true });
  assert.match(r.reason, /no thruster and cannot fly; nothing was changed/);
  await truth(Q + `s.create_entity{name = 'entity-ghost', inner_name = 'thruster', position = {0, 8.5}, force = P.force} return 1`);
  await new Promise((d) => setTimeout(d, 500));
  const ghost = await call({ stops: [NAUVIS, VULCANUS], start: true });
  assert.match(ghost.reason, /still a ghost, it cannot fly yet; nothing was changed\. Next: finish the platform with platform_build/);
  assert.match(ghost.not_ready[1], /^still ghosts: 1 thruster \(/);
  await truth(Q + `for _, e in ipairs(s.find_entities_filtered{type = 'entity-ghost'}) do e.destroy() end return 1`);
  await truth(Q + `s.create_entity{name = 'thruster', position = {0, 8.5}, force = P.force} for _, x in ipairs{-3, 3} do s.create_entity{name = 'gun-turret', position = {x, -6}, force = P.force} end return 1`);
});

test('hub, magazine machine and chemical plant under half of their health are named too, others are not', { timeout: 100_000 }, async () => {
  const made = await truth(Q + `local tiles = {} for x = -8, -3 do for y = 11, 16 do tiles[#tiles+1] = {name = 'space-platform-foundation', position = {x, y}} end end s.set_tiles(tiles)
    P.force.technologies['military-science-pack'].researched = true
    local o = {} for _, w in ipairs{{'chemical-plant', -6.5, 12.5, 0.4}, {'assembling-machine-2', -6.5, 15.5, 0.3}, {'inserter', -3.5, 12.5, 0.1}} do local e = s.create_entity{name = w[1], position = {w[2], w[3]}, force = P.force} if w[1] == 'assembling-machine-2' then e.set_recipe('firearm-magazine') end e.health = e.max_health * w[4] o[#o+1] = e.health end
    q.hub.health = q.hub.max_health * 0.45 return o`);
  assert.equal(made.length, 3);
  await new Promise((d) => setTimeout(d, 1000));
  const r = await call({ dry_run: true });
  assert.match(r.warning, /^damage: /);
  for (const x of ['chemical-plant at 40 percent', 'magazine machine at 30 percent', 'hub at 45 percent']) assert.ok(r.warning.includes(x), r.warning);
  assert.doesNotMatch(r.warning, /inserter/);
  await truth(Q + `for _, e in ipairs(s.find_entities_filtered{name = {'chemical-plant', 'assembling-machine-2', 'inserter'}}) do e.destroy() end q.hub.health = q.hub.max_health return 1`);
  await new Promise((d) => setTimeout(d, 1000));
  assert.equal((await call({ dry_run: true })).warning, undefined);
});

test('wrong input changes nothing', { timeout: 200_000 }, async () => {
  const was = await server();
  assert.match((await call({ stops: [{ planet: 'pluto' }], start: true })).reason, /pluto is not a place you can fly to; known: nauvis, vulcanus/);
  assert.match((await call({ stops: [{ planet: 'nauvis', item: 'moon-cheese', count: 5 }] })).reason, /no such item: moon-cheese/);
  assert.deepEqual((await server()).plan, was.plan);
  await plain();
});

test('ready: it leaves, a pause and another start on the way, it arrives and comes back', { timeout: 500_000 }, async () => {
  await supply({});
  const r = await call({ stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.started, (await server()).paused], [true, false]); // checked, it leaves at once: the stop over Nauvis is the last
  await until((s) => s.at === 'space' && s.speed > 50, 60_000);
  const look = await call({});
  assert.match(look.line, /on the way to vulcanus, \d+ km to go, \d+ km\/s/);
  const stop = await call({ stops: [NAUVIS, VULCANUS], start: false });
  assert.equal(stop.ok, true, stop.reason);
  assert.match(stop.line, /already, paused.*paused between nauvis and vulcanus/);
  await until((s) => s.paused && s.speed < 15, 30_000);
  assert.equal((await call({ stops: [NAUVIS, VULCANUS], start: true })).ok, true);
  await until((s) => s.at === 'vulcanus', 200_000);
  await truth(Q + `s.create_entity{name = 'entity-ghost', inner_name = 'inserter', position = {-6.5, 9.5}, force = P.force} return 1`);
  await new Promise((d) => setTimeout(d, 500));
  const there = await call({ stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(there.ok, true, there.reason);
  assert.match(there.line, /^the plan was set already.*waiting at vulcanus/);
  assert.match(there.note, /^it flies although: still ghosts: 1 inserter \(/);
  assert.equal((await server()).paused, false);
  await truth(Q + `for _, e in ipairs(s.find_entities_filtered{type = 'entity-ghost'}) do e.destroy() end return 1`);
  await until((s) => s.at === 'nauvis', 250_000);
  const home = await call({ dry_run: true });
  assert.match(home.plan, /2\. nauvis \(waits 2100 s, and until the hub holds 900 firearm-magazine\)/);
  await supply({ fuel: 5000, oxidizer: 5000, hub: 200 });
  assert.match((await call({ dry_run: true })).next, /^nothing: over nauvis it waits by its plan\. If it shall leave: wait about \d+ minutes/);
  const start = await call({ stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(start.ok, true, start.reason);
  await new Promise((d) => setTimeout(d, 5000));
  const s = await server();
  assert.deepEqual([s.at, s.paused], ['nauvis', false], 'it waits by itself');
  // The same with the stop over Nauvis first, as a call from elsewhere sets it: low tanks, the same stops, start: nothing is set anew, nothing paused.
  await truth(Q + `q.schedule = {current = 1, records = {
    {station = 'nauvis', wait_conditions = {{type = 'time', ticks = 126000}, {type = 'item_count', compare_type = 'and', condition = {first_signal = {type = 'item', name = '${MAG}'}, comparator = '≥', constant = 900}}}},
    {station = 'vulcanus', wait_conditions = {{type = 'time', ticks = 1800}}}}} q.paused = false return 1`);
  await new Promise((d) => setTimeout(d, 1000));
  const same = await call({ stops: [NAUVIS, VULCANUS], start: true }), first = await server();
  assert.equal(same.ok, true, same.reason);
  assert.match(same.line, /^the plan was set already, automatic/);
  assert.match(same.note, /^over nauvis it waits by its plan: wait about \d+ minutes/);
  assert.deepEqual([first.plan, first.current, first.paused, first.at], [[HOME, 'vulcanus: time 1800'], 1, false, 'nauvis']);
  await truth('game.force_crc() return true');
  await new Promise((d) => setTimeout(d, 3000));
  assert.equal((await p.self()).render_mode, 'game', 'the client is still in the game');
});

test('another plan on the way, with an item to wait for and the requests of the hub', { timeout: 400_000 }, async () => {
  await supply({});
  await call({ stops: [VULCANUS, NAUVIS], start: true });
  await until((s) => s.at === 'space' && s.way > 0.05, 90_000);
  const plan = [{ planet: 'nauvis', wait_seconds: 45, item: MAG, count: 1000 }, { planet: 'vulcanus', until: 'requests_satisfied' }];
  const no = await call({ stops: plan, start: true, go_anyway: true }), on = await server();
  assert.equal(no.ok, true, no.reason);
  assert.match(no.line, /^the ship is already under way to vulcanus, only what its stops wait for was changed/);
  assert.deepEqual([on.plan[on.current - 1].split(':')[0], on.at, on.paused], ['vulcanus', 'space', false]);
  const r = await call({ stops: plan, start: true, turn_round: true }); // of this ship nobody knows what a way back takes
  assert.equal(r.ok, true, r.reason);
  const s = await server();
  assert.deepEqual([s.plan, s.paused, s.current], [[`nauvis: time 126000, item_count ${MAG}≥1000`, 'vulcanus: all_requests_satisfied '], false, 1]);
  await until((x) => x.at === 'nauvis', 90_000);
  await plain();
});

test('cargo to wait for beside the magazines: two item conditions in one stop', { timeout: 200_000 }, async () => {
  const r = await call({ stops: [{ planet: 'nauvis', item: 'coal', count: 1000 }, VULCANUS] });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual((await server()).plan, [`nauvis: time 126000, item_count coal≥1000, item_count ${MAG}≥900`, 'vulcanus: time 1800']);
  assert.equal((await call({ stops: [{ planet: 'nauvis', item: 'coal', count: 1000 }, VULCANUS] })).line.startsWith('the plan was set already'), true);
});

test('more stops than the window shows: scrolled, then replaced by one', { timeout: 300_000 }, async () => {
  const plan = [NAUVIS, VULCANUS, { planet: 'nauvis', wait_seconds: 7 }, { planet: 'vulcanus', wait_seconds: 8 }, { planet: 'nauvis', wait_seconds: 9 }, { planet: 'vulcanus', wait_seconds: 10 }];
  assert.equal((await call({ stops: plan })).ok, true);
  assert.deepEqual((await server()).plan, ['vulcanus: time 1800', HOME, 'vulcanus: time 480', HOME, 'vulcanus: time 600', HOME]);
  const one = await call({ stops: [{ planet: 'nauvis' }] });
  assert.equal(one.ok, true, one.reason);
  assert.deepEqual([(await server()).plan, (await server()).paused], [['nauvis: '], true]);
});

test('a call stopped in the middle leaves no window open and a paused platform', { timeout: 200_000 }, async () => {
  const stop = new AbortController();
  const running = call({ stops: [VULCANUS, NAUVIS, { planet: 'vulcanus', wait_seconds: 5 }], start: true }, [stop.signal]);
  assert.ok((await p.until(server, (s) => String(s.plan[1]).startsWith('nauvis'), 60_000, 100)).held);
  stop.abort();
  const r = await running;
  assert.equal(r.ok, false);
  assert.match(r.reason, /unfinished plan/);
  await new Promise((d) => setTimeout(d, 1500));
  assert.equal((await server()).paused, true);
  await plain();
});

/** The thruster where cargo-ship has it makes it that layout. */
const cargoShip = () => truth(Q + `for _, e in ipairs(s.find_entities_filtered{name = 'thruster'}) do e.destroy() end
    local tiles = {} for x = -2, 1 do for y = 11, 16 do tiles[#tiles+1] = {name = 'space-platform-foundation', position = {x, y}} end end s.set_tiles(tiles)
    return s.create_entity{name = 'thruster', position = {0, 14.5}, force = P.force} ~= nil`);
/** Waits while the thruster burns: no pipe leads to it, the test fills it on the way. */
const flown = async (ok: (s: any) => boolean, ms: number) => {
  const x = await p.until(async () => { await truth(Q + `for _, v in ipairs(s.find_entities_filtered{name = 'thruster'}) do for _, f in ipairs{'thruster-fuel', 'thruster-oxidizer'} do v.insert_fluid{name = f, amount = 1000} end end return 1`); return server(); }, ok, ms, 500);
  assert.ok(x.held, JSON.stringify(x.value));
  return x.value as any;
};

test('a ready ship: go_anyway leaves at once with the safe plan, both conditions over Vulcanus in the real window; there it waits for magazines past its time', { timeout: 500_000 }, async () => {
  await cargoShip();
  await truth(Q + `local d = game.surfaces.nauvis q.paused = true if q.space_location == nil or q.space_location.name ~= 'nauvis' then q.space_location = 'nauvis' end return 1`);
  await supply({ fuel: 11_000, oxidizer: 11_000, hub: 800 });
  await new Promise((d) => setTimeout(d, 1000));
  const r = await call({ stops: [{ planet: 'nauvis', wait_seconds: 60 }, { planet: 'vulcanus', wait_seconds: 10, item: 'plastic-bar', count: 20 }], start: true, min_magazines: 400, go_anyway: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.layout, 'cargo-ship');
  assert.deepEqual((await server()).plan, [`vulcanus: time 72000, item_count ${MAG}≥400, item_count ${MAG}≤440, item_count ${MAG}≥400, item_count plastic-bar≥20, item_count ${MAG}≥400`, `nauvis: time 118800, item_count ${MAG}≥400`]);
  assert.match(r.note, /^it flies although: .* 13000 of each are needed/);
  await flown((s) => s.at === 'space', 30_000);
  await truth(Q + `local h = q.hub.get_inventory(1) h.insert{name = 'plastic-bar', count = 20} h.remove{name = '${MAG}', count = 542} return 1`);
  await flown((s) => s.at === 'vulcanus', 200_000);
  await new Promise((d) => setTimeout(d, 20_000));
  const s = await server();
  assert.deepEqual([s.at, s.paused, s.current], ['vulcanus', false, 1], 'cargo and time are there, the magazines are not');
  const look = await call({ dry_run: true });
  assert.match(look.next, /^nothing to click: over vulcanus it waits by its plan\. .*over vulcanus it waits until the hub holds 400 firearm-magazine, it has 258, .* about 32 minutes/);
  assert.doesNotMatch(look.next, /does not wait/);
  await truth(Q + `q.hub.get_inventory(1).insert{name = '${MAG}', count = 142} return 1`);
  await flown((x) => x.at === 'space', 30_000);
  await plain();
});

test('hold over Vulcanus, no turning on the way, a later stop changed on the way (the calls of 2026-12-25)', { timeout: 500_000 }, async () => {
  const hub = (n: number) => truth(Q + `local h = q.hub.get_inventory(1) h.remove{name = '${MAG}', count = 100000} if ${n} > 0 then h.insert{name = '${MAG}', count = ${n}} end return 1`);
  const waits = async (seconds: number, count: number) => {
    await truth(Q + `q.schedule = {current = 2, records = {
      {station = 'nauvis', wait_conditions = {{type = 'time', ticks = 600}, {type = 'item_count', compare_type = 'and', condition = {first_signal = {type = 'item', name = '${MAG}'}, comparator = '≥', constant = 400}}}},
      {station = 'vulcanus', wait_conditions = {{type = 'time', ticks = ${seconds * 60}}, {type = 'item_count', compare_type = 'and', condition = {first_signal = {type = 'item', name = '${MAG}'}, comparator = '≥', constant = ${count}}}}}}} q.paused = false return 1`);
    await new Promise((d) => setTimeout(d, 1000));
  };
  await cargoShip();
  await truth(Q + `q.paused = true if q.space_location == nil or q.space_location.name ~= 'vulcanus' then q.space_location = 'vulcanus' end return 1`);
  await supply({ hub: 473 });
  await waits(600, 500);
  const FIRST = `nauvis: time 600, item_count ${MAG}≥400`, send = { stops: [{ planet: 'nauvis', wait_seconds: 10, item: MAG, count: 400 }, { planet: 'vulcanus', wait_seconds: 600, item: MAG, count: 500 }], start: true, min_magazines: 570 };
  const state = async () => { const s = await server(); return [s.plan, s.current, s.paused, s.at]; };
  const no = await call(send);
  assert.equal(no.layout, 'cargo-ship');
  assert.match(no.reason, /^not started: the hub has 473 of 570 magazines, and its plan lets it leave with/);
  assert.deepEqual(await state(), [[FIRST, `vulcanus: time 36000, item_count ${MAG}≥500`], 2, false, 'vulcanus']);
  const more = await call({ stops: [{ planet: 'vulcanus', item: MAG, count: 570 }], hold: true });
  assert.equal(more.ok, true, more.reason);
  assert.deepEqual(await state(), [[FIRST, `vulcanus: time 36000, item_count ${MAG}≥570`], 2, false, 'vulcanus']);
  const cargo = await call({ stops: [{ planet: 'vulcanus', wait_seconds: 700, item: 'plastic-bar', count: 20, until: 'requests_satisfied' }], hold: true });
  assert.equal(cargo.ok, true, cargo.reason);
  assert.deepEqual(await state(), [[FIRST, `vulcanus: time 42000, item_count ${MAG}≥570, item_count plastic-bar≥20, all_requests_satisfied `], 2, false, 'vulcanus']);
  // Its time counts from the call: 25 of 40 s are over, 50 more keep it past the old end.
  await waits(40, 400);
  await new Promise((d) => setTimeout(d, 25_000));
  const long = await call({ stops: [{ planet: 'vulcanus', wait_seconds: 50 }], hold: true }), t0 = Date.now();
  assert.equal(long.ok, true, long.reason);
  await new Promise((d) => setTimeout(d, 40_000));
  assert.equal((await server()).at, 'vulcanus');
  await flown((s) => s.at === 'space', 40_000);
  console.log(`left ${((Date.now() - t0) / 1000).toFixed(0)} s after the hold of 50 s`);
  // Under way to Nauvis.
  await flown((s) => s.at === 'space' && s.speed > 50 && s.way < 0.6, 90_000); // past a third: the way back is more than half of the way on
  await hub(10);
  const was = await server(), back = { stops: [{ planet: 'vulcanus', wait_seconds: 900 }], start: true };
  for (const turn_round of [false, true]) {
    const r = await call({ ...back, go_anyway: true, turn_round });
    assert.match(r.reason, turn_round ? /km to vulcanus take about \d+ magazines, so turn_round does not turn it either/ : /it is not turned round: it flies to nauvis, \d+ km to go, has 10 magazines and lands in about \d+ s; turning round to vulcanus costs as many shots as flying on/);
    const s = await server();
    assert.deepEqual([s.plan, s.current, s.paused], [was.plan, was.current, false]);
  }
  const later = await call({ stops: [{ planet: 'nauvis', wait_seconds: 10 }, { planet: 'vulcanus', wait_seconds: 900 }], start: true });
  assert.equal(later.ok, true, later.reason);
  assert.deepEqual((await server()).plan, [`nauvis: time 118800, item_count ${MAG}≥800`, `vulcanus: time 54000, item_count ${MAG}≥400`]);
  await flown((s) => s.at === 'nauvis', 200_000);
  await truth('game.force_crc() return true');
  await new Promise((d) => setTimeout(d, 3000));
  await plain();
});

test('100 magazines over Vulcanus with an old plan of 60 s: the safe plan is set and it is paused, it does not leave (2026-12-25)', { timeout: 300_000 }, async () => {
  await cargoShip();
  await truth(Q + `q.paused = true if q.space_location == nil or q.space_location.name ~= 'vulcanus' then q.space_location = 'vulcanus' end return 1`);
  await supply({ hub: 100 });
  await truth(Q + `for _, f in ipairs{'thruster-fuel', 'thruster-oxidizer'} do s.find_entities_filtered{name = 'thruster'}[1].insert_fluid{name = f, amount = 500} end return 1`);
  await truth(Q + `q.schedule = {current = 2, records = {{station = 'nauvis', wait_conditions = {{type = 'time', ticks = 1800}}}, {station = 'vulcanus', wait_conditions = {{type = 'time', ticks = 3600}}}}} q.paused = false return 1`);
  await new Promise((d) => setTimeout(d, 1000));
  const stops = [NAUVIS, { planet: 'vulcanus', wait_seconds: 600 }], look = await call({ stops, start: true, dry_run: true });
  assert.match(look.note, /with start true this plan is set and the ship is paused here: the hub has 100 magazines, 400 are needed/);
  const r = await call({ stops, start: true }), s = await server();
  assert.match(r.reason, /^not started: the hub has 100 magazines, 400 are needed/);
  assert.deepEqual([s.plan[0], s.paused, s.at], [`vulcanus: time 36000, item_count ${MAG}≥400`, true, 'vulcanus']);
  await new Promise((d) => setTimeout(d, 65_000));
  assert.equal((await server()).at, 'vulcanus', 'the 60 s of the old plan send it nowhere');
  // The same with min_magazines and hold: the stop itself waits for them.
  await truth(Q + `q.schedule = {current = 2, records = {{station = 'nauvis', wait_conditions = {{type = 'time', ticks = 1800}}}, {station = 'vulcanus', wait_conditions = {{type = 'time', ticks = 36000}}}}} q.paused = false return 1`);
  await new Promise((d) => setTimeout(d, 1000));
  const held = await call({ stops: [{ planet: 'vulcanus', wait_seconds: 700 }], hold: true, min_magazines: 570 }), h = await server();
  assert.equal(held.ok, true, held.reason);
  assert.equal(held.min_magazines, 570);
  const there = h.plan.find((x: string) => x.startsWith('vulcanus'));
  assert.deepEqual([there, h.paused], [`vulcanus: time 42000, item_count ${MAG}≥570`, false]);
  await plain();
});

test('a full hub is said with what to send down, and a start with a gun under 5 magazines is refused', { timeout: 200_000 }, async () => {
  await truth(Q + `q.paused = true if q.space_location == nil or q.space_location.name ~= 'nauvis' then q.space_location = 'nauvis' end return 1`);
  await supply({ hub: 100, turrets: [20, 4] });
  const fill = (free: number) => truth(Q + `local h = q.hub.get_inventory(1) h.remove{name = 'plastic-bar', count = 100000} h.remove{name = 'electronic-circuit', count = 100000} h.insert{name = 'electronic-circuit', count = 2000} h.insert{name = 'plastic-bar', count = 100000} if ${free} > 0 then h.remove{name = 'plastic-bar', count = ${free} * 100} end h.sort_and_merge() return {h.count_empty_stacks(), #h}`);
  assert.equal((await fill(0))[0], 0);
  await new Promise((d) => setTimeout(d, 1000));
  const full = await call({ dry_run: true });
  assert.match(full.warning, /^hub full \(\d+ of \d+ slots\), no firearm-magazine fits in: .*the largest stock no flight needs is \d+ plastic-bar \(\d+ slots\): over a planet orbital_drop sends it down/);
  const r = await call({ stops: [NAUVIS, VULCANUS], start: true });
  assert.match(r.reason, /the hub is full and the guns are nearly empty.*Next: free slots in the hub with orbital_drop, /);
  assert.equal((await server()).paused, true);
  assert.equal((await fill(1))[0], 1);
  await new Promise((d) => setTimeout(d, 1000));
  assert.doesNotMatch((await call({ dry_run: true })).warning ?? '', /hub full/);
  await plain();
});

test('a damaged thruster: named with its percent; without repair-pack in the hub nothing is repaired, with 20 it is whole in half a minute', { timeout: 200_000 }, async () => {
  const health = () => truth(Q + `local t = s.find_entities_filtered{name = 'thruster'}[1] return {t.health / t.max_health, q.hub.get_inventory(1).get_item_count('repair-pack'), game.tick}`);
  await truth(Q + `local h = q.hub.get_inventory(1) h.remove{name = 'plastic-bar', count = 100000} h.remove{name = 'repair-pack', count = 1000} for _, t in ipairs(s.find_entities_filtered{name = 'thruster'}) do t.health = t.max_health * 0.33 end return 1`);
  await new Promise((d) => setTimeout(d, 1000));
  const bad = await call({ dry_run: true });
  assert.match(bad.warning, /^damage: thruster at 33 percent, without a thruster the ship cannot fly\. .*it holds none, send 20 to 50 with the next rocket/);
  await new Promise((d) => setTimeout(d, 15_000));
  const still = await health();
  assert.ok(Math.abs(still[0] - 0.33) < 0.001, JSON.stringify(still));
  await truth(Q + `q.hub.insert{name = 'repair-pack', count = 20} return 1`);
  const seen = await call({ dry_run: true });
  assert.match(seen.warning, /with repair-pack in it, about 12 health a second, one part after the other$/);
  const t0 = Date.now(), whole = await p.until(health, (x: any) => x[0] === 1, 40_000, 500);
  console.log(`whole ${((Date.now() - t0) / 1000).toFixed(0)} s after the look: ${JSON.stringify([still, whole.value])}`);
  assert.ok(whole.held, JSON.stringify(whole.value));
  await new Promise((d) => setTimeout(d, 1000));
  assert.equal((await call({ dry_run: true })).warning, undefined);
  await truth('game.force_crc() return true');
  await new Promise((d) => setTimeout(d, 3000));
  await plain();
});

test('circuit-network researched: over Nauvis it wires the tanks to the hub in the real window; the plan waits for fluids, magazines and the cargo gone, and the ship leaves by itself when they are there', { timeout: 300_000 }, async () => {
  await cargoShip();
  await truth(Q + `P.force.technologies['circuit-network'].researched = true q.paused = true if q.space_location == nil or q.space_location.name ~= 'nauvis' then q.space_location = 'nauvis' end return 1`);
  await supply({ fuel: 12_000, oxidizer: 12_000, hub: 800 });
  await truth(Q + `for _, f in ipairs{'thruster-fuel', 'thruster-oxidizer'} do s.find_entities_filtered{name = 'thruster'}[1].insert_fluid{name = f, amount = 500} end local h = q.hub.get_inventory(1) h.remove{name = 'plastic-bar', count = 1000} return 1`);
  await new Promise((d) => setTimeout(d, 12_000)); // the tips after research
  const ask = { stops: [{ planet: 'nauvis', wait_seconds: 60 }, { planet: 'vulcanus', item: 'plastic-bar', count: 20 }], start: true }, r = await call(ask);
  assert.equal(r.ok, true, r.reason);
  const facts = [`nauvis: time 142560, item_count ${MAG}≥800, circuit thruster-fuel≥10000, circuit thruster-oxidizer≥10000, time 7200, item_count ${MAG}≥800, circuit thruster-fuel≥13000, circuit thruster-oxidizer≥13000, item_count plastic-bar=0`, `vulcanus: time 72000, item_count ${MAG}≥400, circuit thruster-fuel≥6000, circuit thruster-oxidizer≥6000, item_count ${MAG}≤440, item_count ${MAG}≥400, circuit thruster-fuel≥6000, circuit thruster-oxidizer≥6000, item_count plastic-bar≥20, item_count ${MAG}≥400, circuit thruster-fuel≥6000, circuit thruster-oxidizer≥6000`];
  const wires = () => truth(Q + `local n = 0 for _, t in ipairs(s.find_entities_filtered{name = 'storage-tank'}) do for _, c in pairs(t.get_wire_connector(defines.wire_connector_id.circuit_red, true).connections) do if c.target.owner == q.hub then n = n + 1 end end end return n`);
  assert.deepEqual([(await server()).plan, (await server()).paused, (await server()).at, await wires()], [facts, false, 'nauvis', 2]);
  assert.equal((await call(ask)).ok, true);
  assert.deepEqual([(await server()).plan, await wires()], [facts, 2]);
  await truth(Q + `for _, t in ipairs(s.find_entities_filtered{name = 'storage-tank'}) do for f in pairs(t.get_fluid_contents()) do t.insert_fluid{name = f, amount = 2000} end end return 1`);
  await until((s) => s.at === 'space', 150_000); // the 120 s in which the pad's goods go down
  await plain();
});
