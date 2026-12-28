// orbital_drop: which stack is clicked, where things land, and that every refusal or failure leaves the remote view.
import './skip-waits.ts';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { hubSlots, parseTree } from '../../src/layout.ts';
import { stoppable } from '../../src/cancel.ts';
import { landing, nextClick, orbitalDrop, pickUp, type DropHands, type Stack } from '../../src/routines/orbital-drop.ts';

const CHUNK = 'metallic-asteroid-chunk', SCIENCE = 'space-science-pack';
const stacks = (...counts: number[]): Stack[] => counts.map((count, i) => ({ slot: i + 1, name: CHUNK, count }));

test('all of it: Control and a stack in the middle of its kind; exactly what is there counts as all', () => {
  assert.deepEqual(nextClick(stacks(1, 1, 1, 1, 1), Infinity), { slot: 3, all: true });
  assert.deepEqual(nextClick(stacks(100, 100, 50), 250), { slot: 2, all: true });
});

test('a part of it: the largest stack that fits, else the smallest there is; nothing left is no click', () => {
  assert.deepEqual(nextClick(stacks(100, 100, 50), 249), { slot: 2, all: false });
  assert.deepEqual(nextClick(stacks(100, 100, 50), 100), { slot: 2, all: false });
  assert.deepEqual(nextClick(stacks(100, 100, 50), 99), { slot: 3, all: false });
  assert.deepEqual(nextClick(stacks(100, 80), 10), { slot: 2, all: false });
  assert.equal(nextClick(stacks(100), 0), null);
  assert.equal(nextClick([], Infinity), null);
});

test('where it lands: the pad with its position, else the spawn point and how to find the pod', () => {
  const pad = { pads: [{ x: 30, y: 30 }], spawn: { x: 0, y: 0 } }, none = { pads: [], spawn: { x: 4, y: -7.25 } };
  assert.equal(landing('nauvis', pad), 'the cargo landing pad on nauvis at 30, 30');
  assert.equal(pickUp('nauvis', pad), 'take_from the cargo-landing-pad at 30, 30');
  assert.match(landing('nauvis', none), /near the spawn point of nauvis \(4, -7\.2\)/);
  assert.match(pickUp('nauvis', none), /walk_to 4, -7\.2, look_around for cargo-pod-container and take_from it/);
  assert.match(landing('vulcanus', { pads: [], spawn: null }), /near the spawn point of vulcanus, as/);
});

/** The hub window as the bridge lists it (pixels are 2 a point): ten slots a row, only the rows in sight, scrolled down by so many. */
function gui(size: number, scrolled = 0, inSight = 18) {
  const rows = Math.ceil((size + 1) / 10), w: unknown[][] = [['12TopContainer', 0, 0, 2560, 1440, 0, 0, -1], ['19SpacePlatformHubGui', 400, 80, 1600, 1200, 1, 0, 0]];
  w.push(['19InventoryWithBarGui', 480, 360, 500, Math.min(rows, inSight) * 50, 2, 0, 1], ['N4agui5TableE', 480, 360 - scrolled * 50, 500, rows * 50, 3, 0, 2]);
  for (let r = scrolled; r < Math.min(rows, scrolled + inSight); r++) for (let c = 0; c < 10; c++) {
    const n = r * 10 + c;
    if (n <= size) w.push([n === size ? '10IconButton' : '16InventoryGuiSlot', 480 + c * 50, 360 + (r - scrolled) * 50, 50, 50, 4, n, 3]);
  }
  return { widgets: w };
}

test('hub slots are numbered by their place, also in a hub that scrolls; another size is not taken for it', () => {
  const small = hubSlots(parseTree(gui(59), 2), 59)!;
  assert.equal(small.size, 59);
  assert.deepEqual(small.get(12), { rect: { x: 265, y: 205, w: 25, h: 25 }, shown: true });
  const big = hubSlots(parseTree(gui(459, 20), 2), 459)!;
  assert.deepEqual([Math.min(...big.keys()), Math.max(...big.keys())], [201, 380]);
  assert.equal(big.get(201)!.rect.y, 180);
  assert.equal(hubSlots(parseTree(gui(59), 2), 159), null);
  assert.equal(hubSlots(parseTree({ widgets: gui(59).widgets.slice(0, 1) }, 2), 59), null);
});

type FakeOptions = { main?: [string, number][]; size?: number; location?: string | false; pads?: { x: number; y: number }[]; stuck?: boolean; noPod?: boolean; dropFull?: boolean; pods?: number; throwPadRead?: number; throwHubRead?: number; stores?: unknown[]; throwAfterClicks?: number; health?: number | null; zoom?: number };
/** A platform with a hub: Shift moves the stack clicked, Control every stack of its item that fits; a pod empties the drop slots when read again. */
function fake(o: FakeOptions = {}) {
  let main: Omit<Stack, 'slot'>[] = (o.main ?? []).map(([name, count]) => ({ name, count })), drop: Omit<Stack, 'slot'>[] = o.dropFull ? Array.from({ length: 10 }, () => ({ name: 'coal', count: 1 })) : [];
  const size = o.size ?? 59, state = { mode: 1, open: false, scrolled: 0, clicks: 0, keys: new Set<string>(), used: [] as string[], down: 0, pods: 0, padReads: 0, hubReads: 0, lua: '', zoom: o.zoom ?? 0.5, notches: [] as number[] };
  const numbered = (l: Omit<Stack, 'slot'>[]) => l.map((s, i) => ({ slot: i + 1, ...s }));
  const reply = (lua: string): unknown => {
    if (lua.includes('physical_position')) return { health: o.health === undefined ? 300 : o.health, now: 0, alerts: [] };
    if (lua.includes('cursor_ghost')) return { surface: state.mode === 3 ? 'platform-1' : 'nauvis', mode: state.mode, zoom: state.zoom, opened: state.open ? 1 : 0, tick: 1 };
    if (lua.includes('space_platform_state')) return { here: 'nauvis', list: [{ index: 1, name: 'Ramon', location: o.location ?? 'nauvis', state: 'paused', hub: true }] };
    if (lua.includes('q.surface.name')) return { name: 'platform-1' };
    if (lua.includes('tileGhosts')) return { surface: 'platform-1', hub: { x: 0, y: 0 }, tiles: [], tileGhosts: [], things: [] };
    if (lua.includes('cargo-landing-pad')) state.lua = lua;
    if (lua.includes('cargo-landing-pad') && ++state.padReads === o.throwPadRead) throw new Error('lost');
    if (lua.includes('cargo-landing-pad')) return { pads: o.pads ?? {}, stores: o.stores ?? {}, spawn: { x: 0, y: 0 } };
    if (lua.includes('hub_trash')) {
      if (!state.open) return {};
      if (o.throwAfterClicks !== undefined && state.clicks > o.throwAfterClicks) throw new Error('lost');
      const seen = { size, free: size - main.length, stacks: numbered(main), dropSize: 10, drop: numbered(drop) };
      if (++state.hubReads === o.throwHubRead) throw new Error('lost');
      if (!o.noPod && drop.length && state.pods < (o.pods ?? Infinity)) { state.pods++; state.down += drop.reduce((n, s) => n + s.count, 0); drop = []; }
      return seen;
    }
    return [];
  };
  const press = (x: number, y: number) => {
    state.clicks++;
    const slot = (Math.floor((y - 180) / 25) + state.scrolled) * 10 + Math.floor((x - 240) / 25), s = main[slot];
    if (!s || o.stuck) return;
    const all = state.keys.has('Left Ctrl');
    if (!all && !state.keys.has('Left Shift')) return;
    state.used.push(all ? 'all' : 'one');
    const go = (all ? main.filter((m) => m.name === s.name) : [s]).slice(0, 10 - drop.length);
    main = main.filter((m) => !go.includes(m));
    drop.push(...go);
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (req: { op: string; code?: string }) => (req.op === 'gui' ? { ok: true, ...(state.open ? gui(size, state.scrolled) : { widgets: [['12TopContainer', 0, 0, 2560, 1440, 0, 0, -1], ['N11SurfaceList13SurfaceButtonE', 20, 200, 300, 36, 1, 0, 0]] }) } : { ok: true, result: JSON.stringify(reply(req.code ?? '')) }) },
    openMap: async () => { state.mode = 3; return { ok: true }; },
    closeMap: async () => { state.mode = 1; state.open = false; return { ok: true }; },
    releaseAll: async () => { state.keys.clear(); },
    tap: async (key: string) => { if (key === 'toggle-menu') state.open = false; },
    zoom: async (n: number) => { state.notches.push(n); state.zoom *= 2 ** (n / 3); return { ok: true }; },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: state.zoom, render_mode: 'chart_zoomed_in', density: 2 }),
    toScreen: () => ({ x: 640, y: 360 }),
    moveMouse: async () => {},
    wheel: async (n: number) => { state.scrolled = Math.max(0, Math.min(Math.ceil((size + 1) / 10) - 18, state.scrolled - n)); },
    click: async () => { state.open = state.zoom >= 0.198; },
    seq: async (steps: { op: string; x?: number; y?: number; key?: string; down?: boolean }[]) => {
      let at = { x: 0, y: 0 };
      for (const s of steps) {
        if (s.op === 'mouse_move') at = { x: s.x!, y: s.y! };
        if (s.op === 'key') { if (s.down) state.keys.add(s.key!); else state.keys.delete(s.key!); }
        if (s.op === 'mouse_button' && s.down) press(at.x, at.y);
      }
    },
  };
  return { h: h as unknown as DropHands, state, left: () => main };
}
const many = (name: string, n: number, count = 1): [string, number][] => Array.from({ length: n }, () => [name, count]);
const ended = (f: ReturnType<typeof fake>) => assert.deepEqual([f.state.mode, f.state.open, f.state.keys.size], [1, false, 0]);

test('a full hub is emptied of one item in one call, ten slots a pod', async () => {
  const f = fake({ main: [...many(CHUNK, 40), ...many('coal', 19, 50)] });
  const r = await orbitalDrop(f.h, { item: CHUNK });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.sent, r.hub_slots, r.drop_slots], [{ [CHUNK]: 40 }, { free: 40, of: 59 }, {}]);
  assert.deepEqual([f.state.used.length, f.state.down, f.left().length], [4, 40, 19]);
  assert.match(r.line!, /^40 metallic-asteroid-chunk went down from Ramon; the hub has 40 of 59 slots free now\. It lands in about 20 s in a place near the spawn point/);
  assert.match(r.next!, /take_from/);
  ended(f);
});

test('a count is met with whole stacks and says when it is more', async () => {
  const f = fake({ main: many('iron-plate', 5, 100), pads: [{ x: 9, y: 9 }] });
  const r = await orbitalDrop(f.h, { item: 'iron-plate', count: 250 });
  assert.deepEqual(r.sent, { 'iron-plate': 300 });
  assert.match(r.note!, /300 instead of 250/);
  assert.deepEqual([f.state.used, r.landing_pad], [['one', 'one', 'one'], { x: 9, y: 9 }]);
  const exact = await orbitalDrop(fake({ main: many('iron-plate', 5, 100) }).h, { item: 'iron-plate', count: 200 });
  assert.deepEqual([exact.sent, exact.note], [{ 'iron-plate': 200 }, undefined]);
  const more = await orbitalDrop(fake({ main: many('iron-plate', 2, 100) }).h, { item: 'iron-plate', count: 900 });
  assert.match(more.note!, /held only 200 of the 900 asked/);
});

test('a stack out of sight in a big hub is scrolled to', async () => {
  const f = fake({ size: 459, main: [...many('iron-plate', 350, 100), [SCIENCE, 200]] });
  const r = await orbitalDrop(f.h, { item: SCIENCE });
  assert.deepEqual([r.ok, r.sent, f.left().length], [true, { [SCIENCE]: 200 }, 350]);
});

test('a dry run clicks no slot', async () => {
  const f = fake({ main: many(CHUNK, 59) });
  const r = await orbitalDrop(f.h, { dryRun: true });
  assert.deepEqual([r.ok, r.hub_slots, f.state.clicks], [true, { free: 0, of: 59 }, 0]);
  assert.match(r.line!, /0 of 59 slots free, holds 59 metallic-asteroid-chunk; drop slots: empty/);
  ended(f);
});

test('the hub lacks the item and a landing pad stands there: the answer says that it may be in the pad already', async () => {
  const main = many(CHUNK, 3), pads = [{ x: 9, y: 9 }], why = /space-science-pack may be in the cargo-landing-pad at 9, 9 already: a ship sends down by itself what the pad requests/;
  assert.match((await orbitalDrop(fake({ main, pads }).h, { item: SCIENCE })).reason!, why);
  assert.match((await orbitalDrop(fake({ main, pads }).h, { item: SCIENCE, dryRun: true })).next!, why);
  for (const r of [await orbitalDrop(fake({ main }).h, { item: SCIENCE }), await orbitalDrop(fake({ main, pads }).h, { item: '' }), await orbitalDrop(fake({ main, pads }).h, { item: CHUNK, dryRun: true })]) assert.doesNotMatch(JSON.stringify(r), /already/);
});

test('refusals move nothing, name the next step and leave the view', async () => {
  const cases: [FakeOptions, string, RegExp][] = [
    [{ main: many(CHUNK, 3) }, 'coal', /^no coal in the hub of Ramon over nauvis: .*holds 3 metallic.*Next: /],
    [{ main: many(CHUNK, 3) }, '', /^no item named; .*holds 3 metallic.*Next: /],
    [{ main: many(CHUNK, 3), location: false }, CHUNK, /^Ramon is travelling.*Next: /],
    [{ main: many(CHUNK, 3), stuck: true }, CHUNK, /^nothing went down: the clicks move nothing.*Next: /],
    [{ main: many(CHUNK, 3), health: null }, CHUNK, /character is dead/],
  ];
  for (const [o, item, why] of cases) {
    const f = fake(o), r = await orbitalDrop(f.h, { item });
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.deepEqual([r.sent, f.left().length], [undefined, 3]);
    ended(f);
  }
  const other = await orbitalDrop(fake().h, { platform: 'Nora', item: CHUNK });
  assert.match(other.reason!, /name one platform: Ramon/);
});

test('full drop slots that no pod empties end the call', { timeout: 30_000 }, async () => {
  const f = fake({ main: many(CHUNK, 3), dropFull: true, noPod: true });
  const r = await orbitalDrop(f.h, { item: CHUNK });
  assert.match(r.reason!, /nothing went down: the drop slots are full and no cargo pod takes them/);
  ended(f);
});

test('drop slots still full from before are refused with no click and a time to call again', { timeout: 30_000 }, async () => {
  const f = fake({ main: many(CHUNK, 3), dropFull: true, noPod: true });
  const r = await orbitalDrop(f.h, { item: CHUNK });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /\(clicked nothing\).*call again in about 2 minutes/);
  assert.deepEqual([f.state.clicks, f.left().length], [0, 3]);
  ended(f);
});

const PADS = [{ x: 9, y: 9 }];
const pad = (free: number, room = 0) => [{ x: 9, y: 9, size: 80, free, items: [['iron-plate', 2], ['oxide-asteroid-chunk', 64], ['coal', 9], ['stone', 5]].map(([name, slots]) => ({ name, slots, count: slots, room: name === 'coal' ? room : 0 })) }];
const NAMED = /the cargo-landing-pad on nauvis at 9, 9 has 0 of 80 slots free, most of them hold 64 oxide-asteroid-chunk in 64 slots, 9 coal in 9 slots, 5 stone in 5 slots(?!.*iron)/;

test('a full landing pad is named and nothing is clicked; the dry run says it too', async () => {
  const f = fake({ main: many(CHUNK, 3), pads: PADS, stores: pad(0) });
  const r = await orbitalDrop(f.h, { item: CHUNK });
  assert.deepEqual([r.ok, f.state.clicks, f.left().length], [false, 0, 3]);
  assert.match(r.reason!, NAMED);
  assert.match(r.reason!, /Next: let requester chests or a hand take them out of the pad, then call again$/);
  const dry = await orbitalDrop(fake({ main: many(CHUNK, 3), pads: PADS, stores: pad(0) }).h, { item: CHUNK, dryRun: true });
  assert.match(dry.line!, NAMED);
  assert.match(dry.next!, /let requester chests/);
  // The drop slots still full from before and nothing of the item in the hub: the pad is named there too.
  assert.match((await orbitalDrop(fake({ pads: PADS, stores: pad(0), dropFull: true, noPod: true }).h, { item: CHUNK })).reason!, NAMED);
  ended(f);
});

test('a pad with a free slot, one that was not read, or with room in a stack of the item is not refused', async () => {
  for (const stores of [pad(1), [], pad(0, 40)]) {
    const r = await orbitalDrop(fake({ main: many('coal', 1, 30), pads: PADS, stores }).h, { item: 'coal' });
    assert.equal(r.ok, true, r.reason);
    assert.equal(!!r.warning, stores[0]?.free === 0);
  }
  const two = await orbitalDrop(fake({ main: many(CHUNK, 3), pads: [...PADS, { x: 50, y: 50 }], stores: pad(0) }).h, { item: CHUNK });
  assert.equal(two.ok, true);
  assert.doesNotMatch(two.warning!, /slots free/);
});

test('items that no pod takes from the drop slots are not done, and a ship that leaves takes them', async () => {
  const f = fake({ main: many(CHUNK, 3), noPod: true });
  const r = await orbitalDrop(f.h, { item: CHUNK });
  assert.deepEqual([r.ok, r.sent], [false, { [CHUNK]: 3 }]);
  assert.match(r.reason!, /^not done: .* 3 are still in them .*a ship that leaves takes them along/);
  assert.doesNotMatch(r.reason!, /goes down/);
  ended(f);
});

test('a read that fails after the first move says what went into the slots, out of the view', async () => {
  const f = fake({ main: many(CHUNK, 40), throwAfterClicks: 1 });
  const r = await orbitalDrop(f.h, { item: CHUNK });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /broke off: lost.*\(10 metallic-asteroid-chunk went into the drop slots before that/);
  ended(f);
});

test('the second read of the pad fails while items hang: the answer stays not done', async () => {
  const r = await orbitalDrop(fake({ main: many(CHUNK, 3), noPod: true, throwPadRead: 2 }).h, { item: CHUNK });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^not done: .* 3 are still in them .*could not be read again/);
  assert.doesNotMatch(r.reason!, /goes down/);
});

test('the last read of the hub fails after the pod left: what the wait saw is told, and that the read failed', async () => {
  const all = fake({ main: many(CHUNK, 3) });
  await orbitalDrop(all.h, { item: CHUNK });
  const r = await orbitalDrop(fake({ main: many(CHUNK, 3), throwHubRead: all.state.hubReads }).h, { item: CHUNK });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.note!, /could not be read once more/);
});

test('a partial drop says how many left the slots, where they land and how to pick them up', async () => {
  const r = await orbitalDrop(fake({ main: many(CHUNK, 30), pods: 1 }).h, { item: CHUNK });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^not done: 20 .* but 10 are still in them.*; 10 metallic-asteroid-chunk left the slots and land in about 20 s in a place near the spawn point of nauvis \(0, 0\).*walk_to 0, 0, look_around for cargo-pod-container/);
});

test('asteroid chunks carry a warning, in the dry run and in the answer, and still go', async () => {
  const why = /each asteroid chunk takes a whole slot of the landing pad.*crushed or thrown overboard/;
  for (const dryRun of [true, false]) {
    const r = await orbitalDrop(fake({ main: many(CHUNK, 3) }).h, { item: CHUNK, dryRun });
    assert.equal(r.ok, true, r.reason);
    assert.match(r.warning!, why);
  }
  assert.equal((await orbitalDrop(fake({ main: many('coal', 1, 30) }).h, { item: 'coal' })).warning, undefined);
});

test('the landing read leaves out a pad whose store cannot be read and keeps the others', async () => {
  const f = fake({ main: many(CHUNK, 3) });
  await orbitalDrop(f.h, { item: CHUNK, dryRun: true });
  const out = execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
local function store() return setmetatable({count_empty_stacks = function() return 0 end}, {__len = function() return 0 end}) end
local pads = {{position = {x = 1, y = 1}, get_inventory = function() error('no read') end}, {position = {x = 2, y = 2}, get_inventory = store}}
local force = {get_spawn_position = function() return {x = 0, y = 0} end}
game = {get_player = function() return {force = force} end, planets = {nauvis = {surface = {find_entities_filtered = function() return pads end}}}}
defines, prototypes = {inventory = {}}, {}
helpers = {json_to_table = function() return {player = 'a', planet = 'nauvis'} end,
  table_to_json = function(t) return #t.pads .. ' ' .. #t.stores .. ' ' .. t.stores[1].x end}
io.write((function()
${f.state.lua}
end)())` });
  assert.equal(out, '2 1 2');
});

test('a stop ends the call and says why', async () => {
  const f = fake({ main: many(CHUNK, 3), dropFull: true, noPod: true }), stop = new AbortController();
  setTimeout(() => stop.abort(), 300);
  const r = await stoppable(() => orbitalDrop(f.h, { item: CHUNK }), { hands: {}, limitMs: 20_000, signals: [stop.signal] });
  assert.equal(r.value!.interrupted, 'takeover');
  ended(f);
});

test('a view left zoomed out to the chart is wheeled in before the hub is clicked; at 0.2 the wheel rests', async () => {
  const far = fake({ main: [[CHUNK, 5]], zoom: 0.00390625 });
  const r = await orbitalDrop(far.h, { item: CHUNK });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(far.state.notches, [18]);
  const near = fake({ main: [[CHUNK, 5]], zoom: 0.2 });
  assert.equal((await orbitalDrop(near.h, { item: CHUNK })).ok, true);
  assert.deepEqual(near.state.notches, []);
});
