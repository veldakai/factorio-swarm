// Live: the boiler is fuelled first by the upkeep path. A fixture plant (pump stand-in, boiler, engine, a lab and an assembling machine
// drawing power), the boiler holding 3 coal, coal in a chest 20 tiles away: over 5 game minutes the boiler never reaches 0 (RCON ground truth),
// and holds the target afterwards. Then with no coal anywhere: the board hears it once. Also measures the coal the small plant burns.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connect, arena, env } from './fixture.ts';
import { Player } from '../../src/player.ts';
import { Looks } from '../../src/looks.ts';
import { refuelRound, burnOf, boilerTarget, type RefuelHands } from '../../src/routines/refuel.ts';
import { loadGameData } from '../../src/gamedata.ts';
import { tick as readTick } from '../../src/senses.ts';
import { makeUpkeep, boardBoilerTeam, upkeepHandsOf, type UpkeepHands } from '../../../agent/src/upkeep.ts';
import { Board } from '../../../agent/src/board.ts';
import { guardHands } from '../../../agent/src/hands-guard.ts';
import { Ownership } from '../../../agent/src/ownership.ts';
const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
const burn = burnOf(loadGameData());
const bx = Math.floor(home.x) + 0.5, by = Math.floor(home.y) - 12; // boiler centre, facing north
const BOILER = { x: bx, y: by }, CHEST = { x: bx + 21, y: by + 0.5 };

/** Ground truth: coal in the fuel slot, joules left in the burning item. */
const fuelTruth = (): Promise<{ count: number; burning: number; status: string; asm: string; lab: string; engine: string }> => truth(`
  local s = P.surface
  local b = s.find_entities_filtered{name = 'boiler', position = {${BOILER.x}, ${BOILER.y}}, radius = 1}[1]
  local a = s.find_entities_filtered{name = 'assembling-machine-1', position = {${bx + 6}, ${by - 7.5}}, radius = 1}[1]
  local e = s.find_entities_filtered{name = 'steam-engine', position = {${bx}, ${by - 4.5}}, radius = 1}[1]
  local l = s.find_entities_filtered{name = 'lab', position = {${bx + 6}, ${by - 3.5}}, radius = 1}[1]
  if a.get_item_count('iron-plate') < 150 then a.insert{name = 'iron-plate', count = 300} end -- a fixture: the machine keeps working
  a.get_output_inventory().clear() -- a fixture: the output of the assembling machine is taken away so it keeps drawing power
  return {count = b.get_fuel_inventory().get_item_count('coal'), burning = b.burner.remaining_burning_fuel, status = b.status and tostring(b.status) or '?', asm = tostring(a.status), lab = tostring(l.status), engine = tostring(e.status)}`);
const setBoiler = (n: number) => truth(`local b = P.surface.find_entities_filtered{name = 'boiler', position = {${BOILER.x}, ${BOILER.y}}, radius = 1}[1] b.get_fuel_inventory().clear() if ${n} > 0 then b.get_fuel_inventory().insert{name = 'coal', count = ${n}} end return true`);
const setChest = (n: number) => truth(`local c = P.surface.find_entities_filtered{name = 'iron-chest', position = {${CHEST.x}, ${CHEST.y}}, radius = 1}[1] c.get_inventory(defines.inventory.chest).clear() if ${n} > 0 then c.insert{name = 'coal', count = ${n}} end return true`);
const bag = (): Promise<number> => truth(`return P.get_main_inventory().get_item_count('coal') + (P.cursor_stack.valid_for_read and P.cursor_stack.name == 'coal' and P.cursor_stack.count or 0)`);

await truth(`
  local s = P.surface
  for _, e in ipairs(s.find_entities_filtered{area = {{${bx - 12}, ${by - 14}}, {${bx + 30}, ${by + 14}}}, type = {'tree', 'simple-entity', 'cliff', 'fish'}}) do e.destroy() end
  for _, e in ipairs(s.find_entities_filtered{area = {{${bx - 12}, ${by - 14}}, {${bx + 30}, ${by + 14}}}, name = {'boiler', 'steam-engine', 'infinity-pipe', 'pipe', 'small-electric-pole', 'lab', 'assembling-machine-1', 'iron-chest'}}) do e.destroy() end
  local f = P.force
  local function mk(name, x, y, dir) local e = s.create_entity{name = name, position = {x, y}, direction = dir, force = f} if not e then error('cannot create ' .. name .. ' at ' .. x .. ',' .. y) end return e end
  mk('boiler', ${bx}, ${by}, defines.direction.north)
  local w = mk('infinity-pipe', ${bx - 2}, ${by + 0.5}, defines.direction.north) w.set_infinity_pipe_filter{name = 'water', percentage = 1, mode = 'at-least'}
  mk('pipe', ${bx}, ${by - 1.5}, defines.direction.north)
  mk('steam-engine', ${bx}, ${by - 4.5}, defines.direction.north)
  mk('small-electric-pole', ${bx + 3}, ${by - 4.5}, defines.direction.north)
  local lab = mk('lab', ${bx + 6}, ${by - 3.5}, defines.direction.north) lab.insert{name = 'automation-science-pack', count = 200}
  local a = mk('assembling-machine-1', ${bx + 6}, ${by - 7.5}, defines.direction.north) a.set_recipe('iron-gear-wheel') a.insert{name = 'iron-plate', count = 400}
  local c = mk('iron-chest', ${CHEST.x}, ${CHEST.y}, defines.direction.north) c.insert{name = 'coal', count = 300}
  for _, t in ipairs({'logistics', 'steel-processing', 'military', 'stone-wall', 'heavy-armor'}) do pcall(function() f.add_research(t) end) end
  return true`);

test('fixture: the plant makes power (the lab and the assembling machine work) and the small plant burns a measured amount of coal', async () => {
  await setBoiler(20);
  await sleep(4000);
  const a = await fuelTruth();
  assert.ok(/working|full_output|step/.test(a.status) || a.status.length > 0, JSON.stringify(a));
  const t0 = Date.now(), e0 = a.count * 4e6 + a.burning;
  await sleep(60_000);
  const b = await fuelTruth(), secs = (Date.now() - t0) / 1000, e1 = b.count * 4e6 + b.burning;
  const watts = (e0 - e1) / secs;
  console.log(`measured: boiler ${a.status}, assembler ${a.asm}, lab ${a.lab}; burnt ${((e0 - e1) / 4e6).toFixed(2)} coal in ${secs.toFixed(0)} s = ${(watts / 1000).toFixed(0)} kW = ${((watts / 4e6) * 60).toFixed(2)} coal a minute`);
  assert.ok(watts > 100_000, 'the plant draws power (a lab 60 kW and an assembling machine 75 kW): ' + JSON.stringify([a, b]));
});

function upkeepHands(): UpkeepHands {
  return {
    guiOpen: async () => (await p.self()).opened !== 'none',
    position: async () => (await p.self()).position,
    carried: async () => { const inv = await looks.inventory({ refresh: true }); return inv.ok ? inv.value.filter((i) => i.name === 'coal').reduce((s, i) => s + i.count, 0) : null; },
    cursor: async () => (await p.self()).cursor?.name ?? null,
    walkTo: (pos, reach, ms) => p.walkTo(pos, reach, ms),
    takeFrom: (e, item) => p.takeFrom(e, item) as never,
    putBack: putBackVia(p),
    putStacks: (e, item, n) => p.stashInto(e, item, n) as never,
    clearCursor: () => p.clearCursor(),
    round: (r) => refuelRound(hands as unknown as RefuelHands, { reserve: 0, burn, ...r }),
    look: async (e) => { await looks.at({ name: e.name, position: e.position }, { refresh: true }); },
    changed: (k) => looks.changed(k),
  };
}
/** The put-back gesture for the chest's keep amount: a few items by single right clicks into the slot named. Whole stacks go by Ctrl+click in the bag (putStacks). */
const putBackVia = (pl: { putInSlot: Player['putInSlot']; clearCursor: Player['clearCursor'] }) => async (e: { name: string; position: { x: number; y: number } }, item: string, n: number, slot = 1) => {
  const r = await pl.putInSlot(e, 'contents', slot, n >= 50 ? { item } : { item, n });
  await pl.clearCursor().catch(() => {});
  return (r.ok && r.count !== n ? { ok: false, reason: `put ${r.count} of ${n}` } : r) as never;
};
const learn = async () => { // what the agent has looked at: the chest (walked to), then the plant
  looks.memory.forget();
  await p.walkTo({ x: CHEST.x - 2, y: CHEST.y + 2 }, 2);
  const w = await p.walkTo({ x: CHEST.x - 2, y: CHEST.y + 2 }, 2);
  const lc = await looks.at({ name: 'iron-chest', position: CHEST }, { refresh: true });
  assert.ok(lc.ok, 'hover the chest: ' + JSON.stringify([w, lc, (await p.self()).position, CHEST]));
  for (const [name, pos, stand] of [['lab', { x: bx + 6, y: by - 3.5 }, { x: bx + 9, y: by - 1 }], ['assembling-machine-1', { x: bx + 6, y: by - 7.5 }, { x: bx + 9, y: by - 5 }], ['boiler', BOILER, { x: bx + 3, y: by + 3 }]] as const) {
    const w2 = await p.walkTo(stand, 2);
    const l2 = await looks.at({ name, position: pos }, { refresh: true });
    assert.ok(l2.ok, 'hover ' + name + ': ' + JSON.stringify([w2, l2, (await p.self()).position]));
  }
};

test('3 coal in the boiler, coal 20 tiles away: the upkeep path keeps the boiler above 0 for 5 game minutes and leaves it at the target', async () => {
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'boiler-live-')));
  await truth(`P.clear_cursor() P.get_main_inventory().clear() return true`);
  await setChest(300); await setBoiler(3);
  await learn();
  const up = makeUpkeep({ memory: looks.memory, tick: () => readTick(p.bridge), hands: upkeepHands(), burn, boilerTeam: boardBoilerTeam(board, 'bf1', () => readTick(p.bridge)) });
  const lines: string[] = [];
  const t0 = Date.now();
  const series: string[] = [];
  let dryMs = 0, minHeld = Infinity, last = Date.now();
  while (Date.now() - t0 < 300_000) {
    const r = await up.step({ boundary: false });
    if (r && series.length === 0) { const left = await bag(); console.log('upkeep boiler step: bag after =', left); assert.ok(left <= 50, 'the bag keeps at most one stack after the boiler step: ' + left); }
    if (r) { lines.push(`+${Math.round((Date.now() - t0) / 1000)} s: ${r.line}`); if (!/^the boiler/.test(r.line)) assert.fail('boiler line must come first: ' + r.line); }
    const t = await fuelTruth();
    const held = t.count + t.burning / 4e6;
    minHeld = Math.min(minHeld, held);
    series.push(`${Math.round((Date.now() - t0) / 1000)}s ${held.toFixed(1)}c ${t.asm}/${t.lab}/${t.engine}`);
    if (t.count === 0 && t.burning <= 0) dryMs += Date.now() - last;
    last = Date.now();
    await sleep(4000);
  }
  const end = await fuelTruth();
  console.log(lines.join('\n'));
  console.log('series (held coal, assembler/lab/engine status): ' + series.filter((_, i) => i % 5 === 0).join(' | '));
  console.log(`min held ${minHeld.toFixed(2)} coal, dry ${dryMs} ms, end: ${JSON.stringify(end)}, bag ${await bag()}`);
  assert.equal(dryMs, 0, 'never dry');
  assert.ok(minHeld > 0, 'never reached 0');
  assert.ok(lines.length >= 1, 'upkeep went to the boiler');
  const said = (await board.list('lead')).messages.filter((m) => /^boiler-fuelled/.test(m.text));
  assert.ok(said.length >= 1, 'the fuelling was posted');
  assert.ok(Number(/coal=(\d+)/.exec(said[0].text)![1]) >= boilerTarget(135_000 / 4e6) - 1, 'filled to the target (the rate is measured: 20.25 may be reckoned as 20): ' + said[0].text);
  assert.ok(end.count >= 7, 'five minutes on it still holds 3 minutes of the measured 2 coal a minute: ' + JSON.stringify(end));
});

test('no coal anywhere: the model hears it first, the board hears it once', async () => {
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'boiler-live-')));
  await truth(`P.clear_cursor() P.get_main_inventory().clear() return true`);
  await setChest(0); await setBoiler(2);
  await learn();
  const up = makeUpkeep({ memory: looks.memory, tick: () => readTick(p.bridge), hands: upkeepHands(), burn, boilerTeam: boardBoilerTeam(board, 'bf1', () => readTick(p.bridge)) });
  const r1 = (await up.step({ boundary: false }))!;
  console.log(r1.line);
  assert.ok(r1 && !r1.ran && /^the boiler at .*bring coal/.test(r1.line), r1?.line);
  const t1 = await readTick(p.bridge);
  while ((await readTick(p.bridge)) < t1 + 5500) await sleep(2000); // the 90 s retry gap
  const r2 = (await up.step({ boundary: false }))!;
  console.log(r2.line);
  assert.ok(/^the boiler at .*bring coal/.test(r2.line), r2?.line);
  assert.equal((await board.list('lead')).messages.filter((m) => /^boiler-dry/.test(m.text)).length, 1);
  assert.equal(await bag(), 0);
});

test('refuel_round visits the boiler first, though a drill is nearer, and fills it to the target', async () => {
  await truth(`P.clear_cursor() P.get_main_inventory().clear() P.insert{name = 'coal', count = 100} return true`);
  await setBoiler(3);
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'burner-mining-drill', area = {{${bx - 12}, ${by - 14}}, {${bx + 30}, ${by + 14}}}}) do e.destroy() end P.surface.create_entity{name = 'burner-mining-drill', position = {${bx + 7.5}, ${by + 6}}, direction = defines.direction.north, force = P.force} return true`);
  looks.memory.forget();
  for (const [name, pos, stand] of [['boiler', BOILER, { x: bx + 3, y: by + 3 }], ['burner-mining-drill', { x: bx + 7.5, y: by + 6 }, { x: bx + 8, y: by + 9 }]] as const) {
    await p.walkTo(stand, 2);
    const l = await looks.at({ name, position: pos }, { refresh: true });
    assert.ok(l.ok, 'hover ' + name + ': ' + JSON.stringify(l));
  }
  const r = await refuelRound(hands as unknown as RefuelHands, { target: 20, reserve: 10, burn, maxSeconds: 120 });
  console.log(JSON.stringify({ boiler: r.boiler, rows: r.machines.map((m) => [m.name, m.had, m.added, m.now, m.lastsMinutes]) }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.machines[0].name, 'boiler');
  assert.ok(typeof r.boiler === 'string' && /minutes?|min/.test(r.boiler), String(r.boiler));
  const t = await fuelTruth();
  assert.ok(t.count >= 17, 'the boiler holds about the target (19 put in, a few burnt since): ' + JSON.stringify(t));
});

// Two players through the real guard and a real board: the coal chest was placed by bf2 (its record in the shared ownership folder),
// the boiler holds 3 coal. bf1's upkeep takes coal from it (a teammate agent's chest), fuels the boiler, leaves the keep amount and the
// board gets one line. Then both upkeeps run at the same moment: only one walks.
test('two players: the teammate\'s coal chest feeds the boiler through the guard, and only one of two upkeeps walks', { timeout: 300_000 }, async () => {
  const mate = process.env.FSWARM_TEAMMATE ?? 'bf2'; // the teammate's client name (the agent label stays bf2)
  const p2 = await Player.connect(path.join(path.dirname(path.dirname(env.sock)), mate, 'bridge.sock'), mate); // the teammate: the client next to the test player's
  try {
    const looks2 = new Looks(p2);
    const truth2 = async (lua: string) => { const out = await ctx.rcon.lua(`local P = game.get_player('${mate}') rcon.print(helpers.table_to_json({(function() ${lua} end)()}))`); return JSON.parse(out)[0]; };
    const chestCount = (): Promise<number> => truth(`return P.surface.find_entities_filtered{name = 'iron-chest', position = {${CHEST.x}, ${CHEST.y}}, radius = 1}[1].get_inventory(defines.inventory.chest).get_item_count('coal')`);
    const reset = async () => {
      await truth(`P.clear_cursor() P.get_main_inventory().clear() return true`);
      await truth2(`P.clear_cursor() P.get_main_inventory().clear() P.teleport({${bx + 5}, ${by + 8}}) return true`);
      await setChest(300); await setBoiler(3);
      await sleep(500);
    };
    const learnOne = async (pl: typeof p, lk: Looks, from: { x: number; y: number }) => { // walk to the chest and hover it, then the boiler
      lk.memory.forget();
      await pl.walkTo({ x: CHEST.x - 2, y: CHEST.y + 2 }, 2);
      assert.ok((await lk.at({ name: 'iron-chest', position: CHEST }, { refresh: true })).ok, 'hover the chest');
      await pl.walkTo({ x: bx + 3, y: by + 3 }, 2);
      assert.ok((await lk.at({ name: 'boiler', position: BOILER }, { refresh: true })).ok, 'hover the boiler');
      void from;
    };
    const setup = async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-two-'));
      const board = new Board(dir);
      new Ownership(dir, 'bf2').record('iron-chest', CHEST); // bf2 placed it
      const mk = (pl: typeof p, lk: Looks, name: string) => {
        const g = guardHands(Object.assign(pl, { looks: lk }) as never, { board, agent: name, own: new Ownership(dir, name), mode: 'norm', agentNames: ['bf1', 'bf2'], tick: () => readTick(pl.bridge) });
        return makeUpkeep({ memory: lk.memory, tick: () => readTick(pl.bridge), hands: upkeepHandsOf(g), burn, boilerTeam: boardBoilerTeam(board, name, () => readTick(pl.bridge)) });
      };
      return { board, up1: mk(p, looks, 'bf1'), up2: mk(p2, looks2, 'bf2') };
    };

    // 1) bf1 alone, through the guard
    await reset();
    const a = await setup();
    await learnOne(p, looks, { x: 0, y: 0 });
    const r1 = (await a.up1.step({ boundary: false }))!;
    console.log(r1?.line);
    const boiler1 = await fuelTruth(), chest1 = await chestCount();
    console.log(JSON.stringify({ boilerCoal: boiler1.count, chest: chest1, bag: await bag() }));
    assert.ok(r1.ran && r1.ok, JSON.stringify(r1));
    assert.ok(boiler1.count > 15, 'the boiler holds more than 15 coal: ' + JSON.stringify(boiler1));
    assert.ok(chest1 >= 10 && chest1 > 300 - 80, 'the chest keeps its keep amount and the coal the boiler did not need: ' + chest1);
    assert.ok((await bag()) <= 50, 'the bag does not become the coal store (one stack at most): ' + (await bag()));
    const lines = (await a.board.list('lead')).messages.filter((m) => /for the boiler/.test(m.text));
    assert.equal(lines.length, 1, JSON.stringify(lines));
    assert.match(lines[0].text, /^bf1 took \d+ coal from the chest at /);

    // 2) both at the same moment: one walks
    await reset();
    const b = await setup();
    await learnOne(p, looks, { x: 0, y: 0 });
    await learnOne(p2, looks2, { x: 0, y: 0 });
    const before = [(await p.self()).position, (await p2.self()).position];
    const [s1, s2] = await Promise.all([b.up1.step({ boundary: false }), b.up2.step({ boundary: false })]);
    const after2 = [(await p.self()).position, (await p2.self()).position];
    const moved = after2.map((q, i) => Math.hypot(q.x - before[i].x, q.y - before[i].y));
    console.log(JSON.stringify({ ran: [s1?.ran, s2?.ran], moved }));
    assert.equal([s1, s2].filter((s) => s?.ran).length, 1, 'one upkeep went: ' + JSON.stringify([s1, s2]));
    // the runner walked to the chest and back (it carries the coal it took); the other stood still with an empty bag
    const bags = [await bag(), await truth2(`return P.get_main_inventory().get_item_count('coal')`)];
    assert.ok(bags[0] + bags[1] <= 50, 'at most one stack stays in a bag: ' + bags.join(', '));
    const idle = [s1, s2].findIndex((s) => !s?.ran);
    assert.ok(moved[idle] < 1 && bags[idle] === 0, 'the other did not walk: moved ' + moved[idle] + ', bag ' + bags[idle]);
    assert.ok((await fuelTruth()).count > 15, 'the boiler was fuelled');
    assert.equal((await b.board.list('lead')).messages.filter((m) => /^boiler-fuelled/.test(m.text)).length, 1);
  } finally { p2.close(); }
});

// One refuel round with the fetch: chest with 300 coal, the boiler at 3 and two burner drills at 0. After it the machines hold their
// targets, the bag holds no more than the reserve, the chest holds the rest (coal-take-need).
test('refuel_round fetch takes only what the round needs: machines at target, the bag at most a stack over the reserve, the chest the rest, plates in its first slot untouched', { timeout: 300_000 }, async () => {
  await truth(`P.clear_cursor() P.get_main_inventory().clear() return true`);
  await truth(`local c = P.surface.find_entities_filtered{name = 'iron-chest', position = {${CHEST.x}, ${CHEST.y}}, radius = 1}[1] c.get_inventory(defines.inventory.chest).clear() c.insert{name = 'iron-plate', count = 20} c.insert{name = 'coal', count = 300} return true`);
  await setBoiler(3);
  const DR = [{ x: bx + 8.5, y: by + 5 }, { x: bx + 11.5, y: by + 5 }];
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'burner-mining-drill', area = {{${bx - 12}, ${by - 14}}, {${bx + 30}, ${by + 14}}}}) do e.destroy() end
    for _, d in ipairs({{${DR[0].x}, ${DR[0].y}}, {${DR[1].x}, ${DR[1].y}}}) do P.surface.create_entity{name = 'burner-mining-drill', position = d, direction = defines.direction.north, force = P.force} end return true`);
  await learn();
  for (const d of DR) {
    await p.walkTo({ x: d.x, y: d.y + 3 }, 2);
    assert.ok((await looks.at({ name: 'burner-mining-drill', position: d }, { refresh: true })).ok, 'hover a drill');
  }
  const t0 = Date.now();
  const r = await refuelRound(hands as unknown as RefuelHands, { target: 20, reserve: 10, burn, maxSeconds: 200, fetch: { hands: upkeepHands() as never } });
  const seconds = (Date.now() - t0) / 1000;
  const drills: number[] = await truth(`local o = {} for _, e in ipairs(P.surface.find_entities_filtered{name = 'burner-mining-drill', area = {{${bx - 12}, ${by - 14}}, {${bx + 30}, ${by + 14}}}}) do o[#o + 1] = e.get_fuel_inventory().get_item_count('coal') end return o`);
  const boiler = await fuelTruth(), chestNow = await (async () => truth(`return P.surface.find_entities_filtered{name = 'iron-chest', position = {${CHEST.x}, ${CHEST.y}}, radius = 1}[1].get_inventory(defines.inventory.chest).get_item_count('coal')`))();
  const inBag = await bag();
  console.log(JSON.stringify({ seconds, fetch: r.fetch, drills, boilerCoal: boiler.count, chest: chestNow, bag: inBag }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(drills, [20, 20]);
  assert.ok(boiler.count >= boilerTarget(135_000 / 4e6) - 3, 'the boiler is at its target: ' + boiler.count);
  assert.ok(inBag <= 59, 'the bag holds at most the need rounded up to a stack, plus the reserve: ' + inBag);
  assert.equal(await truth(`return P.surface.find_entities_filtered{name = 'iron-chest', position = {${CHEST.x}, ${CHEST.y}}, radius = 1}[1].get_inventory(defines.inventory.chest).get_item_count('iron-plate')`), 20, 'the plates were not touched');
  assert.ok(Math.abs(chestNow + inBag + (boiler.count - 3) + 40 - 300) <= 6, 'coal is conserved (the boiler burns a little): ' + JSON.stringify({ chestNow, inBag, boiler: boiler.count }));
});
