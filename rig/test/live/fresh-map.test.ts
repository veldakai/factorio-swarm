// Live: reading never changes the client's game, on a map where nothing was made yet. A new force stands on a new surface (what
// a new game is to the client), every sense runs once, the client stays for two minutes. After each part the server asks all
// peers for a full checksum (game.force_crc), because the running check misses a write on a second surface: such a client
// plays on and drops out much later. RCON is for the fixture and the checksum only.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connect, env } from './fixture.ts';
import { Looks } from '../../src/looks.ts';
import { smoke } from '../../src/sense-smoke.ts';
import { query } from '../../src/senses.ts';
import { FRAME_NAMES } from '../../src/production.ts';
import { GOODS } from '../../src/ore-falls.ts';

const STAY_MS = 120_000;
const CRC_MS = 4000; // a failed full check was in the log within 2 s
const { p, rcon, truth } = await connect();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 4; i++) { if ((await rcon.lua('rcon.print(1)')).trim() === '1') break; await sleep(500); } // the first RCON command on a fresh server can be lost

const logs = [path.join(path.dirname(env.sock), 'factorio-current.log'), env.serverLog];
const from = logs.map((f) => fs.statSync(f).size);
const desyncLines = () => logs.flatMap((f, i) => fs.readFileSync(f).subarray(from[i]).toString('utf8').split('\n').filter((l) => /desync/i.test(l)));
async function noDesync(after: string): Promise<void> {
  await truth('game.force_crc() return true');
  await sleep(CRC_MS);
  assert.deepEqual(desyncLines().slice(0, 3), [], `the client desynced after ${after}`);
}

const name = `fresh-${Date.now() % 1e6}`;
const other = `${name}-b`; // never made anything on: asking for its statistics would desync
const home = await truth(`return {surface = P.surface.name, x = P.position.x, y = P.position.y, force = P.force.name}`);
await truth(`
  P.opened = nil
  local s = game.create_surface('${name}', {seed = 1, peaceful_mode = true})
  s.request_to_generate_chunks({0, 0}, 4) s.force_generate_chunk_requests()
  P.force = game.create_force('${name}')
  P.teleport(s.find_non_colliding_position('character', {0, 0}, 64, 1), s) return true`);
await p.until(() => p.self(), (s) => s.surface === name, 10_000);
after(async () => {
  await truth(`P.force = '${home.force}' P.teleport({${home.x}, ${home.y}}, '${home.surface}') game.delete_surface('${name}') if game.surfaces['${other}'] then game.delete_surface('${other}') end game.merge_forces('${name}', '${home.force}') return true`).catch(() => {});
  p.close(); rcon.close();
});

test('every sense once: all read, no desync', async () => {
  const out = await smoke(p.bridge, p.name);
  assert.ok(out.length > 50);
  assert.deepEqual(out.filter((o) => !o.ok).map((o) => `${o.name}: ${o.error}`), []);
  await query(p.bridge, 'return tostring(game.surfaces[1].map_gen_settings.seed ~= nil)'); // the game identity of agent/src/run.ts
  await noDesync('the senses');
});

test('the production window of a map where nothing was made: no rows in any frame, no desync', async () => {
  for (const frame of FRAME_NAMES) {
    const r = await new Looks(p).production(frame, { refresh: true });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.value, { frame, rows: [] });
  }
  const g = await new Looks(p).production('1h', { graph: GOODS }); // the Fluids tab too
  assert.ok(g.ok, JSON.stringify(g));
  assert.deepEqual(g.value, { frame: '1h', rows: [], graph: {} });
  await noDesync('looks at an empty production window');
});

test('two minutes on: still in game, no desync', async () => {
  const start = (await p.self()).tick;
  for (const end = Date.now() + STAY_MS; Date.now() < end; await sleep(5000)) {
    await p.self();
    assert.deepEqual(desyncLines().slice(0, 3), []);
  }
  assert.ok((await p.self()).tick - start > 60 * 100, 'the game did not run');
  await noDesync('two minutes');
});

test('once something was made the same look reads it, no desync', async () => {
  await truth(`P.insert{name = 'iron-plate', count = 20} P.begin_crafting{recipe = 'iron-gear-wheel', count = 5} return true`);
  await sleep(5000);
  const r = await new Looks(p).production('1m', { refresh: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.value.rows.map((x) => [x.item, x.produced, x.consumed]), [['iron-gear-wheel', 5, 0], ['iron-plate', 0, 10]]);
  await noDesync('a look at a production window with rows');
});

test('moved to another surface between the rows and the statistics: the look fails, no desync', async () => {
  await truth(`local s = game.create_surface('${other}', {seed = 2, peaceful_mode = true})
    s.request_to_generate_chunks({0, 0}, 2) s.force_generate_chunk_requests() return true`);
  const raw = p.bridge.raw.bind(p.bridge);
  let moved = false;
  p.bridge.raw = async (r, timeout) => {
    if (r.op === 'lua' && String(r.code).includes('get_item_production_statistics') && !moved) { // the rows were seen on the old surface
      moved = true;
      await truth(`P.teleport(game.surfaces['${other}'].find_non_colliding_position('character', {0, 0}, 64, 1), '${other}') return true`);
      await p.until(() => p.self(), (s) => s.surface === other, 10_000);
    }
    return raw(r, timeout);
  };
  try {
    const r = await new Looks(p).production('1m', { refresh: true });
    assert.ok(moved, 'the player was not moved');
    assert.ok(!r.ok, JSON.stringify(r));
    assert.match(r.reason, /surface changed during the look/);
  } finally { p.bridge.raw = raw; }
  await noDesync('a surface change during a look');
});
