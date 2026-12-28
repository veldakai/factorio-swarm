// launch_rocket against fake hands: what is missing, what comes next, every refusal launches nothing, a failing sense ends it cleanly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { changedCargo, countParts, describe, foundsText, hubSlots, kindsOf, lacking, launchRocket, listOrder, nextStep, comeBack, planLoad, scarce, secondsLeft, siloState, STARTER_PACK, type Kind, type LaunchHands, type PartRecipe, type Platform } from '../../src/routines/launch-rocket.ts';
import { siloAuto } from '../../src/routines/silo-auto.ts';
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
  assert.match(describe(siloState(silo({ stage: 'rocket_ready', cargo: { [STARTER_PACK]: 1 } }), RECIPE)), /^ready: launch now, .* with 1 space-platform-starter-pack in it; 0 of 50 parts made for the next rocket$/);
});

test('the first words say whether a finished rocket stands there; its counter is never told as its own', () => {
  const text = (o: Parameters<typeof silo>[0]) => describe(siloState(silo({ parts: 29, ...o }), RECIPE));
  assert.equal(text({ stage: 'rocket_ready', cargo: { 'firearm-magazine': 100 } }), 'ready: launch now, a finished rocket stands in the silo with 100 firearm-magazine in it; 29 of 50 parts made for the next rocket');
  assert.equal(text({ stage: 'rocket_ready' }), 'a finished rocket stands in the silo, empty: load it and launch; 29 of 50 parts made for the next rocket');
  assert.match(text({ stage: 'rocket_rising', cargo: { pipe: 1 } }), /^the rocket is built and being raised \(about 15 s\); cargo: 1 pipe; 29 of 50 parts made for the next rocket$/);
  assert.match(text({}), /^no finished rocket stands in the silo yet; no cargo; 29 of 50 rocket parts made; still to put in: 21 processing-unit/);
});

test('the rate comes from the counter over the last minutes, over a finished rocket too; too short or too old says nothing', () => {
  const s = siloState(silo({ parts: 10 }), RECIPE), at = (...l: [number, number][]) => l.reduce((seen, [tick, parts]) => countParts(seen, tick, parts, 50), [] as ReturnType<typeof countParts>);
  assert.equal(secondsLeft(s, at([0, 5], [3600, 10]), RECIPE), 495); // 5 a minute: 40 parts in 480 s, and 15 s to raise it
  assert.equal(secondsLeft(s, at([0, 45], [3600, 0], [7200, 10]), RECIPE), 335);
  assert.equal(secondsLeft(s, at([0, 5], [1799, 10]), RECIPE), undefined);
  assert.equal(secondsLeft(s, at([0, 5], [1800, 10]), RECIPE), 255);
  assert.equal(secondsLeft(s, at([0, 10], [3600, 10]), RECIPE), undefined);
  assert.equal(at([0, 5], [36_001, 10]).length, 1); // seen too long ago
  assert.equal(at([9000, 5], [10, 10]).length, 1); // another game
  assert.equal(secondsLeft(siloState(silo({ stage: 'rocket_ready' }), RECIPE), [], RECIPE), 0);
  assert.equal(scarce(siloState(silo({ parts: 40, input: { 'processing-unit': 1, 'low-density-structure': 3, 'rocket-fuel': 20 } }), RECIPE), RECIPE), 'processing-unit (1 in the silo, 9 still to come)');
});

test('lacking is what the bag does not cover, nothing at the exact number', () => {
  assert.deepEqual(lacking({ a: 5, b: 5 }, { a: 5, b: 4 }), { b: 1 });
});

test('the next step names what to bring, the pack, the platforms and the power', () => {
  const s = siloState(silo({ parts: 40 }), RECIPE);
  assert.match(nextStep(s, { 'processing-unit': 10, 'low-density-structure': 10, 'rocket-fuel': 4 }, 'new', []), /^bring 6 rocket-fuel, or wait, the belt brings them, when inserters feed the silo; make one space-platform-starter-pack/);
  const ready = siloState(silo({ stage: 'rocket_ready' }), RECIPE);
  assert.equal(nextStep(ready, { [STARTER_PACK]: 1 }, 'new', []), 'launch now: call launch_rocket with the same inputs and dry_run false');
  assert.equal(nextStep(ready, {}, 'mike', [mike], false), 'name the cargo');
  assert.equal(nextStep(siloState(silo({ stage: 'rocket_ready', cargo: { pipe: 1 } }), RECIPE), {}, 'mike', [mike], false), 'launch now: call launch_rocket with the same inputs and dry_run false');
  assert.match(nextStep(ready, {}, 'bravo', [mike]), /in orbit here: mike/);
  assert.match(nextStep(ready, {}, 'bravo', []), /target new makes the first/);
  assert.match(nextStep({ ...s, status: 'no_power' }, {}, 'new', []), /fix_power/);
});

test('the destination list goes by letter, capitals alike', () => assert.deepEqual(listOrder(['zulu', 'i like trains', 'mike', 'Alpha']), ['Alpha', 'i like trains', 'mike', 'zulu']));

/** Hands with a silo that never changes by itself; log holds every act. */
function hands(o: { tick?: () => number; things?: unknown[]; open?: () => Opened; bag?: Record<string, number>; platforms?: Platform[]; none?: boolean; hub?: { stock: Record<string, number>; free: number; size: number }; alarm?: boolean; stuck?: boolean; pads?: unknown[] } = {}) {
  // What the look into a platform's hub reads, by its Lua.
  const reply = (code: string): unknown => {
    if (code.includes('return tostring(game.tick)')) return o.tick?.() ?? 0;
    if (code.includes('physical_position')) return { health: 300, alerts: o.alarm ? [{ key: 'hit', d: 0, fresh: true, tick: 0 }] : [], now: 0 };
    if (code.includes('cargo-landing-pad')) return o.pads ?? [];
    if (code.includes('cursor_ghost')) return { surface: 'platform-1', opened: 0, mode: 3, zoom: 1, tick: 1 };
    if (code.includes('q.surface.name')) return { name: 'platform-1' };
    if (code.includes('hub_main')) return o.hub ?? { stock: {}, free: 59, size: 59 };
    if (code.includes('tileGhosts')) return { surface: 'platform-1', hub: { x: 0, y: 0 }, tiles: [[0, 0]], tileGhosts: [], things: o.things ?? [] };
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
    assert.equal(r.reason, 'a finished rocket stands in the silo with 5 iron-plate in it. the hub of mike is full (59 of 59 slots: 23 metallic-asteroid-chunk, 20 carbonic-asteroid-chunk, 12 oxide-asteroid-chunk, ...): the game lets no rocket go there. Next: free slots with orbital_drop (it sends items down to the planet, one item per call: a mixed hub needs one call per kind), then call again');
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

const TON = 1_000_000;
const KINDS: Record<string, Kind> = {
  'speed-module': { module: true, stack: 50, weight: 20_000, lift: TON }, pipe: { stack: 100, weight: 5000, lift: TON },
  'iron-plate': { stack: 100, weight: 1000, lift: TON }, 'processing-unit': { stack: 100, weight: 3333.3333282470703, lift: TON },
  'space-platform-foundation': { stack: 100, weight: 20_000, lift: TON },
};
/** A silo whose rocket really holds what is loaded; its launch buttons are not there, so a full call ends just before the launch. */
function loading(o: { pads?: unknown[]; bag: Record<string, number>; cargo?: Record<string, number>; hub?: { stock: Record<string, number>; free: number; size: number }; parts?: boolean; gone?: (item: string) => boolean }) {
  const cargo = { ...o.cargo }, bag = { ...o.bag };
  const { h, log } = hands({ platforms: [mike], bag, hub: o.hub, pads: o.pads, open: () => { const w = silo(o.parts ? {} : { stage: 'rocket_ready', cargo }); w.inventories.cargo = inv(cargo); return w; } });
  const raw = h.bridge.raw.bind(h.bridge);
  h.bridge.raw = (async (q: any) => {
    const item = q.code?.includes('p.stack_size') && Object.keys(KINDS).concat('unobtainium').find((n) => q.code.includes(n));
    return item ? { ok: true, result: JSON.stringify(KINDS[item] ?? { unknown: true, stack: 1, weight: 0, lift: TON }) } : raw(q);
  }) as typeof h.bridge.raw;
  const move = (item: string, n: number) => { if (o.gone?.(item)) return 0; const k = Math.min(n, bag[item] ?? 0); bag[item] -= k; cargo[item] = (cargo[item] ?? 0) + k; return k; };
  h.self = (async () => ({ inventory: Object.entries(bag).filter(([, k]) => k > 0).map(([name, count]) => ({ name, count })) })) as never;
  h.clearCursor = async () => ({ ok: true });
  h.insertInto = (async (_e: unknown, item: string, n: number) => { log.push(`insert ${n} ${item}`); const moved = move(item, n); return moved ? { ok: true, moved } : { ok: false, reason: 'nothing moved', moved }; }) as never;
  h.putInSlot = (async (_e: unknown, _r: string, _s: number, p: { item: string; n: number }) => { log.push(`slot ${p.n} ${p.item}`); return { ok: true, item: p.item, count: move(p.item, p.n) }; }) as never;
  return { h, cargo, acts: () => log.filter((l) => /^(insert|slot|click)/.test(l)) };
}
const LIST = [{ item: 'pipe', count: 100 }, { item: 'speed-module', count: 4 }];

test('several kinds: each goes in its own way, modules first, exactly the counts of the list', async () => {
  const { h, cargo, acts } = loading({ bag: { pipe: 120, 'speed-module': 6 } });
  const r = await launchRocket(h, { at, target: 'mike', cargo: LIST });
  assert.deepEqual(acts(), ['slot 4 speed-module', 'insert 100 pipe'], r.reason);
  assert.deepEqual(cargo, { 'speed-module': 4, pipe: 100 });
  assert.deepEqual(r.load, { items: { pipe: 100, 'speed-module': 4 }, kg: 580, lifts_kg: 1000, slots: 2 });
  assert.match(r.reason!, /launch buttons were not found/); // all aboard: it went on to the launch
});

test('what is in the rocket counts: the same call goes on with the kind that is open, and loads nothing when all is in', async () => {
  const part = loading({ bag: { pipe: 120, 'speed-module': 2 }, cargo: { 'speed-module': 4 } });
  await launchRocket(part.h, { at, target: 'mike', cargo: LIST });
  assert.deepEqual(part.acts(), ['insert 100 pipe']);
  const all = loading({ bag: {}, cargo: { 'speed-module': 4, pipe: 100 } });
  assert.match((await launchRocket(all.h, { at, target: 'mike', cargo: LIST })).reason!, /launch buttons were not found/);
  assert.deepEqual(all.acts(), []);
});

test('a stop after the first kind says what is in; the next call does the rest', async () => {
  const w = loading({ bag: { pipe: 120, 'speed-module': 6 } });
  const insert = w.h.insertInto;
  w.h.insertInto = (async () => ({ ok: false, reason: 'stopped: chat; moved 0', interrupted: 'chat', moved: 0 })) as never;
  const r = await launchRocket(w.h, { at, target: 'mike', cargo: LIST });
  assert.equal(r.interrupted, 'chat');
  assert.deepEqual(r.put_in, { 'speed-module': 4 });
  assert.match(r.reason!, /Some of the cargo may be in the rocket. Next: call again with the same cargo/);
  assert.equal(r.line, undefined);
  w.h.insertInto = insert;
  await launchRocket(w.h, { at, target: 'mike', cargo: LIST });
  assert.deepEqual(w.cargo, { 'speed-module': 4, pipe: 100 });
});

test('refused before anything moves, also in dry_run: too heavy, other cargo, too few, an unknown item, a hub without room', async () => {
  const cases: [Parameters<typeof loading>[0], { item: string; count?: number }[], RegExp][] = [
    [{ bag: { pipe: 300, 'speed-module': 10 } }, [{ item: 'speed-module', count: 10 }, { item: 'pipe', count: 300 }], /weighs 1700 kg .* one rocket lifts 1000 kg: nothing was loaded. In the order of your list it takes 10 of 10 speed-module, 160 of 300 pipe. Next: /],
    [{ bag: { pipe: 200, 'speed-module': 10 } }, [{ item: 'pipe', count: 200 }, { item: 'speed-module' }], /fill the rocket: no room for speed-module.*200 of 200 pipe, 0 of 10 speed-module/],
    [{ bag: { pipe: 200 }, cargo: { 'iron-plate': 7, 'speed-module': 5 } }, LIST, /holds 7 iron-plate, 5 speed-module, not what was asked.*7 iron-plate not on the list, 1 speed-module too many. Next: take that out/],
    [{ bag: { pipe: 60 }, cargo: { pipe: 30 } }, LIST, /holds 30 pipe and your bag 60 pipe, 0 speed-module: missing 10 pipe, 4 speed-module. Next: /],
    [{ bag: { pipe: 100 } }, [{ item: 'pipe', count: 1 }, { item: 'unobtainium', count: 1 }], /no item called unobtainium/],
    [{ bag: { pipe: 100, 'speed-module': 4 }, hub: { stock: { crusher: 1 }, free: 1, size: 59 } }, LIST, /has 1 free slot and 100 pipe, 4 speed-module takes 2: the game lets a rocket go only when all of it fits. Next: /],
    [{ bag: {}, cargo: { pipe: 100, 'speed-module': 4 }, hub: { stock: {}, free: 1, size: 59 } }, [], /has 1 free slot and 100 pipe, 4 speed-module takes 2/],
  ];
  for (const [w, cargo, re] of cases) for (const dryRun of [true, false]) {
    const { h, acts } = loading(w);
    const r = await launchRocket(h, { at, target: 'mike', cargo, dryRun });
    assert.equal(r.ok, false);
    assert.match(r.reason!, re);
    assert.deepEqual(acts(), []);
  }
});

test('a kind without a count that no longer fits is refused although the rocket is not quite full', async () => {
  for (const dryRun of [true, false]) {
    const { h, acts } = loading({ bag: { pipe: 198, 'speed-module': 5 } });
    const r = await launchRocket(h, { at, target: 'mike', cargo: [{ item: 'pipe', count: 198 }, { item: 'speed-module', count: 0 }], dryRun });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /no room for speed-module: nothing was loaded/);
    assert.deepEqual(acts(), []);
  }
});

test('several kinds written as one text: the refusal shows the list form', async () => {
  const { h, acts } = loading({ bag: { pipe: 100 } });
  const r = await launchRocket(h, { at, target: 'mike', cargo: { item: 'unobtainium:100, gizmo:4' } });
  assert.match(r.reason!, /no item called unobtainium.*as a list, \[\{"item": "speed-module", "count": 4\}/);
  assert.deepEqual(acts(), []);
});

test('a stop while the hand is emptied after a slot click: what went in is still counted', async () => {
  const { h } = loading({ bag: { pipe: 120, 'speed-module': 6 } });
  h.clearCursor = async () => { throw new Cancelled('chat'); };
  const r = await launchRocket(h, { at, target: 'mike', cargo: LIST });
  assert.equal(r.interrupted, 'chat');
  assert.deepEqual(r.put_in, { 'speed-module': 4 });
});

test('dry_run says the weight and the cargo slots of the list', async () => {
  const { h, acts } = loading({ bag: { pipe: 120, 'speed-module': 6 } });
  const r = await launchRocket(h, { at, target: 'mike', cargo: LIST, dryRun: true });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /the cargo asked for: 100 pipe, 4 speed-module, 580 of 1000 kg, 2 cargo slots$/);
  assert.deepEqual(acts(), []);
});

test('a kind that does not go in keeps the rocket here', async () => {
  const { h, acts } = loading({ bag: { pipe: 120, 'speed-module': 6 }, gone: (item) => item === 'pipe' });
  const r = await launchRocket(h, { at, target: 'mike', cargo: LIST });
  assert.equal(r.launched, false);
  assert.match(r.reason!, /not launched. Next: only 0 of 100 pipe are in the rocket \(nothing moved\): call again with the same cargo/);
  assert.ok(!acts().includes('click'));
});

test('one kind alone is cut to what a rocket lifts, with a note', async () => {
  const { h, cargo } = loading({ bag: { 'space-platform-foundation': 80 } });
  const r = await launchRocket(h, { at, target: 'mike', cargo: { item: 'space-platform-foundation', count: 60 } });
  assert.deepEqual(cargo, { 'space-platform-foundation': 50 });
  assert.equal(r.note, 'one rocket lifts 50 space-platform-foundation, not 60: the rest needs another rocket');
});

test('the load: exactly a ton goes, a piece more does not; no count shares the room left and keeps the parts the rocket needs', () => {
  const s = siloState(silo({ stage: 'rocket_ready' }), RECIPE), plan = (list: { item: string; count?: number }[], bag: Record<string, number>, st = s) => planLoad(st, bag, kindsOf(list), KINDS);
  assert.equal(plan([{ item: 'pipe', count: 100 }, { item: 'speed-module', count: 25 }], {}).heavy, undefined);
  assert.match(plan([{ item: 'pipe', count: 101 }, { item: 'speed-module', count: 25 }], {}).heavy!, /weighs 1005 kg/);
  assert.equal(plan([{ item: 'processing-unit' }], { 'processing-unit': 400 }).items['processing-unit'], 300);
  assert.deepEqual(plan([{ item: 'pipe' }, { item: 'speed-module', count: 40 }], { pipe: 90, 'speed-module': 40 }).items, { pipe: 40, 'speed-module': 40 });
  assert.deepEqual(plan([{ item: 'processing-unit' }], { 'processing-unit': 60 }, siloState(silo(), RECIPE)).items, { 'processing-unit': 10 });
  assert.deepEqual(kindsOf([{ item: 'pipe', count: 5 }, { item: 'pipe', count: 6 }, { item: 'a' }, { item: 'a', count: 3 }]), [{ item: 'pipe', count: 11 }, { item: 'a', count: 0 }]);
});

test('hub slots: what tops up a stack takes none, one piece more takes one', () => {
  assert.equal(hubSlots({ 'iron-plate': 20 }, { 'iron-plate': 80 }, KINDS), 0);
  assert.equal(hubSlots({ 'iron-plate': 21 }, { 'iron-plate': 80 }, KINDS), 1);
  assert.equal(hubSlots({ 'iron-plate': 100, pipe: 1 }, { 'iron-plate': 200 }, KINDS), 2);
});

/** A silo that makes a part every `every` seconds from what inserters bring, on a clock that only the wait moves. x: a place of its own, the counts are kept by silo. */
function feeding(t: { mock: { timers: { enable(o: object): void; setTime(ms: number): void } } }, x: number, o: { parts: number; every: number; stop?: number }) {
  let ms = 1_000_000;
  t.mock.timers.enable({ apis: ['Date'], now: ms });
  const start = ms, made = () => o.parts + Math.floor((ms - start) / 1000 / o.every);
  const w = hands({ platforms: [mike], bag: { 'firearm-magazine': 100 }, tick: () => Math.round((ms - start) * 60 / 1000) + 100, open: () => {
    const n = made(), loaded: Record<string, number> = w.log.some((l) => l.endsWith('firearm-magazine')) ? { 'firearm-magazine': 100 } : {};
    return n >= 50 ? silo({ parts: n - 50, stage: 'rocket_ready', status: 'waiting_to_launch_rocket', cargo: loaded }) : silo({ parts: n, cargo: loaded, input: { 'low-density-structure': 3, 'rocket-fuel': 3 } });
  } });
  w.h.nearby = (async () => [{ name: 'rocket-silo', position: { x, y: 0.5 }, reachable: true }]) as never;
  let polls = 0;
  w.h.until = (async (read: () => Promise<unknown>, pred: (v: unknown) => boolean, limit = 0, every = 50) => {
    for (const end = ms + limit; ;) {
      const value = await read();
      if (pred(value)) return { held: true, value };
      if (ms > end) return { held: false, value };
      if (every >= 1000 && ++polls === o.stop) throw new Cancelled('alarm');
      t.mock.timers.setTime(ms += every);
    }
  }) as never;
  return { ...w, passed: () => (ms - start) / 1000 };
}
const MAGS = { target: 'mike', cargo: { item: 'firearm-magazine', count: 100 } };

test('a wait at the silo: the cargo goes in first, the rocket is launched as soon as it is up', async (t) => {
  const w = feeding(t as never, 101, { parts: 45, every: 10 }), r = await launchRocket(w.h, { at, ...MAGS, waitSeconds: 120 });
  assert.equal(w.log.filter((l) => l.startsWith('insert')).join(), 'insert 100 firearm-magazine');
  assert.ok(w.passed() >= 50 && w.passed() <= 60, String(w.passed()));
  assert.match(r.reason!, /^a finished rocket stands in the silo with 100 firearm-magazine in it\. the launch buttons were not found/); // it went on to the launch
  assert.ok(r.waited_seconds! >= 49);
});

test('a wait that would take longer than its limit ends as soon as the pace is known: minutes and the part it waits for, no failure', async (t) => {
  const w = feeding(t as never, 102, { parts: 2, every: 10 }), r = await launchRocket(w.h, { at, ...MAGS, waitSeconds: 300 });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.launched, false);
  assert.ok(w.passed() < 60, String(w.passed()));
  assert.match(r.line!, /^assembling, come back in about \d+ minutes \(at the rate of the last minutes; it waits for processing-unit \(0 in the silo, 4\d still to come\)\): no finished rocket stands in the silo yet; cargo: 100 firearm-magazine; /);
  // The next call knows the pace at once, without a wait too.
  const again = await launchRocket(w.h, { at, ...MAGS, waitSeconds: 0 });
  assert.equal(again.ok, true, again.reason);
  assert.match(again.line!, /^assembling, come back in about \d+ minutes/);
  assert.match((await launchRocket(w.h, { at, ...MAGS, dryRun: true })).line!, /finished in about \d+ minutes, it waits for processing-unit/);
});

test('a silo that makes nothing is watched for a minute, then named with what to bring', async (t) => {
  const w = feeding(t as never, 103, { parts: 29, every: 1e9 }), r = await launchRocket(w.h, { at, ...MAGS, waitSeconds: 300 });
  assert.equal(r.ok, false);
  assert.ok(w.passed() >= 60 && w.passed() < 70, String(w.passed()));
  assert.match(r.reason!, /^not launched, no finished rocket stands in the silo yet; .*29 of 50 rocket parts made.*bring 21 processing-unit/);
});

/** A rocket that is up after 50 s of waiting, in a window with its launch buttons; from second 20 on the world is another one. */
function changing(t: Parameters<typeof feeding>[0], x: number, then: { platforms?: Platform[]; cargo?: Record<string, number> }) {
  const w = feeding(t, x, { parts: 45, every: 10 }), raw = w.h.bridge.raw.bind(w.h.bridge), open = w.h.openEntity as unknown as () => Promise<{ opened: Opened }>;
  w.h.bridge.raw = (async (q: { op: string; code?: string }) => (q.op !== 'lua' ? { ok: true, widgets: [['agui::TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['RocketSiloGui', 100, 100, 200, 300, 1, 0, 0], ['agui::Frame', 100, 100, 200, 300, 2, 0, 1],
    ...[0, 1, 2].map((i) => ['agui::TextButton', 110, 110 + i * 20, 100, 18, 3, i, 2])] }
    : then.platforms && w.passed() >= 20 && q.code!.includes('force.platforms') && !q.code!.includes('q.surface.name') ? { ok: true, result: JSON.stringify({ here: 'nauvis', list: then.platforms }) } : raw(q as never))) as never;
  w.h.openEntity = (async () => { const r = await open(); if (then.cargo && w.passed() >= 20) r.opened.inventories.cargo = inv(then.cargo); return r; }) as never;
  return w;
}
const zulu: Platform = { ...mike, index: 2, name: 'zulu' };

test('the wait is over and the world as it was: Deliver cargo is clicked', async (t) => {
  const w = changing(t as never, 110, {}), r = await launchRocket(w.h, { at, ...MAGS, waitSeconds: 120 });
  assert.ok(w.log.includes('click'), r.reason);
  assert.match(r.reason!, /the list of destinations shows 0 rows/);
});

for (const [what, x, then, why] of [
  ['the target leaves and another platform arrives', 111, { platforms: [{ ...mike, location: null }, zulu] }, /the platforms in orbit have changed, clicked nothing: no platform called mike is in orbit here. Next: name a platform in orbit here: zulu/],
  ['a second platform of that name arrives', 112, { platforms: [mike, { ...zulu, name: 'mike' }] }, /clicked nothing: 2 platforms are called mike/],
  ['the cargo is swapped', 113, { cargo: { 'iron-plate': 100 } }, /the rocket holds 100 iron-plate, not 100 firearm-magazine as planned: clicked nothing. Next: /],
  ['the cargo is partly removed', 114, { cargo: { 'firearm-magazine': 99 } }, /the rocket holds 99 firearm-magazine, not 100 firearm-magazine as planned: clicked nothing. Next: /],
] as const) {
  test(`during the wait ${what}: nothing is clicked, nothing launched`, async (t) => {
    const w = changing(t as never, x, then as never), r = await launchRocket(w.h, { at, ...MAGS, waitSeconds: 120 });
    assert.ok(w.passed() >= 50, String(w.passed()));
    assert.deepEqual([r.ok, r.launched, w.log.filter((l) => l === 'click')], [false, false, []]);
    assert.match(r.reason!, why);
    if ('platforms' in then) assert.deepEqual(r.platforms!.map((p) => p.name), then.platforms.map((p) => p.name));
  });
}

test('empty cargo sends what the rocket held before the wait and nothing else; a new platform takes exactly one pack', async (t) => {
  const w = changing(t as never, 115, {}), open = w.h.openEntity as unknown as () => Promise<{ opened: Opened }>;
  w.h.openEntity = (async () => { const r = await open(); r.opened.inventories.cargo = inv(w.passed() >= 20 ? { pipe: 5, coal: 1 } : { pipe: 5 }); return r; }) as never;
  const r = await launchRocket(w.h, { at, target: 'mike', waitSeconds: 120 });
  assert.match(r.reason!, /the rocket holds 5 pipe, 1 coal, not 5 pipe as planned/);
  assert.ok(!w.log.includes('click'));
  const two = hands({ open: () => silo({ stage: 'rocket_ready', cargo: { [STARTER_PACK]: 2 } }) });
  assert.match((await launchRocket(two.h, { at, target: 'new' })).reason!, /holds 2 space-platform-starter-pack, not 1 space-platform-starter-pack as planned/);
  assert.equal(changedCargo({ pipe: 5 }, { pipe: 5, coal: 0 }), null); // a kind the plan found no room or no piece for
  assert.match(changedCargo({ pipe: 6 }, { pipe: 5 })!, /holds 6 pipe, not 5 pipe/);
});

test('20 parts made by hand feeding, then nothing: the rate holds for less than a minute, and every answer names what to bring', async () => {
  let second = 0, parts = 0;
  const { h } = hands({ platforms: [mike], bag: {}, tick: () => 1000 + second * 60, open: () => silo({ parts, cargo: { pipe: 5 } }) });
  h.nearby = (async () => [{ name: 'rocket-silo', position: { x: 120, y: 0.5 }, reachable: true }]) as never;
  const call = (s: number) => { second = s; return launchRocket(h, { at, target: 'mike' }); };
  await call(-60);
  parts = 20;
  for (const s of [0, 59]) {
    const r = await call(s);
    assert.equal(r.ok, true, r.reason);
    assert.match(r.next!, /bring 30 processing-unit, 30 low-density-structure, 30 rocket-fuel, unless inserters feed the silo/);
    assert.doesNotMatch(r.next!, /by itself/);
  }
  for (const s of [60, 300, 590]) {
    const r = await call(s);
    assert.equal(r.ok, false, String(s));
    assert.match(r.reason!, /^not launched, .*20 of 50 rocket parts made.*bring 30 processing-unit, 30 low-density-structure, 30 rocket-fuel/);
    assert.doesNotMatch(JSON.stringify(r), /by itself|come back in/);
  }
});

test('an attack ends the wait: nothing is clicked, and the same call goes on', async (t) => {
  const w = feeding(t as never, 104, { parts: 40, every: 10, stop: 5 }), r = await launchRocket(w.h, { at, ...MAGS, waitSeconds: 300 });
  assert.deepEqual([r.ok, r.launched, r.interrupted], [false, false, 'alarm']);
  assert.match(r.reason!, /while you stood by for the rocket \(no finished rocket .*cargo: 100 firearm-magazine.*\)\. Next: the same call goes on$/);
  assert.ok(!w.log.includes('click'));
});

test('target new in a dry run: the first words say that it would found another platform, and name those that exist', async () => {
  const two = [mike, { ...mike, index: 2, name: 'Ramon', location: null }], w = { bag: { [STARTER_PACK]: 1 }, open: () => silo({ stage: 'rocket_ready' }) };
  const r = await launchRocket(hands({ ...w, platforms: two }).h, { at, target: 'new', dryRun: true });
  assert.match(r.line!, /^target new would found ANOTHER platform; you have mike \(nauvis\), Ramon \(on its way\): .*a finished rocket stands in the silo, empty/);
  assert.deepEqual(Object.keys(r).slice(0, 2), ['ok', 'line']);
  assert.match(foundsText([]), /your first platform/);
});

test('an answer beside a finished rocket calls the counter the next one\'s', async () => {
  const open = (stage: string) => () => silo({ parts: 29, stage, cargo: { 'iron-plate': 5 } });
  const ready = (await launchRocket(hands({ platforms: [mike], open: open('rocket_ready') }).h, { at, target: 'mike', dryRun: true })).silo!;
  assert.deepEqual([ready.next_rocket_parts, 'parts' in ready, 'parts_needed' in ready], ['29 of 50', false, false]);
  const made = (await launchRocket(hands({ platforms: [mike], open: open('building_rocket') }).h, { at, target: 'mike', dryRun: true })).silo!;
  assert.deepEqual([made.next_rocket_parts, made.parts, made.parts_needed], [undefined, 29, 50]);
});

test('magazines for a ship that makes them from plates: the answer names the better cargo; for another ship or cargo it does not', async () => {
  const things = [{ name: 'space-platform-hub', ghost: false, x: 0, y: 0, dir: 0, w: 8, h: 8 }, { name: 'inserter', ghost: false, x: 4.5, y: 1.5, dir: 12, w: 1, h: 1 }, { name: 'assembling-machine-2', ghost: false, x: 6.5, y: 2.5, dir: 0, w: 3, h: 3, recipe: 'firearm-magazine' }];
  const ask = (more: object, item = 'firearm-magazine') => launchRocket(hands({ platforms: [mike], bag: { [item]: 100 }, open: () => silo({ stage: 'rocket_ready' }), ...more }).h, { at, target: 'mike', cargo: { item }, dryRun: true });
  assert.match((await ask({ things })).advice!, /^mike makes magazines itself .*1000 iron-plate becomes 250 firearm-magazine on board, one of magazines brings 100/);
  assert.equal((await ask({})).advice, undefined);
  assert.equal((await ask({ things }, 'pipe')).advice, undefined);
});

test('a rocket that leaves fewer than 5 free slots in the hub is warned of, by a look and by the launch; exactly 5 say nothing', async () => {
  const hub = (free: number) => ({ stock: { 'iron-plate': 4000, crusher: 30 }, free, size: 59 });
  for (const dryRun of [true, false]) {
    const say = async (free: number) => { const r = await launchRocket(loading({ bag: { pipe: 100, 'speed-module': 4 }, hub: hub(free) }).h, { at, target: 'mike', cargo: LIST, dryRun }); assert.equal(r.load?.slots, 2, r.reason); return r.warning; };
    assert.equal(await say(7), undefined);
    assert.match((await say(6))!, /^with this cargo the hub has 4 free slots: when none is left no firearm-magazine fits in and the guns run dry; the largest stock no flight needs is 30 crusher/);
    assert.match((await say(3))!, /has 1 free slot: /);
  }
});

test('a full hub: no magazine fits in; a damaged thruster is named with the repair packs to send, also when they are the cargo', async () => {
  const hurt = [{ name: 'thruster', ghost: false, x: 0, y: 8.5, dir: 0, w: 4, h: 5, health: 0.331 }], stock = { 'plastic-bar': 1800, 'electronic-circuit': 3400, 'iron-plate': 700 };
  const full = await launchRocket(hands({ ...toMike, things: hurt, hub: { stock, free: 0, size: 59 } }).h, { at, target: 'mike', cargo: { item: 'iron-plate' } });
  assert.equal(full.ok, false);
  assert.match(full.warning!, /^damage: thruster at 33 percent, without a thruster the ship cannot fly\. The hub repairs .* it holds none, send 20 to 50 with the next rocket \(launch_rocket\)\. hub full \(59 of 59 slots\), no firearm-magazine fits in: .* is 3400 electronic-circuit/);
  for (const [cargo, hub] of [[[{ item: 'repair-pack', count: 20 }], {}], [[], { 'repair-pack': 1 }]] as const) {
    const r = await launchRocket(hands({ ...toMike, things: hurt, bag: { 'repair-pack': 20 }, hub: { stock: hub, free: 50, size: 59 } }).h, { at, target: 'mike', cargo: [...cargo], dryRun: true });
    assert.match(r.warning!, /with repair-pack in it, about 12 health a second, one part after the other$/);
  }
});

const PAD_ASKS = { x: 10, y: -4, item: 'pipe', count: 3000, has: 12 };
const PIPES = { at, target: 'mike', cargo: { item: 'pipe', count: 100 } };

test('the pad below asks for the cargo: not launched, nothing loaded, the way out named; the same call again goes through', async () => {
  const t = loading({ bag: { pipe: 200 }, pads: [PAD_ASKS] });
  const dry = await launchRocket(t.h, { ...PIPES, dryRun: true });
  assert.match(dry.warning!, /at 10, -4 on nauvis asks for 3000 pipe/);
  const r = await launchRocket(t.h, PIPES);
  assert.equal(r.launched, false);
  assert.match(r.reason!, /not launched, nothing was loaded: .*asks for 3000 pipe \(holds 12\).*pad_request x 10, y -4, item "pipe", count 0, then this same launch.*within 2 minutes/);
  assert.deepEqual(t.acts(), []);
  const again = await launchRocket(t.h, PIPES);
  assert.doesNotMatch(again.reason ?? '', /asks for/);
  assert.ok(t.acts().includes('insert 100 pipe'), t.acts().join());
});

test('a pad that asks for something else, and a planet without a pad, hold nothing back', async () => {
  for (const pads of [[{ ...PAD_ASKS, item: 'iron-plate' }], []]) {
    const t = loading({ bag: { pipe: 200 }, pads });
    const r = await launchRocket(t.h, PIPES);
    assert.doesNotMatch(`${r.reason} ${r.warning}`, /asks for/);
    assert.ok(t.acts().includes('insert 100 pipe'), t.acts().join());
  }
});

test('sent all the same once: a call after 2 minutes is not held while the rocket holds that cargo', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  const w = loading({ bag: { pipe: 200 }, pads: [PAD_ASKS], parts: true });
  assert.match((await launchRocket(w.h, PIPES)).reason!, /asks for/);
  await launchRocket(w.h, PIPES);
  assert.equal(w.cargo.pipe, 100);
  t.mock.timers.setTime(5_000_000 + 3 * 60_000);
  assert.doesNotMatch((await launchRocket(w.h, PIPES)).reason ?? '', /asks for/);
  delete w.cargo.pipe; // that rocket has left: the next load is asked about anew
  assert.match((await launchRocket(w.h, PIPES)).reason!, /asks for/);
});

test('a request the pad has filled holds nothing back; one short of one piece does', async () => {
  for (const [has, held] of [[3000, false], [3100, false], [2999, true]] as const) {
    const w = loading({ bag: { pipe: 200 }, pads: [{ ...PAD_ASKS, has }] });
    const r = await launchRocket(w.h, PIPES);
    assert.equal(/asks for/.test(r.reason ?? ''), held, String(has));
    assert.equal(w.acts().length === 0, held, String(has));
  }
});

/** A ready rocket with the pack in it, a silo whose box can be clicked, and a launch to a new platform that works; lost: the box does not take the last click. */
function boxed(on: boolean, o: { lost?: boolean; open?: () => Opened; hub?: boolean; unmade?: boolean } = {}) {
  const platforms: Platform[] = [], box = { on };
  const { h, log } = hands({ platforms, open: o.open ?? (() => silo({ stage: 'rocket_ready', cargo: { [STARTER_PACK]: 1 } })) });
  let shows = 'RocketSiloGui', boxClicks = 0;
  const node = (cls: string, x: number, y: number, depth: number, i: number, parent: number) => [cls, x, y, 100, 18, depth, i, parent];
  const widgets = () => [['agui::TopContainer', 0, 0, 1280, 720, 0, 0, -1], [shows, 100, 100, 200, 300, 1, 0, 0], ['agui::Frame', 100, 100, 200, 300, 2, 0, 1],
    ...(shows === 'RocketSiloGui' ? [node('agui::TextButton', 110, 110, 3, 0, 2), node('agui::TextButton', 110, 130, 3, 1, 2), node('agui::TextButton', 110, 150, 3, 2, 2),
      node('LogisticGuiSection', 110, 200, 3, 3, 2), node('agui::CheckBox', 110, 200, 4, 0, 6)] : [node('agui::TextButton', 110, 110, 3, 0, 2)])];
  const lua = h.bridge.raw.bind(h.bridge);
  h.bridge.raw = (async (q: { op: string; code?: string }) => (q.op !== 'lua' ? { ok: true, widgets: widgets() }
    : q.code!.includes('use_transitional_requests') ? { ok: true, result: JSON.stringify({ x: 0.5, y: 0.5, on: box.on, asks: {}, cargo: {}, trash: {}, covered: true, robots: 10 }) }
    : lua(q as never))) as never;
  h.click = (async (p: { x: number; y: number }) => {
    log.push('click');
    if (p.y > 190) { boxClicks++; if (!(o.lost && boxClicks > 1)) box.on = !box.on; }
    else if (shows === 'RocketSiloGui') shows = 'NewSpacePlatformGui';
    else { shows = 'RocketSiloGui'; if (!o.unmade) platforms.push({ ...mike, hub: o.hub ?? true }); }
  }) as never;
  return { h, log, box };
}

test('the box was on and silo_auto unticked it: after the launch by hand it is on again, and the answer says so', async () => {
  const { h, box } = boxed(true);
  await siloAuto(h, { at, on: false });
  assert.equal(box.on, false);
  const r = await launchRocket(h, { at, target: 'new' });
  assert.deepEqual([r.ok, r.launched, box.on], [true, true, true], r.reason);
  assert.match(r.automatic!, /^on again/);
  assert.match(r.line!, /Automatic requests of the silo are on again$/);
});

test('the box was off before: it stays off after the launch and the answer begins with OFF and the call', async () => {
  const { h, box, log } = boxed(false);
  await siloAuto(h, { at, on: false });
  const r = await launchRocket(h, { at, target: 'new' });
  assert.deepEqual([r.ok, box.on, r.automatic, log.filter((l) => l === 'click').length], [true, false, 'off', 2], r.reason);
  assert.match(r.line!, /^AUTOMATIC IS OFF on the silo at 0.5, 0.5: to turn it on call silo_auto with x 0.5, y 0.5, on "true"\. launched: /);
});

test('a restart between untick and launch: the box is not ticked, the answer begins with OFF and the call', async () => {
  const { h, box } = boxed(true);
  await siloAuto(h, { at, on: false });
  Object.assign(h, { bridge: { raw: h.bridge.raw } }); // the memory goes with the process
  const r = await launchRocket(h, { at, target: 'new' });
  assert.deepEqual([r.launched, box.on, r.automatic], [true, false, 'off']);
  assert.match(r.line!, /^AUTOMATIC IS OFF on the silo at 0.5, 0.5: to turn it on call silo_auto with x 0.5, y 0.5, on "true"/);
});

test('launched with no hub seen yet: the box is ticked again all the same', async () => {
  const { h, box } = boxed(true, { hub: false });
  await siloAuto(h, { at, on: false });
  const r = await launchRocket(h, { at, target: 'new' });
  assert.deepEqual([r.ok, r.launched, box.on], [false, true, true]);
  assert.match(r.reason!, /has no hub yet/);
  assert.match(r.line!, /Automatic requests of the silo are on again$/);
});

test('clicked and not confirmed: the box is left off and the answer says to call silo_auto', async () => {
  const { h, box } = boxed(true, { unmade: true });
  await siloAuto(h, { at, on: false });
  const r = await launchRocket(h, { at, target: 'new' });
  assert.deepEqual([r.launched, box.on, r.automatic], [false, false, 'off']);
  assert.match(r.reason!, /^AUTOMATIC IS OFF .*not confirmed.*call silo_auto with x 0.5, y 0.5, on "true"/);
  assert.doesNotMatch(r.reason!, /ticks it again/);
});

test('the box cannot be ticked again: the answer begins with OFF and the call', async () => {
  const { h, box } = boxed(true, { lost: true });
  await siloAuto(h, { at, on: false });
  const r = await launchRocket(h, { at, target: 'new' });
  assert.deepEqual([r.launched, box.on, r.automatic], [true, false, 'off']);
  assert.match(r.line!, /^AUTOMATIC IS OFF on the silo at 0.5, 0.5: call silo_auto with x 0.5, y 0.5, on "true" \(it could not be ticked here: the box did not change/);
});

test('nothing launched after silo_auto unticked it: the box is left off and the answer begins with OFF', async () => {
  const { h, box, log } = boxed(true, { open: () => silo() });
  await siloAuto(h, { at, on: false });
  const r = await launchRocket(h, { at, target: 'new' });
  assert.deepEqual([r.ok, r.launched, box.on, log.filter((l) => l === 'click').length], [false, false, false, 1]);
  assert.match(r.reason!, /^AUTOMATIC IS OFF on the silo at 0.5, 0.5 .*on "true"/);
});
