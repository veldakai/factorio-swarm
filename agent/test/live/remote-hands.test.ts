// Live: the tools that make a setting from the map (rig/src/routines/ground-view.ts), as an agent calls them, for things 80 to 110 tiles
// off. Prints one row for each case and fails when a row is not right. RCON only sets up and checks.
// The things stand on an empty surface of their own; the character goes there and back, nothing of the save is touched. It refuses to start
// unless FSWARM_PLAYER starts with rh, without FSWARM_RCON and FSWARM_SOCK, or when anybody else is on the server (asked again before
// each case). Run it on a lab server with a copy of the save (a new game has
// not researched requester chests and the box in the silo window), and throw that server away afterwards:
//   ./swarm server create rh                                  a server of its own, never the one people play on
//   cp SAVE.zip runtime/servers/rh/saves/                     the copy is now its newest save, which it loads
//   ./swarm server start rh && ./swarm client start rh1 --server rh
//   FSWARM_LIVE=1 FSWARM_PLAYER=rh1 FSWARM_SOCK=$PWD/runtime/clients/rh1/bridge.sock FSWARM_RCON=127.0.0.1:RCONPORT \
//     FSWARM_RCON_PASS=PASS node --test agent/test/live/remote-hands.test.ts          (port and password: runtime/servers/rh/server.json)
//   ./swarm client stop rh1; ./swarm server stop rh
import '../../../rig/src/live-guard.ts';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../../../rig/test/live/fixture.ts';
import { Cancelled } from '../../../rig/src/cancel.ts';
import { Looks } from '../../../rig/src/looks.ts';
import type { Pos } from '../../../rig/src/senses.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

if (!process.env.FSWARM_RCON || !process.env.FSWARM_SOCK) throw new Error('name the lab server and its client: FSWARM_RCON, FSWARM_RCON_PASS, FSWARM_SOCK, FSWARM_PLAYER');
// Before anything connects: a client of its own, never one somebody plays with.
if (!process.env.FSWARM_PLAYER?.startsWith('rh')) throw new Error('FSWARM_PLAYER must start with rh (rh1): this check runs on a lab server and client of its own');
// The RCON and bridge connects have no time limit of their own.
const late = setTimeout(() => { console.error('no RCON and bridge connection within 90 s'); process.exit(1); }, 90_000);
const { p, rcon, truth } = await connect();
clearTimeout(late);
const alone = async () => { if ((await truth('return #game.connected_players')) !== 1) throw new Error('somebody else is on this server: this check runs on a lab server of its own'); };
await alone();
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any), tools = defaultTools({});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SURFACE = `remote-${Date.now() % 1e6}`;
/** Where things stand; the character is at 0, 0. unseen: beyond any radar, and too far for the tool to walk there. */
const AT = {
  machine: { x: 83.5, y: -2.5 }, next: { x: 86.5, y: -2.5 }, ghosted: { x: 92.5, y: -2.5 }, chest: { x: 82.5, y: 3.5 }, belt: { x: 87.5, y: 3.5 }, inserter: { x: 87.5, y: 4.5 },
  one: { x: 92.5, y: 3.5 }, two: { x: 95.5, y: 3.5 }, three: { x: 98.5, y: 3.5 }, silo: { x: 112.5, y: -4.5 }, pad: { x: 113, y: 7 }, unseen: { x: 500.5, y: 0.5 },
} satisfies Record<string, Pos>;
const ON = `local s = game.surfaces['${SURFACE}'] local function at(n, x, y) return s.find_entity(n, {x, y}) end `;
const ref = (name: string, where: keyof typeof AT) => `at('${name}', ${AT[where].x}, ${AT[where].y})`;
const home = await truth('return {surface = P.physical_surface.name, x = P.physical_position.x, y = P.physical_position.y, body = P.character ~= nil}');

after(async () => {
  await p.neutral(5000).catch(() => {});
  await truth(`return P.teleport({${home.x}, ${home.y}}, '${home.surface}')`).catch((e: Error) => console.log(`the character was not brought back: ${e.message}`));
  await p.releaseAll().catch(() => {});
  p.close(); rcon.close();
});

/** An empty surface of lab tiles, a radar with power, and the things. */
async function setup(): Promise<void> {
  assert.ok(home.body, 'the character is dead or aboard: nothing to test with');
  await p.neutral(5000);
  await truth(`local s = game.create_surface('${SURFACE}', {seed = 1, peaceful_mode = true})
    s.generate_with_lab_tiles = true
    s.request_to_generate_chunks({0, 0}, 1) s.request_to_generate_chunks({96, 0}, 2) s.request_to_generate_chunks({500, 0}, 1) s.force_generate_chunk_requests()
    P.teleport({0, 0}, s) P.force.chart(s, {{-30, -30}, {130, 30}}) P.force.chart(s, {{490, -10}, {510, 10}}) return true`);
  await truth(`${ON} local f = P.force
    local function put(n, x, y, dir) return assert(s.create_entity{name = n, position = {x, y}, direction = dir, force = f, raise_built = true}, n .. ' does not stand') end
    put('electric-energy-interface', 88, -12) put('substation', 91, -12) put('radar', 84.5, -11.5)
    put('assembling-machine-2', ${AT.machine.x}, ${AT.machine.y}) put('assembling-machine-2', ${AT.next.x}, ${AT.next.y}) put('assembling-machine-2', ${AT.ghosted.x}, ${AT.ghosted.y})
    put('steel-chest', ${AT.chest.x}, ${AT.chest.y}) put('steel-chest', ${AT.unseen.x}, ${AT.unseen.y})
    for x = -1, 1 do put('transport-belt', ${AT.belt.x} + x, ${AT.belt.y}, defines.direction.east) end
    put('inserter', ${AT.inserter.x}, ${AT.inserter.y})
    for _, x in ipairs{${AT.one.x}, ${AT.two.x}, ${AT.three.x}} do put('requester-chest', x, ${AT.one.y}).request_from_buffers = false end
    for _, x in ipairs{${AT.two.x}, ${AT.three.x}} do local g = at('requester-chest', x, ${AT.two.y}).get_logistic_sections() local q = g.sections[1] or g.add_section()
      q.set_slot(1, {value = {type = 'item', name = 'iron-plate', quality = 'normal'}, min = 5}) end
    put('rocket-silo', ${AT.silo.x}, ${AT.silo.y}).rocket_parts = 7
    put('cargo-landing-pad', ${AT.pad.x}, ${AT.pad.y})
    return true`);
  assert.ok((await p.until(() => p.self(), (s) => s.surface === SURFACE, 20_000)).held, 'the client does not see the new surface');
  // The radar has to run, and the light of the chart command has to go out over the unseen place.
  const lit = () => truth(`${ON} local function v(x) return P.force.is_chunk_visible(s, {math.floor(x / 32), 0}) end return {near = v(${AT.chest.x}) and v(${AT.silo.x}), far = v(${AT.unseen.x})}`);
  const seen = await p.until(lit, (l) => l.near && !l.far, 120_000, 1000);
  assert.ok(seen.held, `the radar does not show the things, or the far place stays in sight: ${JSON.stringify(seen.value)}`);
}

type Answer = { ok: boolean; reason?: string; from_map?: true; not_from_map?: string; [k: string]: unknown };
/** What is wrong (empty: right), and what is worth a line. */
type Verdict = { bad?: string; note?: string };
type Case = { name: string; tool: string; input: Record<string, unknown>; /** Stop the call so long after its window opened. */ stopMs?: number; before?: () => Promise<unknown>; check: (r: Answer) => Promise<Verdict>; /** The tool may walk here, when it says why the map did not do. */ mayWalk?: boolean };
type Row = { case: string; result: string; ok: boolean; from_map: boolean; seconds: number; map: string; window: string; hand: string; moved: number; note: string };
const rows: Row[] = [];

/** Aborts the call so long after a window opened, as a chat line does. */
function stopper(ms: number | undefined): { signals?: AbortSignal[]; end: () => void; stopped: () => boolean } {
  if (ms === undefined) return { end: () => {}, stopped: () => true };
  const ctl = new AbortController();
  let over = false;
  void (async () => {
    while (!over && !(await p.opened().catch(() => null))) await sleep(30);
    if (!over) await sleep(ms);
    if (!over) ctl.abort(new Cancelled('chat'));
  })();
  return { signals: [ctl.signal], end: () => { over = true; }, stopped: () => ctl.signal.aborted };
}

async function run(c: Case): Promise<void> {
  const row: Row = { case: c.name, result: 'FAIL', ok: false, from_map: false, seconds: 0, map: '?', window: '?', hand: '?', moved: 0, note: '' };
  rows.push(row);
  const bad: string[] = [];
  try {
    await c.before?.();
    await sleep(400); // the client sees what the server did
    const from = await truth('return P.physical_position'), tool = tools.get(c.tool)!, stop = stopper(c.stopMs), t0 = Date.now();
    let r: Answer;
    try { r = (await callTool(tool, hands, { reason: '', ...c.input }, { limitMs: Math.max(120, tool.deadlineSeconds?.(c.input) ?? 0) * 1000, ...(stop.signals ? { signals: stop.signals } : {}) })).result as unknown as Answer; }
    finally { stop.end(); }
    row.seconds = Math.round((Date.now() - t0) / 100) / 10;
    console.log(`${c.name}: ${JSON.stringify(r)}`);
    await sleep(400);
    row.ok = r.ok; row.from_map = r.from_map === true;
    const v = await c.check(r), s = await p.self(), to = await truth('return P.physical_position');
    if (v.bad) bad.push(v.bad);
    row.note = v.note ?? '';
    row.map = s.render_mode === 'game' ? 'closed' : 'OPEN'; row.window = s.opened; row.hand = s.cursor?.name ?? s.cursor_ghost ?? 'empty';
    row.moved = Math.round(Math.hypot(to.x - from.x, to.y - from.y) * 10) / 10;
    if (row.map !== 'closed') bad.push('the map is open');
    if (row.window !== 'none') bad.push('a window is open');
    if (row.hand !== 'empty') bad.push('the hand is not empty');
    if (row.moved > 0.1 && !(c.mayWalk && r.not_from_map)) bad.push('the character moved');
    if (!stop.stopped()) row.note = `the call ended before the stop; ${row.note}`;
  } catch (e) { bad.push((e as Error).message); }
  if (bad.length) row.note = [...bad, row.note].filter(Boolean).join('; '); else row.result = 'ok';
  // The next case starts from the plain view, whatever this one left, and from the same place.
  await p.neutral(5000).catch(() => {});
  if (row.moved > 0.1) await truth(`return P.teleport({0, 0}, game.surfaces['${SURFACE}'])`).catch(() => {});
}

/** The setting came out, was made from the map, and is what the server has. */
const made = (r: Answer, right: boolean, has: unknown): Verdict => (!r.ok ? { bad: `not done: ${r.reason}` } : !r.from_map ? { bad: `not from the map: ${r.not_from_map}` } : right ? {} : { bad: `the server has ${JSON.stringify(has)}` });
/** After a stop: as before, or changed and said so. */
const honest = (r: Answer, was: unknown, want: unknown, now: unknown): Verdict => {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b), note = `now ${JSON.stringify(now)}; ${r.reason ?? 'done'}`;
  if (r.ok) return same(now, want) ? { note } : { bad: 'says done and is not', note };
  if (same(now, was)) return { note };
  return /not back|not put back|still in it|could not be (read|put back)|look at/.test(r.reason ?? '') ? { note } : { bad: 'changed, and the reason does not say so', note };
};
const recipe = (k: 'machine' | 'next' | 'ghosted') => truth(`${ON} local r = ${ref('assembling-machine-2', k)}.get_recipe() return r and r.name or 'none'`);
const plates = () => truth(`${ON} local n = 0 for _, e in ipairs(s.find_entities_filtered{name = 'item-on-ground'}) do if e.stack.name == 'iron-plate' then n = n + e.stack.count end end
  return {machine = ${ref('assembling-machine-2', 'machine')}.get_item_count('iron-plate'), bag = P.get_main_inventory().get_item_count('iron-plate'), ground = n}`);
const LIMIT = ref('steel-chest', 'chest') + '.get_inventory(1)';
const limit = (): Promise<number> => truth(`${ON} return ${LIMIT}.get_bar() - 1`);
const limitTo = (n: number) => truth(`${ON} ${LIMIT}.set_bar(${n + 1}) return true`);
const filter = () => truth(`${ON} local i, l = ${ref('inserter', 'inserter')}, {} for k = 1, i.filter_slot_count do local f = i.get_filter(k) if f then l[#l + 1] = f.name end end
  table.sort(l) return {on = i.use_filters, items = table.concat(l, ',')}`);
const filterTo = (item: string) => truth(`${ON} local i = ${ref('inserter', 'inserter')} for k = 1, i.filter_slot_count do i.set_filter(k, nil) end i.use_filters = true i.inserter_filter_mode = 'whitelist' i.set_filter(1, '${item}') return true`);
/** Item and number asked for by a chest or the pad, and the tick for buffer chests. */
const asks = (name: string, where: 'one' | 'two' | 'three' | 'pad') => truth(`${ON} local e, l = ${ref(name, where)}, {} for _, q in ipairs(e.get_logistic_sections().sections) do for i = 1, q.filters_count do local f = q.get_slot(i) if f.value then l[#l + 1] = f.value.name .. ' ' .. f.min end end end
  return {asks = table.concat(l, ','), tick = e.type == 'logistic-container' and e.request_from_buffers}`);
const loose = () => truth(`${ON} local c = P.cursor_stack return {bag = P.get_main_inventory().get_item_count('inserter') + (c and c.valid_for_read and c.name == 'inserter' and c.count or 0), stand = s.count_entities_filtered{name = 'inserter'}, ghosts = s.count_entities_filtered{name = 'entity-ghost'}}`);

let was: any;
const limited = (name: string, more: Partial<Case> = {}): Case => ({
  name, tool: 'limit_chest', input: { name: 'steel-chest', ...AT.chest, slots: '9' }, before: () => limitTo(5), check: async (r) => { const n = await limit(); return made(r, n === 9, n); }, ...more,
});
const CASES: Case[] = [
  { name: 'set_recipe, items inside', tool: 'set_recipe', input: { name: 'assembling-machine-2', ...AT.machine, recipe: 'copper-cable' },
    before: async () => { await truth(`${ON} local m = ${ref('assembling-machine-2', 'machine')} m.set_recipe('iron-gear-wheel') m.insert{name = 'iron-plate', count = 10} return true`); was = await plates(); },
    check: async (r) => { const n = await recipe('machine'); return { ...made(r, n === 'copper-cable', n), note: `iron plates ${JSON.stringify(was)} -> ${JSON.stringify(await plates())}` }; } },
  { name: 'two adjacent machines, rounded place', tool: 'set_recipe', input: { name: 'assembling-machine-2', x: Math.round(AT.next.x), y: Math.round(AT.next.y), recipe: 'pipe' },
    before: async () => { was = await recipe('machine'); }, check: async (r) => { const n = [await recipe('next'), await recipe('machine')]; return made(r, n[0] === 'pipe' && n[1] === was, n); } },
  { name: 'inserter beside a belt', tool: 'set_filter', input: { name: 'inserter', ...AT.inserter, items: ['coal', 'iron-plate'], mode: 'whitelist', side: '' }, check: async (r) => { const n = await filter(); return made(r, n.on && n.items === 'coal,iron-plate', n); } },
  ...[300, 900, 1500].map((ms): Case => ({ name: `set_filter stopped ${ms} ms after the window`, tool: 'set_filter', stopMs: ms, input: { name: 'inserter', ...AT.inserter, items: ['iron-plate', 'stone'], mode: 'whitelist', side: '' },
    before: () => filterTo('coal'), check: async (r) => honest(r, { on: true, items: 'coal' }, { on: true, items: 'iron-plate,stone' }, await filter()) })),
  limited('limit_chest'),
  ...[50, 200, 350].map((ms) => limited(`limit_chest stopped ${ms} ms after the window`, { stopMs: ms, check: async (r) => honest(r, 5, 9, await limit()) })),
  { name: 'pad_request', tool: 'pad_request', input: { ...AT.pad, item: 'iron-plate', count: 30 }, check: async (r) => { const n = await asks('cargo-landing-pad', 'pad'); return made(r, n.asks === 'iron-plate 30', n); } },
  { name: 'chest_request', tool: 'chest_request', input: { name: 'requester-chest', ...AT.one, item: 'iron-gear-wheel', count: 20, radius: 0 }, check: async (r) => { const n = await asks('requester-chest', 'one'); return made(r, n.asks === 'iron-gear-wheel 20' && n.tick, n); } },
  { name: 'chest_request with radius', tool: 'chest_request', input: { name: '', ...AT.two, item: '', count: 0, radius: 8 }, // its answer has no from_map: the character that did not move shows it
    check: async (r) => { const n = [await asks('requester-chest', 'two'), await asks('requester-chest', 'three')]; return r.ok && n.every((x) => x.tick) ? { note: String(r.line ?? '') } : { bad: `${r.reason ?? r.line}; the server has ${JSON.stringify(n)}` }; } },
  { name: 'silo_auto', tool: 'silo_auto', input: { ...AT.silo, on: 'true' }, check: async (r) => { const n = await truth(`${ON} return ${ref('rocket-silo', 'silo')}.use_transitional_requests`); return made(r, n === true && r.automatic === true, n); } },
  { name: 'launch_rocket, dry run', tool: 'launch_rocket', input: { ...AT.silo, target: 'new', cargo: '', count: 0, dry_run: true, wait_seconds: 0 },
    check: async (r) => { const got = (r.silo as { parts?: number } | undefined)?.parts, n = await truth(`${ON} return ${ref('rocket-silo', 'silo')}.rocket_parts`); return !r.from_map ? { bad: `not from the map: ${r.not_from_map ?? r.reason}` } : got === n ? { note: `${n} parts` } : { bad: `says ${got} parts, the server has ${n}` }; } },
  // Too far to walk there: so the answer alone says why the map did not do, and nobody moves.
  { name: 'unseen place', tool: 'limit_chest', input: { name: 'steel-chest', ...AT.unseen, slots: '9' }, check: async (r) => (!r.ok && /no radar, roboport or teammate sees the place/.test(r.not_from_map ?? '') ? { note: r.not_from_map } : { bad: `expected a refusal that says nobody sees it: ${r.not_from_map ?? r.reason}` }) },
  { name: 'a ghost on top', mayWalk: true, tool: 'set_recipe', input: { name: 'assembling-machine-2', ...AT.ghosted, recipe: 'pipe' },
    before: async () => { was = await truth(`${ON} local ok, g = pcall(s.create_entity, {name = 'entity-ghost', inner_name = 'iron-chest', position = {${AT.ghosted.x}, ${AT.ghosted.y}}, force = P.force}) return ok and g ~= nil`); },
    // Refused, or walked there and set by hand: both are fine when the answer says why the map did not do.
    check: async (r) => { const n = await recipe('ghosted'), note = was ? 'a ghost chest lies on the machine' : 'NOT TESTED: the game took no ghost there'; return r.ok ? (n !== 'pipe' ? { bad: `says done, the server has ${n}`, note } : { note: r.from_map ? note : `${note}; walked: ${r.not_from_map}` }) : n === 'none' && r.not_from_map ? { note: `${note}; refused: ${r.not_from_map}` } : { bad: `${r.reason}; the server has ${n}`, note }; } },
  limited('an item in the hand', {
    before: async () => { await limitTo(5); await truth("P.cursor_stack.set_stack{name = 'inserter', count = 5} return true"); assert.ok((await p.until(() => p.self(), (s) => s.cursor?.name === 'inserter', 3000)).held, 'the hand did not get the inserters'); was = await loose(); },
    check: async (r) => { const n = await limit(), now = await loose(); return JSON.stringify(now) === JSON.stringify(was) ? { ...made(r, n === 9, n), note: 'nothing placed, nothing lost' } : { bad: `inserters ${JSON.stringify(was)} -> ${JSON.stringify(now)}` }; } }),
  limited('the map left open on another planet', { before: async () => { await limitTo(5); await truth("P.set_controller{type = defines.controllers.remote, surface = 'nauvis', position = {0, 0}} return true"); assert.ok((await p.until(() => p.self(), (s) => s.surface === 'nauvis', 3000)).held, 'the view did not go to nauvis'); } }),
];

test('settings from the map, each compared with the server', { timeout: 1_100_000 }, async () => {
  await setup();
  for (const c of CASES) { await alone(); await run(c); }
  console.table(rows);
  assert.deepEqual(rows.filter((r) => r.result !== 'ok').map((r) => `${r.case}: ${r.note}`), []);
});
