// Live: mall_cell with a recipe that has one fluid (rig/src/routines/mall-cell.ts), and route_pipe to the tile it names, as an agent
// calls them. Prints one row for each case and fails when a row is not right. RCON only sets up and checks.
// The things stand on an empty surface of their own, laid anew for every case; all technologies are researched for it, so the server
// is to be thrown away afterwards. It refuses to start unless FSWARM_PLAYER starts with rh, without FSWARM_RCON and FSWARM_SOCK, or
// when anybody else is on the server (asked again before each case). Run it on a lab server with a copy of the save:
//   ./swarm server create rh                                  a server of its own, never the one people play on
//   cp SAVE.zip runtime/servers/rh/saves/                     the copy is now its newest save, which it loads
//   ./swarm server start rh && ./swarm client start rh1 --server rh
//   FSWARM_LIVE=1 FSWARM_PLAYER=rh1 FSWARM_SOCK=$PWD/runtime/clients/rh1/bridge.sock FSWARM_RCON=127.0.0.1:RCONPORT \
//     FSWARM_RCON_PASS=PASS node --test agent/test/live/mall-fluid.test.ts          (port and password: runtime/servers/rh/server.json)
//   ./swarm client stop rh1; ./swarm server stop rh
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { GROUND } from '../../../rig/src/blueprint.ts';
import { readMallSite } from '../../../rig/src/routines/mall-cell.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

if (!process.env.FSWARM_RCON || !process.env.FSWARM_SOCK) throw new Error('name the lab server and its client: FSWARM_RCON, FSWARM_RCON_PASS, FSWARM_SOCK, FSWARM_PLAYER');
// Before anything connects: a client of its own, never one somebody plays with.
if (!process.env.FSWARM_PLAYER?.startsWith('rh')) throw new Error('FSWARM_PLAYER must start with rh (rh1): this check runs on a lab server and client of its own');
// The RCON and bridge connects have no time limit of their own.
const late = setTimeout(() => { console.error('no RCON and bridge connection within 90 s'); process.exit(1); }, 90_000);
const { p, rcon, truth: ask } = await connect();
clearTimeout(late);
/** The server's answer, within half a minute. */
async function truth(lua: string): Promise<any> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([ask(lua), new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer by RCON within 30 s')), 30_000); })]);
  } finally { clearTimeout(timer); }
}
/** The one player on the server is this check's own client. */
const alone = async () => {
  const on = await truth('local l = {} for _, q in ipairs(game.connected_players) do l[#l+1] = q.name end return table.concat(l, ",")');
  if (on !== process.env.FSWARM_PLAYER) throw new Error(`on this server: ${on || 'nobody'}; this check runs on a lab server with ${process.env.FSWARM_PLAYER} alone`);
};
await alone();
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any), tools = defaultTools({});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SURFACE = `fluid-${Date.now() % 1e6}`;
const ON = `local s, f = game.surfaces['${SURFACE}'], P.force `;
/** The machine of the first cell; its pipe's tile is 2 north. The water comes from an infinity pipe west of it. */
const M = { x: 4.5, y: 0.5 }, TILE = { x: 4.5, y: -1.5 }, SOURCE = { x: -0.5, y: -1.5 }, FROM = { x: 0.5, y: -1.5 };
const home = await truth('return {surface = P.physical_surface.name, x = P.physical_position.x, y = P.physical_position.y, body = P.character ~= nil}');

after(async () => {
  await p.neutral(5000).catch(() => {});
  await truth(`return P.teleport({${home.x}, ${home.y}}, '${home.surface}')`).catch((e: Error) => console.log(`the character was not brought back: ${e.message}`));
  await p.releaseAll().catch(() => {});
  p.close(); rcon.close();
});

async function setup(): Promise<void> {
  assert.ok(home.body, 'the character is dead or aboard: nothing to test with');
  await p.neutral(5000);
  await truth(`local s = game.create_surface('${SURFACE}', {seed = 1, peaceful_mode = true})
    s.generate_with_lab_tiles = true
    s.request_to_generate_chunks({0, 0}, 3) s.force_generate_chunk_requests()
    P.force.research_all_technologies()
    P.teleport({0.5, 9.5}, s) return true`);
  assert.ok((await p.until(() => p.self(), (s) => s.surface === SURFACE, 20_000)).held, 'the client does not see the new surface');
}

/** The surface as at first: power, a roboport with robots, a provider chest with parts and ingredients, pipes in the bag. */
async function lay(concrete = false): Promise<void> {
  await truth(`${ON} local t = {} for x = -40, 39 do for y = -30, 29 do if s.get_tile(x, y).name == 'water' then t[#t+1] = {name = 'lab-dark-1', position = {x, y}} end end end s.set_tiles(t)
    for _, e in ipairs(s.find_entities()) do if e.valid and e.type ~= 'character' then e.destroy() end end
    local function put(n, x, y) return assert(s.create_entity{name = n, position = {x, y}, force = f, raise_built = true}, n .. ' does not stand') end
    put('electric-energy-interface', 6, -12) for _, x in ipairs{-10, 6, 22} do put('substation', x, -5) end put('radar', -14.5, -11.5)
    local r = put('roboport', -8, 2) r.insert{name = 'construction-robot', count = 30} r.insert{name = 'logistic-robot', count = 30}
    local c = put('passive-provider-chest', -5.5, -2.5)
    for n, k in pairs{['assembling-machine-2'] = 10, ['requester-chest'] = 10, ['buffer-chest'] = 10, inserter = 20, ['stone-brick'] = 400, ['iron-ore'] = 400, concrete = ${concrete ? 400 : 0}, ['iron-stick'] = 200, ['steel-plate'] = 100, ['iron-plate'] = 200} do if k > 0 then c.insert{name = n, count = k} end end
    P.teleport({4.5, 8.5}, s) P.cursor_stack.clear()
    P.get_main_inventory().insert{name = 'pipe', count = 100} P.get_main_inventory().insert{name = 'pipe-to-ground', count = 20}
    f.chart(s, {{-40, -30}, {40, 30}}) return true`);
  const ready = () => truth(`${ON} local n = s.find_logistic_network_by_position({${M.x}, ${M.y}}, f)
    return n ~= nil and n.available_construction_robots > 0 and f.is_chunk_visible(s, {0, -1}) and f.is_chunk_visible(s, {0, 0})`);
  assert.ok((await p.until(ready, (ok) => ok === true, 60_000, 1000)).held, 'no robots over the place, or it is not in sight');
  await sleep(1000); // the client sees what the server did
}

type Answer = { ok: boolean; reason?: string; line?: string; next?: string; notes?: string[]; cells?: string[]; cell?: Record<string, unknown>; [k: string]: unknown };
async function call(name: string, input: Record<string, unknown>): Promise<Answer> {
  const tool = tools.get(name)!;
  const r = (await callTool(tool, hands, { reason: '', ...input }, { limitMs: Math.max(120, tool.deadlineSeconds?.(input) ?? 0) * 1000 })).result as unknown as Answer;
  console.log(`${name} ${JSON.stringify(input)}: ${JSON.stringify(r)}`);
  assert.doesNotMatch((r.notes ?? []).join(';'), /not read/, 'something was not read');
  await sleep(500);
  return r;
}
const mall = (item: string, more: Record<string, unknown> = {}) => call('mall_cell', { item, ...M, cells: 0, target: 0, dry_run: false, ...more });
const dry = (item: string) => mall(item, { dry_run: true });
const pipeTo = async (at: { x: number; y: number }) => { const r = await call('route_pipe', { from_x: FROM.x, from_y: FROM.y, to_x: at.x, to_y: at.y, dry_run: false }); assert.ok(r.ok, r.reason); };
const source = (fluid = 'water') => truth(`${ON} local e = assert(s.create_entity{name = 'infinity-pipe', position = {${SOURCE.x}, ${SOURCE.y}}, force = f}) e.set_infinity_pipe_filter{name = '${fluid}', percentage = 1, mode = 'at-least'} return true`);
/** Built pipes from the source's side up to and with x. */
const pipes = (x: number) => truth(`${ON} for i = ${FROM.x}, ${x} do assert(s.create_entity{name = 'pipe', position = {i, ${TILE.y}}, force = f}) end return true`);
const ghostPipe = () => truth(`${ON} assert(s.create_entity{name = 'entity-ghost', inner_name = 'pipe', position = {${TILE.x}, ${TILE.y}}, force = f}) return true`);
const under = (dir: 'north' | 'south') => truth(`${ON} assert(s.create_entity{name = 'pipe-to-ground', position = {${TILE.x}, ${TILE.y}}, direction = defines.direction.${dir}, force = f}) return true`);

const machine = (x = M.x) => truth(`${ON} local e = s.find_entity('assembling-machine-2', {${x}, ${M.y}})
  if not e then return {built = false} end local r = e.get_recipe() return {built = true, direction = e.direction, recipe = r and r.name, made = e.products_finished}`);
const machines = () => truth(`${ON} return s.count_entities_filtered{name = 'assembling-machine-2'} + s.count_entities_filtered{ghost_name = 'assembling-machine-2'}`);
async function built(x = M.x): Promise<any> {
  const r = await p.until(() => machine(x), (m) => m.built === true && m.recipe !== undefined, 90_000, 1000);
  assert.ok(r.held, `no machine at ${x} after 90 s`);
  return r.value;
}
async function produces(x = M.x): Promise<void> {
  const r = await p.until(() => machine(x), (m) => (m.made ?? 0) > 0, 180_000, 2000);
  assert.ok(r.held, `nothing made at ${x} after 180 s: ${JSON.stringify(r.value)}`);
}
const placed = async (item: string, r: Answer) => { assert.ok(r.ok, r.reason); const m = await built(); assert.deepEqual([m.recipe, m.direction], [item, 0]); };
const named = (r: Answer) => assert.equal(r.cell?.pipe_tile, `${TILE.x}, ${TILE.y}`);
const laidThere = (r: Answer) => { assert.match(r.line ?? '', /a pipe is there already/); assert.doesNotMatch(`${r.line} ${r.next}`, /route_pipe/); };
/** What stands or is drawn, without the robots, which come and go. */
const things = () => truth(`${ON} local n = {} for _, e in ipairs(s.find_entities()) do if e.type ~= 'character' and not e.type:find('robot') then n[#n+1] = (e.name == 'entity-ghost' and e.ghost_name or e.name) .. ' ' .. e.position.x .. ' ' .. e.position.y end end table.sort(n) return table.concat(n, ';')`);
/** Water all round the ground of the cell at M: there is no other place the tool could take. */
const island = () => truth(`${ON} local G, t = helpers.json_to_table('${JSON.stringify(GROUND)}'), {}
  for x = -40, 39 do for y = -30, 29 do
    local cx, cy = x + 0.5, y + 0.5
    local own = cx > ${M.x} + G.x1 and cx < ${M.x} + G.x2 and cy > ${M.y} + G.y1 and cy < ${M.y} + G.y2
    local pipe = cx == ${TILE.x} and cy == ${TILE.y}
    local me = math.abs(cx - 4.5) <= 1 and math.abs(cy - 8.5) <= 1
    if not (own or pipe or me) then t[#t+1] = {name = 'water', position = {x, y}} end
  end end
  s.set_tiles(t, false, false) return true`);
/** A real call for the place is refused with why, and nothing is placed. */
const refused = async (why: RegExp) => {
  await island();
  await sleep(1000);
  const before = await things();
  const r = await mall('concrete');
  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', /nothing was placed/);
  assert.match(r.reason ?? '', why);
  await sleep(2000);
  assert.equal(await things(), before, 'something was placed or taken');
};
/** A standing dry cell, then `put` on its pipe tile: the answer says what is there. */
const standing = async (put: () => Promise<unknown>, why: RegExp) => {
  await placed('concrete', await mall('concrete'));
  await put();
  await sleep(5000);
  const r = await dry('concrete');
  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', why);
  assert.doesNotMatch(r.reason ?? '', /no pipe brings it/);
};

const CASES: [string, () => Promise<void>][] = [
  ...['concrete', 'refined-concrete'].flatMap((item): [string, () => Promise<void>][] => [
    [`${item}: dry run`, async () => { const r = await dry(item); assert.ok(r.ok, r.reason); named(r); assert.match(r.line ?? '', /none is there yet: route_pipe/); assert.equal(await machines(), 0); }],
    [`${item}: placed facing north, route_pipe to the named tile, it produces`, async () => {
      await source();
      const r = await mall(item);
      await placed(item, r); named(r);
      assert.match(r.next ?? '', new RegExp(`route_pipe water to the tile ${TILE.x}, ${TILE.y}`));
      await pipeTo(TILE); await produces();
    }],
  ]),
  ['a ghost pipe laid first', async () => { await ghostPipe(); const r = await dry('concrete'); assert.ok(r.ok, r.reason); named(r); laidThere(r); await placed('concrete', await mall('concrete')); }],
  ['a built water pipe laid first', async () => { await source(); await pipes(TILE.x); const r = await mall('concrete'); laidThere(r); await placed('concrete', r); await produces(); }],
  ['an empty pipe', async () => { await truth(`${ON} assert(s.create_entity{name = 'pipe', position = {${TILE.x}, ${TILE.y}}, force = f}) return true`); const r = await mall('concrete'); laidThere(r); await placed('concrete', r); }],
  ['one pipe for a row of three', async () => {
    await source(); await pipes(M.x + 10);
    for (const [i, x] of [M.x, M.x + 5, M.x + 10].entries()) { const r = await mall('concrete', { x, cells: i + 1 }); assert.ok(r.ok, r.reason); laidThere(r); await built(x); }
    for (const x of [M.x, M.x + 5, M.x + 10]) await produces(x);
  }],
  ['a pipe with another fluid', async () => { await source('crude-oil'); await pipes(TILE.x); await refused(/would join another fluid: crude-oil/); }],
  ['an underground pipe facing the machine', async () => { await under('south'); const r = await mall('concrete'); laidThere(r); await placed('concrete', r); }],
  ['an underground pipe facing away', async () => { await under('north'); await refused(/pipe-to-ground/); }],
  // The other machine's lubricant is several pipes away from the tile, and no drop of it is in them.
  ['an empty run that belongs to another fluid', async () => {
    await truth(`${ON} local m = assert(s.create_entity{name = 'assembling-machine-2', position = {${SOURCE.x}, ${M.y}}, force = f}) m.set_recipe('electric-engine-unit')
      for i = ${SOURCE.x}, ${TILE.x} do assert(s.create_entity{name = 'pipe', position = {i, ${TILE.y}}, force = f}) end return true`);
    await refused(/would join another fluid: lubricant/);
  }],
  ['a standing cell with a pipe of another fluid', () => standing(async () => { await source('crude-oil'); await pipes(TILE.x); }, /is a pipe that belongs to crude-oil/)],
  ['a standing cell with an underground pipe facing away', () => standing(() => under('north'), /is a pipe-to-ground that does not open toward the machine/)],
  ['a standing cell, dry and then fed', async () => {
    await placed('concrete', await mall('concrete'));
    await sleep(5000);
    const r = await dry('concrete');
    assert.equal(r.ok, false);
    assert.match(r.reason ?? '', new RegExp(`has no water: no pipe brings it to ${TILE.x}, ${TILE.y}`));
    await source(); await pipeTo(TILE); await produces();
  }],
  ['a solid recipe as before', async () => {
    const r = await mall('iron-gear-wheel');
    await placed('iron-gear-wheel', r);
    assert.equal(r.cell?.pipe_tile, undefined);
    assert.doesNotMatch(`${r.line} ${r.next}`, /pipe/);
    await produces();
  }],
];

test('mall_cell with one fluid', { timeout: 2_400_000 }, async () => {
  await setup();
  const rows: { case: string; result: string; seconds: number; note: string }[] = [];
  for (const [name, run] of CASES) {
    await alone();
    const t0 = Date.now();
    let note = '';
    try {
      await lay(name.startsWith('refined-concrete'));
      await run();
      // The read of the place has nothing it could not read.
      assert.deepEqual((await readMallSite(p, 'concrete', M)).unread, []);
    } catch (e) { note = (e as Error).message; }
    rows.push({ case: name, result: note ? 'FAIL' : 'ok', seconds: Math.round((Date.now() - t0) / 1000), note });
    await p.neutral(5000).catch(() => {});
  }
  console.table(rows);
  assert.deepEqual(rows.filter((r) => r.result !== 'ok').map((r) => `${r.case}: ${r.note}`), []);
});
