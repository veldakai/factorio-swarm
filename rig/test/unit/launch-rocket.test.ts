// launch_rocket against fake hands: what is missing, what comes next, every refusal launches nothing, a failing sense ends it cleanly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, lacking, launchRocket, listOrder, nextStep, comeBack, siloState, STARTER_PACK, type LaunchHands, type PartRecipe, type Platform } from '../../src/routines/launch-rocket.ts';
import { destinationRows, newPlatformButton, parseTree, siloButtons } from '../../src/layout.ts';
import { Cancelled } from '../../src/cancel.ts';
import { readFileSync } from 'node:fs';
import { Player } from '../../src/player.ts';
import type { Opened } from '../../src/machines.ts';

const RECIPE: PartRecipe = [{ name: 'processing-unit', amount: 1, stack: 100 }, { name: 'low-density-structure', amount: 1, stack: 50 }, { name: 'rocket-fuel', amount: 1, stack: 20 }];
const inv = (o: Record<string, number>) => ({ size: 10, items: Object.entries(o).map(([name, count], i) => ({ slot: i + 1, name, count })) });
const silo = (o: { parts?: number; stage?: string; status?: string; progress?: number; input?: Record<string, number>; cargo?: Record<string, number> } = {}): Opened => ({
  name: 'rocket-silo', type: 'rocket-silo', position: { x: 0.5, y: 0.5 }, status: o.status ?? 'item_ingredient_shortage', recipe: 'rocket-part', progress: o.progress ?? 0,
  rocket: { parts: o.parts ?? 0, parts_needed: 50, stage: o.stage ?? 'building_rocket' }, inventories: { input: inv(o.input ?? {}), cargo: inv(o.cargo ?? {}) },
});
const mike: Platform = { index: 1, name: 'mike', location: 'nauvis', state: 'paused', hub: true };

test('what is missing counts the parts made, the part in work and what lies in the silo', () => {
  assert.deepEqual(siloState(silo({ parts: 20, input: { 'processing-unit': 30, 'rocket-fuel': 5 } }), RECIPE).missing, { 'low-density-structure': 30, 'rocket-fuel': 25 });
  assert.deepEqual(siloState(silo({ parts: 49, progress: 0.4 }), RECIPE).missing, {});
  assert.deepEqual(siloState(silo({ parts: 49 }), RECIPE).missing, { 'processing-unit': 1, 'low-density-structure': 1, 'rocket-fuel': 1 });
});

test('a built rocket misses nothing, although the counter starts again for the next one', () => {
  for (const stage of ['create_rocket', 'rocket_rising', 'rocket_ready', 'rocket_flying']) assert.deepEqual(siloState(silo({ parts: 3, stage }), RECIPE).missing, {}, stage);
  assert.equal(siloState(silo({ stage: 'rocket_ready' }), RECIPE).ready, true);
  assert.match(describe(siloState(silo({ stage: 'rocket_ready', cargo: { [STARTER_PACK]: 1 } }), RECIPE)), /ready to launch; cargo: 1 space-platform-starter-pack/);
});

test('lacking is what the bag does not cover, nothing at the exact number', () => {
  assert.deepEqual(lacking({ a: 5, b: 5 }, { a: 5, b: 4 }), { b: 1 });
});

test('the next step names what to bring, the pack, the platforms and the power', () => {
  const s = siloState(silo({ parts: 40 }), RECIPE);
  assert.match(nextStep(s, { 'processing-unit': 10, 'low-density-structure': 10, 'rocket-fuel': 4 }, 'new', []), /^bring 6 rocket-fuel, or wait, the belt brings them, when inserters feed the silo; make one space-platform-starter-pack/);
  const ready = siloState(silo({ stage: 'rocket_ready' }), RECIPE);
  assert.equal(nextStep(ready, { [STARTER_PACK]: 1 }, 'new', []), 'call launch_rocket with dry_run false');
  assert.match(nextStep(ready, {}, 'bravo', [mike]), /in orbit here: mike/);
  assert.match(nextStep(ready, {}, 'bravo', []), /target new makes the first/);
  assert.match(nextStep({ ...s, status: 'no_power' }, {}, 'new', []), /fix_power/);
});

test('the destination list goes by letter, capitals alike', () => assert.deepEqual(listOrder(['zulu', 'i like trains', 'mike', 'Alpha']), ['Alpha', 'i like trains', 'mike', 'zulu']));

/** Hands with a silo that never changes by itself; log holds every act. */
function hands(o: { open?: () => Opened; bag?: Record<string, number>; platforms?: Platform[]; none?: boolean; hub?: { stock: Record<string, number>; free: number; size: number }; alarm?: boolean; stuck?: boolean } = {}) {
  // What the look into a platform's hub reads, by its Lua.
  const reply = (code: string): unknown => {
    if (code.includes('physical_position')) return { health: 300, alerts: o.alarm ? [{ key: 'hit', d: 0, fresh: true, tick: 0 }] : [], now: 0 };
    if (code.includes('cursor_ghost')) return { surface: 'platform-1', opened: 0, mode: 3, zoom: 1, tick: 1 };
    if (code.includes('q.surface.name')) return { name: 'platform-1' };
    if (code.includes('hub_main')) return o.hub ?? { stock: {}, free: 59, size: 59 };
    if (code.includes('tileGhosts')) return { surface: 'platform-1', hub: { x: 0, y: 0 }, tiles: [[0, 0]], tileGhosts: [], things: [] };
    if (code.includes('A.names')) return [];
    return code.includes('force.platforms') ? { here: 'nauvis', list: o.platforms ?? [] } : RECIPE;
  };
  const log: string[] = [];
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => (q.op === 'lua'
      ? { ok: true, result: JSON.stringify(reply(q.code!)) } : { ok: false, error: 'unknown op' }) },
    releaseAll: async () => {}, moveMouse: async () => { log.push('hover'); },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, density: 1 }), toScreen: () => ({ x: 640, y: 360 }),
    self: async () => ({ inventory: Object.entries(o.bag ?? {}).map(([name, count]) => ({ name, count })) }),
    nearby: async () => (o.none ? [] : [{ name: 'rocket-silo', position: { x: 0.5, y: 0.5 }, reachable: true }]),
    walkTo: async () => ({ ok: true }), openMap: async () => ({ ok: true }), closeMap: async () => { log.push('closeMap'); return o.stuck && log.includes('hover') ? { ok: false, reason: 'map did not close' } : { ok: true }; }, closeGui: async () => { log.push('closeGui'); return { ok: true }; },
    openEntity: async () => ({ ok: true, opened: (o.open ?? silo)() }), opened: async () => (o.open ?? silo)(),
    insertInto: async (_e: unknown, item: string, count: number) => { log.push(`insert ${count} ${item}`); return { ok: true, moved: count }; },
    click: async () => { log.push('click'); },
    until: async (read: () => Promise<unknown>, pred: (v: unknown) => boolean) => { const value = await read(); return { held: pred(value), value }; },
  };
  return { h: h as unknown as LaunchHands, log };
}
const at = { x: 0, y: 0 };

test('no silo there: a refusal with the next step', async () => {
  const r = await launchRocket(hands({ none: true }).h, { at, target: 'new' });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /no rocket silo stands at 0, 0. Next: /);
});

test('dry_run puts nothing in and clicks nothing', async () => {
  const { h, log } = hands({ bag: { 'rocket-fuel': 50, [STARTER_PACK]: 1 } });
  const r = await launchRocket(h, { at, target: 'new', dryRun: true });
  assert.equal(r.ok, true);
  assert.match(r.next!, /bring 50 processing-unit, 50 low-density-structure/);
  assert.ok(!log.some((l) => /insert|click/.test(l)), log.join());
});

test('short of parts and pack: what the bag holds goes in, both are named, nothing is clicked', async () => {
  const { h, log } = hands({ bag: { 'processing-unit': 10 } });
  const r = await launchRocket(h, { at, target: 'new' });
  assert.equal(r.launched, false);
  assert.match(r.reason!, /no space-platform-starter-pack.*bring 40 processing-unit, 50 low-density-structure, 50 rocket-fuel/);
  assert.deepEqual(log.filter((l) => /insert|click/.test(l)), ['insert 10 processing-unit']);
});

test('refusals: no power, other cargo in the way, a part as cargo, a platform name nobody or two have, an empty rocket', async () => {
  const ready = (cargo = {}) => () => silo({ stage: 'rocket_ready', status: 'waiting_to_launch_rocket', cargo });
  const cases: [Parameters<typeof hands>[0], Omit<Parameters<typeof launchRocket>[1], 'at'>, RegExp][] = [
    [{ open: () => silo({ status: 'no_power' }), bag: { [STARTER_PACK]: 1 } }, { target: 'new' }, /no power: call fix_power/],
    [{ open: ready({ 'iron-plate': 5 }), bag: { [STARTER_PACK]: 1 } }, { target: 'new' }, /holds 5 iron-plate.*take_from/],
    [{ open: ready() }, { target: 'new', cargo: { item: 'iron-plate' } }, /carries the space-platform-starter-pack alone/],
    [{ open: ready(), platforms: [mike] }, { target: 'bravo', cargo: { item: 'iron-plate' } }, /no platform called bravo.*mike/],
    [{ open: ready(), platforms: [{ ...mike, location: 'vulcanus' }] }, { target: 'mike', cargo: { item: 'iron-plate' } }, /no platform called mike is in orbit here/],
    [{ open: ready(), platforms: [mike, { ...mike, index: 2 }] }, { target: 'mike', cargo: { item: 'iron-plate' } }, /2 platforms are called mike/],
    [{ open: ready(), platforms: [mike] }, { target: 'mike' }, /the rocket is empty/],
    [{ open: ready({ [STARTER_PACK]: 1 }) }, { target: 'new' }, /buttons were not found.*clicked nothing/],
  ];
  for (const [w, o, re] of cases) {
    const { h, log } = hands(w);
    const r = await launchRocket(h, { at, ...o });
    assert.equal(r.ok, false);
    assert.equal(r.launched, false);
    assert.match(r.reason!, re);
    assert.match(r.reason!, /Next: /);
    assert.ok(!log.includes('click'), r.reason);
    assert.deepEqual(log.slice(-2), ['closeMap', 'closeGui']);
  }
});

test('a sense that throws in the middle comes back as ok false with what was put in, and the windows are closed', async () => {
  let n = 0;
  const { h, log } = hands({ bag: { 'processing-unit': 60, 'low-density-structure': 60, 'rocket-fuel': 60, [STARTER_PACK]: 1 }, open: () => { if (++n > 2) throw new Error('no character'); return silo(); } });
  const r = await launchRocket(h, { at, target: 'new' });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /broke off: no character/);
  assert.equal(r.put_in![STARTER_PACK], 1);
  assert.deepEqual(log.slice(-2), ['closeMap', 'closeGui']);
});

/** A window tree with the named dialog and n text buttons below each other (in a list when list is set). */
const treeOf = (cls: string, n: number, list = false) => parseTree({ widgets: [
  ['agui::TopContainer', 0, 0, 1280, 720, 0, 0, -1], [cls, 100, 100, 200, 300, 1, 0, 0], [list ? 'agui::ListBox' : 'agui::Frame', 100, 100, 200, 300, 2, 0, 1],
  ...Array.from({ length: n }, (_, i) => ['agui::TextButton', 110, 110 + i * 20, 100, 18, 3, i, 2]),
] }, 1);

test('the silo window, the dialog and the list are known by their classes and their number of buttons', () => {
  assert.deepEqual(siloButtons(treeOf('RocketSiloGui', 3))!.build, { x: 110, y: 130, w: 100, h: 18 });
  assert.equal(siloButtons(treeOf('RocketSiloGui', 4)), null);
  assert.equal(siloButtons(treeOf('MiningDrillGui', 3)), null);
  assert.equal(newPlatformButton(treeOf('RocketSiloGui', 3)), null);
  assert.equal(newPlatformButton(treeOf('NewSpacePlatformGui', 1))!.y, 110);
  assert.equal(destinationRows(treeOf('RocketTargetSelectionGui', 4, true))!.length, 4);
  assert.equal(destinationRows(treeOf('RocketSiloGui', 3)), null);
});

test('the map closes with the new platform dialog open: Escape first, then the map key; without the dialog only the map key', async () => {
  for (const dialog of [true, false]) {
    let open = dialog, map = true;
    const keys: string[] = [];
    const p = new Player({ raw: async () => (open ? { ok: true, widgets: [['agui::TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['NewSpacePlatformGui', 0, 0, 200, 100, 1, 0, 0], ['agui::TextButton', 10, 10, 50, 20, 2, 0, 1]] } : { ok: true, widgets: [] }) } as never, 'a');
    p.window = { w: 1280, h: 720, pxPerPt: 1 } as never;
    p.view = (async () => ({ render_mode: map ? 'chart_zoomed_in' : 'game' })) as never;
    p.tap = async (k: string) => { keys.push(k); if (k === 'toggle-menu') open = false; else if (!open) map = false; };
    assert.equal((await p.closeMap()).ok, true);
    assert.deepEqual(keys, dialog ? ['toggle-menu', 'toggle-map'] : ['toggle-map']);
  }
});

test('a stop just after the launch click says so and sends the agent to the platforms first', async () => {
  const { h } = hands({ open: () => silo({ stage: 'rocket_ready', cargo: { [STARTER_PACK]: 1 } }) });
  const tree = (cls: string, n: number) => [['agui::TopContainer', 0, 0, 1280, 720, 0, 0, -1], [cls, 100, 100, 200, 300, 1, 0, 0], ['agui::Frame', 100, 100, 200, 300, 2, 0, 1],
    ...Array.from({ length: n }, (_, i) => ['agui::TextButton', 110, 110 + i * 20, 100, 18, 3, i, 2])];
  const lua = h.bridge.raw.bind(h.bridge);
  let clicks = 0;
  h.bridge.raw = (async (q: { op: string }) => (q.op === 'lua' ? lua(q as never) : { ok: true, widgets: clicks ? tree('NewSpacePlatformGui', 1) : tree('RocketSiloGui', 3) })) as never;
  h.click = (async () => { if (++clicks === 2) throw new Cancelled('chat' as never); }) as never;
  const r = await launchRocket(h, { at, target: 'new' });
  assert.equal(clicks, 2);
  assert.match(r.reason!, /launch clicked, then stopped. Next: look at the platforms .* before launching again/);
});

test('cargo that was not asked for, or less than asked, is refused before anything goes in, also in dry_run', async () => {
  const cases: [Record<string, number>, Record<string, number>, number, RegExp][] = [
    [{ 'copper-plate': 5 }, { 'iron-plate': 100 }, 100, /silo holds 5 copper-plate, not what was asked/],
    [{ 'iron-plate': 50 }, {}, 10, /silo holds 50 iron-plate, not what was asked/],
    [{}, { 'iron-plate': 5 }, 100, /silo holds no cargo and your bag 5 iron-plate: missing 95 iron-plate/],
    [{}, {}, 0, /missing 1 iron-plate/],
  ];
  for (const [cargo, bag, count, re] of cases) for (const dryRun of [true, false]) {
    const { h, log } = hands({ platforms: [mike], bag: { ...bag, 'processing-unit': 50 }, open: () => silo({ cargo }) });
    const r = await launchRocket(h, { at, target: 'mike', cargo: { item: 'iron-plate', count }, dryRun });
    assert.equal(r.ok, false);
    assert.match(r.reason!, re);
    assert.ok(!log.some((l) => /insert|click/.test(l)), log.join());
  }
});

test('parts loaded and the rocket not ready: it returns at once with the time to come back', async () => {
  const { h, log } = hands({ bag: { 'processing-unit': 50, 'low-density-structure': 50, 'rocket-fuel': 50, [STARTER_PACK]: 1 } });
  const r = await launchRocket(h, { at, target: 'new' });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.launched, false);
  assert.match(r.line!, /^assembling, come back in about \d+ s/);
  assert.equal(log.filter((l) => l.startsWith('insert')).length, 4);
  assert.ok(!log.includes('click'));
  assert.equal(comeBack(siloState(silo({ input: { 'processing-unit': 50, 'low-density-structure': 50, 'rocket-fuel': 20 } }), RECIPE), RECIPE), 60);
});

test('short of parts: it also says to wait when inserters feed the silo', async () => {
  const r = await launchRocket(hands({ bag: { [STARTER_PACK]: 1 } }).h, { at, target: 'new' });
  assert.match(r.reason!, /bring 50 processing-unit.*or wait, the belt brings them, when inserters feed the silo/);
});

test('the starter charter lets agents load the rocket playbook', () => {
  const c = JSON.parse(readFileSync(new URL('../../../charters/starter-base-60.json', import.meta.url), 'utf8'));
  assert.ok(c.playbooks.includes('rocket-and-platform'));
});

test('a full hub is said before anything is loaded or clicked, also in dry_run; one free slot goes on', async () => {
  const stock = { 'metallic-asteroid-chunk': 23, 'carbonic-asteroid-chunk': 20, 'oxide-asteroid-chunk': 12, 'iron-plate': 4 };
  const open = () => silo({ stage: 'rocket_ready', cargo: { 'iron-plate': 5 } });
  for (const dryRun of [true, false]) {
    const { h, log } = hands({ platforms: [mike], open, bag: { 'iron-plate': 100 }, hub: { stock, free: 0, size: 59 } });
    const r = await launchRocket(h, { at, target: 'mike', cargo: { item: 'iron-plate' }, dryRun });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'the hub of mike is full (59 of 59 slots: 23 metallic-asteroid-chunk, 20 carbonic-asteroid-chunk, 12 oxide-asteroid-chunk, ...): the game lets no rocket go there. Next: free slots with orbital_drop (it sends items down to the planet, one item per call: a mixed hub needs one call per kind), then call again');
    assert.ok(log.includes('hover') && !log.some((l) => /insert|click/.test(l)), log.join());
  }
  const r = await launchRocket(hands({ platforms: [mike], open, hub: { stock, free: 1, size: 59 } }).h, { at, target: 'mike', dryRun: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.note, undefined);
});

/** A rocket ready with cargo for mike and more in the bag: everything that would be loaded or clicked is at hand. */
const toMike = { platforms: [mike], open: () => silo({ stage: 'rocket_ready', cargo: { 'iron-plate': 5 } }), bag: { 'iron-plate': 100 } };

test('an alarm during the look into the hub ends the call: interrupted, nothing inserted or clicked', async () => {
  const { h, log } = hands({ ...toMike, alarm: true });
  const r = await launchRocket(h, { at, target: 'mike', cargo: { item: 'iron-plate' } });
  assert.equal(r.ok, false);
  assert.equal(r.launched, false);
  assert.equal(r.interrupted, 'alarm');
  assert.match(r.reason!, /in danger or your side is attacked.*Next: get safe/);
  assert.ok(!log.some((l) => /insert|click/.test(l)), log.join());
});

test('another stop during the look ends the call the same way', async () => {
  const { h, log } = hands(toMike);
  h.moveMouse = async () => { throw new Cancelled('chat'); };
  const r = await launchRocket(h, { at, target: 'mike', cargo: { item: 'iron-plate' } });
  assert.equal(r.interrupted, 'chat');
  assert.ok(!log.some((l) => /insert|click/.test(l)), log.join());
});

test('a platform view that does not close after the look is a refusal that names close_map', async () => {
  const { h, log } = hands({ ...toMike, stuck: true });
  const r = await launchRocket(h, { at, target: 'mike', cargo: { item: 'iron-plate' } });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /platform view is still open.*Next: call close_map/);
  assert.ok(!log.some((l) => /insert|click/.test(l)), log.join());
});

test('the hub is looked into once per call, also when cargo goes in', async () => {
  const { h, log } = hands(toMike);
  await launchRocket(h, { at, target: 'mike', cargo: { item: 'iron-plate' } });
  assert.ok(log.some((l) => l.startsWith('insert')), log.join());
  assert.equal(log.filter((l) => l === 'hover').length, 1);
});

for (const [item, isModule] of [['speed-module', true], ['low-density-structure', false]] as const) {
  test(`${item} is clicked into a cargo slot, never transferred`, async () => {
    const cargo: { slot: number; name: string; count: number }[] = [];
    const open = () => { const o = silo({ stage: 'rocket_ready' }); o.inventories.cargo = { size: cargo.length, items: cargo }; return o; };
    const { h, log } = hands({ open, platforms: [mike], bag: { [item]: 10 } });
    const raw = h.bridge.raw.bind(h.bridge);
    h.bridge.raw = (async (q: any) => (q.code?.includes('p.stack_size') ? { ok: true, result: JSON.stringify({ module: isModule, stack: 50 }) } : raw(q))) as typeof h.bridge.raw;
    h.clearCursor = async () => ({ ok: true });
    h.putInSlot = (async (_e: unknown, role: string, slot: number, o: { item: string; n: number }) => {
      log.push(`slot ${role} ${slot} ${o.n}`);
      cargo.push({ slot, name: o.item, count: o.n });
      return { ok: true, item: o.item, count: o.n };
    }) as typeof h.putInSlot;
    const r = await launchRocket(h, { at, target: 'mike', cargo: { item, count: 4 } });
    assert.deepEqual(r.put_in, { [item]: 4 }, r.reason);
    assert.deepEqual(log.filter((l) => /insert|slot/.test(l)), ['slot cargo 1 4']);
  });
}

test('the line says what lies in the module slots', () => {
  const o = silo({ stage: 'rocket_ready' });
  o.inventories.modules = { size: 4, items: [{ slot: 1, name: 'speed-module', count: 1 }] };
  assert.match(describe(siloState(o, RECIPE)), /module slots, not cargo: 1 speed-module/);
});
