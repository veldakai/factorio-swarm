// Live: what a chest feeds is read without changing the client's game (a first version asked can_insert and threw the agent out), and the
// answer decides what goes in: magazines beside packs for a lab do not, also with a stray one in the chest; a mixed feed does. After each part
// the server asks all peers for a full checksum (game.force_crc). The scene is built beside the player; RCON is for it and the checksum only.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { arena, connect, env } from './fixture.ts';
import { beltEnds, judge } from '../../src/belt-junk.ts';
import { chestFeeds, feedBack, heldUpLines } from '../../src/feed-chest.ts';
import { smoke } from '../../src/sense-smoke.ts';

const CRC_MS = 4000; // a failed full check was in the log within 2 s
const { p, rcon, truth } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog];
const from = logs.map((f) => fs.statSync(f).size);
async function noDesync(what: string): Promise<void> {
  const before = (await p.self()).tick;
  await truth('game.force_crc() return true');
  await sleep(CRC_MS);
  const lines = logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
  assert.deepEqual(lines.slice(0, 3), [], `the client desynced after ${what}`);
  assert.equal(await truth('return P.connected'), true);
  assert.ok((await p.self()).tick > before + 60, 'the game did not go on');
}

const MAG = 'firearm-magazine', BLUE = 'chemical-science-pack', RED = 'automation-science-pack';
const me = await arena(truth);
const X = Math.floor(me.x), Y = Math.floor(me.y);
const chest = (name: string, x: number, y: number) => ({ name, position: { x: X + x, y: Y + y } });
const PACKS = chest('steel-chest', 4.5, 3.5), CIRCUITS = chest('iron-chest', 4.5, -3.5), AWAY = chest('iron-chest', -3.5, 0.5), SPARE = chest('wooden-chest', 6.5, 1.5), FUEL = chest('iron-chest', -3.5, 4.5);
const holds = (c: typeof PACKS, item: string): Promise<number> => truth(`return P.surface.find_entity('${c.name}', {${c.position.x}, ${c.position.y}}).get_item_count('${item}')`);
const clean = `local X, Y, s = ${X}, ${Y}, P.surface
  for _, e in ipairs(s.find_entities_filtered{area = {{X - 34, Y - 12}, {X + 14, Y + 14}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end`;
await truth(`${clean}
  local tiles = {} for x = X - 34, X + 14 do for y = Y - 12, Y + 14 do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end
  s.set_tiles(tiles)
  for _, e in ipairs(s.find_entities_filtered{area = {{X - 34, Y - 12}, {X + 14, Y + 14}}, type = {'tree', 'simple-entity', 'cliff', 'fish'}}) do e.destroy() end
  P.teleport({X + 0.5, Y + 0.5})
  local function put(name, x, y, dir) return s.create_entity{name = name, position = {X + x, Y + y}, direction = dir, force = P.force} end
  -- an inserter that takes from that side
  local function hand(x, y, dx, dy)
    for _, d in ipairs{0, 4, 8, 12} do
      local i = put('inserter', x, y, d)
      if math.abs(i.pickup_position.x - (X + x + dx)) < 0.3 and math.abs(i.pickup_position.y - (Y + y + dy)) < 0.3 then return end
      i.destroy()
    end
    error('no direction fits')
  end
  local function chest(name, x, y, items) local c = put(name, x, y) for n, k in pairs(items) do c.insert{name = n, count = k} end end
  chest('steel-chest', 4.5, 3.5, {['${BLUE}'] = 100}) hand(3.5, 3.5, 1, 0)
  for x = 0, 2 do put('transport-belt', x + 0.5, 3.5, 12) end
  hand(0.5, 4.5, 0, -1) put('lab', 0.5, 6.5)
  chest('iron-chest', 4.5, -3.5, {['iron-plate'] = 50}) hand(3.5, -3.5, 1, 0)
  for x = 0, 2 do put('transport-belt', x + 0.5, -3.5, 12) end
  hand(0.5, -4.5, 0, 1)
  P.force.recipes['electronic-circuit'].enabled = true
  put('assembling-machine-1', 0.5, -6.5).set_recipe('electronic-circuit')
  chest('iron-chest', -3.5, 0.5, {['iron-plate'] = 50}) hand(-4.5, 0.5, 1, 0)
  for x = 5, 32 do put('transport-belt', -x - 0.5, 0.5, 12) end
  chest('wooden-chest', 6.5, 1.5, {wood = 1})
  chest('iron-chest', -3.5, 4.5, {coal = 30}) hand(-4.5, 4.5, 1, 0)
  for x = 5, 32 do put('transport-belt', -x - 0.5, 4.5, 12) end
  hand(-7.5, 5.5, 0, -1) put('assembling-machine-1', -7.5, 7.5).set_recipe('iron-gear-wheel')
  P.insert{name = '${MAG}', count = 20} P.insert{name = 'copper-cable', count = 20} P.insert{name = '${RED}', count = 20} P.insert{name = 'coal', count = 50}
  return true`);
assert.ok((await p.until(() => (p as unknown as { have(item: string): Promise<number> }).have('coal'), (n) => n === 50, 10_000)).held, 'the bag did not arrive');
await sleep(500);
after(async () => { await truth(`${clean} return true`).catch(() => {}); p.close(); rcon.close(); });

test('magazines into the pack chest: refused, with the chest beside it; no desync', async () => {
  const r = await p.insertInto(PACKS, MAG, 10);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match((r as any).reason, new RegExp(`feeds 1 lab .* uses ${MAG}: it would block the feed\\. Put it into the wooden-chest at ${SPARE.position.x},${SPARE.position.y}`));
  assert.equal(await holds(PACKS, MAG), 0);
  await noDesync('the refusal');
});

test('the same with a stray magazine in it: refused, still one; no desync', async () => {
  await truth(`P.surface.find_entity('steel-chest', {${PACKS.position.x}, ${PACKS.position.y}}).insert{name = '${MAG}', count = 1} return true`);
  await sleep(500);
  const r = await p.insertInto(PACKS, MAG, 10);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match((r as any).reason, /feeds 1 lab/);
  assert.equal(await holds(PACKS, MAG), 1);
  await noDesync('the refusal with a stray one');
});

test('an ordinary mixed feed is let in without a word: cable beside the plates of a circuit machine, red beside blue packs', async () => {
  const a = await p.insertInto(CIRCUITS, 'copper-cable', 10) as any, b = await p.insertInto(PACKS, RED, 10) as any;
  assert.deepEqual([a.ok, a.moved, a.note, b.ok, b.moved, b.note], [true, 10, undefined, true, 10, undefined], JSON.stringify([a, b]));
  assert.deepEqual([await holds(CIRCUITS, 'copper-cable'), await holds(PACKS, RED)], [10, 10]);
  await noDesync('two puts');
});

test('a belt that leaves the screen without a machine: in, with a note', async () => {
  const r = await p.insertInto(AWAY, 'copper-cable', 5) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.note, /no machine it feeds is on screen/);
  assert.equal(await holds(AWAY, 'copper-cable'), 5);
});

test('coal that came out of the pack chest goes back: refused as a put of its own, let in as a put-back', async () => {
  assert.equal((await p.stashInto(PACKS, 'coal', 50) as any).foreign, true);
  assert.deepEqual(await p.stashInto(PACKS, 'coal', 50, { mixed: true }), { ok: true, moved: 50 });
  assert.equal(await holds(PACKS, 'coal'), 50);
  await noDesync('a put-back');
});

test('coal into a coal chest whose line leaves the screen past a gear machine: in, with a note; magazines stay out; no desync', async () => {
  await truth(`P.insert{name = 'coal', count = 10} return true`);
  await sleep(500);
  const r = await p.insertInto(FUEL, 'coal', 10) as any;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.note, /the 1 assembling-machine-1 on screen does not use coal, but the line goes on off screen and the chest held only coal/);
  assert.equal(await holds(FUEL, 'coal'), 40);
  const m = await p.insertInto(FUEL, MAG, 5) as any;
  assert.equal(m.ok, false, JSON.stringify(m));
  assert.match(m.reason, /feeds 1 assembling-machine-1 .*nothing there on screen uses firearm-magazine/);
  await noDesync('the own item');
});

test('a belt full of magazines before the pack chest: the lab is known to be held up, and the belt is judged blocked; every sense beside it, no desync', async (t) => {
  await truth(`local X, Y, s, f = ${X}, ${Y}, P.surface, P.force
    local function known(t) for _, q in pairs(t.prerequisites) do if not q.researched then known(q) q.researched = true end end end
    local t
    for _, x in pairs(f.technologies) do
      local blue, count = false, 0
      for _, i in ipairs(x.research_unit_ingredients) do count = count + 1 if i.name == '${BLUE}' then blue = true end end
      if blue and not x.researched and x.enabled and (not t or count < t[2]) then t = {x, count} end
    end
    known(t[1]) f.cancel_current_research() assert(f.add_research(t[1]))
    for x = 0, 2 do
      local b = s.find_entity('transport-belt', {X + x + 0.5, Y + 3.5})
      for l = 1, 2 do for at = 0, 0.75, 0.25 do b.get_transport_line(l).insert_at(at, {name = '${MAG}', count = 1}) end end
    end
    s.create_entity{name = 'electric-energy-interface', position = {X + 9, Y + 6}, force = f}
    s.create_entity{name = 'substation', position = {X + 6, Y + 6}, force = f}
    return true`);
  await sleep(4000);
  const lab = { x: X + 0.5, y: Y + 6.5 };
  const lines = heldUpLines(await feedBack(p.bridge, p.name, { at: lab, screen: p.window }));
  assert.match(lines[0] ?? '', /^the lab at .* waits for .*firearm-magazine/, JSON.stringify(lines));
  const ends = (await beltEnds(p.bridge, p.name)).filter((e) => e.takers.some((t) => t.name === 'lab'));
  const jams = judge(ends);
  assert.equal(jams.length, 1, JSON.stringify(ends));
  assert.ok(jams[0]!.foreign.includes(MAG), JSON.stringify(jams));
  assert.deepEqual(jams[0]!.waiting.map((t) => t.name), ['lab']);
  assert.equal(jams[0]!.sources[0]?.from, 'steel-chest');
  assert.ok(await chestFeeds(p.bridge, p.name, PACKS.position, MAG, p.window), 'the scene reaches the chest read');
  await noDesync('the looks at the blocked belt');
  const out = await smoke(p.bridge, p.name);
  assert.ok(out.length > 50);
  t.diagnostic(out.filter((o) => /beltEnds|chestFeeds|feedBack/.test(o.name)).map((o) => `${o.name} ${JSON.stringify(o).slice(0, 200)}`).join('\n'));
  assert.deepEqual(out.filter((o) => !o.ok).map((o) => `${o.name}: ${o.error}`), []);
  await noDesync('every sense');
});
