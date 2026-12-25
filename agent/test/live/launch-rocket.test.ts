// Live: launch_rocket as an agent calls it, through the agent's hands: a silo placed by hand, missing parts named, parts and starter
// pack to a platform in orbit, cargo to that platform, and a stop with the dialog open. RCON only sets up and checks.
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { newPlatformButton, readTree } from '../../../rig/src/layout.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
// The first RCON command on a fresh server may fail (achievements warning).
await truth('return 1').catch(() => truth('return 1'));
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tools = defaultTools({});
const call = async (name: string, input: Record<string, unknown>, signals?: AbortSignal[]) => {
  const r = (await callTool(tools.get(name)!, hands, input, { limitMs: 600_000, ...(signals ? { signals } : {}) })).result as any;
  console.log(name, JSON.stringify(r));
  return r;
};
const AT = { x: 0.5, y: 0.5 };
const launch = (o: Record<string, unknown> = {}, signals?: AbortSignal[]) => call('launch_rocket', { ...AT, target: 'new', cargo: '', count: 0, dry_run: false, wait_seconds: 0, ...o }, signals);
/** Calls again, as the agent is told to, until the rocket is launched or a call fails. */
async function until(o: Record<string, unknown> = {}, signals?: AbortSignal[]): Promise<any> {
  const put: Record<string, number> = {};
  for (let i = 0; ; i++) {
    const r = await launch(o, signals);
    for (const [n, k] of Object.entries(r.put_in ?? {})) put[n] = (put[n] ?? 0) + (k as number);
    if (!r.ok || r.launched || i >= 30) return { ...r, put_in: put };
    await new Promise((done) => setTimeout(done, 1000 * Math.min(Number(/about (\d+) s/.exec(r.line)?.[1] ?? 5), 30)));
  }
}
const PACK = 'space-platform-starter-pack';

/** Even ground round the middle, no platforms, the technology, power, and this bag; the character stands south of the silo's place. */
async function setup(bag: Record<string, number>, silo = true): Promise<void> {
  await p.neutral(5000);
  await truth(`local f, s = P.force, game.surfaces.nauvis
    local function go(t) for _, q in pairs(t.prerequisites) do if not q.researched then go(q) end end t.researched = true end
    if not f.technologies['rocket-silo'].researched then go(f.technologies['rocket-silo']) end
    for _, q in pairs(f.platforms) do q.destroy(0) end
    s.request_to_generate_chunks({0, 0}, 3) s.force_generate_chunk_requests()
    s.peaceful_mode = true
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    P.teleport({0, 24}, s)
    for _, e in ipairs(s.find_entities_filtered{area = {{-22, -22}, {22, 30}}}) do if e.valid and e.type ~= 'character' then e.destroy() end end
    local tiles = {} for x = -22, 22 do for y = -22, 30 do tiles[#tiles+1] = {name = 'grass-1', position = {x, y}} end end s.set_tiles(tiles)
    P.teleport({0, 14}, s)
    s.create_entity{name = 'electric-energy-interface', position = {12, 0}, force = f} s.create_entity{name = 'substation', position = {9, 6}, force = f}
    if ${silo} then s.create_entity{name = 'rocket-silo', position = {0.5, 0.5}, force = f} end
    P.insert{name = 'firearm-magazine', count = 200} -- fills the gun of a new character, which else takes magazines of the bag for itself
    P.get_main_inventory().clear()
    for n, k in pairs(helpers.json_to_table('${JSON.stringify(bag)}')) do P.insert{name = n, count = k} end
    f.chart(s, {{-40, -40}, {40, 40}})
    return 1`);
  const names = Object.keys(bag);
  const seen = await p.until(async () => ({ inv: (await p.self()).inventory, near: await p.nearby(30, { names: ['rocket-silo'] }) }),
    (x) => names.every((n) => x.inv.some((i) => i.name === n && i.count >= bag[n])) && x.near.length === (silo ? 1 : 0), 20_000); // a new server under load takes longer than 5 s
  assert.ok(seen.held, `the fixture reached the client: ${JSON.stringify(seen.value).slice(0, 400)}`);
  hands.looks.changed('inventory'); hands.looks.changed('around');
}
const server = () => truth(`local e = game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1]
  local l = {} for _, q in pairs(P.force.platforms) do l[#l+1] = {name = q.name, hub = q.hub ~= nil, plates = q.hub and q.hub.get_inventory(1).get_item_count('iron-plate') or 0} end
  return {parts = e and e.rocket_parts, launched = P.force.rockets_launched, list = l, n = #l}`);
/** The rocket is one part short of done: the slow part is tested once, for real. */
const almost = () => truth(`local e = game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1] e.rocket_parts = 49 e.get_inventory(2).insert{name = 'processing-unit', count = 2} e.get_inventory(2).insert{name = 'low-density-structure', count = 2} e.get_inventory(2).insert{name = 'rocket-fuel', count = 2} return 1`);
const plain = async () => { const s = await p.self(); assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]); };
after(async () => { await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });

test('a silo is placed, opened, fed an exact count and emptied by the plain tools', { timeout: 120_000 }, async () => {
  await setup({ 'rocket-silo': 1, 'processing-unit': 60, 'iron-plate': 100 }, false);
  await truth('P.teleport{0.5, 2} return 1'); // on the spot itself: it steps aside
  await new Promise((r) => setTimeout(r, 500));
  const made = await call('place', { item: 'rocket-silo', ...AT });
  assert.equal(made.ok, true, made.reason);
  const e = { name: 'rocket-silo', ...AT };
  const put = await call('insert_into', { ...e, item: 'processing-unit', count: 15, exact: true, also: [] });
  assert.equal(put.moved, 15);
  const load = await call('insert_into', { ...e, item: 'iron-plate', count: 7, also: [] });
  assert.equal(load.moved, 7);
  const over = await call('look_at', { ...e, refresh: true });
  assert.match(JSON.stringify(over), /"processing-unit","count":15.*"iron-plate","count":7/);
  const open = await call('open_entity', e);
  assert.equal(open.opened.recipe, 'rocket-part');
  assert.deepEqual([open.opened.rocket.parts, open.opened.rocket.parts_needed, open.opened.rocket.stage], [0, 50, 'building_rocket']);
  assert.deepEqual(open.opened.inventories.cargo.items.map((i: any) => [i.name, i.count]), [['iron-plate', 7]]);
  const again = await call('read_opened', {});
  assert.deepEqual(again.opened.rocket, open.opened.rocket);
  const out = await call('take_from', { ...e, item: 'iron-plate', count: 0 });
  assert.deepEqual(out.taken, { 'iron-plate': 7 });
});

test('missing parts and no pack: it puts in what there is, launches nothing and says what is missing', { timeout: 120_000 }, async () => {
  await setup({ 'processing-unit': 10, 'low-density-structure': 50, 'rocket-fuel': 10 });
  const dry = await launch({ dry_run: true });
  assert.equal(dry.ok, true);
  assert.deepEqual(dry.silo.missing, { 'processing-unit': 50, 'low-density-structure': 50, 'rocket-fuel': 50 });
  assert.match(dry.next, /bring 40 processing-unit, 40 rocket-fuel, or wait, the belt brings them, when inserters feed the silo; make one space-platform-starter-pack/);
  assert.equal((await server()).parts, 0);
  await plain();
  const r = await launch();
  assert.equal(r.ok, false);
  assert.equal(r.launched, false);
  assert.match(r.reason, /bring 40 processing-unit, 40 rocket-fuel/);
  assert.match(r.reason, /no space-platform-starter-pack/);
  assert.equal(r.put_in['processing-unit'], 10);
  assert.equal((await server()).n, 0);
  await plain();
});

test('parts and a starter pack in the bag become a rocket and a platform in orbit', { timeout: 500_000 }, async () => {
  await setup({ 'processing-unit': 50, 'low-density-structure': 50, 'rocket-fuel': 50, [PACK]: 1 });
  const t0 = Date.now(), before = (await server()).launched;
  const r = await until();
  console.log('seconds', (Date.now() - t0) / 1000);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.platform.hub, true);
  assert.equal(r.platform.location, 'nauvis');
  const s = await server();
  assert.deepEqual([s.n, s.list[0].name, s.list[0].hub, s.launched - before], [1, r.platform.name, true, 1]);
  await plain();
});

test('cargo goes to the platform named, among several', { timeout: 200_000 }, async () => {
  await setup({ 'iron-plate': 30 });
  await truth(`for _, n in ipairs{'zulu', 'Alpha', 'mike'} do P.force.create_space_platform{name = n, planet = 'nauvis', starter_pack = '${PACK}'}.apply_starter_pack() end return 1`);
  const none = await launch({ target: 'bravo', cargo: 'iron-plate' });
  assert.match(none.reason, /no platform called bravo is in orbit here. Next: name a platform in orbit here: .*mike/);
  await almost();
  const r = await until({ target: 'mike', cargo: 'iron-plate', count: 20 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.put_in, { 'iron-plate': 20 });
  assert.match(r.line, /^launched: the rocket has left for mike/);
  await plain();
  const there = await p.until(server, (s) => s.list.some((q: any) => q.plates > 0), 40_000, 1000);
  assert.deepEqual(there.value.list.filter((q: any) => q.plates > 0).map((q: any) => [q.name, q.plates]), [['mike', 20]]);
});

test('a stop with the new platform dialog open launches nothing and leaves the plain game view', { timeout: 120_000 }, async () => {
  await setup({ [PACK]: 1 });
  await almost();
  const stop = new AbortController();
  const watch = setInterval(() => { void readTree(p.bridge, p.window.pxPerPt).then((t) => { if (t && newPlatformButton(t)) stop.abort(); }); }, 20);
  const real = p.click.bind(p);
  // Create is held back so that the stop always falls into the open dialog
  (p as any).click = async (at: any, ...rest: any[]) => { const t = await readTree(p.bridge, p.window.pxPerPt); if (t && newPlatformButton(t)) await new Promise((r) => setTimeout(r, 600)); return real(at, ...(rest as [])); };
  try {
    const r = await until({}, [stop.signal]);
    assert.equal(r.ok, false);
    assert.equal(r.launched, false);
    assert.equal(r.left_open, undefined);
  } finally { clearInterval(watch); delete (p as any).click; }
  assert.equal((await server()).n, 0);
  await plain();
});

const slots = () => truth(`local e = game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1]
  local function t(i) local o = {} for _, c in ipairs(e.get_inventory(i).get_contents()) do o[c.name] = (o[c.name] or 0) + c.count end return o end
  return {input = t(2), modules = t(4), cargo = t(9)}`);
const ready = async () => {
  await almost();
  assert.ok((await p.until(() => truth(`return game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1].rocket_silo_status == defines.rocket_silo_status.rocket_ready`), (x) => x === true, 60_000, 1000)).held);
};
/** A platform in orbit and a ready rocket, with that in the silo's module slots. */
const orbit = async (bag: Record<string, number>, modules = 0) => {
  await setup(bag);
  await truth(`P.force.create_space_platform{name = 'mike', planet = 'nauvis', starter_pack = '${PACK}'}.apply_starter_pack() return 1`);
  if (modules) await truth(`game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1].get_inventory(4).insert{name = 'speed-module', count = ${modules}} return 1`);
  await ready();
};
for (const [item, count, modules] of [['speed-module', 4, 0], ['speed-module', 4, 4], ['low-density-structure', 10, 0], ['processing-unit', 10, 0], ['rocket-fuel', 10, 0], ['quality-module', 4, 0], ['iron-plate', 20, 0]] as const) {
  test(`cargo ${item}, ${modules} modules in the silo: it goes into the rocket`, { timeout: 200_000 }, async () => {
    await orbit({ [item]: count + 3 }, modules);
    const r = await launch({ target: 'mike', cargo: item, count });
    const now = await slots();
    console.log('silo after', JSON.stringify(now));
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(r.put_in, { [item]: count });
    assert.equal(now.modules['speed-module'] ?? 0, modules);
    assert.equal((await p.self()).inventory.filter((i) => i.name === item).reduce((a, i) => a + i.count, 0), 3);
    await plain();
  });
}

/** What the hub of mike holds of these, once all of it is there (40 s at most). */
const arrived = async (want: Record<string, number>) => (await p.until(() => truth(`local o = {} for _, q in pairs(P.force.platforms) do for n in pairs(helpers.json_to_table('${JSON.stringify(want)}')) do o[n] = q.hub.get_inventory(1).get_item_count(n) end end return o`),
  (o: any) => Object.entries(want).every(([n, k]) => o[n] === k), 40_000, 1000)).value;
const bagHas = async (item: string) => (await p.self()).inventory.filter((i) => i.name === item).reduce((a, i) => a + i.count, 0);

test('three kinds in one rocket arrive in the hub', { timeout: 200_000 }, async () => {
  await orbit({ 'speed-module': 6, pipe: 120, 'low-density-structure': 13 });
  const cargo = [{ item: 'pipe', count: 100 }, { item: 'speed-module', count: 4 }, { item: 'low-density-structure', count: 10 }], all = { pipe: 100, 'speed-module': 4, 'low-density-structure': 10 };
  const dry = await launch({ target: 'mike', cargo, dry_run: true });
  assert.equal(dry.ok, true, dry.reason);
  assert.deepEqual(dry.load, { items: all, kg: 630, lifts_kg: 1000, slots: 3 });
  const r = await launch({ target: 'mike', cargo });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.on_board, all);
  assert.deepEqual(await arrived(all), all);
  assert.deepEqual([await bagHas('pipe'), await bagHas('speed-module'), await bagHas('low-density-structure')], [20, 2, 3]);
  await plain();
});

test('a list that is too heavy, and one the hub has no room for, are refused with nothing moved', { timeout: 200_000 }, async () => {
  await orbit({ 'speed-module': 10, pipe: 300 });
  const heavy = await launch({ target: 'mike', cargo: [{ item: 'speed-module', count: 10 }, { item: 'pipe', count: 300 }] });
  assert.match(heavy.reason, /weighs 1700 kg.*takes 10 of 10 speed-module, 160 of 300 pipe/);
  await truth("for _, q in pairs(P.force.platforms) do local h = q.hub.get_inventory(1) h.clear() for i = 1, #h - 1 do h[i].set_stack{name = 'metallic-asteroid-chunk', count = 1} end end return 1");
  const full = await launch({ target: 'mike', cargo: [{ item: 'speed-module', count: 4 }, { item: 'pipe', count: 100 }] });
  assert.match(full.reason, /1 free slot and 4 speed-module, 100 pipe takes 2/);
  assert.deepEqual((await slots()).cargo, {});
  assert.deepEqual([await bagHas('pipe'), await bagHas('speed-module')], [300, 10]);
  await plain();
});

test('stopped after the first kind, the same call goes on: 4 speed-modules and 100 pipes, not doubled', { timeout: 200_000 }, async () => {
  await orbit({ 'speed-module': 10, pipe: 250 });
  const cargo = [{ item: 'speed-module', count: 4 }, { item: 'pipe', count: 100 }];
  const stop = new AbortController();
  const watch = setInterval(() => { void slots().then((s) => { if (s.cargo['speed-module'] === 4) stop.abort(); }).catch(() => {}); }, 50);
  const cut = await launch({ target: 'mike', cargo }, [stop.signal]).finally(() => clearInterval(watch));
  assert.equal(cut.ok, false);
  assert.equal(cut.launched, false);
  assert.match(cut.reason, /call again with the same cargo/);
  const left = (await slots()).cargo;
  console.log('left', JSON.stringify(left));
  assert.equal(left['speed-module'], 4);
  assert.ok((left.pipe ?? 0) < 100);
  const r = await launch({ target: 'mike', cargo });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.on_board, { 'speed-module': 4, pipe: 100 });
  assert.equal(r.put_in['speed-module'], undefined);
  assert.deepEqual(await arrived({ 'speed-module': 4, pipe: 100 }), { 'speed-module': 4, pipe: 100 });
  await plain();
});

test('a module goes in as the eleventh stack', { timeout: 200_000 }, async () => {
  await orbit({ 'speed-module': 2 });
  const ten = ['iron-plate', 'copper-plate', 'pipe', 'stone', 'coal', 'inserter', 'steel-plate', 'iron-gear-wheel', 'copper-cable', 'iron-stick'];
  await truth(`local c = game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1].get_inventory(9) for _, n in ipairs{'${ten.join("', '")}'} do c.insert{name = n, count = 5} end return 1`);
  const r = await launch({ target: 'mike', cargo: [...ten.map((item) => ({ item, count: 5 })), { item: 'speed-module', count: 1 }] });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.put_in, { 'speed-module': 1 });
  assert.equal(Object.keys(r.on_board).length, 11);
  await plain();
});

/** Rocket parts made, and what the silo holds for the next ones. */
const parts = (made: number, each: number) => truth(`local e = game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1] e.rocket_parts = ${made} for _, n in ipairs{'processing-unit', 'low-density-structure', 'rocket-fuel'} do if ${each} > 0 then e.get_inventory(2).insert{name = n, count = ${each}} end end return e.rocket_parts`);
/** A changed read may not write: checksums are compared, and the client is still in the game 20 s later. */
const inSync = async () => {
  await truth('game.force_crc() return 1');
  await new Promise((r) => setTimeout(r, 20_000));
  assert.equal(await truth('return P.connected'), true);
};

test('every answer about a silo names the finished rocket first, the counter is the next one\'s', { timeout: 300_000 }, async () => {
  await setup({ 'firearm-magazine': 200 });
  await truth(`local q = P.force.create_space_platform{name = 'mike', planet = 'nauvis', starter_pack = '${PACK}'} q.apply_starter_pack()
    local t = {} for x = 4, 9 do for y = 0, 5 do t[#t + 1] = {name = 'space-platform-foundation', position = {x, y}} end end q.surface.set_tiles(t)
    q.surface.create_entity{name = 'inserter', position = {4.5, 1.5}, force = P.force, direction = 12} q.surface.create_entity{name = 'assembling-machine-2', position = {6.5, 2.5}, force = P.force, recipe = 'firearm-magazine'} return 1`);
  const e = { name: 'rocket-silo', ...AT }, look = async () => JSON.stringify(await call('look_at', { ...e, refresh: true }));
  assert.match(await look(), /no finished rocket/);
  await ready();
  console.log('parts of the next one', await parts(29, 0));
  assert.match(await look(), /a finished rocket stands in the silo, empty/);
  const empty = await launch({ target: 'mike', cargo: [{ item: 'firearm-magazine', count: 100 }], dry_run: true });
  assert.match(empty.line, /^a finished rocket stands in the silo, empty: load it and launch; 29 of 50 parts made for the next rocket/);
  assert.match(empty.advice, /1000 iron-plate becomes 250/);
  await call('insert_into', { ...e, item: 'firearm-magazine', count: 100, exact: true, also: [] });
  assert.match(await look(), /ready: launch now/);
  const open = await call('open_entity', e);
  assert.match(JSON.stringify(open.opened.rocket), /ready: launch now.*"next_rocket":"29 of 50/);
  await p.neutral(5000);
  const dry = await launch({ target: 'mike', dry_run: true });
  assert.match(dry.line, /^ready: launch now, a finished rocket stands in the silo with 100 firearm-magazine in it; 29 of 50 parts made for the next rocket/);
  assert.match((await launch({ target: 'bravo' })).reason, /^a finished rocket stands in the silo with 100 firearm-magazine in it\. no platform called bravo/);
  assert.match((await launch({ target: 'new', dry_run: true })).line, /^target new would found ANOTHER platform; you have mike \(nauvis\)/);
  await inSync();
  await plain();
});

test('it stands by for the rocket: the cargo goes in first and it is launched as soon as it is up', { timeout: 400_000 }, async () => {
  await setup({ 'firearm-magazine': 100 });
  await truth(`P.force.create_space_platform{name = 'mike', planet = 'nauvis', starter_pack = '${PACK}'}.apply_starter_pack() return 1`);
  await parts(35, 20);
  const t0 = Date.now(), r = await launch({ target: 'mike', cargo: 'firearm-magazine', count: 100, wait_seconds: 300 });
  console.log('seconds', (Date.now() - t0) / 1000);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.launched, true);
  assert.deepEqual(await arrived({ 'firearm-magazine': 100 }), { 'firearm-magazine': 100 });
  await plain();
});

test('a rocket that takes longer than the wait: about how many minutes and the part it waits for, and the cargo stays in', { timeout: 300_000 }, async () => {
  await setup({ 'firearm-magazine': 100 });
  await truth(`P.force.create_space_platform{name = 'mike', planet = 'nauvis', starter_pack = '${PACK}'}.apply_starter_pack() return 1`);
  await parts(2, 20);
  const t0 = Date.now(), r = await launch({ target: 'mike', cargo: 'firearm-magazine', count: 100, wait_seconds: 60 });
  console.log('seconds', (Date.now() - t0) / 1000);
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line, /^assembling, come back in about \d+ (s|minutes?) \(at the rate of the last minutes; it waits for /);
  assert.equal((await slots()).cargo['firearm-magazine'], 100);
  // An alarm or a new order ends the wait.
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 8000);
  const cut = await launch({ target: 'mike', cargo: 'firearm-magazine', count: 100, wait_seconds: 300 }, [stop.signal]);
  assert.equal(cut.launched, false);
  assert.match(cut.reason, /while you stood by for the rocket.*the same call goes on/);
  await plain();
});

for (const [what, change, why] of [
  ['the target leaves and another platform arrives', `for _, q in pairs(P.force.platforms) do q.space_location = q.name == 'mike' and 'vulcanus' or 'nauvis' end`, /no platform called mike is in orbit here. Next: name a platform in orbit here: zulu/],
  ['the cargo is swapped', `c.clear() c.insert{name = 'iron-plate', count = 100}`, /the rocket holds 100 iron-plate, not 100 firearm-magazine as planned/],
  ['the cargo is partly removed', `c.remove{name = 'firearm-magazine', count = 40}`, /the rocket holds 60 firearm-magazine, not 100 firearm-magazine as planned/],
] as const) {
  test(`during the wait ${what}: the finished rocket stays, no launch button is clicked`, { timeout: 300_000 }, async () => {
    await setup({ 'firearm-magazine': 100 });
    await truth(`for _, n in ipairs{'mike', 'zulu'} do P.force.create_space_platform{name = n, planet = 'nauvis', starter_pack = '${PACK}'}.apply_starter_pack() end
      for _, q in pairs(P.force.platforms) do if q.name == 'zulu' then q.space_location = 'vulcanus' end end return 1`);
    await parts(44, 10);
    const before = (await server()).launched;
    let changed = false;
    const changing = p.until(slots, (s: any) => s.cargo['firearm-magazine'] === 100, 60_000, 500).then(async (r) => {
      assert.ok(r.held, 'the cargo went in before the wait');
      await new Promise((done) => setTimeout(done, 5000)); // the call has read its cargo back by then and stands by (28 s)
      await truth(`local c = game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1].get_inventory(9) ${change} return 1`);
      changed = true;
    });
    const r = await launch({ target: 'mike', cargo: 'firearm-magazine', count: 100, wait_seconds: 120 });
    await changing;
    assert.ok(changed && r.waited_seconds > 5, String(r.waited_seconds));
    assert.deepEqual([r.ok, r.launched], [false, false]);
    assert.match(r.reason, why);
    assert.match(r.reason, /clicked nothing/);
    assert.equal(await truth(`return game.surfaces.nauvis.find_entities_filtered{name = 'rocket-silo'}[1].rocket_silo_status == defines.rocket_silo_status.rocket_ready`), true);
    assert.equal((await server()).launched, before);
    await inSync();
    await plain();
  });
}

test('the ship is in danger: a damaged thruster and a hub this cargo nearly fills are said by the look and by the launch', { timeout: 200_000 }, async () => {
  await setup({ 'processing-unit': 5, 'low-density-structure': 5, 'rocket-fuel': 5, pipe: 100 });
  await almost();
  await truth(`local q = P.force.create_space_platform{name = 'mike', planet = 'nauvis', starter_pack = '${PACK}'} q.apply_starter_pack()
    local s, tiles = q.surface, {} for x = -8, 7 do for y = 5, 10 do tiles[#tiles+1] = {name = 'space-platform-foundation', position = {x, y}} end end s.set_tiles(tiles)
    local t = s.create_entity{name = 'thruster', position = {0, 8.5}, force = P.force} t.health = t.max_health * 0.33
    local h = q.hub.get_inventory(1) h.insert{name = 'plastic-bar', count = 100000} h.remove{name = 'plastic-bar', count = 500} return h.count_empty_stacks()`);
  await new Promise((r) => setTimeout(r, 2000));
  const cargo = [{ item: 'pipe', count: 100 }], said = /^damage: thruster at 33 percent.*send 20 to 50 with the next rocket \(launch_rocket\)\. with this cargo the hub has 4 free slots: .*the largest stock no flight needs is \d+ plastic-bar/;
  const look = await launch({ target: 'mike', cargo, dry_run: true });
  assert.equal(look.ok, true, look.reason);
  assert.match(look.warning, said);
  const r = await until({ target: 'mike', cargo });
  assert.equal(r.launched, true, r.reason);
  assert.match(r.warning, said);
  await truth('game.force_crc() return true');
  await new Promise((d) => setTimeout(d, 3000));
  await plain();
});
