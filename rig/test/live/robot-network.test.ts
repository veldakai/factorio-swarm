// Live: reading chests, requests and stock of a robot network never changes the client's game, and what look_by_hand and the mall cell
// take for the stock of the network is what the server counts. Reads run first and the server is asked last: its own call would make
// in every copy of the game what a bad read makes in the client's only. RCON is for the fixture, the full checksum and the truth.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, env } from './fixture.ts';
import { readByHand } from '../../src/by-hand.ts';
import { readMallSite } from '../../src/routines/mall-cell.ts';
import { smoke } from '../../src/sense-smoke.ts';

const CRC_MS = 20_000;
const { p, rcon, truth } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog];
const from = logs.map((f) => fs.statSync(f).size);
const desyncLines = () => logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
async function noDesync(what: string): Promise<void> {
  await truth('game.force_crc() return true');
  for (const end = Date.now() + CRC_MS; Date.now() < end; await sleep(500)) assert.deepEqual(desyncLines().slice(0, 3), [], `the client desynced after ${what}`);
  await p.self(); // still in the game
}

const name = `robots-${Date.now() % 1e6}`;
const home = await truth('return {surface = P.surface.name, x = P.position.x, y = P.position.y}');
after(async () => {
  await truth(`P.teleport({${home.x}, ${home.y}}, '${home.surface}') if game.surfaces['${name}'] then game.delete_surface('${name}') end return true`).catch(() => {});
  p.close(); rcon.close();
});
await truth(`P.opened = nil
  local s = game.create_surface('${name}', {seed = 1, peaceful_mode = true})
  s.request_to_generate_chunks({0, 0}, 2) s.force_generate_chunk_requests()
  local box = {{-30, -30}, {30, 30}}
  for _, e in ipairs(s.find_entities_filtered{area = box}) do e.destroy() end
  local t = {} for x = -30, 29 do for y = -30, 29 do t[#t + 1] = {name = 'landfill', position = {x, y}} end end s.set_tiles(t)
  P.teleport({0, 6}, s) P.force.chart(s, box) return true`);
await p.until(() => p.self(), (s) => s.surface === name, 10_000);

/** Each item lies in one kind of chest only. One piece of everything asked for is in the requester chests already, so no robot moves it. */
const AT = { storage: 0.5, passive: 2.5, active: 4.5, buffer: 6.5, plain: 10.5, buffers: 12.5 };
const ITEMS = { 'iron-plate': 'storage', 'copper-plate': 'passive', 'steel-plate': 'active', coal: 'buffer', 'repair-pack': 'roboport', 'tungsten-ore': 'landing pad', stone: 'requester chests only', wood: 'nowhere' };
await truth(`local s, f = P.surface, P.force
  local function put(n, x) return assert(s.create_entity{name = n, position = {x, 0.5}, force = f, raise_built = true}, n) end
  local function ask(e, l) local g = e.get_logistic_sections() local q = g.sections[1] or g.add_section()
    for i, n in ipairs(l) do q.set_slot(i, {value = {type = 'item', name = n, quality = 'normal'}, min = 1}) end end
  s.create_entity{name = 'electric-energy-interface', position = {-8, -10}, force = f}
  s.create_entity{name = 'substation', position = {-4, -8}, force = f}
  local port = s.create_entity{name = 'roboport', position = {0, -6}, force = f}
  port.energy = 1e8 port.insert{name = 'logistic-robot', count = 5} port.insert{name = 'construction-robot', count = 5} port.insert{name = 'repair-pack', count = 3}
  assert(s.create_entity{name = 'cargo-landing-pad', position = {-14, -8}, force = f}).insert{name = 'tungsten-ore', count = 9}
  local st = put('storage-chest', ${AT.storage}) st.storage_filter = 'iron-plate' st.insert{name = 'iron-plate', count = 50}
  put('passive-provider-chest', ${AT.passive}).insert{name = 'copper-plate', count = 60}
  put('active-provider-chest', ${AT.active}).insert{name = 'steel-plate', count = 70}
  local bu = put('buffer-chest', ${AT.buffer}) bu.insert{name = 'coal', count = 40} ask(bu, {'coal'})
  for x, b in pairs{[${AT.plain}] = false, [${AT.buffers}] = true} do
    local re = put('requester-chest', x) re.request_from_buffers = b
    for _, n in ipairs{'iron-plate', 'copper-plate', 'steel-plate', 'coal', 'repair-pack', 'tungsten-ore', 'stone'} do re.insert{name = n, count = 3} end
    ask(re, {'iron-plate', 'copper-plate', 'steel-plate', 'coal', 'repair-pack', 'tungsten-ore', 'stone', 'wood'})
  end return true`);
await sleep(3000); // the client has it, the roboport has power

const box = { left_top: { x: -2, y: -2 }, right_bottom: { x: 16, y: 3 } };
test('look_by_hand and the mall cell read the stock of a robot network, no desync, and the server counts the same', async () => {
  const r = await readByHand(p.bridge, p.name, box);
  assert.equal(r.unread, undefined);
  const chest = (x: number) => { const c = r.parts.find((q) => q.x === x); assert.ok(c, `no chest read at ${x}`); return { brings: [...(c.brings ?? [])].sort(), maybe: [...(c.maybe ?? [])].sort() }; };
  const site = await readMallSite(p, 'inserter', { x: 0.5, y: 0.5 }); // needs iron plates and circuits
  await noDesync('the reads of a robot network');

  const server: Record<string, Record<string, number>> = await truth(`local n = P.force.find_logistic_network_by_position({0, 0}, P.surface)
    local o = {} for _, i in ipairs{${Object.keys(ITEMS).map((i) => `'${i}'`).join(', ')}, 'electronic-circuit'} do o[i] = n.get_supply_counts(i) end return o`);
  const sum = (i: string, but = '') => Object.entries(server[i]!).reduce((n, [k, v]) => n + (k === but ? 0 : v), 0);
  assert.deepEqual(Object.keys(ITEMS).map((i) => sum(i)), [50, 60, 70, 40, 3, 9, 0, 0], 'the fixture is not what it should be');
  const split = (but: string) => ({ brings: Object.keys(ITEMS).filter((i) => sum(i, but) > 0).sort(), maybe: Object.keys(ITEMS).filter((i) => !sum(i, but)).sort() });
  assert.deepEqual(chest(AT.plain), split('buffer'), 'a requester chest');
  assert.deepEqual(chest(AT.buffers), split(''), 'a requester chest that requests from buffer chests');
  assert.deepEqual(chest(AT.buffers).brings, ['coal', 'copper-plate', 'iron-plate', 'repair-pack', 'steel-plate', 'tungsten-ore']);
  assert.deepEqual(chest(AT.buffer), { brings: [], maybe: ['coal'] }, 'a buffer chest: its own stock counts for nothing');
  assert.equal(site.supply['iron-plate'], 50);
  assert.equal(site.supply['electronic-circuit'], 0);
});

test('every sense beside a robot network while its robots carry: all read, no desync', async () => {
  await truth(`local e = P.surface.find_entities_filtered{name = 'requester-chest', position = {${AT.plain}, 0.5}}[1]
    e.get_logistic_sections().sections[1].set_slot(2, {value = {type = 'item', name = 'copper-plate', quality = 'normal'}, min = 50}) return true`);
  for (let i = 0; i < 10; i++) { await readByHand(p.bridge, p.name, box); await readMallSite(p, 'inserter', { x: 0.5, y: 0.5 }); await sleep(200); }
  assert.deepEqual((await smoke(p.bridge, p.name)).filter((o) => !o.ok).map((o) => `${o.name}: ${o.error}`), []);
  await noDesync('the senses');
});
