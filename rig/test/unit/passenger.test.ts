// board_platform and drop_to_planet against fake hands: every check comes before anything is put away, the texts, and a stop on the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boardPlatform, dropToPlanet, flight, platformLook, platformSight, SIGHT_MS, siloFault, wayBack, whereabouts, type Leg, type TravelHands, type Trip } from '../../src/routines/passenger.ts';
import { siloState } from '../../src/routines/launch-rocket.ts';
import { parseTree, passengerButtons, planetRows } from '../../src/layout.ts';
import { Cancelled } from '../../src/cancel.ts';
import type { Opened } from '../../src/machines.ts';

const RECIPE = [{ name: 'processing-unit', amount: 1, stack: 100 }];
const inv = (o: Record<string, number>) => ({ size: 10, items: Object.entries(o).map(([name, count], i) => ({ slot: i + 1, name, count })) });
const silo = (o: { stage?: string; parts?: number; cargo?: Record<string, number>; status?: string } = {}): Opened => ({
  name: 'rocket-silo', type: 'rocket-silo', position: { x: 0.5, y: 0.5 }, status: o.status ?? 'normal', recipe: 'rocket-part', progress: 0,
  rocket: { parts: o.parts ?? 1, parts_needed: 50, stage: o.stage ?? 'rocket_ready' }, inventories: { input: inv({}), cargo: inv(o.cargo ?? {}) },
});
const ground: Trip = { surface: 'nauvis', planet: 'nauvis', x: 1, y: 2, unlocked: true };
const aboard = (location: string | null, leg?: Leg): Trip => ({ surface: 'platform-1', planet: null, x: 0, y: 0, unlocked: true, aboard: { name: 'mike', location, ...(leg ? { leg } : {}) } });
const LEG: Leg = { from: 'nauvis', to: 'vulcanus', length: 15000, distance: 0.6, speed: 1, target: 'vulcanus', state: 'on_the_path' };

type World = { trips?: Trip[]; bag?: Record<string, number>; ammo?: Record<string, number>; trash?: Record<string, number>; open?: () => Opened; crafting?: unknown[]; silos?: unknown[]; platforms?: unknown[]; chest?: boolean; planets?: unknown; room?: number; silosThere?: number; fail?: string; /** Requests stand and personal logistics are on. */ robots?: boolean; /** The controls aboard and how many rows the list of planets has: 0 is closed, a click on the button opens it. lost: clicks without effect; filling: how many reads show one row only. */ gui?: { rows: number; lost?: number; filling?: number; /** Reads of the window that fail: the numbers of them, from 1. */ blind?: number[] } };
/** The widgets of the remote view aboard, with the list of planets when it is open. */
const view = (rows: number): unknown[][] => [['agui::TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['RemoteViewGui', 1118, 270, 150, 35, 1, 0, 0],
  ['agui::TextButton', 1118, 288, 130, 18, 2, 0, 1], ['IconButton', 1250, 288, 18, 18, 2, 1, 1], ['agui::TextButton', 1118, 270, 130, 18, 2, 2, 1], ['IconButton', 1250, 270, 18, 18, 2, 3, 1],
  ...(rows ? [['DropToPlanetSelectionGui', 1107, 400, 173, 200, 1, 1, 0], ['agui::ListBox', 1115, 410, 158, 180, 2, 0, 6], ...Array.from({ length: rows }, (_, i) => ['agui::TextButton', 1115, 410 + i * 18, 158, 18, 3, i, 7])] : [])];
/** The character window: the switch, and three trash slots. */
const OWN = [['TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['ControllerGui', 227, 96, 825, 467, 1, 0, 0], ['ItemLogisticGui', 515, 126, 250, 325, 2, 0, 1], ['agui::CheckBox', 515, 126, 76, 12, 3, 0, 2],
  ['InventoryGui', 515, 456, 250, 92, 2, 1, 1], ...[0, 1, 2].map((i) => ['InventoryGuiSlot', 515 + 25 * i, 473, 25, 25, 3, i, 4])];
function hands(o: World = {}) {
  const log: string[] = [], trips = [...(o.trips ?? [ground])], bag = { ...(o.bag ?? {}) }, ammo = { ...(o.ammo ?? {}) };
  let trash = { ...(o.trash ?? {}) }, on = !!o.robots, own = false; // own: the character window is open
  let hand: { name: string; count: number } | null = null, room = o.room ?? Infinity, looks = 0;
  const reply = (code: string): unknown => {
    if (o.fail && code.includes(o.fail)) throw new Error('the sense broke');
    if (code.includes('unlock_travel_to_space_platforms')) { return trips.length > 1 ? trips.shift()! : trips[0]; }
    if (code.includes('valid_for_read')) return Object.keys(trash).map((_, i) => i + 1);
    if (code.includes('get_requester_point')) return o.robots === undefined ? {} : { unlocked: true, on, open: own, free: 9, sections: [{ on: true, manual: true, slots: [{ slot: 1, name: 'pipe', min: 9, plain: true }] }], trash, net: { id: 1, free: 1, all: 1 } };
    if (code.includes('character_trash')) return { armour: { 'heavy-armor': 1 }, guns: { pistol: 1 }, ammo, trash };
    if (code.includes('is_space_location_unlocked')) return o.planets ?? { names: ['nauvis', 'vulcanus'], silos: o.silosThere ?? 0 };
    if (code.includes('A.silo')) return o.silos ?? [{ x: 0.5, y: 0.5 }];
    if (code.includes('force.platforms')) return { here: 'nauvis', list: o.platforms ?? [{ index: 1, name: 'mike', location: 'nauvis', state: 'paused', hub: true }, { index: 2, name: 'zulu', location: 'vulcanus', state: 'paused', hub: true }] };
    return RECIPE;
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => (q.op === 'lua' ? { ok: true, result: JSON.stringify(reply(q.code!)) } : own ? { ok: true, widgets: OWN } : o.gui?.blind?.includes(++looks) ? { ok: false, error: 'timed out' } : o.gui ? { ok: true, widgets: view(o.gui.rows && o.gui.filling ? (o.gui.filling--, 1) : o.gui.rows) } : { ok: false, error: 'unknown op' }) },
    self: async () => ({ inventory: Object.entries(bag).map(([name, count]) => ({ name, count })), crafting: o.crafting ?? [], cursor: hand }),
    nearby: async (_r: number, q: { names?: string[] }) => (q.names ? [{ name: 'rocket-silo', position: { x: 0.5, y: 0.5 }, reachable: true }] : o.chest === false ? [] : [{ name: 'steel-chest', position: { x: 5.5, y: 5.5 }, reachable: true }]),
    walkTo: async () => ({ ok: true }), openMap: async () => ({ ok: true }), closeMap: async () => { log.push('closeMap'); return { ok: true }; }, closeGui: async () => { own = false; return { ok: true }; }, openInventory: async () => { own = true; return { ok: true }; },
    openEntity: async () => { log.push('open'); return { ok: true, opened: (o.open ?? silo)() }; },
    insertInto: async (_e: unknown, item: string, n: number) => { const k = Math.min(n, room); room -= k; bag[item] -= k; if (!bag[item]) delete bag[item]; log.push(`put ${k} ${item}`); return k ? { ok: true, moved: k, ...(k < n ? { why: 'the steel-chest is full' } : {}) } : { ok: false, moved: 0, reason: 'the steel-chest is full' }; },
    takeFromAmmoSlot: async (item: string) => { hand = { name: item, count: ammo[item] }; delete ammo[item]; return { ok: true, count: hand.count }; },
    select: async () => ({ ok: true, at: { x: 0, y: 0 }, screen: { x: 0, y: 0 } }), aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }),
    ctrlClick: async () => { if (own) { const [n, k] = Object.entries(trash)[0]; log.push(`trash ${k} ${n}`); bag[n] = k; delete trash[n]; return; } log.push(`hand ${hand!.count} ${hand!.name}`); hand = null; }, clearCursor: async () => { hand = null; return { ok: true }; },
    click: async (p: { x: number; y: number }) => { if (own) { on = !on; log.push(`switch ${on ? 'on' : 'off'}`); return; } log.push(`click ${Math.round(p.x)},${Math.round(p.y)}`); if (o.gui?.lost) o.gui.lost--; else if (o.gui && !o.gui.rows) o.gui.rows = 2; },
    until: async (read: () => Promise<unknown>, pred: (v: unknown) => boolean) => { let value = await read(); for (let i = 0; i < 5 && !pred(value); i++) value = await read(); return { held: pred(value), value }; },
  };
  return { h: h as unknown as TravelHands, log, bag };
}
const chest = { x: 5.5, y: 5.5 };
const board = (o: World, platform = 'mike', dryRun = false) => { const f = hands(o); return boardPlatform(f.h, { platform, chest, dryRun }).then((r) => ({ r, ...f })); };

test('every refusal before boarding names the next step and puts nothing away', async () => {
  const bag = { coal: 5 };
  const cases: [World, string, RegExp][] = [
    [{ trips: [{ ...ground, unlocked: false }] }, 'mike', /not unlocked\. Next: start_research a planet discovery/],
    [{}, 'bravo', /no platform called bravo\. Next: name one in orbit here: mike$/],
    [{}, 'zulu', /zulu is over vulcanus, not over nauvis\. Next: name one in orbit here: mike/],
    [{ platforms: [] }, 'mike', /Next: no platform is in orbit over nauvis: wait for one, or make one with launch_rocket/],
    [{ silos: [] }, 'mike', /no rocket silo on nauvis\. Next: place one/],
    [{ open: () => silo({ stage: 'building_rocket', parts: 49 }) }, 'mike', /49 of 50 rocket parts made.*Next: put 1 processing-unit into it/],
    [{ open: () => silo({ stage: 'rocket_rising' }) }, 'mike', /Next: call again in half a minute/],
    [{ open: () => silo({ cargo: { coal: 3 } }) }, 'mike', /holds cargo \(3 coal\)\. Next: take it out with take_from/],
    [{ open: () => silo({ status: 'no_power' }) }, 'mike', /Next: call fix_power/],
    [{ crafting: [{}] }, 'mike', /still crafting.*Next: wait until it is done, or cancel_craft/],
    [{ trash: { stone: 4 }, chest: false, bag: {} }, 'mike', /you carry 4 stone.*Next: place a chest/],
    [{ chest: false }, 'mike', /no chest stands at 5\.5, 5\.5, and you carry 5 coal.*Next: place a chest near the silo at 0\.5, 0\.5/],
    [{ trips: [aboard('vulcanus')] }, 'zulu', /aboard mike, which stands over vulcanus, not zulu\. Next: drop_to_planet/],
    [{ trips: [{ ...ground, pod: { state: 'descending', planet: 'nauvis' } }] }, 'mike', /dropping to nauvis, down in about 10 s\. Next: call again on the ground/],
  ];
  for (const [w, platform, why] of cases) {
    const { r, log } = await board({ bag, ...w }, platform);
    assert.equal(r.ok, false, String(why));
    assert.match(r.reason!, why);
    assert.deepEqual(log.filter((l) => /^(put|hand|click)/.test(l)), [], String(why));
  }
});

test('it does not assume Nauvis: the planet the character stands on is the one compared', async () => {
  const there = { ...ground, surface: 'vulcanus', planet: 'vulcanus' };
  const f = hands({ trips: [there] });
  const raw = f.h.bridge.raw.bind(f.h.bridge);
  (f.h.bridge as any).raw = async (q: any) => (q.code?.includes('force.platforms') && !q.code.includes('unlock_travel') ? { ok: true, result: JSON.stringify({ here: 'vulcanus', list: [{ index: 2, name: 'zulu', location: 'vulcanus', state: 'paused', hub: true }] }) } : raw(q));
  const r = await boardPlatform(f.h, { platform: 'zulu', chest, dryRun: true });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /zulu is in orbit over vulcanus/);
});

test('a dry run says what goes into the chest and what stays on, and moves nothing', async () => {
  const { r, log } = await board({ bag: { coal: 5, 'firearm-magazine': 2 }, ammo: { 'firearm-magazine': 10 } }, 'mike', true);
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /Into the steel-chest at 5\.5, 5\.5 go 12 firearm-magazine, 5 coal; you keep on heavy-armor, pistol\. The flight takes about 36 s/);
  assert.deepEqual(log.filter((l) => /^(put|hand|click)/.test(l)), []);
});

test('bag first, then the weapon slots; a full chest ends the call with what is still carried', async () => {
  const all = await board({ bag: { coal: 5 }, ammo: { 'firearm-magazine': 10 } });
  assert.deepEqual(all.log.filter((l) => /^(put|hand)/.test(l)), ['put 5 coal', 'hand 10 firearm-magazine']);
  assert.match(all.r.reason!, /launch buttons were not found.*Your things lie in the steel-chest at 5\.5, 5\.5 on nauvis/);
  const full = await board({ bag: { coal: 5, stone: 7 }, room: 6 });
  assert.match(full.r.reason!, /^not boarded: you still carry 6 stone \(stone: the steel-chest is full\)\. Next: call again with the x, y of another chest that has room\. Your things lie in/);
  assert.deepEqual(full.r.left_in_chest!.items, { coal: 5, stone: 1 });
  assert.ok(!full.log.some((l) => l.startsWith('click')));
  const many = await board({ bag: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`item-${i}`, 9 - i])) }, 'mike', true);
  assert.match(many.r.line!, /go 9 item-0, .*2 item-7 and 1 more kinds; you keep on/);
});

test('robots stop before the bag is emptied, and the trash slots go into the chest through the bag; a dry run switches nothing', async () => {
  const w = { robots: true, bag: { coal: 5 }, trash: { stone: 4 } }, moves = (l: string[]) => l.filter((x) => /^(put|switch|trash)/.test(x));
  const dry = await board(w, 'mike', true);
  assert.match(dry.r.line!, /go 5 coal, 4 stone;/);
  assert.deepEqual(moves(dry.log), []);
  const go = await board(w);
  assert.deepEqual(moves(go.log), ['switch off', 'put 5 coal', 'trash 4 stone', 'put 4 stone']);
  assert.deepEqual(go.r.left_in_chest!.items, { coal: 5, stone: 4 });
  assert.deepEqual(moves((await board({ ...w, robots: false, trash: {} })).log), ['put 5 coal'], 'off already');
});

test('called again in the rocket it waits until aboard; stopped there it says where you are, and touches no window', async () => {
  const pod = (state: string): Trip => ({ ...ground, pod: { state, platform: 'mike' } });
  const { r, log } = await board({ trips: [pod('ascending'), pod('parking'), aboard('nauvis')] });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /aboard mike, which stands over nauvis\. You wear heavy-armor, pistol/);
  assert.deepEqual(log, []);
  const f = hands({ trips: [pod('ascending')] });
  let n = 0;
  const raw = f.h.bridge.raw.bind(f.h.bridge);
  (f.h.bridge as any).raw = async (q: any) => { if (++n === 2) throw new Cancelled('chat'); return raw(q); };
  const cut = await boardPlatform(f.h, { platform: 'mike', chest });
  assert.equal(cut.ok, false);
  assert.equal(cut.interrupted, 'chat');
  assert.match(cut.reason!, /The journey goes on by itself: you are in the rocket to mike, aboard in about 28 s\. Next: call board_platform again/);
  assert.deepEqual(f.log, []);
});

test('a sense that breaks ends the call with a reason and a next step', async () => {
  const { r } = await board({ fail: 'character_trash' });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^broke off: .*sense broke.*Next: call board_platform with dry_run true/);
});

test('a drop is refused on the ground, on the way up, under way and over another planet', async () => {
  const cases: [Trip, string, RegExp][] = [
    [ground, 'nauvis', /on the ground of nauvis at 1, 2, not aboard a platform\. Next: board_platform first/],
    [{ ...ground, pod: { state: 'awaiting_launch', platform: 'mike' } }, 'nauvis', /in the rocket to mike, aboard in about 36 s\. Next: call again then/],
    [aboard(null, LEG), 'vulcanus', /mike, which flies to vulcanus, 6000 km left, about 100 s at 60 km\/s: .*Next: call again when it has arrived/],
    [aboard('nauvis'), 'vulcanus', /mike stands over nauvis, not over vulcanus\. Next: have it fly to vulcanus/],
    [aboard('nauvis'), 'gleba', /no planet gleba to drop to\. Next: name one of nauvis, vulcanus/],
    [aboard('nauvis'), '', /no planet \(empty\)/],
  ];
  for (const [t, planet, why] of cases) {
    const f = hands({ trips: [t] });
    const r = await dropToPlanet(f.h, { planet });
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.deepEqual(f.log, []);
  }
});

test('a dry run of the drop says whether there is a way back', async () => {
  const none = await dropToPlanet(hands({ trips: [aboard('vulcanus')] }).h, { planet: 'Vulcanus', dryRun: true });
  assert.match(none.line!, /stands over vulcanus.*about 19 s.*no way back from vulcanus until a rocket silo of yours stands there/);
  const one = await dropToPlanet(hands({ trips: [aboard('vulcanus')], silosThere: 1 }).h, { planet: 'vulcanus', dryRun: true });
  assert.match(one.line!, /the way back up is your rocket silo there/);
});

test('how far a platform still has to go: both ways, stopped, and a target beyond this leg', () => {
  assert.equal(flight({ ...LEG, target: 'nauvis', speed: -2 }), 'flies to nauvis, 9000 km left, about 75 s at 120 km/s');
  assert.equal(flight({ ...LEG, speed: 0 }), 'flies to vulcanus, 6000 km left');
  assert.equal(flight({ ...LEG, state: 'paused' }), 'is stopped between nauvis and vulcanus (paused)');
  assert.equal(flight({ ...LEG, target: 'gleba' }), 'flies between nauvis and vulcanus on its way to gleba');
  assert.equal(flight(), 'is between the planets');
  assert.match(whereabouts(aboard(null, LEG)), /^you are aboard mike, which flies to vulcanus/);
});

test('a silo with a ready, empty rocket takes a passenger', () => {
  assert.equal(siloFault(siloState(silo(), RECIPE), { x: 0, y: 0 }), null);
  assert.match(wayBack('nauvis', 1), /your rocket silo there/);
});

test('the passenger buttons and the list of planets are known by their classes and their number', () => {
  const b = passengerButtons(parseTree({ widgets: view(0) }, 1))!;
  assert.deepEqual([b.drop.y, b.cancelDrop.x, b.cancelDrop.y, b.travel.y, b.cancelTravel.y], [270, 1250, 270, 288, 288]);
  assert.equal(passengerButtons(parseTree({ widgets: view(0).slice(0, 5) }, 1)), null);
  assert.deepEqual(planetRows(parseTree({ widgets: view(2) }, 1))!.map((r) => r.rect.y), [410, 428]);
  assert.equal(planetRows(parseTree({ widgets: view(0) }, 1)), null);
});

test('the drop: the button, the row of the planet, the landing; a list that is open already is not toggled', async () => {
  const falling: Trip = { ...aboard('vulcanus'), pod: { state: 'awaiting_launch', planet: 'vulcanus' } }, down: Trip = { surface: 'vulcanus', planet: 'vulcanus', x: 7, y: 8, unlocked: true };
  for (const [rows, clicks] of [[0, ['click 1183,279', 'click 1194,437']], [2, ['click 1194,437']]] as const) {
    const f = hands({ trips: [aboard('vulcanus'), falling, down], gui: { rows } });
    const r = await dropToPlanet(f.h, { planet: 'vulcanus' });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual([r.planet, r.position], ['vulcanus', { x: 7, y: 8 }]);
    assert.match(r.line!, /you stand on vulcanus at 7, 8, with heavy-armor, pistol.*no way back from vulcanus/);
    assert.deepEqual(f.log, clicks); // and no closeMap: the view is left by the drop itself
  }
});

test('the list of planets: a click without effect is made again, rows that are not all there yet are read again; three clicks at most', async () => {
  const falling: Trip = { ...aboard('vulcanus'), pod: { state: 'awaiting_launch', planet: 'vulcanus' } }, down: Trip = { surface: 'vulcanus', planet: 'vulcanus', x: 7, y: 8, unlocked: true };
  const press = 'click 1183,279', row = 'click 1194,437';
  for (const [gui, clicks] of [[{ rows: 0, lost: 1 }, [press, press, row]], [{ rows: 0, filling: 3 }, [press, row]], [{ rows: 2, filling: 3 }, [row]]] as const) {
    const f = hands({ trips: [aboard('vulcanus'), falling, down], gui: { ...gui } }), r = await dropToPlanet(f.h, { planet: 'vulcanus' });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(f.log, clicks);
  }
  const never = hands({ trips: [aboard('vulcanus')], gui: { rows: 0, lost: 99 } });
  assert.match((await dropToPlanet(never.h, { planet: 'vulcanus' })).reason!, /^the list of planets shows 0 rows, not the 2 you know: clicked none\. Next: call again/);
  assert.deepEqual(never.log, [press, press, press]);
});

test('a read of the window that fails is made again, before the first click and after it; when none works it says so', async () => {
  const falling: Trip = { ...aboard('vulcanus'), pod: { state: 'awaiting_launch', planet: 'vulcanus' } }, down: Trip = { surface: 'vulcanus', planet: 'vulcanus', x: 7, y: 8, unlocked: true };
  const press = 'click 1183,279', row = 'click 1194,437';
  // reads: 1 the list, 2 again; after the click the six of one wait
  for (const [gui, clicks] of [[{ rows: 0, blind: [1] }, [press, row]], [{ rows: 2, blind: [1] }, [row]], [{ rows: 0, lost: 1, blind: [8] }, [press, press, row]]] as const) {
    const f = hands({ trips: [aboard('vulcanus'), falling, down], gui: { ...gui, blind: [...gui.blind] } }), r = await dropToPlanet(f.h, { planet: 'vulcanus' });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(f.log, clicks);
  }
  const never = hands({ trips: [aboard('vulcanus')], gui: { rows: 0, blind: Array.from({ length: 99 }, (_, i) => i + 1) } });
  assert.match((await dropToPlanet(never.h, { planet: 'vulcanus' })).reason!, /^the open window could not be read, so nothing was chosen in it\. Next: call again/);
  assert.deepEqual(never.log, []);
});

test('boarding: a failed read of the silo window, of its buttons or of its list, is made again and the flight begins', async () => {
  const parts = (rows: number): unknown[][] => [['agui::TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['RocketSiloGui', 100, 100, 300, 400, 1, 0, 0], ...[0, 1, 2].map((i) => ['agui::TextButton', 110, 110 + i * 20, 100, 18, 2, i, 1]),
    ...(rows ? [['RocketTargetSelectionGui', 500, 100, 200, 200, 1, 1, 0], ['agui::ListBox', 510, 110, 180, 180, 2, 0, 5], ['agui::TextButton', 510, 110, 180, 18, 3, 0, 6]] : [])];
  for (const blind of [1, 2, 3]) { // the buttons, the list before the click, the list after it
    const f = hands({ trips: [ground, aboard('nauvis')] }), raw = f.h.bridge.raw.bind(f.h.bridge), clicks: string[] = [];
    let reads = 0;
    (f.h.bridge as any).raw = async (q: any) => (q.op !== 'gui' ? raw(q) : ++reads === blind ? { ok: false, error: 'timed out' } : { ok: true, widgets: parts(clicks.length) });
    (f.h as any).click = async (p: { x: number; y: number }) => { clicks.push(`${p.x},${p.y}`); };
    const r = await boardPlatform(f.h, { platform: 'mike', chest });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(clicks, ['160,159', '600,119'], `read ${blind}`);
  }
});

test('a look for one who waits: there, flying with the way left, stopped with who can start it, and what is no use to wait for', async () => {
  const p = (state: string, location: string | null = 'nauvis', name = 'mike') => ({ index: 1, name, location, state, hub: true }), places = ['nauvis', 'vulcanus'];
  const see = (list: ReturnType<typeof p>[], trip: Trip = ground, name = 'mike', planet = 'vulcanus') => platformSight(name, planet, list, places, trip);
  assert.deepEqual(see([p('waiting_at_station', 'vulcanus')]), { there: true, flying: false, line: 'mike stands over vulcanus' });
  assert.equal(see([p('paused', 'vulcanus')]).there, true, 'paused, but there');
  const flies = see([p('on_the_path', null)], aboard(null, LEG));
  assert.deepEqual([flies.there, flies.flying, flies.line], [false, true, 'mike flies to vulcanus, 6000 km left, about 100 s at 60 km/s']);
  assert.match(see([p('on_the_path', null)], aboard(null, { ...LEG, target: 'nauvis' })).line, /its next stop is not vulcanus/);
  assert.equal(see([p('on_the_path', null)]).line, 'mike is on its way');
  for (const [state, why] of [['paused', /^mike is paused over nauvis\. It does not leave by itself: platform_go .*start true starts it.*board_message/], ['no_schedule', /has no flight plan over nauvis/], ['no_path', /no way to its next stop/]] as const) {
    const s = see([p(state)], aboard('nauvis'));
    assert.match(s.line, why);
    assert.deepEqual([s.there, s.flying, !!s.stopped, !!s.never], [false, false, true, false]);
  }
  assert.match(see([p('waiting_at_station')]).line, /stands over nauvis and leaves by itself/);
  assert.match(see([p('paused')], ground, 'zulu').line, /no platform called zulu\. Next: name one of mike/);
  assert.match(see([p('paused')], ground, 'mike', 'pluto').line, /no pluto to fly to\. Next: name one of nauvis, vulcanus/);
  assert.deepEqual([see([p('paused')], ground, 'zulu').never, see([p('paused')], ground, 'mike', 'pluto').never], [true, true]);
  // two of one name: aboard, the one the agent is on
  assert.equal(see([p('paused', 'vulcanus'), p('paused')], aboard('nauvis')).there, false);
});

test('the look for a wait opens the map on the ground, at most once in SIGHT_MS, and never aboard', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  for (const [trip, opened] of [[ground, ['openMap', 'closeMap']], [aboard('nauvis'), []]] as const) {
    const f = hands({ trips: [trip], planets: ['nauvis', 'vulcanus'] }), log: string[] = [];
    Object.assign(f.h, { openMap: async () => { log.push('openMap'); return { ok: true }; }, closeMap: async () => { log.push('closeMap'); return { ok: true }; } });
    const look = platformLook(() => f.h);
    assert.match((await look('mike', 'vulcanus')).line, /mike is paused over nauvis/);
    t.mock.timers.tick(SIGHT_MS - 1);
    await look('mike', 'vulcanus');
    assert.deepEqual(log, opened);
    t.mock.timers.tick(1);
    await look('mike', 'vulcanus');
    assert.deepEqual(log, [...opened, ...opened]);
  }
});

test('a list with other rows is not clicked, and an order no pod answers is taken back', async () => {
  const odd = hands({ trips: [aboard('vulcanus')], gui: { rows: 3 } });
  assert.match((await dropToPlanet(odd.h, { planet: 'vulcanus' })).reason!, /shows 3 rows, not the 2 you know: clicked none\. Next: /);
  assert.deepEqual(odd.log, []);
  const f = hands({ trips: [aboard('vulcanus')], gui: { rows: 2 } });
  assert.match((await dropToPlanet(f.h, { planet: 'vulcanus' })).reason!, /no cargo pod left with you.*taken back.*Next: call again/);
  assert.deepEqual(f.log, ['click 1194,437', 'click 1259,279']);
});

test('without an order neither journey starts and nothing is put away; a look says the order is missing', async () => {
  const asked: string[][] = [], no = async (n: string[]) => { asked.push(n); return false; };
  const f = hands({ bag: { coal: 5 } });
  const r = await boardPlatform(f.h, { platform: 'mike', chest, ordered: no });
  assert.match(r.reason!, /^you travel only on an order, and no open order of yours tells you to travel to mike or another planet \(nothing was done\)\. Next: ask a person in chat for an order that tells you to travel, for example "travel to vulcanus"/);
  assert.deepEqual(asked, [['mike', 'vulcanus']]); // Nauvis is underfoot: an order about it is no order to leave
  assert.deepEqual(f.log, []);
  const look = await boardPlatform(hands({ bag: { coal: 5 } }).h, { platform: 'mike', chest, dryRun: true, ordered: no });
  assert.equal(look.ok, true, look.reason);
  assert.match(look.next!, /ask a person in chat.*without one dry_run false is refused/);
  const g = hands({ trips: [aboard('vulcanus')], gui: { rows: 2 } });
  asked.length = 0;
  assert.match((await dropToPlanet(g.h, { planet: 'Vulcanus', ordered: no })).reason!, /no open order of yours tells you to travel to vulcanus or mike .*Next: ask a person/);
  assert.deepEqual([asked, g.log], [[['vulcanus', 'mike']], []]);
  assert.match((await dropToPlanet(hands({ trips: [aboard('vulcanus')] }).h, { planet: 'vulcanus', dryRun: true, ordered: no })).next!, /ask a person in chat/);
});

test('with an order it goes; a journey under way needs none', async () => {
  const yes = async () => true, no = async () => false;
  const { h, log } = hands({ bag: { coal: 5 } });
  assert.match((await boardPlatform(h, { platform: 'mike', chest, ordered: yes })).reason!, /launch buttons were not found/);
  assert.ok(log.includes('put 5 coal'));
  const down: Trip = { surface: 'vulcanus', planet: 'vulcanus', x: 7, y: 8, unlocked: true };
  const falling: Trip = { ...aboard('vulcanus'), pod: { state: 'awaiting_launch', planet: 'vulcanus' } };
  assert.equal((await dropToPlanet(hands({ trips: [aboard('vulcanus'), falling, down], gui: { rows: 2 } }).h, { planet: 'vulcanus', ordered: yes })).ok, true);
  assert.equal((await boardPlatform(hands({ trips: [{ ...ground, pod: { state: 'parking', platform: 'mike' } }, aboard('nauvis')] }).h, { platform: 'mike', chest, ordered: no })).ok, true);
  assert.equal((await dropToPlanet(hands({ trips: [falling, down] }).h, { planet: 'vulcanus', ordered: no })).ok, true);
});

test('two at one silo: the second is refused before anything is put away; the silo is free again however the first call ends', async () => {
  let held = 0;
  const reserve = () => (held ? null : (held++, () => { held--; }));
  const first = hands({ bag: { coal: 5 } }), second = hands({ bag: { stone: 7 } });
  let r2: Awaited<ReturnType<typeof boardPlatform>> | undefined;
  const put = first.h.insertInto.bind(first.h);
  (first.h as any).insertInto = async (...a: Parameters<typeof put>) => { r2 ??= await boardPlatform(second.h, { platform: 'mike', chest, reserve }); return put(...a); };
  await boardPlatform(first.h, { platform: 'mike', chest, reserve });
  assert.match(r2!.reason!, /another agent is boarding at the silo at 0\.5, 0\.5.*nothing was put away\)\. Next: call again in a minute/);
  assert.deepEqual([second.log.filter((l) => l !== 'closeMap'), second.bag, r2!.left_in_chest], [[], { stone: 7 }, undefined]);
  assert.equal(held, 0);
  const broken = hands({ fail: 'character_trash' });
  await boardPlatform(broken.h, { platform: 'mike', chest, reserve });
  assert.equal(held, 0);
  assert.equal((await boardPlatform(hands({}).h, { platform: 'mike', chest, dryRun: true, reserve: () => null })).ok, true); // a look keeps nothing
});

test('stopped after the ammunition went into the chest: it says to take it back; not in the rocket, and not when none was put away', async () => {
  const stopAt = (o: World, when: (code: string, log: string[]) => boolean) => {
    const f = hands(o), raw = f.h.bridge.raw.bind(f.h.bridge);
    let done = false;
    (f.h.bridge as any).raw = async (q: any) => { if (!done && when(q.code ?? '', f.log)) { done = true; throw new Cancelled('chat'); } return raw(q); };
    return boardPlatform(f.h, { platform: 'mike', chest });
  };
  const cut = await stopAt({ bag: { coal: 5, 'firearm-magazine': 2 }, ammo: { 'firearm-magazine': 10 } }, (c, log) => c.includes('character_trash') && log.some((l) => l.startsWith('hand')));
  assert.equal(cut.interrupted, 'chat');
  assert.match(cut.reason!, /Your things lie in the steel-chest at 5\.5, 5\.5 on nauvis\. Unless you board at once, take 12 firearm-magazine back from that chest with take_from: your weapon needs it$/);
  const none = await stopAt({ bag: { coal: 5 } }, (c, log) => c.includes('character_trash') && log.some((l) => l.startsWith('put')));
  assert.match(none.reason!, /Your things lie in the steel-chest at 5\.5, 5\.5 on nauvis$/);
});
