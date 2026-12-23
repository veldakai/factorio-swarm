// Live: pad_request as an agent calls it: a request makes the platform send packs without orbital_drop, a change, a removal, an item among
// several of like name, what keeps deliveries away, a pad out of reach, wrong input, a stop. RCON only sets up and checks.
import '../../../rig/src/live-guard.ts';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

const { p, rcon, truth } = await connect();
// The first RCON command on a fresh server may fail (achievements warning).
await truth('return 1').catch(() => truth('return 1'));
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tool = defaultTools({}).get('pad_request')!;
const PACK = 'space-science-pack';
let pad = { x: 0, y: 0 };
const call = async (input: Record<string, unknown>, signals?: AbortSignal[]) => {
  const t0 = Date.now(), r = (await callTool(tool, hands, { ...pad, ...input }, { limitMs: 120_000, ...(signals ? { signals } : {}) })).result as any;
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s`, JSON.stringify(r));
  return r;
};
const plain = async () => { const s = await p.self(); assert.deepEqual([s.render_mode, s.opened, s.cursor], ['game', 'none', null]); };
const PAD = `local e = game.surfaces.nauvis.find_entities_filtered{type = 'cargo-landing-pad'}[1] local q for _, x in pairs(P.force.platforms) do q = x end `;
/** What the server holds: the requests, the pad, the hub, pods under way. */
const server = () => truth(PAD + `local pods, req = 0, {}
  for _, z in pairs(game.surfaces) do pods = pods + z.count_entities_filtered{type = 'cargo-pod'} end
  for _, s in ipairs(e.get_logistic_sections().sections) do for i = 1, s.filters_count do local f = s.get_slot(i) if f.value then req[f.value.name] = f.min end end end
  return {req = req, pad = e.get_inventory(1).get_item_count('${PACK}'), hub = q.hub.get_inventory(1).get_item_count('${PACK}'), pods = pods}`);
/** Until the pad holds n packs; the seconds it took. */
const landed = async (n: number) => {
  const t0 = Date.now(), r = await p.until(server, (s) => s.pad >= n && s.pods === 0, 60_000, 250);
  assert.ok(r.held, JSON.stringify(r.value));
  console.log(`${n} in the pad after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return r.value;
};
const fill = (hub: Record<string, number>, inPad: Record<string, number> = {}) => truth(PAD + `local h, i = q.hub.get_inventory(1), e.get_inventory(1) h.clear() i.clear()
  for n, k in pairs(helpers.json_to_table('${JSON.stringify(hub)}')) do h.insert{name = n, count = k} end
  for n, k in pairs(helpers.json_to_table('${JSON.stringify(inPad)}')) do i.insert{name = n, count = k} end return 1`);

before(async () => {
  await p.neutral(5000);
  pad = await truth(`local f, s = P.force, game.surfaces.nauvis
    local function r(n) local t = f.technologies[n] for k in pairs(t.prerequisites) do if not f.technologies[k].researched then r(k) end end t.researched = true end
    r('rocket-silo') r('space-science-pack')
    for _, q in pairs(f.platforms) do q.destroy(0) end
    for _, e in ipairs(s.find_entities_filtered{type = {'cargo-pod', 'temporary-container', 'cargo-landing-pad'}}) do e.destroy() end
    s.peaceful_mode = true
    for _, e in ipairs(s.find_entities_filtered{force = 'enemy'}) do e.destroy() end
    local at = s.find_non_colliding_position('cargo-landing-pad', {30, 30}, 100, 1)
    s.create_entity{name = 'cargo-landing-pad', position = at, force = f}
    P.teleport(s.find_non_colliding_position('character', {at.x, at.y + 45}, 40, 1))
    local q = f.create_space_platform{name = 'Ramon', planet = 'nauvis', starter_pack = 'space-platform-starter-pack'} q.apply_starter_pack()
    f.chart(s, {{-80, -80}, {120, 120}})
    return at`);
  await fill({ [PACK]: 1000, inserter: 10, 'iron-plate': 100 });
  await new Promise((r) => setTimeout(r, 1500));
});
after(async () => { await p.neutral(5000).catch(() => {}); await p.releaseAll().catch(() => {}); p.close(); rcon.close(); });

test('a request from out of reach: walks there, sets 50, and 50 packs come down by themselves', { timeout: 200_000 }, async () => {
  const r = await call({ item: PACK, count: 50 });
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.walked, 'it walked there');
  assert.deepEqual([r.requests.length, r.requests[0].item, r.requests[0].count], [1, PACK, 50]);
  await plain();
  const s = await landed(50);
  assert.deepEqual([s.req, s.pad, s.hub], [{ [PACK]: 50 }, 50, 950]);
});

test('100 instead of 50 brings 50 more; the same again changes nothing; what is taken out comes back', { timeout: 200_000 }, async () => {
  const r = await call({ item: PACK, count: '100' });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual((await landed(100)).req, { [PACK]: 100 });
  const again = await call({ x: pad.x + 2, y: pad.y - 2, item: PACK, count: 100 }); // a place on the pad beside its middle will do
  assert.match(again.line, /^already set/);
  assert.equal(again.next, undefined);
  await truth(PAD + `e.get_inventory(1).remove{name = '${PACK}', count = 30} return 1`);
  await p.until(server, (s) => s.pods > 0, 15_000, 250);
  assert.equal((await landed(100)).hub, 870);
});

test('an item among several of like name: only that one is requested in the end', { timeout: 120_000 }, async () => {
  const r = await call({ item: 'inserter', count: 5 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual((await server()).req, { [PACK]: 100, inserter: 5 });
  const gone = await call({ item: 'inserter', count: 0 });
  assert.equal(gone.ok, true, gone.reason);
  assert.deepEqual((await server()).req, { [PACK]: 100 });
  assert.ok((await p.until(server, (s) => s.pods === 0, 40_000, 250)).held); // what was ordered still lands
});

test('a look tells the requests and changes nothing; 0 takes the request away and nothing comes any more', { timeout: 120_000 }, async () => {
  const look = await call({ item: '', count: 0 });
  assert.equal(look.ok, true, look.reason);
  assert.deepEqual([look.requests[0].count, look.pad[PACK]], [100, 100]);
  assert.deepEqual((await server()).req, { [PACK]: 100 });
  const r = await call({ item: PACK, count: 0 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([(await server()).req, r.requests], [{}, []]);
  await truth(PAD + `e.get_inventory(1).clear() return 1`);
  await new Promise((d) => setTimeout(d, 12_000));
  assert.deepEqual([(await server()).pods, (await server()).pad], [0, 0]);
  assert.match((await call({ item: PACK, count: 0 })).line, /^there was no such request/);
});

test('what keeps deliveries away is said: a full pad, an empty hub, a section switched off, a hub that requests the item itself', { timeout: 200_000 }, async () => {
  await fill({ [PACK]: 1000 }, { 'iron-plate': 8000 });
  const full = await call({ item: PACK, count: 50 });
  assert.equal(full.ok, true, full.reason);
  assert.match(full.next, /the pad is full/);
  assert.equal((await server()).pods, 0);
  await fill({}, {});
  assert.match((await call({ item: PACK, count: 60 })).next, /Ramon\) hold no space-science-pack now/);
  await truth(PAD + `e.get_logistic_sections().sections[1].active = false return 1`);
  await new Promise((d) => setTimeout(d, 500));
  const off = await call({ item: '', count: 0 });
  assert.equal(off.requests[0].off, true);
  assert.match(off.next, /switched off/);
  await truth(PAD + `e.get_logistic_sections().sections[1].active = true
    local s = q.hub.get_logistic_sections().add_section() s.set_slot(1, {value = {type = 'item', name = '${PACK}', quality = 'normal'}, min = 20, import_from = 'nauvis'}) return 1`);
  await fill({ [PACK]: 1000 }, {});
  await new Promise((d) => setTimeout(d, 12_000));
  assert.match((await call({ item: '', count: 0 })).next, /own hub requests space-science-pack from nauvis/);
  assert.equal((await server()).pods, 0);
  await truth(PAD + `for _, s in ipairs(q.hub.get_logistic_sections().sections) do if s.is_manual then s.clear_slot(1) end end return 1`);
});

test('no section left: one is added', { timeout: 120_000 }, async () => {
  await truth(PAD + `local l = e.get_logistic_sections() for i = l.sections_count, 1, -1 do l.remove_section(i) end return 1`);
  await new Promise((d) => setTimeout(d, 500));
  const r = await call({ item: PACK, count: 40 });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual((await server()).req, { [PACK]: 40 });
});

test('refused, and nothing changed: an unknown item, one not unlocked, a wrong count, no pad there, a pad too far', { timeout: 120_000 }, async () => {
  assert.match((await call({ item: 'moon-cheese', count: 5 })).reason, /no such item: moon-cheese/);
  assert.match((await call({ item: 'promethium-science-pack', count: 5 })).reason, /not unlocked/);
  await plain();
  assert.match((await call({ item: PACK, count: 'many' })).reason, /whole number/);
  assert.match((await call({ x: pad.x + 25, item: PACK, count: 5 })).reason, /no cargo-landing-pad at/);
  assert.match((await call({ x: pad.x + 2000, item: PACK, count: 5 })).reason, /no cargo-landing-pad at/);
  assert.deepEqual((await server()).req, { [PACK]: 40 });
  await plain();
});

test('a stop in the middle leaves no window open and says what the pad requests', { timeout: 60_000 }, async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1800);
  const r = await call({ item: 'iron-plate', count: 70 }, [stop.signal]);
  assert.equal(r.ok, false);
  assert.equal(r.left_open, undefined);
  await plain();
  const s = await server();
  assert.equal(s.req[PACK], 40);
  assert.ok(s.req['iron-plate'] === undefined || s.req['iron-plate'] === 70, JSON.stringify(s.req));
  assert.deepEqual(Object.fromEntries((r.requests ?? []).map((x: any) => [x.item, x.count])), s.req);
});
