// platform_build: the plan's geometry and counting, and that the call leaves the remote view however it ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fitZoom, floorBuilt, misfits, needs, normalize, platformBuild, runs, shipping, snap, FOUNDATION, type BuildHands, type Entry } from '../../src/routines/platform-build.ts';
import { ATTACK_GAP } from '../../src/routines/platform-view.ts';
import { stoppable } from '../../src/cancel.ts';
import { DANGER, ALERT_TILES, type Proto, type Surface } from '../../src/routines/platform-look.ts';
import { hasLua, runLua, type World } from './lua-fake.ts';

const proto = (name: string, w: number, h: number, more: Partial<Proto> = {}): [string, Proto] =>
  [name, { name, w, h, item: name, tile: false, weight: 20000, refused: null, rotates: true, collector: false, ...more }];
const PROTOS = new Map([
  proto(FOUNDATION, 1, 1, { tile: true }), proto('crusher', 2, 3, { weight: 100000 }), proto('inserter', 1, 1),
  proto('asteroid-collector', 3, 3, { collector: true, weight: 100000 }), proto('iron-chest', 1, 1, { refused: 'gravity 0' }),
]);
const floor = (x0: number, y0: number, x1: number, y1: number): [number, number][] =>
  Array.from({ length: (x1 - x0 + 1) * (y1 - y0 + 1) }, (_, i) => [x0 + (i % (x1 - x0 + 1)), y0 + Math.floor(i / (x1 - x0 + 1))]);
const surface = (more: Partial<Surface> = {}): Surface =>
  ({ surface: 'platform-1', hub: { x: 0, y: 0 }, tiles: floor(-5, -5, 4, 4), tileGhosts: [], things: [{ name: 'space-platform-hub', ghost: false, x: 0, y: 0, dir: 0, w: 8, h: 8 }], ...more });
const plan = (e: Entry[]) => normalize(e, PROTOS).plan;

test('middles snap as the game does, and a turned crusher is 3 wide', () => {
  assert.equal(snap(-6.2, 2), -6);
  assert.equal(snap(2, 3), 2.5);
  const [c] = plan([{ name: 'crusher', x: 6, y: 1.5, direction: 'east' }]).things;
  assert.deepEqual([c.x, c.y, c.w, c.h, c.dir], [6.5, 2, 3, 2, 4]);
});

test('a foundation rectangle counts each tile once; chests and unknown names are faults', () => {
  const n = normalize([{ name: FOUNDATION, x: 5, y: 0, w: 2, h: 2 }, { name: FOUNDATION, x: 6, y: 0 }, { name: 'iron-chest', x: 0, y: 0 }, { name: 'nothing', x: 0, y: 0 }], PROTOS);
  assert.equal(n.plan.tiles.length, 4);
  assert.equal(n.faults.length, 2);
});

test('misfits: overlap, no floor, and a collector needs space ahead', () => {
  const s = surface();
  assert.match(misfits(plan([{ name: 'inserter', x: 0.5, y: 0.5 }]), s)[0], /overlaps space-platform-hub/);
  assert.match(misfits(plan([{ name: 'inserter', x: 9.5, y: 0.5 }]), s)[0], /no foundation/);
  const collector: Entry = { name: 'asteroid-collector', x: -2.5, y: -6.5 };
  assert.deepEqual(misfits(plan([{ name: FOUNDATION, x: -4, y: -7, w: 3, h: 2 }, collector]), s), []);
  assert.match(misfits(plan([{ name: FOUNDATION, x: -4, y: -8, w: 3, h: 3 }, collector]), s)[0], /hang over empty space/);
});

test('what stands or is a ghost already is not asked twice; the hub stock comes off the rockets', () => {
  const s = surface({ tileGhosts: [[5, 0]], things: [{ name: 'inserter', ghost: false, x: 4.5, y: 0.5, dir: 0, w: 1, h: 1 }, { name: 'crusher', ghost: true, x: 6, y: 1.5, dir: 0, w: 2, h: 3 }] });
  const p = plan([{ name: FOUNDATION, x: 5, y: 0, w: 2 }, { name: 'inserter', x: 4.5, y: 0.5 }, { name: 'inserter', x: 4.5, y: 1.5 }, { name: 'crusher', x: 6, y: 1.5 }]);
  assert.deepEqual(needs(p, s, PROTOS), { [FOUNDATION]: 2, crusher: 1, inserter: 1 });
});

test('one ton to a rocket, rounded up per item', () => {
  const grams = { [FOUNDATION]: 20000, crusher: 100000 };
  assert.deepEqual(shipping({ [FOUNDATION]: 101, crusher: 3 }, { [FOUNDATION]: 1, crusher: 3 }, grams), [{ item: FOUNDATION, count: 100, per_rocket: 50, rockets: 2 }]);
  assert.equal(shipping({ [FOUNDATION]: 51 }, {}, grams)[0].rockets, 2);
});

test('floor runs: rows by nearness to the hub, split at gaps and at the longest drag', () => {
  assert.deepEqual(runs([[0, 6], [1, 6], [3, 6], [0, -5]]), [{ y: -5, x0: 0, x1: 0 }, { y: 6, x0: 0, x1: 1 }, { y: 6, x0: 3, x1: 3 }]);
  assert.equal(runs(floor(0, 0, 19, 0), 16).length, 2);
});

test('the zoom keeps the plan clear of the side panels and the hotbar', () => {
  const z = fitZoom(15, 8, { w: 1280, h: 720 }, 32);
  assert.ok(15 * 32 * z <= 455 + 1e-9 && 8 * 32 * z <= 280 + 1e-9);
  assert.equal(fitZoom(1, 1, { w: 1280, h: 720 }, 32), 1);
});

const WALL = { key: 'entity_under_attack 5 0', d: 5, fresh: true };

/** A game that answers the reads by their Lua, with a remote view that opens on M, a cursor that selects the hub and a ghost cursor. */
type FakeOptions = { camera?: { x: number; y: number }; deaf?: boolean; now?: number; health?: number | null; shield?: number; alerts?: { key: string; d?: number; fresh: boolean; tick?: number }[]; opens?: boolean; cells?: string[]; throwAt?: string; stock?: Record<string, number>; free?: number; tileGhosts?: [number, number][]; things?: Surface['things']; noSelect?: boolean };
function fake(o: FakeOptions = {}) {
  const state = { mode: 1, surface: 'nauvis', opened: 0, ghost: 'inserter' as string | null, selected: false };
  const sent: string[] = [];
  // The camera of the remote view, in tiles; a drag of d points moves it d / 16 tiles the other way.
  const camera = { ...(o.camera ?? { x: 0, y: 0 }) };
  let held: { x: number; y: number } | null = null, at = { x: 0, y: 0 };
  const drag = (steps: { op: string; x?: number; y?: number; down?: boolean }[]) => {
    for (const s of steps) {
      if (s.op === 'mouse_move') at = { x: s.x!, y: s.y! };
      if (s.op !== 'mouse_button') continue;
      if (s.down) { held = at; if (o.opens) { o.opens = false; state.opened = 1; } }
      else if (held && !o.deaf && !state.opened) { camera.x -= (at.x - held.x) / 16; camera.y -= (at.y - held.y) / 16; held = null; }
    }
  };
  const reply = (lua: string): unknown => {
    if (o.throwAt && lua.includes(o.throwAt)) throw new Error('lost');
    if (lua.includes('physical_position')) return { health: o.health === undefined ? 300 : o.health, shield: o.shield, now: o.now ?? 0, alerts: o.alerts ?? [] };
    if (lua.includes('A.label')) { sent.push('cells'); return { names: o.cells ?? [], tab: 0, first: true }; }
    if (lua.includes('cursor_ghost')) return { ...state, selected: undefined, zoom: 0.5, tick: 1 };
    if (lua.includes('space_platform_state')) return { here: 'nauvis', list: [{ index: 1, name: 'one', location: 'nauvis', state: 'waiting_at_station', hub: true }] };
    if (lua.includes('items_to_place_this') && lua.includes('A.names')) return [...PROTOS.values()];
    if (lua.includes('q.surface.name')) return { name: 'platform-1' };
    if (lua.includes('hub_main')) { sent.push('stock'); return state.selected ? { stock: o.stock ?? {}, ...(o.free === undefined ? {} : { free: o.free, size: 59 }) } : {}; }
    if (lua.includes('tileGhosts')) return { surface: state.surface, hub: { x: 0, y: 0 }, tiles: floor(-5, -5, 4, 4), tileGhosts: o.tileGhosts ?? [], things: o.things ?? [] };
    return [];
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (req: { op: string; code?: string }) => (req.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify(reply(req.code ?? '')) }) },
    openMap: async () => { state.mode = 3; state.surface = 'platform-1'; return { ok: true }; },
    closeMap: async () => { state.mode = 1; state.surface = 'nauvis'; state.selected = false; return { ok: true }; },
    releaseAll: async () => { sent.push('release'); },
    tap: async (key: string) => { sent.push(key); if (key === 'toggle-menu') state.opened = 0; if (key === 'clear-cursor') state.ghost = null; },
    view: async () => ({ position: { ...camera }, zoom: 0.5, render_mode: 'chart_zoomed_in', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + (p.x - camera.x) * 16, y: 360 + (p.y - camera.y) * 16 }),
    moveMouse: async () => { sent.push('hover'); state.selected = !o.noSelect; },
    zoom: async () => ({ ok: true }),
    seq: async (steps: Parameters<typeof drag>[0]) => { sent.push('seq'); drag(steps); },
    click: async () => { sent.push('click'); },
  };
  return { h: h as unknown as BuildHands, state, sent, camera };
}
const COLLECTOR: Entry[] = [{ name: FOUNDATION, x: -4, y: -7, w: 3, h: 2 }, { name: 'asteroid-collector', x: -2.5, y: -6.5 }];
const PAINTED: [number, number][] = floor(-4, -7, -2, -6);

test('a dry run looks, empties the hand and leaves the remote view', async () => {
  const f = fake();
  const r = await platformBuild(f.h, { dryRun: true, entities: [{ name: 'x', x: 0, y: 0 }] });
  assert.equal(r.platform, 'one');
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('parts not placed although the hub holds them are not reported as nothing open', async () => {
  const f = fake({ stock: { [FOUNDATION]: 10, 'asteroid-collector': 2 }, tileGhosts: [] });
  const r = await platformBuild(f.h, { dryRun: true, entities: COLLECTOR });
  assert.deepEqual(r.not_placed, ['asteroid-collector -2.5,-6.5']);
  assert.equal(r.send!.length, 0);
  assert.match(r.next!, /7 parts of the plan are not placed yet.*dry_run false/);
  assert.doesNotMatch(r.next!, /nothing is open/);
});

test('a partial delivery: what is missing is still to be launched, without a count that a later call would refuse', async () => {
  const f = fake({ stock: { [FOUNDATION]: 2 } });
  const r = await platformBuild(f.h, { dryRun: true, entities: COLLECTOR });
  assert.equal(r.ok, true);
  assert.match(r.next!, /still to be launched: 4 space-platform-foundation \(1 rocket\).*count 0/);
});

test('a collector whose foundation is not built yet waits for the next call: no click, no failure', async () => {
  const f = fake({ tileGhosts: PAINTED, stock: { 'asteroid-collector': 1 } });
  const r = await platformBuild(f.h, { entities: COLLECTOR });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.placed, 0);
  assert.ok(!f.sent.includes('click'));
  assert.match(r.next!, /still to be launched.*platform_build again/);
  assert.equal(floorBuilt(plan(COLLECTOR).things[0], surface({ tiles: PAINTED })), true);
});

test('the stock is read with the cursor on the hub, and remembered for the next call', async () => {
  const f = fake({ stock: { crusher: 1 } });
  const first = await platformBuild(f.h, {});
  assert.deepEqual(first.stock, { crusher: 1 });
  assert.ok(f.sent.indexOf('hover') < f.sent.indexOf('stock') && f.sent.includes('hover'));
  f.sent.length = 0;
  const second = await platformBuild(f.h, {});
  assert.deepEqual(second.stock, { crusher: 1 });
  assert.ok(!f.sent.includes('stock') && !f.sent.includes('hover'));
});

test('a hub that cannot be hovered is said, not read as empty', async () => {
  const f = fake({ noSelect: true });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, false);
  assert.match(r.reason!, /could not be looked into/);
  assert.equal(r.stock, undefined);
});

test('a stop during the wait for the foundation ends the call at once, out of the remote view', async () => {
  const f = fake({ tileGhosts: PAINTED });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 600);
  const from = Date.now();
  const r = await stoppable(() => platformBuild(f.h, { entities: COLLECTOR }), { hands: {}, limitMs: 20_000, signals: [stop.signal] });
  assert.ok(Date.now() - from < 2000, `took ${Date.now() - from} ms`);
  assert.equal(r.settled, true);
  assert.equal(r.value!.interrupted, 'takeover');
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('an attack alert near the character ends the call before the view is opened', async () => {
  const f = fake({ alerts: [WALL] });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, false);
  assert.match(r.reason!, /in danger/);
  assert.equal(f.state.surface, 'nauvis');
});

test('a read that throws mid-run still ends in the normal view with empty hands', async () => {
  const f = fake({ throwAt: 'tileGhosts' });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, false);
  assert.match(r.reason!, /broke off/);
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('a screen read that fails on the way out does not keep the view open', async () => {
  const f = fake({ throwAt: 'cursor_ghost' });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, false);
  assert.equal(f.state.mode, 1);
});

/** Something happens to the body while the call waits for the foundation: how long until the view is left. */
async function during(o: FakeOptions, happen: () => void, why: 'alarm' | 'takeover' = 'alarm') {
  const f = fake(o);
  let at = 0;
  setTimeout(() => { at = Date.now(); happen(); }, 600);
  const r = await platformBuild(f.h, { entities: COLLECTOR });
  assert.ok(Date.now() - at < 1500, `took ${Date.now() - at} ms`);
  assert.equal(r.interrupted, why);
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
  return r;
}

test('a near attack alert while a step waits ends the call and the remote view', async () => {
  const o: FakeOptions = { tileGhosts: PAINTED };
  assert.match((await during(o, () => { o.alerts = [WALL]; })).reason!, /1 new attack alerts/);
});

test('damage without an alert ends the call and the remote view', async () => {
  const o: FakeOptions = { tileGhosts: PAINTED };
  assert.match((await during(o, () => { o.health = 290; })).reason!, /0 new attack alerts.*health falling/);
});

test('a dead character ends the call before the view is opened, and in the middle of one', async () => {
  const f = fake({ health: null, stock: {} });
  const r = await platformBuild(f.h, {});
  assert.equal(r.interrupted, 'alarm');
  assert.match(r.reason!, /character is dead/);
  assert.deepEqual([f.state.mode, f.state.surface], [1, 'nauvis']);
  const o: FakeOptions = { tileGhosts: PAINTED };
  assert.match((await during(o, () => { o.health = null; })).reason!, /character is dead/);
});

test('an alert on the body stops every call, and one further off stops the next', async () => {
  const o: FakeOptions = { alerts: [{ key: 'entity_under_attack 0 0', d: 0, fresh: true }], stock: {} };
  const f = fake(o);
  const call = async () => (await platformBuild(f.h, {})).interrupted;
  assert.equal(await call(), 'alarm');
  assert.equal(await call(), 'alarm');
  o.alerts = [{ key: 'entity_under_attack 30 0', d: 30, fresh: true }];
  assert.equal(await call(), 'alarm');
});

test('a shield that falls with the health full ends the call and the remote view', async () => {
  const o: FakeOptions = { health: 300, shield: 150, tileGhosts: PAINTED };
  assert.match((await during(o, () => { o.shield = 100; })).reason!, /0 new attack alerts.*shield falling/);
});

test('the same alert does not end a second call; a nearer one does, and so does the same one after the game dropped it', async () => {
  const o: FakeOptions = { alerts: [WALL], stock: {} };
  const f = fake(o);
  const call = async () => (await platformBuild(f.h, {})).interrupted;
  assert.equal(await call(), 'alarm');
  assert.equal(await call(), undefined);
  o.alerts = [WALL, { key: 'entity_destroyed 6 0', d: 5, fresh: true }];
  assert.equal(await call(), undefined); // another place, no nearer
  o.alerts = [WALL, { key: 'entity_destroyed 4 0', d: 4, fresh: true }];
  assert.equal(await call(), 'alarm');
  o.alerts = [];
  assert.equal(await call(), undefined);
  o.alerts = [WALL];
  assert.equal(await call(), 'alarm');
});

test('calls 20 s apart under an attack of 5 minutes: one stop, then work; hurt in between stops again', async () => {
  const o: FakeOptions = { stock: {} };
  const f = fake(o);
  const call = async (i: number) => {
    o.now = i * 1200;
    o.alerts = [{ ...WALL, tick: o.now - 10 }, { key: `entity_under_attack ${20 + i} 0`, d: 20 + i, fresh: true, tick: o.now - 10 }];
    return platformBuild(f.h, {});
  };
  const first = await call(0);
  assert.equal(first.interrupted, 'alarm');
  assert.match(first.reason!, /when you stand safe you may call again/);
  for (let i = 1; i <= 15; i++) assert.equal((await call(i)).ok, true, `call ${i}`);
  o.health = 250;
  assert.equal((await call(16)).interrupted, 'alarm');
  assert.equal((await call(17)).ok, true);
});

test('an attack not seen for longer than the gap is a new one; at the gap it still lasts', async () => {
  const o: FakeOptions = { stock: {} };
  const f = fake(o);
  const call = async (now: number) => { o.now = now; o.alerts = [{ ...WALL, tick: now }]; return (await platformBuild(f.h, {})).interrupted; };
  assert.equal(await call(100), 'alarm');
  assert.equal(await call(100 + ATTACK_GAP), undefined);
  assert.equal(await call(101 + 2 * ATTACK_GAP), 'alarm');
});

test('a window opened by the press that drags the camera is closed, and the drag goes on', async () => {
  const f = fake({ camera: { x: 37, y: -30 }, stock: {}, opens: true });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, true, r.reason);
  assert.ok(f.sent.includes('toggle-menu'));
  assert.ok(Math.hypot(f.camera.x, f.camera.y) <= 2);
});

test('a panned camera is dragged back to the hub and the look succeeds', async () => {
  const f = fake({ camera: { x: 37, y: -30 }, stock: {} });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, true, r.reason);
  assert.ok(Math.hypot(f.camera.x, f.camera.y) <= 2);
});

test('a camera that cannot be dragged back is named as the cause', async () => {
  const f = fake({ camera: { x: 37, y: 0 }, deaf: true });
  const r = await platformBuild(f.h, {});
  assert.equal(r.ok, false);
  assert.match(r.reason!, /camera of the remote view is 37 tiles off the hub/);
  assert.doesNotMatch(r.reason!, /smaller plan/);
  assert.equal(f.state.mode, 1);
});

test('an old alert that is only still listed does not end the call', async () => {
  const f = fake({ alerts: [{ ...WALL, fresh: false }], stock: {} });
  assert.equal((await platformBuild(f.h, {})).interrupted, undefined);
});

const danger = (w: World) => runLua(DANGER, { player: 'a', tiles: ALERT_TILES, ticks: 600 }, { health: 200, ...w });
const listed = (r: any): unknown[] => (Array.isArray(r.alerts) ? r.alerts : []);
const hit = (x: number, tick = 9990) => ({ kind: 'entity_under_attack' as const, x, y: 0, tick });

test('the danger read: alerts up to 60 tiles of the body count, a distant one does not', { skip: !hasLua }, () => {
  assert.equal(listed(danger({ alerts: [hit(ALERT_TILES)] })).length, 1);
  assert.deepEqual(listed(danger({ alerts: [hit(ALERT_TILES + 1), hit(400)] })), []);
  assert.deepEqual(listed(danger({ view: { x: 400, y: 0 }, mode: 3, alerts: [hit(400)] })), []);
  assert.deepEqual(listed(danger({ alerts: [hit(10, 100)] })), [{ key: 'entity_under_attack 10 0', d: 10, fresh: false, tick: 100 }]);
});

test('the danger read: the shield only when the armour has one, no health for a dead body', { skip: !hasLua }, () => {
  assert.equal(danger({ shield: { shield: 40, max_shield: 50 } }).shield, 40);
  assert.equal(danger({ shield: { shield: 0, max_shield: 0 } }).shield, undefined);
  assert.equal(danger({ health: 0 }).health, 0);
});

test('the danger read says nothing of enemies: a worm in range is not the game showing anything', { skip: !hasLua }, () => {
  assert.deepEqual(danger({ enemies: [{ name: 'small-worm-turret', type: 'turret', x: 20, y: 0 }] }), { health: 200, alerts: {}, now: 10000 });
  assert.doesNotMatch(DANGER, /find_entities/);
});

test('an urgent order (the call is taken over) leaves the remote view at once', async () => {
  const f = fake({ tileGhosts: PAINTED });
  let at = 0;
  const r = await stoppable(() => platformBuild(f.h, { entities: COLLECTOR }), { hands: {}, limitMs: 20_000, watch: async () => { if (!at) { at = Date.now() + 600; } return Date.now() > at ? 'takeover' : undefined; } });
  assert.ok(Date.now() - at < 1500, `took ${Date.now() - at} ms`);
  assert.equal(r.value!.interrupted, 'takeover');
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('a machine without its recipe is named as open', async () => {
  const things = [{ name: 'crusher', ghost: false, x: 1, y: -3.5, dir: 0, w: 2, h: 3 }];
  const f = fake({ things, stock: {} });
  const r = await platformBuild(f.h, { dryRun: true, entities: [{ name: 'crusher', x: 1, y: -3.5, recipe: 'metallic-asteroid-crushing' }] });
  assert.match(r.line!, /1 without their recipe/);
  assert.match(r.next!, /recipe not set yet: crusher 1,-3\.5 \(metallic-asteroid-crushing\).*dry_run false/);
  assert.doesNotMatch(r.next!, /nothing is open/);
});

test('a ghost that is not taken into the hand is tried three times, each with a fresh look', async () => {
  const f = fake({ cells: [FOUNDATION] });
  const r = await platformBuild(f.h, { entities: COLLECTOR });
  assert.match(r.reason!, /could not take a space-platform-foundation ghost/);
  assert.equal(f.sent.filter((s) => s === 'cells').length, 3);
  assert.equal(f.sent.filter((s) => s === 'open-character-gui').length, 3);
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('the playbook says how the cargo is made and that each launch needs a new rocket', () => {
  const text = readFileSync(new URL('../../../playbooks/rocket-and-platform.md', import.meta.url), 'utf8');
  assert.match(text, /foundation is 20 steel-plate and 20 copper-cable, made by you with `craft` or in an assembling machine/);
  assert.match(text, /next one needs 50 new parts/);
  assert.match(text, /the rocket is ready to launch/);
  assert.equal(text.trimEnd().split('\n').length, 60);
});

test('the line says the free slots of the hub; at five or fewer also the biggest stacks and how to free them', async () => {
  const stock = { crusher: 1, 'iron-plate': 9 };
  const few = await platformBuild(fake({ stock, free: 5 }).h, {});
  assert.match(few.line!, /; hub: 5 of 59 slots free, biggest: 9 iron-plate, 1 crusher; free slots with orbital_drop \(it sends items down to the planet, one item per call: a mixed hub needs one call per kind\)$/);
  const room = await platformBuild(fake({ stock, free: 6 }).h, {});
  assert.match(room.line!, /; hub: 6 of 59 slots free$/);
});
