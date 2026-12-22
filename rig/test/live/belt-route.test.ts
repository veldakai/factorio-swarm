// Live: route_belt lays a belt round a lake and under a standing belt, compared with the server's truth, and an item put on the first
// tile arrives on the last. The same call again builds nothing; a run with a hole is finished.
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';
import { layRoute } from '../../src/routines/belt-route.ts';
import { DIR_NUM } from '../../src/build.ts';
import { Looks } from '../../src/looks.ts';

const ctx = await connect();
const { p, truth } = ctx;
const hands = Object.assign(p, { looks: new Looks(p) });
after(async () => { await p.releaseAll().catch(() => {}); await p.closeGui().catch(() => {}); p.close(); ctx.rcon.close(); });
await truth('return 1').catch(() => {}); // the first command on a fresh server only warns
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

/** Bare charted grass 90 x 60 east of the start with a lake (x 20 to 27, 21 tiles high) and a foreign belt at x = 40 that runs the whole height. */
async function land(items: Record<string, number>) {
  const home = await arena(truth, { x: 0, y: 24 });
  const o = { x: Math.floor(home.x), y: Math.floor(home.y) };
  await truth(`local s = P.surface
    s.request_to_generate_chunks({${o.x + 30}, ${o.y}}, 4) s.force_generate_chunk_requests()
    P.force.chart(s, {{${o.x - 40}, ${o.y - 60}}, {${o.x + 100}, ${o.y + 60}}})
    local tiles = {}
    for x = ${o.x - 20}, ${o.x + 75} do for y = ${o.y - 32}, ${o.y + 32} do tiles[#tiles + 1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    for _, e in ipairs(s.find_entities_filtered{area = {{${o.x - 20}, ${o.y - 32}}, {${o.x + 75}, ${o.y + 32}}}}) do if e.type ~= 'character' then e.destroy() end end
    tiles = {}
    for x = ${o.x + 20}, ${o.x + 27} do for y = ${o.y - 6}, ${o.y + 14} do tiles[#tiles + 1] = {name = 'water', position = {x, y}} end end s.set_tiles(tiles)
    for y = ${o.y - 31}, ${o.y + 31} do s.create_entity{name = 'transport-belt', position = {${o.x + 40.5}, y + 0.5}, direction = defines.direction.south, force = P.force} end
    ${Object.entries(items).map(([n, c]) => `P.insert{name = '${n}', count = ${c}}`).join(' ')}
    return true`);
  await settle(1500);
  return o;
}

test('55 tiles round a lake and under a belt: built as planned (RCON), an item travels to the end; a hole is mended', async (t) => {
  const o = await land({ 'transport-belt': 100, 'underground-belt': 4, 'iron-plate': 1 });
  const from = { x: o.x + 3, y: o.y }, to = { x: o.x + 55, y: o.y + 2 };
  const dry = await layRoute(hands, { from, to, underground: true, dryRun: true });
  assert.ok(dry.ok, JSON.stringify(dry));
  assert.equal(dry.undergrounds, 1);
  assert.equal(dry.missing, undefined);
  const r = await layRoute(hands, { from, to, underground: true });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  t.diagnostic(`${r.tiles} tiles, ${r.turns} turns, ${r.undergrounds} pair, ${r.seconds} s; needs ${JSON.stringify(r.needs)}`);
  assert.deepEqual(r.placed, dry.needs);
  assert.ok(r.turns! <= 4);
  const foreign = await truth(`return #P.surface.find_entities_filtered{name = 'transport-belt', area = {{${o.x + 40}, ${o.y - 31}}, {${o.x + 41}, ${o.y + 32}}}}`);
  assert.equal(foreign, 63, 'the standing belt is whole');
  const last = await truth(`local e = P.surface.find_entity('transport-belt', {${to.x + 0.5}, ${to.y + 0.5}}) return e and e.direction or -1`);
  assert.equal(last, DIR_NUM[r.endDirection!]);
  await truth(`P.surface.find_entity('transport-belt', {${from.x + 0.5}, ${from.y + 0.5}}).get_transport_line(1).insert_at_back{name = 'iron-plate'} return true`);
  let there = 0;
  for (let i = 0; i < 60 && !there; i++) { await settle(1000); there = await truth(`return P.surface.find_entity('transport-belt', {${to.x + 0.5}, ${to.y + 0.5}}).get_item_count('iron-plate')`); }
  assert.equal(there, 1, 'the plate reached the last tile');

  const again = await layRoute(hands, { from, to, underground: true });
  assert.ok(again.ok && Object.keys(again.placed).length === 0, JSON.stringify(again));
  await truth(`local n = 0 for _, e in ipairs(P.surface.find_entities_filtered{name = 'transport-belt', area = {{${o.x + 5}, ${o.y - 12}}, {${o.x + 12}, ${o.y + 20}}}}) do if n < 3 then e.destroy() n = n + 1 end end return n`);
  await settle();
  const mended = await layRoute(hands, { from, to, underground: true });
  assert.ok(mended.ok, JSON.stringify(mended));
  assert.deepEqual(mended.placed, { 'transport-belt': 3 });
  t.diagnostic(`again ${again.seconds} s, three belts mended ${mended.seconds} s`);
});

test('a run that would feed the standing belt is refused; with join it is built and names the belt', async () => {
  const o = await land({ 'transport-belt': 30 });
  const run = { from: { x: o.x + 30, y: o.y + 20 }, to: { x: o.x + 39, y: o.y + 20 }, endDirection: 'east' as const, underground: false };
  const no = await layRoute(hands, run);
  assert.ok(!no.ok && /pass join true/.test(no.reason), JSON.stringify(no));
  const r = await layRoute(hands, { ...run, join: true });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.deepEqual(r.joined, { name: 'transport-belt', x: o.x + 40, y: o.y + 20, from: 'side' });
});
