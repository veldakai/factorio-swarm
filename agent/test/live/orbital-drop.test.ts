// Live: orbital_drop as an agent calls it: a full hub emptied by one call, the pod found and emptied on the ground, an exact number of
// stacks into a landing pad, a hub that scrolls, and refusals. RCON only sets up and checks.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { readTree, hubSlots } from '../../../rig/src/layout.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
// The first RCON command on a fresh server may fail (achievements warning).
await truth('return 1').catch(() => truth('return 1'));
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tools = defaultTools({});
const call = async (name: string, input: Record<string, unknown>, signals?: AbortSignal[]) => {
  const t0 = Date.now(), r = (await callTool(tools.get(name)!, hands, input, { limitMs: 600_000, ...(signals ? { signals } : {}) })).result as any;
  console.log(name, `${((Date.now() - t0) / 1000).toFixed(1)} s`, JSON.stringify(r));
  return r;
};
const drop = (o: Record<string, unknown> = {}, signals?: AbortSignal[]) => call('orbital_drop', { platform: '', item: '', count: 0, dry_run: false, ...o }, signals);
const plain = async () => { const s = await p.self(); assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]); };
const METAL = 'metallic-asteroid-chunk', CARBON = 'carbonic-asteroid-chunk';

/** One platform over Nauvis whose hub holds these stacks, nothing that landed before, the character near the spawn point. */
async function setup(stacks: [string, number, number][], o: { bays?: number; pad?: boolean } = {}): Promise<void> {
  await p.neutral(5000);
  await truth(`local f, s = P.force, game.surfaces.nauvis
    f.unlock_space_platforms()
    for _, q in pairs(f.platforms) do q.destroy(0) end
    for _, e in ipairs(s.find_entities_filtered{type = {'cargo-pod', 'temporary-container', 'cargo-landing-pad'}}) do e.destroy() end
    s.peaceful_mode = true
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    P.get_main_inventory().clear()
    P.teleport(s.find_non_colliding_position('character', {0, 10}, 40, 1))
    local q = f.create_space_platform{name = 'Ramon', planet = 'nauvis', starter_pack = 'space-platform-starter-pack'} q.apply_starter_pack()
    if ${(o.bays ?? 0) > 0} then
      local t = {} for x = -5, 100 do for y = -5, 4 do t[#t+1] = {name = 'space-platform-foundation', position = {x, y}} end end q.surface.set_tiles(t)
      for i = 1, ${o.bays ?? 0} do q.surface.create_entity{name = 'cargo-bay', position = {2 + 4 * i, 0}, force = f} end
    end
    if ${!!o.pad} then
      local at = s.find_non_colliding_position('cargo-landing-pad', {30, 30}, 100, 1)
      s.create_entity{name = 'cargo-landing-pad', position = at, force = f}
    end
    f.chart(s, {{-60, -60}, {60, 60}})
    return 1`);
  await truth(`local i = P.force.platforms[#P.force.platforms] for _, q in pairs(P.force.platforms) do i = q end
    i = i.hub.get_inventory(1) i.clear()
    local n = 0
    for _, s in ipairs(helpers.json_to_table('${JSON.stringify(stacks)}')) do for k = 1, s[3] do n = n + 1 i[n].set_stack{name = s[1], count = s[2]} end end return 1`);
  await new Promise((r) => setTimeout(r, 1000));
}
/** What the server holds: hub, drop slots, pods under way, what lies on the ground or in the pad. */
const server = () => truth(`local q for _, x in pairs(P.force.platforms) do q = x end
  local s, down, pods = game.surfaces.nauvis, {}, 0
  for _, e in ipairs(s.find_entities_filtered{type = {'temporary-container', 'cargo-landing-pad'}}) do down[#down+1] = {name = e.name, x = e.position.x, y = e.position.y, items = e.get_inventory(1).get_item_count()} end
  for _, z in pairs(game.surfaces) do pods = pods + z.count_entities_filtered{type = 'cargo-pod'} end
  local h = q.hub.get_inventory(1)
  return {metal = h.get_item_count('${METAL}'), carbon = h.get_item_count('${CARBON}'), plates = h.get_item_count('iron-plate'), size = #h, free = h.count_empty_stacks(), slots = q.hub.get_inventory(2).get_item_count(), pods = pods, down = down, n = #down, spawn = P.force.get_spawn_position(s)}`);
const landed = async () => { const r = await p.until(server, (s) => s.pods === 0 && s.slots === 0, 60_000, 500); assert.ok(r.held, 'every pod is down'); console.log('server', JSON.stringify(r.value)); return r.value; };
after(async () => { await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });

test('a full hub: a dry run says so, one call empties it, and the pods are found and emptied on the ground', { timeout: 300_000 }, async () => {
  await setup([[METAL, 1, 59]]);
  const before = await server();
  assert.deepEqual([before.size, before.free, before.metal], [59, 0, 59]);
  const dry = await drop({ dry_run: true });
  assert.equal(dry.ok, true, dry.reason);
  assert.deepEqual(dry.hub, { [METAL]: 59 });
  assert.match(dry.line, /0 of 59 slots free.*drop slots: empty.*near the spawn point of nauvis/);
  assert.equal((await server()).metal, 59);
  await plain();
  const r = await drop({ item: METAL });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.sent, { [METAL]: 59 });
  assert.deepEqual(r.hub_slots, { free: 59, of: 59 });
  await plain();
  const s = await landed();
  assert.deepEqual([s.metal, s.free], [0, 59]);
  assert.equal(s.down.reduce((n: number, d: any) => n + d.items, 0), 59);
  for (const d of s.down) assert.ok(Math.hypot(d.x - s.spawn.x, d.y - s.spawn.y) < 60, 'near the spawn point');
  // As the answer says: walk there, look, take.
  const around = await call('look_around', { radius: 40, refresh: true });
  assert.match(JSON.stringify(around), /cargo-pod-container/);
  const d = s.down[0];
  const got = await call('take_from', { name: d.name, x: d.x, y: d.y, item: METAL, count: 0 });
  assert.equal(got.ok, true, got.reason);
  assert.deepEqual(got.taken, { [METAL]: d.items });
});

test('a count goes down in whole stacks, into the landing pad, and is taken from there', { timeout: 200_000 }, async () => {
  await setup([['iron-plate', 100, 5], [CARBON, 1, 3]], { pad: true });
  const r = await drop({ item: 'iron-plate', count: '250' });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.sent, { 'iron-plate': 300 });
  assert.match(r.note, /300 instead of 250: only whole stacks/);
  assert.match(r.line, /cargo landing pad on nauvis at/);
  const s = await landed();
  assert.deepEqual([s.plates, s.carbon, s.down.length, s.down[0].name, s.down[0].items], [200, 3, 1, 'cargo-landing-pad', 300]);
  const got = await call('take_from', { name: 'cargo-landing-pad', x: s.down[0].x, y: s.down[0].y, item: 'iron-plate', count: 0 });
  assert.equal(got.ok, true, got.reason);
  assert.deepEqual(got.taken, { 'iron-plate': 300 });
});

test('a hub with cargo bays scrolls: a stack below the window is found', { timeout: 200_000 }, async () => {
  await setup([['iron-plate', 100, 350], ['space-science-pack', 200, 1]], { bays: 20 });
  const s = await server();
  assert.ok(s.size > 351, `size ${s.size}`);
  const real = p.wheel.bind(p);
  let wheeled = 0;
  (p as any).wheel = (n: number) => { wheeled++; return real(n); };
  const r = await drop({ item: 'space-science-pack' });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.sent, { 'space-science-pack': 200 });
  assert.equal(r.note, undefined);
  assert.ok(wheeled > 0, 'the list was scrolled');
  delete (p as any).wheel;
  assert.equal((await landed()).plates, 35000);
});

test('an item the hub lacks is refused with what it holds, and a stop leaves the plain game view', { timeout: 120_000 }, async () => {
  await setup([[METAL, 1, 40]]);
  const r = await drop({ item: 'coal' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no coal in the hub of Ramon over nauvis: .*holds 40 metallic-asteroid-chunk/);
  await plain();
  const stop = new AbortController();
  const watch = setInterval(() => { void readTree(p.bridge, p.window.pxPerPt).then((t) => { if (t && hubSlots(t, 59)) setTimeout(() => stop.abort(), 800); }); }, 50);
  try {
    const x = await drop({ item: METAL }, [stop.signal]);
    assert.equal(x.ok, false);
    assert.equal(x.left_open, undefined);
    assert.equal(x.hub[METAL] ?? 0, 40 - x.sent[METAL]);
  } finally { clearInterval(watch); }
  await plain();
});
