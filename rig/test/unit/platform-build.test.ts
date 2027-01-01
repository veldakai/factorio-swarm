// platform_build: the plan's geometry and counting, and that the call leaves the remote view however it ends.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fitZoom, floorBuilt, misfits, moduleSteps, overStanding, riskyTurns, toRemove, needs, normalize, platformBuild, runs, shipping, loads, snap, filtersShown, spills, throwers, unfed, FOUNDATION, type BuildHands, type Entry } from '../../src/routines/platform-build.ts';
import { ATTACK_GAP } from '../../src/routines/platform-view.ts';
import { stoppable } from '../../src/cancel.ts';
import type { Layout } from '../../src/routines/platform-layout.ts';
import { DANGER, ALERT_TILES, type Proto, type Surface } from '../../src/routines/platform-look.ts';
import { hasLua, runLua, type World } from './lua-fake.ts';
import { playbookPath } from '../../src/playbook-files.ts';

const proto = (name: string, w: number, h: number, more: Partial<Proto> = {}): [string, Proto] =>
  [name, { name, w, h, item: name, tile: false, weight: 20000, refused: null, rotates: true, collector: false, ...more }];
const PROTOS = new Map([
  proto(FOUNDATION, 1, 1, { tile: true }), proto('crusher', 2, 3, { weight: 100000 }), proto('inserter', 1, 1, { reach: { pick: [0, -1], drop: [0, 1.2] } }),
  proto('long-handed-inserter', 1, 1, { reach: { pick: [0, -2], drop: [0, 2.2] } }),
  proto('asteroid-collector', 3, 3, { collector: true, weight: 100000 }), proto('iron-chest', 1, 1, { refused: 'gravity 0' }),
  proto('assembling-machine-1', 3, 3, { better: ['assembling-machine-2', 'assembling-machine-3'] }), proto('assembling-machine-2', 3, 3, { slots: 2, better: ['assembling-machine-3'] }), proto('assembling-machine-3', 3, 3, { slots: 4 }),
  proto('burner-inserter', 1, 1, { reach: { pick: [0, -1], drop: [0, 1.2] }, better: ['inserter'] }), proto('speed-module', 0, 0, { module: true }),
  proto('gun-turret', 2, 2), proto('solar-panel', 3, 3, { rotates: false }),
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

test('mixed loads: as few rockets as the weights need, each within a ton', () => {
  const grams = { [FOUNDATION]: 20000, crusher: 100000, pipe: 5000 };
  const send = shipping({ [FOUNDATION]: 60, crusher: 3, pipe: 40 }, {}, grams);
  // 1.7 t in all: two rockets, not one per item.
  assert.deepEqual(loads(send, grams), [
    [{ item: 'crusher', count: 3 }, { item: FOUNDATION, count: 35 }],
    [{ item: FOUNDATION, count: 25 }, { item: 'pipe', count: 40 }],
  ]);
  assert.equal(loads(shipping({ [FOUNDATION]: 50 }, {}, grams), grams).length, 1);
  assert.equal(loads(shipping({ [FOUNDATION]: 51 }, {}, grams), grams).length, 2);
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
type FakeOptions = { over?: string; camera?: { x: number; y: number }; deaf?: boolean; now?: number; health?: number | null; shield?: number; alerts?: { key: string; d?: number; fresh: boolean; tick?: number }[]; opens?: boolean; cells?: string[]; throwAt?: string; stock?: Record<string, number>; free?: number; builds?: boolean; hand?: string; tileGhosts?: [number, number][]; things?: Surface['things']; locked?: string[]; noSelect?: boolean; belts?: Record<string, number>; full?: boolean; blind?: boolean };
function fake(o: FakeOptions = {}) {
  const state = { mode: 1, surface: 'nauvis', opened: 0, ghost: 'inserter' as string | null, selected: false, window: null as Surface['things'][number] | null };
  const things = o.things ?? [];
  const sent: string[] = [];
  // The camera of the remote view, in tiles; a drag of d points moves it d / 16 tiles the other way.
  const camera = { ...(o.camera ?? { x: 0, y: 0 }) };
  let pressed = false, held: { x: number; y: number } | null = null, at = { x: 0, y: 0 };
  const drag = (steps: { op: string; x?: number; y?: number; down?: boolean }[]) => {
    for (const s of steps) {
      if (s.op === 'mouse_move') at = { x: s.x!, y: s.y! };
      if (s.op !== 'mouse_button') continue;
      if ((s as { button?: number }).button === 3) { if (s.down) for (let i = things.length - 1; i >= 0; i--) if (hit(things[i])) { if (things[i].ghost || !o.full) things.splice(i, 1); else things[i].marked = true; } pressed = !!s.down; if (s.down) sent.push('right'); continue; }
      if (s.down) { held = at; if (o.opens) { o.opens = false; state.opened = 1; } }
      else if (held && !o.deaf && !state.opened) { camera.x -= (at.x - held.x) / 16; camera.y -= (at.y - held.y) / 16; held = null; }
    }
  };
  const hit = (t: { x: number; y: number }) => Math.hypot(640 + (t.x - camera.x) * 16 - at.x, 360 + (t.y - camera.y) * 16 - at.y) < 2;
  const reply = (lua: string): unknown => {
    if (o.throwAt && lua.includes(o.throwAt)) throw new Error('lost');
    if (lua.includes('physical_position')) return { health: o.health === undefined ? 300 : o.health, shield: o.shield, now: o.now ?? 0, alerts: o.alerts ?? [] };
    if (lua.includes('get_transport_line')) { const item = Object.keys(o.belts ?? {}).find((n) => lua.includes(n)); sent.push('belts'); return { n: item ? o.belts![item] : 0 }; }
    if (lua.includes('not r.enabled')) return o.locked ?? [];
    if (lua.includes('A.label')) { sent.push('cells'); return { names: o.cells ?? [], tab: 0, first: true }; }
    if (lua.includes('cursor_ghost')) { const t = o.blind ? undefined : things.find(hit); return { ...state, selected: t && (t.ghost ? 'entity-ghost' : t.name), at: t && { x: t.x, y: t.y }, zoom: 0.5, tick: 1 }; }
    if (lua.includes('space_platform_state')) return { here: 'nauvis', list: [{ index: 1, name: 'one', location: o.over ?? 'nauvis', state: 'waiting_at_station', hub: true }] };
    if (lua.includes('items_to_place_this') && lua.includes('A.names')) return [...PROTOS.values()];
    if (lua.includes('lift_weight')) return lua.includes('firearm-magazine') ? { unknown: false, stack: 100, weight: 10000, lift: 1e6 } : [];
    if (lua.includes('q.surface.name')) return { name: 'platform-1' };
    if (lua.includes('hub_main')) { sent.push('stock'); return state.selected ? { stock: o.stock ?? {}, ...(o.free === undefined ? {} : { free: o.free, size: 59 }) } : {}; }
    if (lua.includes('tileGhosts')) return { surface: state.surface, hub: { x: 0, y: 0 }, tiles: floor(-5, -5, 4, 4), tileGhosts: o.tileGhosts ?? [], things };
    if (lua.includes('e.ghost_type or e.type, nil')) return state.window && { name: state.window.name, type: 'inserter', position: { x: state.window.x, y: state.window.y }, filter: { on: false, mode: 'whitelist', slots: ['', '', '', '', ''] } };
    return [];
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (req: { op: string; code?: string }) => (req.op === 'gui' ? { ok: false, error: 'no' } : { ok: true, result: JSON.stringify(reply(req.code ?? '')) }) },
    openMap: async () => { state.mode = 3; state.surface = 'platform-1'; return { ok: true }; },
    closeMap: async () => { state.mode = 1; state.surface = 'nauvis'; state.selected = false; return { ok: true }; },
    releaseAll: async () => { sent.push('release'); },
    tap: async (key: string) => { sent.push(key); if (key === 'open-character-gui' && o.hand) state.ghost = o.hand; if (key === 'toggle-menu') { state.opened = 0; state.window = null; } if (key === 'rotate') for (const t of things) if (hit(t)) t.dir = (t.dir + 4) % 16; if (key === 'clear-cursor') state.ghost = null; },
    view: async () => ({ position: { ...camera }, zoom: 0.5, render_mode: 'chart_zoomed_in', density: 2 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + (p.x - camera.x) * 16, y: 360 + (p.y - camera.y) * 16 }),
    moveMouse: async (p: { x: number; y: number }) => { at = p; sent.push('hover'); state.selected = !o.noSelect; },
    zoom: async () => ({ ok: true }),
    seq: async (steps: Parameters<typeof drag>[0]) => { sent.push('seq'); drag(steps); },
    // A click with a ghost in the hand places it (the hub builds it at once with `builds`), with an empty hand it opens the window.
    click: async (p: { x: number; y: number }) => {
      at = p; sent.push('click');
      const under = things.find(hit);
      if (state.ghost) things.push({ name: state.ghost, ghost: !o.builds, x: camera.x + (p.x - 640) / 16, y: camera.y + (p.y - 360) / 16, dir: 0, w: 1, h: 1 });
      else if (under) { state.opened = 1; state.window = under; }
    },
    until: async <T>(read: () => Promise<T>, ok: (v: T) => boolean) => { let value = await read(); for (let i = 0; i < 3 && !ok(value); i++) value = await read(); return { held: ok(value), value }; },
  };
  return { h: h as unknown as BuildHands, state, sent, camera, things, right: () => pressed };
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

test('a partial delivery: what is missing is still to be launched, as cargo with counts', async () => {
  const f = fake({ stock: { [FOUNDATION]: 2 } });
  const r = await platformBuild(f.h, { dryRun: true, entities: COLLECTOR });
  assert.equal(r.ok, true);
  assert.match(r.next!, /still to be launched, in 1 rocket: launch_rocket, target one, cargo \[\{"item": "asteroid-collector", "count": 1\}, \{"item": "space-platform-foundation", "count": 4\}\]/);
  assert.doesNotMatch(r.next!, /count 0/);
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

const HUB_THING = { name: 'space-platform-hub', ghost: false, x: 0, y: 0, dir: 0, w: 8, h: 8 };
const EDGE: Entry = { name: 'inserter', x: 3.5, y: 4.5, direction: 'north' };
const CHUNK = 'metallic-asteroid-chunk';

test('an inserter that takes from the hub and drops over the edge spills, in every direction and reach; one with floor or a thing below does not', () => {
  const s = surface(), one = (e: Entry, at = s, more: Entry[] = []) => { const p = plan([e, ...more]); return spills(p.things[0], p, at); };
  assert.equal(one(EDGE), true);
  assert.equal(one({ ...EDGE, direction: 'south' }), false);
  assert.equal(one({ name: 'inserter', x: 4.5, y: 0.5, direction: 'west' }), true);
  assert.equal(one({ name: 'inserter', x: -4.5, y: 0.5, direction: 'east' }), true);
  assert.equal(one({ name: 'inserter', x: 0.5, y: -4.5, direction: 'south' }), true);
  assert.equal(one({ name: 'inserter', x: 4.5, y: 4.5, direction: 'north' }), false); // north of it is no hub
  assert.equal(one({ ...EDGE, name: 'long-handed-inserter' }), true);
  assert.equal(one(EDGE, s, [{ name: FOUNDATION, x: 3, y: 5 }]), false);
  assert.equal(one(EDGE, surface({ tileGhosts: [[3, 5]] })), false);
  assert.equal(one(EDGE, surface({ things: [HUB_THING, { name: 'crusher', ghost: true, x: 3, y: 6.5, dir: 0, w: 2, h: 3 }] })), false);
});

test('a spilling row needs filters, unless what stands there has them', () => {
  const stands = (filter?: Surface['things'][number]['filter']) => surface({ things: [HUB_THING, { name: 'inserter', ghost: false, x: 3.5, y: 4.5, dir: 0, w: 1, h: 1, ...(filter ? { filter } : {}) }] });
  assert.match(throwers(plan([EDGE]), surface())[0], /^inserter at 3\.5, 4\.5: without filters it would throw the whole hub into space/);
  assert.equal(throwers(plan([{ ...EDGE, filters: [CHUNK] }]), surface()).length, 0);
  assert.equal(throwers(plan([EDGE]), stands()).length, 1);
  assert.equal(throwers(plan([EDGE]), stands({ mode: 'blacklist', items: ['coal'] })).length, 1);
  assert.equal(throwers(plan([EDGE]), stands({ mode: 'whitelist', items: [CHUNK] })).length, 0);
});

test('filters: 1 to 5 items, only on inserters', () => {
  const faults = (e: Partial<Entry>) => normalize([{ ...EDGE, ...e }], PROTOS).faults;
  assert.deepEqual(faults({ filters: ['a', 'b', 'c', 'd', 'e'] }), []);
  assert.match(faults({ filters: ['a', 'b', 'c', 'd', 'e', 'f'] })[0], /1 to 5/);
  assert.match(faults({ filters: [] })[0], /1 to 5/);
  assert.match(faults({ name: 'crusher', filters: ['a'] })[0], /only an inserter/);
});

test('the icons show at most four filters: with four or five asked for, four icons count as set', () => {
  const t = (...items: string[]) => ({ name: 'inserter', ghost: false, x: 0, y: 0, dir: 0, w: 1, h: 1, filter: { mode: 'whitelist' as const, items } });
  assert.equal(filtersShown(t('a', 'b'), ['b', 'a']), true);
  assert.equal(filtersShown(t('a', 'b'), ['a']), false);
  assert.equal(filtersShown(t('a', 'b', 'c', 'd'), ['a', 'b', 'c', 'd']), true);
  assert.equal(filtersShown(t('a', 'b', 'c', 'd'), ['a', 'b', 'c', 'd', 'e']), true);
  assert.equal(filtersShown(t('a', 'b', 'c'), ['a', 'b', 'c', 'd']), false);
  assert.equal(filtersShown(undefined, ['a']), false);
});

test('while the hub holds an inserter the row is refused and nothing is clicked; a dry run says launch none yet', async () => {
  const full = fake({ stock: { inserter: 1, [CHUNK]: 5 }, things: [HUB_THING] });
  const r = await platformBuild(full.h, { entities: [{ ...EDGE, filters: [CHUNK] }] });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /the hub holds 1 inserter and would build it before its filters are set/);
  assert.ok(!full.sent.includes('click'));
  const dry = await platformBuild(fake({ stock: { [CHUNK]: 5 }, things: [HUB_THING] }).h, { dryRun: true, entities: [{ ...EDGE, filters: [CHUNK] }] });
  assert.equal(dry.ok, true, dry.reason);
  assert.match(dry.next!, /^launch no inserter yet: first call platform_build again.*Launch inserters after that$/);
});

test('a ghost whose filters cannot be set is removed again, and the answer says so', async () => {
  const f = fake({ stock: {}, things: [HUB_THING], cells: ['inserter'], hand: 'inserter' }); // its window tree cannot be read
  const r = await platformBuild(f.h, { entities: [{ ...EDGE, filters: [CHUNK] }] });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /the filters could not be set \(cannot find the filter.*; the ghost was removed/);
  assert.deepEqual(f.things, [HUB_THING]);
  assert.match(r.next!, /launch no inserter yet/);
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('a read that throws between the ghost and its filters leaves no ghost', async () => {
  const f = fake({ stock: {}, things: [HUB_THING], cells: ['inserter'], hand: 'inserter', throwAt: 'e.ghost_type or e.type, nil' });
  const r = await platformBuild(f.h, { entities: [{ ...EDGE, filters: [CHUNK] }] });
  assert.equal(r.ok, false);
  assert.match(String(r.problems), /the ghost was removed/);
  assert.deepEqual(f.things, [HUB_THING]);
});

test('an inserter that was built before its filters could be set is turned round', async () => {
  const f = fake({ stock: {}, things: [HUB_THING], cells: ['inserter'], hand: 'inserter', builds: true });
  const r = await platformBuild(f.h, { entities: [{ ...EDGE, filters: [CHUNK] }] });
  assert.match(String(r.problems), /turned round and takes nothing from the hub/);
  assert.equal(f.things[1].dir, 8);
  // Placed facing north although asked to face west: it must end facing east, not merely the other way round.
  const w = fake({ stock: {}, things: [HUB_THING], cells: ['inserter'], hand: 'inserter', builds: true });
  await platformBuild(w.h, { entities: [{ name: 'inserter', x: 4.5, y: 0.5, direction: 'west', filters: [CHUNK] }] });
  assert.equal(w.things[1].dir, 4);
});

test('the look names the filters of inserters; an unset one of the plan is open', async () => {
  const things = [HUB_THING, { name: 'inserter', ghost: false, x: 3.5, y: 4.5, dir: 0, w: 1, h: 1, filter: { mode: 'whitelist' as const, items: [CHUNK] } }];
  const same = await platformBuild(fake({ stock: {}, things }).h, { dryRun: true, entities: [{ ...EDGE, filters: [CHUNK] }] });
  assert.ok(same.stands!.includes('inserter 3.5,4.5 (takes only metallic-asteroid-chunk)'));
  assert.equal(same.next, 'nothing is open');
  const other = await platformBuild(fake({ stock: {}, things }).h, { dryRun: true, entities: [{ ...EDGE, filters: ['coal'] }] });
  assert.match(other.line!, /1 without their filters/);
  assert.match(other.next!, /filters not set yet: inserter 3\.5,4\.5.*dry_run false/);
});

const am = (n: number, more: Partial<Surface['things'][number]> = {}) => ({ name: `assembling-machine-${n}`, ghost: false, x: 1.5, y: 6.5, dir: 0, w: 3, h: 3, ...more });
const AM3: Entry = { name: 'assembling-machine-3', x: 1.5, y: 6.5 };
const FOUR = Array<string>(4).fill('speed-module');

test('a better machine over a lesser one is an upgrade, step by step or over two; what is better or its ghost stays; another kind does not fit', () => {
  const over = (n: number, e: Entry, more = {}) => overStanding(plan([e]), surface({ things: [am(n, more)] }), PROTOS);
  assert.equal(over(2, AM3).plan.things[0].over, 'assembling-machine-2');
  assert.equal(over(1, AM3).plan.things[0].over, 'assembling-machine-1');
  assert.equal(over(3, AM3).plan.things[0].over, undefined);
  for (const more of [{}, { ghost: true }]) {
    const kept = over(3, { ...AM3, name: 'assembling-machine-2' }, more);
    assert.equal(kept.plan.things[0].name, 'assembling-machine-3');
    assert.match(kept.kept[0], /assembling-machine-3 1\.5,6\.5: kept, it is better than assembling-machine-2/);
  }
  // A ghost takes no upgrade (measured), nor is a thing marked for removal upgraded.
  for (const more of [{ ghost: true }, { marked: true }]) {
    const no = over(2, AM3, more);
    assert.equal(no.plan.things[0].over, undefined);
    assert.match(misfits(no.plan, surface({ tiles: floor(-5, -5, 4, 9), things: [am(2, more)] }))[0], /overlaps assembling-machine-2 \(to replace it, add a row with its name and place and remove true\)/);
  }
  assert.equal(over(2, { ...AM3, x: 2.5 }).plan.things[0].over, undefined);
});

test('an upgraded inserter keeps its direction unless the row names one; one that could empty the hub while it turns is refused', () => {
  const s = surface({ things: [HUB_THING, { name: 'burner-inserter', ghost: false, x: 3.5, y: 4.5, dir: 8, w: 1, h: 1 }] });
  const dir = (e: Entry) => overStanding(plan([e]), s, PROTOS).plan;
  assert.equal(dir({ name: 'inserter', x: 3.5, y: 4.5 }).things[0].dir, 8);
  assert.equal(dir({ name: 'inserter', x: 3.5, y: 4.5, direction: 'east' }).things[0].dir, 4);
  assert.match(riskyTurns(dir({ name: 'inserter', x: 3.5, y: 4.5 }), s)[0], /could turn it for a moment and throw the hub into space\. Remove burner-inserter first/);
  const filtered = { ...s, things: [s.things[0], { ...s.things[1], filter: { mode: 'whitelist' as const, items: [CHUNK] } }] };
  assert.deepEqual(riskyTurns(overStanding(plan([{ name: 'inserter', x: 3.5, y: 4.5 }]), filtered, PROTOS).plan, filtered), []);
});

test('modules: at most the slots of the machine asked for, only modules, and never a row of their own', () => {
  const faults = (e: Partial<Entry>) => normalize([{ ...AM3, ...e }], PROTOS).faults;
  assert.deepEqual(faults({ modules: FOUR }), []);
  assert.match(faults({ modules: [...FOUR, 'speed-module'] })[0], /it has 4 module slots, not 5/);
  assert.match(faults({ modules: ['inserter'] })[0], /no such module: inserter/);
  assert.match(faults({ name: 'speed-module' })[0], /row of their machine/);
  assert.match(faults({ name: 'inserter', modules: ['speed-module'] })[0], /it has no module slots/);
});

test('module steps: what is in or ordered counts, empty slots come first, a slot too few has no number', () => {
  const steps = (want: string[], modules?: string[], orders = modules?.map(() => '')) => moduleSteps(want, modules && { modules, orders });
  assert.deepEqual(steps(['a', 'a'], ['', '']), [{ item: 'a', slot: 0 }, { item: 'a', slot: 1 }]);
  assert.deepEqual(steps(['a', 'b'], ['b', ''], ['', 'a']), []);
  assert.deepEqual(steps(['a', 'b'], ['c', '', 'b']), [{ item: 'a', slot: 1 }]);
  assert.deepEqual(steps(['a', 'a'], ['a', 'c'], ['b', '']), [{ item: 'a', slot: 0 }, { item: 'a', slot: 1 }]);
  assert.deepEqual(steps(['a', 'a', 'a'], ['a', '']), [{ item: 'a', slot: 1 }, { item: 'a' }]);
  assert.deepEqual(steps(['a']), [{ item: 'a' }]);
});

test('an upgrade and modules count as needed until the hub has carried them out', () => {
  const need = (t: Surface['things'][number]) => { const s = surface({ things: [t] }); return needs(overStanding(plan([{ ...AM3, modules: FOUR }]), s, PROTOS).plan, s, PROTOS); };
  const all = { 'assembling-machine-3': 1, 'speed-module': 4 };
  assert.deepEqual(need(am(2, { modules: ['', ''], orders: ['', ''] })), all);
  assert.deepEqual(need(am(2, { upgrade: 'assembling-machine-3', modules: ['', ''], orders: ['speed-module', 'speed-module'] })), all);
  assert.deepEqual(need(am(3, { modules: ['speed-module', 'speed-module', '', ''], orders: ['', '', 'speed-module', ''] })), { 'speed-module': 2 });
});

test('remove: by name at any tile of the thing; another name is a fault, an empty place or what the plan put there is done', () => {
  const ghost = { name: 'asteroid-collector', ghost: true, x: -2.5, y: -6.5, dir: 0, w: 3, h: 3 }, s = surface({ things: [ghost] });
  const go = (e: Entry[]) => toRemove(plan(e), s), row = { name: 'asteroid-collector', x: -2.5, y: -6.5, remove: true };
  assert.deepEqual(go([row]).things, [ghost]);
  assert.deepEqual(go([{ ...row, x: -4, y: -8 }]).things, [ghost]);
  assert.match(go([{ ...row, name: 'crusher' }]).faults[0], /crusher at -2\.5, -6\.5: not removed, asteroid-collector is there/);
  assert.equal(go([{ ...row, x: 2.5 }]).gone.length, 1);
  const swapped = go([{ ...row, name: 'crusher' }, { name: 'asteroid-collector', x: -2.5, y: -6.5 }]);
  assert.deepEqual([swapped.faults.length, swapped.gone.length], [0, 1]);
  assert.match(normalize([{ name: FOUNDATION, x: 0, y: 0, remove: true }], PROTOS).faults[0], /foundation is not removed/);
});

test('a removal holds the right button on the thing and lets go; a full hub leaves it marked; a dry run touches nothing', async () => {
  const crusher = () => [{ name: 'crusher', ghost: false, x: 1, y: -3.5, dir: 0, w: 2, h: 3 }], entities = [{ name: 'crusher', x: 1, y: -3.5, remove: true }];
  const dry = fake({ stock: {}, things: crusher() });
  const looked = await platformBuild(dry.h, { dryRun: true, entities });
  assert.deepEqual(looked.changes, ['crusher 1,-3.5: would be removed']);
  assert.match(looked.next!, /1 parts of the plan are not done yet/);
  assert.ok(!dry.sent.includes('right'));
  const f = fake({ stock: {}, things: crusher() });
  const r = await platformBuild(f.h, { entities });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.changes, f.things, f.right()], [['crusher 1,-3.5: removed'], [], false]);
  const full = fake({ stock: {}, things: crusher(), full: true });
  assert.match((await platformBuild(full.h, { entities })).changes![0], /marked for removal, the hub has not taken it yet \(a full hub takes nothing\)/);
  assert.equal(full.right(), false);
  assert.deepEqual([full.state.mode, full.state.ghost], [1, null]);
});

test('what the cursor does not select is not removed', async () => {
  const f = fake({ stock: {}, blind: true, things: [{ name: 'crusher', ghost: false, x: 1, y: -3.5, dir: 0, w: 2, h: 3 }] });
  const r = await platformBuild(f.h, { entities: [{ name: 'crusher', x: 1, y: -3.5, remove: true }] });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /not removed, the cursor did not select it/);
  assert.ok(!f.sent.includes('right') && f.things.length === 1);
});

test('an inserter taken away at the edge would come back out of the hub before its new ghost has filters: refused', async () => {
  const f = fake({ stock: {}, things: [HUB_THING, { name: 'inserter', ghost: false, x: 3.5, y: 4.5, dir: 8, w: 1, h: 1 }] });
  const r = await platformBuild(f.h, { entities: [{ name: 'inserter', x: 3.5, y: 4.5, remove: true }, { ...EDGE, filters: [CHUNK] }] });
  assert.match(r.reason!, /the hub holds 1 inserter once the removal is done and would build it before its filters are set/);
  assert.ok(!f.sent.includes('right'));
});

test('an upgrade the game does not take is said, with nothing left in the hand', async () => {
  const f = fake({ stock: {}, things: [{ name: 'assembling-machine-2', ghost: false, x: 1.5, y: 1.5, dir: 0, w: 3, h: 3 }], cells: ['assembling-machine-3'], hand: 'assembling-machine-3' });
  const r = await platformBuild(f.h, { entities: [{ ...AM3, y: 1.5 }] });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /assembling-machine-3 at 1\.5, 1\.5: the game did not take the upgrade of assembling-machine-2/);
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('the playbook says how the cargo is made and that each launch needs a new rocket', () => {
  const text = readFileSync(playbookPath('rocket-and-platform'), 'utf8');
  assert.match(text, /foundation is 20 steel-plate and 20 copper-cable, made by you with `craft` or in an assembling machine/);
  assert.match(text, /next one needs 50 new parts/);
  assert.match(text, /ready: launch now/);
  assert.equal(text.trimEnd().split('\n').length, 121);
});

test('the line says the free slots of the hub; at five or fewer also the biggest stacks and how to free them', async () => {
  const stock = { crusher: 1, 'iron-plate': 9 };
  const few = await platformBuild(fake({ stock, free: 5 }).h, {});
  assert.match(few.line!, /; hub: 5 of 59 slots free, biggest: 9 iron-plate, 1 crusher; free slots with orbital_drop \(it sends items down to the planet, one item per call: a mixed hub needs one call per kind\)$/);
  const room = await platformBuild(fake({ stock, free: 6 }).h, {});
  assert.match(room.line!, /; hub: 6 of 59 slots free$/);
});

/** The same refused call twice: nothing is touched either time. */
async function refusedTwice(things: Surface['things'], entities: Entry[], why: RegExp) {
  const f = fake({ stock: {}, things });
  const before = JSON.stringify(things);
  for (let call = 0; call < 2; call++) {
    const r = await platformBuild(f.h, { entities });
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
  }
  assert.equal(JSON.stringify(f.things), before);
  assert.ok(!f.sent.includes('right') && !f.sent.includes('click') && !f.sent.includes('rotate'));
}

test('removing a machine for the better one that is not in the hub is refused', async () => {
  await refusedTwice([am(2, { y: 1.5 })], [{ name: 'assembling-machine-2', x: 1.5, y: 1.5, remove: true }, { ...AM3, y: 1.5 }], /would leave only a ghost.*Send only the row with the better machine/);
});

const burner = (more: Partial<Surface['things'][number]> = {}) => ({ name: 'burner-inserter', ghost: false, x: 1.5, y: 1.5, dir: 8, w: 1, h: 1, ...more });

test('an inserter upgrade without direction is refused; with it, a call after a stop turns the inserter back', async () => {
  const bare = { name: 'inserter', x: 1.5, y: 1.5 };
  await refusedTwice([burner()], [bare], /needs direction, burner-inserter there faces south/);
  // Stopped after the click: the upgrade is ordered, the inserter faces north.
  const f = fake({ stock: {}, things: [burner({ dir: 0, upgrade: 'inserter' })] });
  for (let call = 0; call < 2; call++) {
    const r = await platformBuild(f.h, { entities: [{ ...bare, direction: 'south' }] });
    assert.equal(r.ok, true, r.reason);
    assert.equal(f.things[0].dir, 8);
  }
});

test('removing the hub is refused', async () => {
  await refusedTwice([HUB_THING], [{ name: 'space-platform-hub', x: 0, y: 0, remove: true }], /the hub is not removed/);
});

const layout = (more: Partial<Layout> = {}): Layout => ({ name: 'small', hub: {}, spares: {}, groups: [
  { name: 'foundation', rows: [{ name: FOUNDATION, x: 0, y: 0 }] },
  { name: 'filtered', rows: [{ name: 'inserter', x: 4.5, y: 0.5, direction: 'west', filters: ['pipe'] }] },
  { name: 'others', rows: [{ name: 'inserter', x: 4.5, y: 2.5 }, { name: 'inserter', x: 4.5, y: 3.5 }] },
], ...more });
const others = (): Layout => layout({ groups: layout().groups.filter((g) => g.name !== 'filtered') });
const HUB_ROW = { name: 'space-platform-hub', ghost: false, x: 0, y: 0, dir: 0, w: 8, h: 8 };

test('a layout, dry run: how far it is, the loads and the counts, and no click', async () => {
  const f = fake({ stock: { inserter: 1 }, things: [HUB_ROW] });
  const r = await platformBuild(f.h, { layout: layout({ spares: { crusher: 1 } }), dryRun: true });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /^foundation 1 of 1, filtered 0 of 1, others 0 of 2/);
  assert.equal(r.finished, false);
  assert.deepEqual(r.loads, [{ rockets: 1, kg: 140, cargo: [{ item: 'inserter', count: 2 }, { item: 'crusher', count: 1 }] }]);
  assert.deepEqual(r.make, { inserter: 2, crusher: 1 });
  assert.match(r.next!, /^call platform_build with layout small and dry_run false\. After that send up: launch_rocket, target one, cargo \[\{"item":"inserter","count":2\},/);
  assert.ok(!f.sent.includes('click'));
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('a layout places what is left; a call without time places nothing and says to call again; the next one goes on', async () => {
  const f = fake({ stock: { inserter: 2 }, things: [HUB_ROW], hand: 'inserter', cells: ['inserter'], builds: true });
  const none = await platformBuild(f.h, { layout: others(), seconds: -1 });
  assert.deepEqual([none.ok, none.placed, f.things.length], [true, 0, 1]);
  assert.match(none.next!, /^call platform_build with layout small and dry_run false/);
  const r = await platformBuild(f.h, { layout: others() });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.placed, r.finished], [2, true]);
  assert.match(r.line!, /^finished: foundation 1 of 1, others 2 of 2/);
  assert.match(r.next!, /platform_go \(playbook ship-flight\)/);
  const again = await platformBuild(f.h, { layout: others() });
  assert.deepEqual([again.placed, again.finished, f.things.length], [0, true, 3]);
});

test('a filtered inserter of a layout is laid with its back to the hub, and without its filters no other inserter follows', async () => {
  const f = fake({ stock: { inserter: 3 }, things: [HUB_ROW], hand: 'inserter', cells: ['inserter'], builds: true });
  const turns = () => f.sent.filter((x) => x === 'rotate').length;
  const r = await platformBuild(f.h, { layout: layout() });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /the filters could not be set/);
  assert.equal(f.things.length, 2); // the hub and this one
  assert.equal(turns(), 0); // it is turned to the hub only with its filters
  assert.match(r.wrong!.join(), /lacks its filters \(pipe\)/);
  assert.deepEqual([f.state.mode, f.state.ghost], [1, null]);
});

test('a layout over other machines is refused, names them and changes nothing', async () => {
  for (const dryRun of [true, false]) {
    const f = fake({ stock: { inserter: 3 }, things: [HUB_ROW, { name: 'crusher', ghost: false, x: 4, y: 2.5, dir: 0, w: 2, h: 3 }], hand: 'inserter', cells: ['inserter'] });
    const r = await platformBuild(f.h, { layout: others(), dryRun });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /small does not fit on one, nothing was changed: in the way: crusher 4,2.5 where inserter goes/);
    assert.deepEqual(r.in_the_way, ['crusher 4,2.5 where inserter goes']);
    assert.doesNotMatch(r.next ?? '', /same layout/); // the same call would be refused again
    assert.ok(!f.sent.includes('click') && !f.sent.includes('right'));
    assert.equal(f.things.length, 2);
  }
});

test('a part that is not researched is left out and named; what the hub is still building is said', async () => {
  const f = fake({ things: [HUB_ROW], hand: 'inserter', cells: ['inserter'], locked: ['inserter'] });
  const r = await platformBuild(f.h, { layout: others() });
  assert.deepEqual([r.ok, r.placed], [true, 0]);
  assert.match(r.problems![0], /not researched yet, so left out: inserter/);
  assert.match(r.next!, /Research first what opens inserter/);
  const g = fake({ things: [HUB_ROW, ...[2.5, 3.5].map((y) => ({ name: 'inserter', ghost: true, x: 4.5, y, dir: 0, w: 1, h: 1 }))], stock: { inserter: 2 } });
  assert.match((await platformBuild(g.h, { layout: others(), dryRun: true })).next!, /^the hub is building from its stock/);
});

test('an attack while a layout is built ends the call; what stands stays for the next one', async () => {
  const o: FakeOptions = { stock: { inserter: 2 }, things: [HUB_ROW], hand: 'inserter', cells: ['inserter'], builds: true };
  const f = fake(o), click = f.h.click;
  f.h.click = (async (p: { x: number; y: number }) => { const r = await click(p); o.alerts = [WALL]; return r; }) as typeof click;
  const r = await platformBuild(f.h, { layout: others() });
  assert.equal(r.interrupted, 'alarm');
  assert.match(r.next!, /call again with the same layout/);
  assert.equal(f.things.length, 2);
  o.alerts = [];
  f.h.click = click;
  assert.equal((await platformBuild(f.h, { layout: others() })).finished, true);
});

const TURRET_ROW = { name: 'gun-turret', ghost: false, x: 6, y: -4, dir: 0, w: 2, h: 2 }, FEEDER = { name: 'inserter', ghost: false, x: 4.5, y: -3.5, dir: 12, w: 1, h: 1 };
const armed = (): Layout => layout({ groups: [
  { name: 'foundation', rows: [{ name: FOUNDATION, x: 5, y: -5, w: 2, h: 2 }, { name: FOUNDATION, x: 5, y: 0, w: 2, h: 3 }] },
  { name: 'filtered', rows: [{ name: 'inserter', x: 4.5, y: -3.5, direction: 'west', filters: ['firearm-magazine'] }] },
  { name: 'others', rows: [{ name: 'gun-turret', x: 6, y: -4 }, { name: 'solar-panel', x: 5.5, y: 1.5 }] },
] });

test('guns that cannot shoot over a planet with asteroids come before the ordinary next step; over nauvis nothing is said', async () => {
  const filter = { mode: 'whitelist' as const, items: ['firearm-magazine'] }, tileGhosts = floor(5, 0, 6, 2), things = () => [HUB_ROW, { ...TURRET_ROW }, { ...FEEDER, filter }];
  const say = async (over: string, stock: Record<string, number>) => (await platformBuild(fake({ over, stock, tileGhosts, things: things() }).h, { layout: armed(), dryRun: true })).next!;
  const bare = await say('vulcanus', {});
  assert.match(bare, /^the guns fall silent and asteroids come over vulcanus: no magazine in the hub, no power for the inserters\. (Send first: launch_rocket, target one, cargo \[|call platform_build)/);
  assert.match(bare, /cargo \[[^\]]*"solar-panel","count":1\}[^\]]*"firearm-magazine","count":20\}/);
  assert.match(await say('vulcanus', { 'firearm-magazine': 1 }), /^the guns fall silent and asteroids come over vulcanus: no power for the inserters\./);
  assert.doesNotMatch(await say('nauvis', {}), /silent/);
});

test('the same for a plan of single rows: what to send first, then the ordinary next step', async () => {
  const r = await platformBuild(fake({ over: 'vulcanus', things: [HUB_ROW, { ...TURRET_ROW }, { ...FEEDER }] }).h, { dryRun: true, entities: [] });
  assert.match(r.next!, /Send first: launch_rocket, target one, cargo \[\{"item":"firearm-magazine","count":10\}\], and a solar-panel, with a row for it here\. After that: nothing is open$/);
  const fine = await platformBuild(fake({ over: 'vulcanus', things: [HUB_ROW] }).h, { dryRun: true, entities: [] });
  assert.equal(fine.next, 'nothing is open');
});

test('magazines on the belts feed the guns when the hub has none: read only then, any kind counts; empty belts are said', async () => {
  const sun = { name: 'solar-panel', ghost: false, x: 5.5, y: 1.5, dir: 0, w: 3, h: 3 }, things = () => [HUB_ROW, { ...TURRET_ROW }, { ...FEEDER }, sun];
  const next = async (o: FakeOptions) => { const f = fake({ over: 'vulcanus', things: things(), ...o }), r = await platformBuild(f.h, { dryRun: true, entities: [] }); assert.equal(r.ok, true, r.reason); return [r.next, f.sent.filter((x) => x === 'belts').length] as const; };
  assert.deepEqual(await next({ belts: { 'firearm-magazine': 80 } }), ['nothing is open', 3]);
  assert.deepEqual(await next({ belts: { 'uranium-rounds-magazine': 1 } }), ['nothing is open', 3]);
  const [bare, reads] = await next({});
  assert.equal(reads, 3);
  assert.match(bare!, /^the guns fall silent and asteroids come over vulcanus: no magazine in the hub\. Send first: launch_rocket, target one, cargo \[\{"item":"firearm-magazine","count":10\}\]\. After that: nothing is open$/);
  for (const o of [{ over: 'nauvis' }, { stock: { 'firearm-magazine': 1 } }, { things: [HUB_ROW] }]) assert.deepEqual(await next(o), ['nothing is open', 0]);
});

test('loaded belts or a full hub do not help guns whose inserters are all gone', async () => {
  const sun = { name: 'solar-panel', ghost: false, x: 5.5, y: 1.5, dir: 0, w: 3, h: 3 }, other = { ...FEEDER, y: 3.5, dir: 4 }; // an inserter that loads no gun
  for (const o of [{ belts: { 'firearm-magazine': 80 } }, { stock: { 'firearm-magazine': 80 } }]) {
    const r = await platformBuild(fake({ over: 'vulcanus', things: [HUB_ROW, { ...TURRET_ROW }, sun, other], ...o }).h, { dryRun: true, entities: [] });
    assert.equal(r.next, 'the guns fall silent and asteroids come over vulcanus: no inserter loads them. Send first: an inserter for each gun-turret, with a row for it here. After that: nothing is open');
  }
  const s = (t: Partial<Surface['things'][number]>) => surface({ things: [HUB_ROW, { ...TURRET_ROW }, { ...FEEDER, ...t }] });
  assert.deepEqual([unfed(s({}), PROTOS, {}), unfed(s({ dir: 4 }), PROTOS, {}), unfed(s({ ghost: true }), PROTOS, {}), unfed(s({ ghost: true }), PROTOS, { inserter: 1 })], [false, true, true, false]);
  assert.equal(unfed(surface({ things: [HUB_ROW, { ...TURRET_ROW, ghost: true }] }), PROTOS, {}), false);
});

test('an inserter that stands the other way: a dry run says it would be turned and what it moves, the call turns it and says so; without direction it stays', async () => {
  const maker = { name: 'assembling-machine-2', ghost: false, x: 6.5, y: 1.5, dir: 0, w: 3, h: 3, recipe: 'firearm-magazine' };
  const f = fake({ stock: {}, things: [{ ...HUB_ROW }, maker, { name: 'inserter', ghost: false, x: 4.5, y: 1.5, dir: 4, w: 1, h: 1 }] }), row = { name: 'inserter', x: 4.5, y: 1.5, direction: 'west' as const };
  const dry = await platformBuild(f.h, { entities: [row], dryRun: true });
  assert.deepEqual(dry.changes, ['inserter 4.5,1.5: faces east, would be turned to west']);
  assert.deepEqual(dry.inserters, ['inserter 4.5,1.5: takes from space-platform-hub, puts into assembling-machine-2 (firearm-magazine)']);
  assert.match(dry.next!, /^1 parts of the plan are not done yet: call platform_build again/);
  assert.equal(f.things[2].dir, 4);
  await platformBuild(f.h, { entities: [{ name: 'inserter', x: 4.5, y: 1.5 }] });
  assert.equal(f.things[2].dir, 4);
  const r = await platformBuild(f.h, { entities: [row] });
  assert.equal(r.ok, true, r.reason);
  assert.equal(f.things[2].dir, 12);
  assert.deepEqual(r.changes, ['inserter 4.5,1.5: turned, it faced east, now west']);
  assert.equal(r.next, 'nothing is open');
  // The other way round it empties the assembler into the hub: the answer says that too.
  assert.deepEqual((await platformBuild(f.h, { entities: [{ ...row, direction: 'east' }], dryRun: true })).inserters, ['inserter 4.5,1.5: takes from assembling-machine-2 (firearm-magazine), puts into space-platform-hub']);
});
