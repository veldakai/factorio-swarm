// Live: the boiler upkeep at a high draw and with a feed chest. A fixture plant (water, boiler, 2 steam engines, a lab and 6 assembling machines
// that draw about 14 coal a minute), a coal chest 40 tiles away. Ground truth by RCON every 5 game seconds: the boiler never at 0, the engines never without steam.
//  (a) hand-feeding at the high draw; (b) a burner inserter and a chest beside the boiler: the chest is topped up, the boiler is not hand-fed;
//  (c) a false pair (the inserter is gone, the chest is full): the belief is dropped and the boiler is hand-fed in time.
// Env: FSWARM_SOCK, FSWARM_PLAYER, FSWARM_RCON, FSWARM_RCON_PASS as for every live test; FSWARM_SPEED (default 1) sets the game speed; FSWARM_MINUTES (default 8).
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { refuelRound, burnOf, type RefuelHands } from '../../../rig/src/routines/refuel.ts';
import { placeInserter } from '../../../rig/src/build.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { tick as readTick } from '../../../rig/src/senses.ts';
import { makeUpkeep, type UpkeepHands, type UpkeepReport } from '../../src/upkeep.ts';
const ctx = await connect();
const { p, truth } = ctx;
const SPEED = Number(process.env.FSWARM_SPEED ?? 1), MINUTES = Number(process.env.FSWARM_MINUTES ?? 8);
after(async () => { await truth('game.speed = 1 return true').catch(() => {}); await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); await p.clearCursor().catch(() => {}); p.close(); ctx.rcon.close(); });
const home = await arena(truth);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const looks = new Looks(p);
const hands = Object.assign(p, { looks });
const burn = burnOf(loadGameData());
const bx = Math.floor(home.x) + 0.5, by = Math.floor(home.y) - 14; // boiler centre, facing north
const BOILER = { x: bx, y: by }, SRC = { x: bx + 40, y: by + 0.5 };
const INS = { x: bx, y: by + 1.5 }, FEED = { x: bx, y: by + 2.5 }; // the inserter south of the boiler carries north into it; its chest one tile further south
const ENGINES = [{ x: bx, y: by - 4.5 }, { x: bx, y: by - 9.5 }];
const LAB = { x: bx + 6, y: by - 3.5 };
const ASMS = [[10, -3.5], [14, -3.5], [6, -7.5], [10, -7.5], [14, -7.5], [6, -11.5]].map(([dx, dy]) => ({ x: bx + dx, y: by + dy }));
const AREA = '{{' + (bx - 8) + ', ' + (by - 18) + '}, {' + (bx + 46) + ', ' + (by + 10) + '}}';

type Truth = { count: number; burning: number; boiler: string; engines: string[]; feedCoal: number | null; feedIns: boolean };
/** Ground truth and the fixture's upkeep of the machines (plates in, products out, so the draw stays). */
const sample = (): Promise<Truth> => truth(`
  local s = P.surface
  local function nm(st) for k, v in pairs(defines.entity_status) do if v == st then return k end end return 'none' end
  local b = s.find_entities_filtered{name = 'boiler', position = {${bx}, ${by}}, radius = 1}[1]
  local en = {}
  for _, e in ipairs(s.find_entities_filtered{name = 'steam-engine', area = ${AREA}}) do en[#en + 1] = nm(e.status) end
  for _, a in ipairs(s.find_entities_filtered{name = 'assembling-machine-2', area = ${AREA}}) do
    if a.get_item_count('iron-plate') < 150 then a.insert{name = 'iron-plate', count = 300} end
    a.get_output_inventory().clear()
  end
  local fc = s.find_entities_filtered{name = 'iron-chest', position = {${FEED.x}, ${FEED.y}}, radius = 0.5}[1]
  local ins = #s.find_entities_filtered{name = {'burner-inserter', 'inserter'}, position = {${INS.x}, ${INS.y}}, radius = 0.5}
  return {count = b.get_fuel_inventory().get_item_count('coal'), burning = b.burner.remaining_burning_fuel, boiler = nm(b.status), engines = en,
    feedCoal = fc and fc.get_inventory(defines.inventory.chest).get_item_count('coal') or nil, feedIns = ins > 0}`);
const setBoiler = (n: number) => truth(`local b = P.surface.find_entities_filtered{name = 'boiler', position = {${bx}, ${by}}, radius = 1}[1] b.get_fuel_inventory().clear() b.burner.remaining_burning_fuel = 0 if ${n} > 0 then b.get_fuel_inventory().insert{name = 'coal', count = ${n}} end return true`);
const bag = (): Promise<number> => truth(`return P.get_main_inventory().get_item_count('coal') + (P.cursor_stack.valid_for_read and P.cursor_stack.name == 'coal' and P.cursor_stack.count or 0)`);

/** The plant: built fresh for each case (everything of ours in the area is removed first). */
const build = (o: { feed?: { coal: number }; source: number }) => truth(`
  local s, f = P.surface, P.force
  for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, type = {'tree', 'simple-entity', 'cliff', 'fish'}}) do e.destroy() end
  for _, e in ipairs(s.find_entities_filtered{area = ${AREA}, name = {'boiler', 'steam-engine', 'infinity-pipe', 'pipe', 'small-electric-pole', 'lab', 'assembling-machine-2', 'iron-chest', 'burner-inserter', 'inserter'}}) do e.destroy() end
  P.clear_cursor() P.get_main_inventory().clear()
  local function mk(name, x, y, dir) local e = s.create_entity{name = name, position = {x, y}, direction = dir, force = f} if not e then error('cannot create ' .. name .. ' at ' .. x .. ',' .. y) end return e end
  local N = defines.direction.north
  mk('boiler', ${bx}, ${by}, N)
  local w = mk('infinity-pipe', ${bx - 2}, ${by + 0.5}, N) w.set_infinity_pipe_filter{name = 'water', percentage = 1, mode = 'at-least'}
  mk('pipe', ${bx}, ${by - 1.5}, N)
  mk('steam-engine', ${ENGINES[0].x}, ${ENGINES[0].y}, N) mk('steam-engine', ${ENGINES[1].x}, ${ENGINES[1].y}, N)
  for _, pp in ipairs({{3, -4.5}, {3, -9.5}, {8, -5.5}, {12, -5.5}, {8, -9.5}}) do mk('small-electric-pole', ${bx} + pp[1], ${by} + pp[2], N) end
  local lab = mk('lab', ${LAB.x}, ${LAB.y}, N) lab.insert{name = 'automation-science-pack', count = 200}
  for _, a in ipairs({${ASMS.map((a) => '{' + a.x + ', ' + a.y + '}').join(', ')}}) do local m = mk('assembling-machine-2', a[1], a[2], N) m.set_recipe('iron-gear-wheel') m.insert{name = 'iron-plate', count = 400} end
  local src = mk('iron-chest', ${SRC.x}, ${SRC.y}, N) src.insert{name = 'coal', count = ${o.source}}
  ${o.feed ? "local c = mk('iron-chest', " + FEED.x + ', ' + FEED.y + ", N) c.insert{name = 'coal', count = " + o.feed.coal + '}' : ''}
  for _, t in ipairs({'logistics', 'steel-processing', 'military', 'stone-wall', 'heavy-armor'}) do pcall(function() f.add_research(t) end) end
  return true`);

function upkeepHands(): UpkeepHands {
  return {
    guiOpen: async () => (await p.self()).opened !== 'none',
    position: async () => (await p.self()).position,
    carried: async () => { const inv = await looks.inventory({ refresh: true }); return inv.ok ? inv.value.filter((i) => i.name === 'coal').reduce((s, i) => s + i.count, 0) : null; },
    cursor: async () => (await p.self()).cursor?.name ?? null,
    walkTo: (pos, reach, ms) => p.walkTo(pos, reach, ms),
    takeFrom: (e, item) => p.takeFrom(e, item) as never,
    putBack: async (e, item, n, slot = 1) => { const r = await p.putInSlot(e, 'contents', slot, n >= 50 ? { item } : { item, n }); await p.clearCursor().catch(() => {}); return (r.ok && r.count !== n ? { ok: false, reason: `put ${r.count} of ${n}` } : r) as never; },
    putStacks: (e, item, n) => p.stashInto(e, item, n) as never,
    clearCursor: () => p.clearCursor(),
    round: (r) => refuelRound(hands as unknown as RefuelHands, { reserve: 0, burn, ...r }),
    look: async (e) => { await looks.at({ name: e.name, position: e.position }, { refresh: true }); },
    changed: (k) => looks.changed(k),
  };
}
const hover = async (name: string, pos: { x: number; y: number }, stand: { x: number; y: number }) => {
  await p.walkTo(stand, 2);
  const r = await looks.at({ name, position: pos }, { refresh: true });
  assert.ok(r.ok, 'hover ' + name + ': ' + JSON.stringify([r, (await p.self()).position]));
};
/** What the agent has looked at: the coal chest (walked to), the consumers and the boiler, and with a feed the inserter and its chest. */
const learn = async (feed: boolean) => {
  looks.memory.forget();
  await hover('iron-chest', SRC, { x: SRC.x - 2, y: SRC.y + 2 });
  await hover('lab', LAB, { x: LAB.x + 3, y: LAB.y + 3 });
  for (const a of ASMS) await hover('assembling-machine-2', a, { x: a.x, y: a.y + 3 });
  if (feed) { await hover('iron-chest', FEED, { x: FEED.x + 2, y: FEED.y + 1 }); await hover('burner-inserter', INS, { x: INS.x + 2, y: INS.y + 1 }); }
  await hover('boiler', BOILER, { x: bx + 3, y: by + 3 });
};

type Run = { trips: { sec: number; line: string; added?: number; moved?: number }[]; lines: string[]; minHeld: number; dryMs: number; starved: string[]; end: Truth; feedCoalMax: number };
/** Runs the upkeep path for game minutes; samples the truth every 5 game seconds beside it; the agent hovers the boiler every 15 s when it is in view (the gaze). */
const play = async (minutes: number, gaze: boolean, feedGaze = false): Promise<Run> => {
  const up = makeUpkeep({ memory: looks.memory, tick: () => readTick(p.bridge), hands: upkeepHands(), burn });
  const out: Run = { trips: [], lines: [], minHeld: Infinity, dryMs: 0, starved: [], end: undefined as never, feedCoalMax: 0 };
  const t0 = await readTick(p.bridge), end = t0 + minutes * 3600;
  let running = true;
  const sampler = (async () => {
    let last = Date.now();
    while (running) {
      const t = await sample().catch(() => undefined);
      if (t) {
        const sec = Math.round(((await readTick(p.bridge)) - t0) / 60), held = t.count + t.burning / 4e6;
        out.minHeld = Math.min(out.minHeld, held);
        if (t.count === 0 && t.burning <= 0) out.dryMs += Date.now() - last;
        if (sec > 20 && t.engines.some((e) => e === 'no_input_fluid')) out.starved.push(sec + 's ' + t.engines.join('/'));
        if (t.feedCoal !== null) out.feedCoalMax = Math.max(out.feedCoalMax, t.feedCoal);
        out.end = t;
        if (sec % 30 < 5) console.log(`t=${sec}s boiler ${held.toFixed(1)} coal ${t.boiler} engines ${t.engines.join('/')} feed chest ${t.feedCoal}`);
      }
      last = Date.now();
      await sleep(5000 / SPEED);
    }
  })();
  let gazeAt = 0;
  try {
    while ((await readTick(p.bridge)) < end) {
      const now = await readTick(p.bridge), sec = Math.round((now - t0) / 60);
      const r: UpkeepReport | undefined = await up.step({ boundary: false });
      if (r) {
        out.lines.push(`+${sec}s: ${r.line}`);
        const d = r.detail as { added?: number; moved?: number } | undefined;
        if (r.ran) out.trips.push({ sec, line: r.line, ...(d?.added !== undefined ? { added: d.added } : {}), ...(d?.moved !== undefined ? { moved: d.moved } : {}) });
      }
      if (gaze && now - gazeAt >= 15 * 60) { gazeAt = now; await looks.at({ name: 'boiler', position: BOILER }, { refresh: true }).catch(() => {}); if (feedGaze) { await looks.at({ name: 'iron-chest', position: FEED }, { refresh: true }).catch(() => {}); await looks.at({ name: 'burner-inserter', position: INS }, { refresh: true }).catch(() => {}); } }
      await sleep(1500 / SPEED);
    }
  } finally { running = false; await sampler; }
  console.log(out.lines.join('\n'));
  return out;
};

await truth(`game.speed = ${SPEED} return true`);
const handTrips = (r: Run) => r.trips.filter((t) => /^the boiler at/.test(t.line));
const chestTrips = (r: Run) => r.trips.filter((t) => /^feed chest topped up/.test(t.line));
const giveInserter = () => truth(`P.clear_cursor() P.get_main_inventory().clear() P.insert{name = 'burner-inserter', count = 1} P.insert{name = 'coal', count = 10} return true`);
const clearBag = () => truth(`P.clear_cursor() P.get_main_inventory().clear() return true`);

test('(a) high draw, hand-feeding: the boiler never reaches 0 and the engines keep steam for the whole run', { timeout: 1_200_000 }, async () => {
  await build({ source: 600 }); await setBoiler(30);
  await sleep(3000);
  await learn(false);
  const r = await play(MINUTES, true);
  const hand = handTrips(r), added = hand.map((t) => t.added ?? 0);
  console.log(`(a) trips ${hand.length}, coal per trip ${JSON.stringify(added)}, min held ${r.minHeld.toFixed(2)}, dry ${r.dryMs} ms, starved ${JSON.stringify(r.starved)}, bag ${await bag()}`);
  assert.equal(r.dryMs, 0, 'never dry');
  assert.ok(r.minHeld > 0, 'never at 0');
  assert.deepEqual(r.starved, [], 'the engines always had steam');
  assert.ok(hand.length >= 3 && hand.length <= 12, 'trips: ' + hand.length);
  assert.ok(added.every((n) => n >= 10), 'every trip adds 10 coal or more: ' + JSON.stringify(added));
});

test('(b) a burner inserter and a chest beside the boiler: the chest is topped up with 300 or more, the boiler is not hand-fed', { timeout: 1_200_000 }, async () => {
  await build({ source: 600, feed: { coal: 60 } }); await setBoiler(40);
  await giveInserter();
  await p.walkTo({ x: INS.x + 2, y: INS.y + 1 }, 2);
  // the rig's own placeInserter: pickup from the chest, drop into the boiler
  const placed = await placeInserter(p, { at: INS, carries: 'north', item: 'burner-inserter', fuel: { item: 'coal', count: 5 } });
  console.log('placeInserter: ' + JSON.stringify(placed));
  assert.ok(placed.ok, JSON.stringify(placed));
  // dropInto names the inserter itself (rig quirk, noted in the report): the tiles tell the direction. The boiler spans x -1.5..1.5 and y -1..1 round its centre.
  assert.deepEqual([placed.pickupTile, placed.dropTile], [{ x: Math.floor(FEED.x), y: Math.floor(FEED.y) }, { x: Math.floor(BOILER.x), y: Math.floor(BOILER.y) }], 'picks up from the chest, drops into the boiler');
  assert.equal(placed.pickupFrom, 'iron-chest');
  await clearBag();
  await sleep(3000);
  await learn(true);
  const r = await play(MINUTES, true, true); // the gaze: the boiler and the chest beside it
  const hand = handTrips(r), chest = chestTrips(r);
  console.log(`(b) chest trips ${JSON.stringify(chest.map((t) => t.moved))}, hand trips ${hand.length}, min held ${r.minHeld.toFixed(2)}, dry ${r.dryMs} ms, feed chest max ${r.feedCoalMax}, starved ${JSON.stringify(r.starved)}`);
  assert.equal(r.dryMs, 0, 'never dry');
  assert.ok(r.minHeld > 0, 'never at 0');
  assert.deepEqual(r.starved, [], 'the engines always had steam');
  assert.equal(chest.length, 1, 'one feed chest trip');
  assert.ok((chest[0].moved ?? 0) >= 300, 'it brought 300 or more: ' + chest[0].moved);
  assert.equal(hand.length, 0, 'no hand-feeding of the boiler: ' + JSON.stringify(hand.map((t) => t.line)));
});

test('(c) a false pair: the chest is full, the inserter is gone: the belief is dropped and the boiler is hand-fed before it is dry', { timeout: 1_200_000 }, async () => {
  await build({ source: 600, feed: { coal: 300 } }); await setBoiler(40);
  await giveInserter();
  await p.walkTo({ x: INS.x + 2, y: INS.y + 1 }, 2);
  const placed = await placeInserter(p, { at: INS, carries: 'north', item: 'burner-inserter', fuel: { item: 'coal', count: 5 } });
  assert.ok(placed.ok, JSON.stringify(placed));
  await clearBag();
  await sleep(3000);
  await learn(true); // the agent saw the inserter and the chest ...
  await truth(`for _, e in ipairs(P.surface.find_entities_filtered{name = 'burner-inserter', position = {${INS.x}, ${INS.y}}, radius = 0.5}) do e.destroy() end return true`); // ... and then it was taken away
  await setBoiler(40);
  const r = await play(MINUTES, true, true);
  const hand = handTrips(r), doubt = r.lines.filter((l) => /does not feed it: check the inserter/.test(l));
  console.log(`(c) belief lines ${doubt.length}: ${doubt.map((l) => l.slice(0, 8))}, hand trips ${hand.length} (first at ${hand[0]?.sec}s), min held ${r.minHeld.toFixed(2)}, dry ${r.dryMs} ms, starved ${JSON.stringify(r.starved)}`);
  assert.equal(doubt.length, 1, 'the belief is dropped once');
  assert.ok(hand.length >= 1, 'the boiler is hand-fed');
  assert.equal(r.dryMs, 0, 'never dry');
  assert.ok(r.minHeld > 0, 'never at 0');
  assert.deepEqual(r.starved, [], 'the engines always had steam');
});
