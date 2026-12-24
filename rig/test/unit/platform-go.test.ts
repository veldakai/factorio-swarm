// platform_go: what keeps a platform from departing, how a plan is checked, set and read back, and that every end leaves the remote view.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTree, scheduleList, scheduleNumber, schedulePane, schedulePart, type SchedulePart } from '../../src/layout.ts';
import { readLayout, shipOf, type Layout } from '../../src/routines/platform-layout.ts';
import { stoppable } from '../../src/cancel.ts';
import { asStop, checkStops, CRITICAL_SPARES, firstFlights, flightText, holds, HUB_MAGAZINES, LEG_FLUID, lowFuel, lowSpares, MAX_STOPS, notReady, planText, platformGo, samePlan, toGo, type Flight, type GoHands, type Ready, type Stop } from '../../src/routines/platform-go.ts';

const MAG = 'firearm-magazine';
const NAUVIS: Stop = { planet: 'nauvis', wait_seconds: 30 }, VULCANUS: Stop = { planet: 'vulcanus', wait_seconds: 30 };
const good: Ready = { thrusters: [{ x: 0, y: 8.5, fuel: 1, oxidizer: 1 }], turrets: [{ x: 3, y: -6, magazines: 10 }], hub_magazines: HUB_MAGAZINES };

test('ready at exactly the limits; each thing short of them is named', () => {
  assert.deepEqual(notReady(good), []);
  assert.deepEqual(notReady({ ...good, hub_magazines: HUB_MAGAZINES - 1 }), ['the hub has 899 magazines, 900 are needed']);
  assert.deepEqual(notReady({ ...good, hub_magazines: 50 }, 50), []);
  assert.deepEqual(notReady({ ...good, turrets: [{ x: 3, y: -6, magazines: 9 }] }), ['the gun-turret at 3, -6 has 9 magazines, 10 are needed']);
  assert.deepEqual(notReady({ ...good, thrusters: [{ x: 0, y: 8.5, fuel: 0, oxidizer: 500 }, { x: 5, y: 8.5, fuel: 0, oxidizer: 0 }] }),
    ['the thruster at 0, 8.5 has no thruster-fuel', 'the thruster at 5, 8.5 has no thruster-fuel and no thruster-oxidizer']);
  assert.equal(notReady({ thrusters: [], turrets: [], hub_magazines: 0 }).length, 3);
});

test('stops are checked before anything is clicked; one that names nothing to wait for gets a time, a single one stays', () => {
  const places = ['nauvis', 'vulcanus'];
  assert.deepEqual(checkStops([{ planet: 'Nauvis' }, { planet: 'vulcanus', requests: true }], places), { stops: [NAUVIS, { planet: 'vulcanus', requests: true }] });
  assert.deepEqual(checkStops([{ planet: 'vulcanus' }], places), { stops: [{ planet: 'vulcanus' }] });
  const fault = (...s: Stop[]) => (checkStops(s, places) as { fault: string }).fault;
  assert.match(fault({ planet: 'gleba' }), /gleba is not a place you can fly to; known: nauvis, vulcanus/);
  assert.match(fault(NAUVIS, NAUVIS), /nauvis again/);
  assert.match(fault({ planet: 'nauvis', wait_seconds: 1.5 }), /whole number/);
  assert.match(fault({ planet: 'nauvis', item: MAG }), /item and count go together/);
  assert.match(fault(...Array.from({ length: MAX_STOPS + 1 }, () => NAUVIS)), /at most 8/);
});

test('conditions the tool does not set are kept in words and make another plan', () => {
  const s = asStop('nauvis', [{ type: 'time', ticks: 600 }, { type: 'item_count', item: MAG, sign: '<', count: 5, mode: 'and' }, { type: 'all_requests_satisfied', mode: 'or' }]);
  assert.deepEqual(s, { planet: 'nauvis', wait_seconds: 10, other: [`item count ${MAG} < 5`, 'or all requests satisfied'] });
  assert.equal(samePlan([s], [s]), false);
  assert.equal(samePlan([NAUVIS, VULCANUS], [NAUVIS, VULCANUS]), true);
  assert.equal(samePlan([NAUVIS, VULCANUS], [VULCANUS, NAUVIS]), false);
  assert.equal(planText([{ planet: 'nauvis', wait_seconds: 30, item: MAG, count: 400 }, { planet: 'vulcanus' }]), `1. nauvis (waits 30 s, and until the hub holds 400 ${MAG}), 2. vulcanus (does not wait), then again from 1`);
});

test('where it is, in words: standing, on the way there and back, paused between two places', () => {
  const way: Flight = { state: 'on_the_path', paused: false, at: null, from: 'nauvis', to: 'vulcanus', km: 4000.4, length: 15000, speed: 161.1, tons: 83 };
  assert.deepEqual([toGo(way, 'vulcanus'), toGo(way, 'nauvis'), toGo(way, 'gleba')], [11000, 4000, undefined]);
  assert.equal(flightText(way, 'vulcanus'), 'on the way to vulcanus, 11000 km to go, 161 km/s');
  assert.equal(flightText({ ...way, state: 'paused', paused: true, speed: 10 }, 'vulcanus'), 'paused between nauvis and vulcanus, drifting at 10 km/s; next vulcanus');
  assert.equal(flightText({ ...way, state: 'waiting_at_station', at: 'nauvis' }), 'waiting at nauvis');
});

type Cond = { type: string; mode: string; ticks?: number; item?: string; sign?: string; count?: number };
type FakeStop = { planet: string; conditions: Cond[] };
type Options = { stops?: FakeStop[]; automatic?: boolean; at?: string | null; fuel?: number; turret?: number; hub?: number; far?: boolean; tip?: boolean; deafSwitch?: boolean; onRemove?: () => void; throwAfter?: number; slowLists?: boolean; extraRow?: boolean; /** ghosts of parts and of foundation */ ghosts?: Record<string, number>; floor?: number; noThruster?: boolean; fullTank?: boolean; /** the first stop changes when the second is set */ spoilt?: boolean; /** it is under way as soon as it is automatic */ leaves?: boolean; /** what the hub holds beside magazines; one of each critical spare unless given */ spares?: string[]; /** where the thruster stands, from the hub's middle */ thruster?: { x: number; y: number }; places?: string[] };
/** A platform and its hub window: the list of stops scrolls, a click reaches what is drawn there and in sight. */
function fake(o: Options = {}) {
  const s = { mode: 1, open: false, automatic: o.automatic ?? false, stops: structuredClone(o.stops ?? []) as FakeStop[], scroll: 0, zoomed: 0, cursor: { x: 0, y: 0 }, clicks: 0, tip: o.tip ?? false, now: 0, history: [] as string[],
    popup: null as null | { kind: 'stations' | 'conditions' | 'compare' | 'seconds' | 'constant' | 'signal'; i: number; k: number; text: string; focus: boolean; picked?: string; drawn?: boolean } };
  const parts = [{ name: 'thruster', ...(o.thruster ?? { x: 0, y: 8.5 }) }, { name: 'gun-turret', x: 3, y: -6 }, { name: 'storage-tank', x: o.far ? 60 : -3.5, y: 5.5 }].filter((p) => !o.noThruster || p.name !== 'thruster');
  const places = o.places ?? ['nauvis', 'vulcanus'], items = [MAG, 'piercing-firearm-magazine'];
  type Hot = { x: number; y: number; w: number; h: number; act: () => void };
  const draw = () => {
    const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]], hot: Hot[] = [];
    const mangle = (c: string) => { const p = c.split('::').map((x) => `${x.length}${x}`).join(''); return c.includes('::') ? `N${p}E` : p; };
    const add = (cls: string, x: number, y: number, ww: number, h: number, parent: number, act?: () => void, index = 0) => { if (act) hot.push({ x, y, w: ww, h, act }); return w.push([mangle(cls), x, y, ww, h, (w[parent][5] as number) + 1, index, parent]) - 1; };
    if (!s.open) { if (s.mode === 3) add('SurfaceList::SurfaceButton', 13, 125, 150, 18, 0); return { widgets: w, hot }; }
    const win = add('SpacePlatformHubGui', 228, 165, 825, 330, 0), sw = add('LabeledSwitch', 793, 218, 115, 13, win);
    const turn = (on: boolean) => () => { if (!o.deafSwitch) { s.automatic = on; s.history.push(on ? 'automatic' : 'paused'); } };
    add('agui::Label', 793, 218, 38, 13, sw, turn(true)); add('agui::Label', 856, 218, 52, 13, sw, turn(false));
    const gui = add('ScheduleGui', 788, 235, 250, 245, win), pane = add('agui::VerticalScrollPane', 788, 235, 250, 245, gui), flow = add('agui::VerticalFlow', 788, 235, 250, 245, pane);
    let y = 238 - s.scroll * 25;
    // As the game does it: what is scrolled out of sight is not in the window; the index is the place among all.
    const seen = (at: number, h: number) => at + h > 235 && at < 480;
    const inSight = (act: () => void) => { const at = y; return () => { if (at + 11 >= 235 && at + 11 <= 480) act(); }; };
    s.stops.forEach((stop, i) => {
      const all = 48 + 25 * stop.conditions.length;
      if (!seen(y, all)) { y += all + 2; return; }
      const st = add('ScheduleStationGui', 790, y, 245, all, flow, undefined, i);
      if (seen(y, 23)) {
        const head = add('agui::Frame', 790, y, 245, 23, st);
        add('IconButton', 793, y, 18, 18, head); add('IconButton', 859, y, 10, 10, head);
        add('IconButton', 1023, y, 10, 18, head, inSight(() => { s.stops.splice(i, 1); s.history.push(`removed ${stop.planet}`); o.onRemove?.(); }));
      }
      y += 25;
      const drag = stop.conditions.length && seen(y, 25 * stop.conditions.length) ? add('ConditionDragPane', 790, y, 245, 25 * stop.conditions.length, st) : 0;
      stop.conditions.forEach((c, k) => {
        const pop = (kind: 'seconds' | 'signal' | 'compare' | 'constant') => inSight(() => { s.popup = { kind, i, k, text: kind === 'seconds' ? '30' : '0', focus: false }; });
        if (seen(y, 23)) {
          const row = add('ScheduleConditionGui', 855, y, 180, 23, drag, undefined, k);
          if (c.type === 'time') add('agui::TextButton', 858, y, 53, 18, add('ScheduleConditionGui::TimeConditionEdit', 858, y, 120, 18, row), pop('seconds'));
          if (c.type === 'item_count') { const e = add('CircuitConditionGui', 907, y, 71, 18, row); add('ChooseButton', 907, y, 18, 18, e, pop('signal')); add('agui::DropDown', 930, y, 26, 18, e, pop('compare')); add('ChooseSignalOrNumberButton', 960, y, 18, 18, e, pop('constant')); }
          add('IconButton', 1023, y, 10, 18, row);
        }
        y += 25;
      });
      if (seen(y, 23)) add('agui::TextButton', 855, y, 180, 23, st, inSight(() => { s.popup = { kind: 'conditions', i, k: 0, text: '', focus: false }; }), 2);
      y += 25;
    });
    if (seen(y, 23)) add('agui::TextButton', 790, y, 245, 23, flow, inSight(() => { s.popup = { kind: 'stations', i: 0, k: 0, text: '', focus: false }; }), 1);
    if (seen(y + 25, 23)) add('agui::Frame', 790, y + 25, 245, 23, flow, undefined, 2);
    if (seen(y + 50, 23)) add('agui::TextButton', 790, y + 50, 245, 23, flow, () => { s.history.push('interrupt'); }, 3);
    if (s.tip) add('TipsAndTricksNotificationButton', 780, 236, 300, 25, 0, () => { s.history.push('tip'); });
    const p = s.popup;
    if (!p) return { widgets: w, hot };
    hot.length = 0;
    const rows = (cls: string, names: string[], act: (n: string, k: number) => void) => { const l = add(cls, 600, 20, 180, 18 * names.length, 0); names.slice(0, o.slowLists && !p.drawn ? 1 : undefined).forEach((n, k) => add('agui::TextButton', 600, 20 + 18 * k, 180, 18, l, () => { s.popup = null; act(n, k); })); };
    const cond = () => s.stops[p.i].conditions[p.k];
    if (p.kind === 'stations') rows('StationsList', places, (planet) => { s.stops.push({ planet, conditions: [] }); s.history.push(`added ${planet}`); });
    if (p.kind === 'conditions') rows('WaitConditionsList', [...'abcdefghijkl', ...(o.extraRow ? ['m'] : [])], (_, k) => { s.stops[p.i].conditions.push({ mode: 'and', ...(k === 11 ? { type: 'time', ticks: 1800 } : k === 6 ? { type: 'item_count' } : k === 0 ? { type: 'all_requests_satisfied' } : { type: 'circuit' }) }); });
    if (p.kind === 'compare') rows('agui::ListBox', ['>', '<', '=', '≥', '≤', '≠'], (sign) => { cond().sign = sign; });
    const field = (x: number, yy: number, parent: number) => add('agui::TextField', x, yy, 50, 18, parent, () => { p.focus = true; });
    if (p.kind === 'seconds') { const n = add('NumberInputWindow', 858, 283, 185, 23, 0); field(970, 285, n); add('IconButton', 1023, 285, 18, 18, n, () => { cond().ticks = Number(p.text) * 60; if (o.spoilt && p.i === 1) s.stops[0].conditions[0].ticks = 300; s.popup = null; }); }
    if (p.kind === 'constant') { const n = add('SignalOrNumberSelectGui', 960, 0, 280, 528, 0), f = add('FrameWithSubheader', 968, 465, 265, 55, n); field(1103, 495, f); add('agui::TextButton', 1158, 495, 68, 18, f, () => { cond().count = Number(p.text); s.popup = null; }); }
    if (p.kind === 'signal') {
      const n = add('IDWithQualityIDSelectListGui', 907, 0, 280, 465, 0);
      items.filter((x) => !p.focus || x.replace(/-/g, ' ').includes(p.text)).forEach((x, k) => add('SimpleSlot', 922 + 25 * k, 78, 25, 25, n, () => { p.picked = x; }));
      add('SearchBar', 1145, 5, 15, 15, n, () => { p.focus = true; p.text = ''; });
      if (p.focus) add('agui::TextField', 1074, 4, 65, 18, n);
      const q = add('agui::Frame', 915, 435, 265, 23, n); add('QualityGui', 920, 438, 238, 18, q);
      add('IconButton', 1160, 438, 18, 18, q, () => { if (p.picked) { Object.assign(cond(), { item: p.picked, sign: '<', count: 0 }); s.popup = null; } });
    }
    return { widgets: w, hot };
  };
  const reply = (code: string): unknown => {
    if (code.includes('physical_position')) return { health: 300, now: 0, alerts: [] };
    if (code.includes('cursor_ghost')) return { surface: s.mode === 3 ? 'platform-1' : 'nauvis', mode: s.mode, zoom: 0.5, opened: s.open ? 1 : 0, tick: 1 };
    if (code.includes('interrupt_count')) {
      if (o.throwAfter !== undefined && s.clicks > o.throwAfter) throw new Error('lost');
      return s.open ? { current: 1, automatic: s.automatic, stops: s.stops, interrupts: 0 } : {};
    }
    if (code.includes('space_connection')) { const at = o.leaves && s.automatic ? null : o.at; return { state: s.automatic ? (at === null ? 'on_the_path' : 'waiting_at_station') : 'paused', paused: !s.automatic, speed: at === null ? 150 : 0, tons: 80, ...(at === null ? { from: 'nauvis', to: 'vulcanus', km: 5000, length: 15000 } : { at: at ?? 'nauvis' }) }; }
    if (code.includes('space_platform_state')) return { here: 'nauvis', list: [{ index: 1, name: 'Pelican', location: 'nauvis', state: 'paused', hub: true }] };
    if (code.includes('is_space_location_unlocked')) return places;
    if (code.includes('damaged_tiles')) return { parts, damaged: [{ name: 'gun-turret', x: 3, y: -6, health: 0.456 }], tiles: 2, ghosts: o.ghosts ?? [], floor: o.floor ?? 0 };
    if (code.includes('turret_ammo')) {
      const e = parts.find((x) => Math.hypot(640 + x.x * 5 - s.cursor.x, 360 + x.y * 5 - s.cursor.y) < 3);
      return !e || s.open ? {} : { ...e, fluids: e.name === 'thruster' ? { ...(o.fuel === 0 ? {} : { 'thruster-fuel': o.fuel ?? 900.7 }), 'thruster-oxidizer': 900 } : e.name === 'storage-tank' ? (o.fullTank === undefined ? { 'thruster-fuel': 5000 } : o.fullTank ? { 'thruster-fuel': 25000, 'thruster-oxidizer': 25000 } : {}) : {}, ammo: e.name === 'gun-turret' ? { [MAG]: o.turret ?? 10 } : {} };
    }
    if (code.includes('hub_trash')) return s.open ? { size: 59, free: 50, stacks: [{ slot: 1, name: MAG, count: o.hub ?? HUB_MAGAZINES }, ...(o.spares ?? CRITICAL_SPARES).map((name, i) => ({ slot: i + 2, name, count: 1 }))], dropSize: 10, drop: [] } : {};
    if (code.includes('q.surface.name')) return { name: 'platform-1' };
    if (code.includes('tileGhosts')) return { surface: 'platform-1', hub: { x: 0, y: 0 } };
    return { list: items.map((n, i) => ({ n, g: 'c', go: 'c', so: 'a', o: String(i), shown: true })), groups: { c: 'c' }, unknown: code.includes('A.names') ? undefined : [] };
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => {
      if (q.op !== 'gui') return { ok: true, result: JSON.stringify(q.code!.includes('moon-cheese') ? { unknown: ['moon-cheese'] } : reply(q.code!)) };
      if (s.tip && ++s.now > 8) s.tip = false;
      const { widgets } = draw();
      if (s.popup) s.popup.drawn = true; // the first read of a list came too early
      return { ok: true, widgets };
    } },
    openMap: async () => { s.mode = 3; return { ok: true }; },
    closeMap: async () => { s.mode = 1; s.open = false; s.popup = null; return { ok: true }; },
    releaseAll: async () => {},
    tap: async (key: string) => { if (key === 'toggle-menu') { if (s.popup) s.popup = null; else s.open = false; } },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 0.5, render_mode: 'chart_zoomed_in', density: 1 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * 5, y: 360 + p.y * 5 }),
    moveMouse: async (p: { x: number; y: number }) => { s.cursor = p; },
    zoom: async (n: number) => { s.zoomed += n; return { ok: true }; },
    wheel: async (n: number) => { s.scroll = Math.max(0, s.scroll - n); },
    type: async (t: string) => { if (s.popup?.focus) s.popup.text += t; },
    click: async (at: { x: number; y: number }, button = 1) => {
      s.clicks++;
      if (!s.open) { s.open = true; return; }
      if (button === 3) { if (s.popup) s.popup.text = ''; return; }
      draw().hot.filter((r) => at.x >= r.x && at.x < r.x + r.w && at.y >= r.y && at.y < r.y + r.h).pop()?.act();
    },
    seq: async () => {},
  };
  return { h: h as unknown as GoHands, s, tree: () => parseTree({ widgets: draw().widgets }, 1) };
}
const ended = (f: ReturnType<typeof fake>) => assert.deepEqual([f.s.mode, f.s.open, f.s.popup], [1, false, null]);
const time = (n: number): Cond => ({ type: 'time', mode: 'and', ticks: n * 60 });
const BOTH: FakeStop[] = [{ planet: 'nauvis', conditions: [time(30)] }, { planet: 'vulcanus', conditions: [time(30)] }];

test('the parts of the window: stops, their conditions, what is scrolled away; the lists and number boxes only when open', () => {
  const f = fake({ stops: [...BOTH, ...BOTH] });
  f.s.open = true;
  const p = schedulePane(f.tree())!;
  assert.deepEqual([[...p.stops.keys()], p.stops.get(0)!.conditions.size, p.stops.get(0)!.remove!.free, p.add], [[0, 1, 2, 3], 1, true, undefined]);
  const where = (want: SchedulePart) => { const x = schedulePart(schedulePane(f.tree())!, want); return x && typeof x === 'object' ? 'here' : x; };
  assert.deepEqual([where({ part: 'station', stops: 4 }), where({ stop: 0, part: 'remove' }), where({ stop: 3, part: 'add' }), where({ stop: 3, condition: 0, part: 'time' }), where({ stop: 0, condition: 0, part: 'item' })], ['down', 'here', 'down', 'down', null]);
  f.s.scroll = 5;
  assert.deepEqual([where({ part: 'station', stops: 4 }), where({ stop: 0, part: 'remove' }), where({ part: 'station', stops: 5 }), where({ part: 'station', stops: 3 })], ['here', 'up', null, null]);
  f.s.scroll = 0;
  assert.deepEqual([scheduleList(f.tree(), 'stations'), scheduleNumber(f.tree())], [null, null]);
  f.s.popup = { kind: 'stations', i: 0, k: 0, text: '', focus: false };
  assert.equal(scheduleList(f.tree(), 'stations')!.length, 2);
  f.s.open = false;
  assert.equal(schedulePane(f.tree()), null);
});

test('a look, by dry_run or without stops: place, plan, fuel, magazines, damage; nothing is changed', async () => {
  for (const input of [{ dryRun: true, stops: [NAUVIS, VULCANUS], start: true }, { start: false }]) {
    const f = fake({ stops: BOTH, automatic: true });
    const r = await platformGo(f.h, input);
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual([r.at, r.fuel, r.oxidizer, r.hub_magazines, r.turrets![0].magazines, r.damaged], ['nauvis', 5900, 900, 900, 10, ['gun-turret 3, -6: 45 % health', 'foundation tiles: 2']]);
    assert.match(r.line!, /^Pelican: waiting at nauvis\. Plan: 1\. nauvis \(waits 30 s\), 2\. vulcanus/);
    assert.deepEqual([f.s.stops, f.s.automatic, f.s.history], [BOTH, true, []]);
    ended(f);
  }
});

test('a new plan replaces the old one while paused, with every kind of condition, and starts', async () => {
  const f = fake({ stops: BOTH, automatic: true });
  const r = await platformGo(f.h, { stops: [{ planet: 'vulcanus', wait_seconds: 45, item: MAG, count: 600 }, { planet: 'nauvis', requests: true }], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.s.stops, [{ planet: 'vulcanus', conditions: [time(45), { type: 'item_count', mode: 'and', item: MAG, sign: '≥', count: 600 }] }, { planet: 'nauvis', conditions: [{ type: 'all_requests_satisfied', mode: 'and' }] }]);
  assert.deepEqual(f.s.history, ['paused', 'removed nauvis', 'removed vulcanus', 'added vulcanus', 'added nauvis', 'automatic']);
  assert.match(r.line!, /^plan set, automatic\. /);
  ended(f);
});

test('the same plan again only moves the switch', async () => {
  const f = fake({ stops: BOTH, automatic: true });
  assert.match((await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: false })).line!, /^the plan was set already, paused/);
  assert.equal((await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true })).started, true);
  assert.deepEqual(f.s.history, ['paused', 'automatic']);
});

test('not ready over a planet: the plan is set, it does not start and stands paused; under way it flies on with a note', async () => {
  const f = fake({ automatic: true, fuel: 0, turret: 9 });
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^not started: the thruster at 0, 8\.5 has no thruster-fuel; the gun-turret at 3, -6 has 9 magazines, 10 are needed\. The plan is set/);
  assert.deepEqual([f.s.stops, f.s.automatic], [BOTH, false]);
  ended(f);
  const g = fake({ at: null, automatic: true, stops: BOTH, turret: 9 });
  const way = await platformGo(g.h, { stops: [VULCANUS, NAUVIS], start: true });
  assert.equal(way.ok, true, way.reason);
  assert.equal(g.s.automatic, true);
  assert.match(way.note!, /it flies on although: the gun-turret/);
});

test('what holds the platform: faults over any planet, ghosts and magazines only over Nauvis, nothing under way; damaged foundation is only named', () => {
  const bad: Ready = { ...good, turrets: [{ x: 3, y: -6, magazines: 9 }], hub_magazines: 350, ghosts: { thruster: 1, 'gun-turret': 2 }, floor: 1, tiles: 2 };
  const floor = 'still ghosts: 2 gun-turret, 1 thruster, 1 foundation tiles (platform_build finishes them when the hub has the parts)';
  const short = ['the gun-turret at 3, -6 has 9 magazines, 10 are needed', 'the hub has 350 magazines, 900 are needed'];
  assert.deepEqual(notReady(bad), [floor, ...short, '2 foundation tiles are damaged']);
  assert.deepEqual([holds(bad, 'nauvis'), holds(bad, 'vulcanus'), holds(bad, null)], [[floor, ...short], [], []]);
  const kinds = Object.fromEntries([...'abcdefgh'].map((k) => [k, 2]));
  assert.match(notReady({ ...good, ghosts: kinds })[0], /^still ghosts: 2 a, .*2 f, 4 other parts \(/);
  assert.deepEqual(holds({ ...good, thrusters: [{ x: 0, y: 8.5, fuel: 0, oxidizer: 1 }], turrets: [] }, 'vulcanus').length, 2);
});

test('away from Nauvis a shortage of magazines is named and does not hold it; over Nauvis it does, and min_magazines is named', async () => {
  const single: FakeStop[] = [{ planet: 'nauvis', conditions: [] }];
  for (const [shown, stops] of [[BOTH, [NAUVIS, VULCANUS]], [single, [{ planet: 'nauvis' }]]] as [FakeStop[], Stop[]][]) {
    const f = fake({ at: 'vulcanus', automatic: true, hub: 350, turret: 9, stops: shown });
    const r = await platformGo(f.h, { stops, start: true });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual([f.s.automatic, f.s.history, r.started], [true, [], true]);
    assert.match(r.note!, /^it flies although: the gun-turret at 3, -6 has 9 magazines, 10 are needed; the hub has 350 magazines, 900 are needed/);
    ended(f);
  }
  const g = fake({ hub: 350, stops: BOTH }), r = await platformGo(g.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(r.reason!, /^not started: the hub has 350 magazines, 900 are needed; min_magazines .*Next: bring what is missing/);
  const v = fake({ at: 'vulcanus', fuel: 0, stops: BOTH, automatic: true }), held = await platformGo(v.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(held.reason!, /^not started: the thruster at 0, 8\.5 has no thruster-fuel\. .*Next: put it right on board/);
  assert.equal(v.s.automatic, false);
});

test('a part or a tile that is only a ghost keeps it paused over Nauvis; elsewhere it departs and the note names the ghosts', async () => {
  for (const [o, why] of [[{ ghosts: { inserter: 1 } }, /still ghosts: 1 inserter \(platform_build/], [{ floor: 3 }, /still ghosts: 3 foundation tiles \(platform_build/]] as [Options, RegExp][]) {
    const f = fake({ ...o, stops: BOTH }), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.match(r.not_ready!.join('; '), why);
    assert.deepEqual([f.s.automatic, f.s.history], [false, []]);
    const v = fake({ ...o, at: 'vulcanus', stops: BOTH }), left = await platformGo(v.h, { stops: [NAUVIS, VULCANUS], start: true });
    assert.equal(left.ok, true, left.reason);
    assert.deepEqual([v.s.automatic, v.s.history, left.started], [true, ['automatic'], true]);
    assert.match(left.note!, /^it flies although: still ghosts: /);
    assert.match(left.note!, why);
    assert.match(left.not_ready!.join('; '), why);
  }
});

test('less fuel than one leg used is said by the start and by the look, and holds nothing; exactly that much is enough', async () => {
  assert.deepEqual(LEG_FLUID, { out: 12_000, back: 9_000 });
  assert.deepEqual([lowFuel(12_000, 12_000, 'nauvis', 'here'), lowFuel(9000, 9000, 'vulcanus', 'here'), lowFuel(9000, 9000, null, 'next')], ['', '', '']);
  assert.match(lowFuel(11_999, 12_000, 'nauvis', 'here'), /^low fuel: 11999 thruster-fuel and 12000 thruster-oxidizer .* about 12000 of each on the way from nauvis.*start false/);
  for (const at of ['vulcanus', null]) assert.match(lowFuel(9000, 8999, at, ''), /about 9000 of each on the way back to nauvis\. Fill the tanks first$/);
  const f = fake({ fuel: 1, fullTank: false, stops: BOTH });
  const said = /low fuel: 1 thruster-fuel and 900 thruster-oxidizer .* about 12000 of each on the way from nauvis\. Fill the tanks first/;
  const look = await platformGo(f.h, { dryRun: true });
  assert.match(look.note!, said);
  assert.match(look.next!, said);
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(f.s.automatic, true);
  assert.match(r.note!, said);
  assert.match(r.next!, /Fill the tanks first: the same stops with start false hold it here/);
  const gone = fake({ fuel: 1, fullTank: false, stops: BOTH, at: null }), left = await platformGo(gone.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(left.note!, /Fill the tanks first: over the next planet the same stops with start false hold it$/); // paused under way it would drift
  const quick = fake({ stops: BOTH, leaves: true }), off = await platformGo(quick.h, { stops: [NAUVIS, VULCANUS], start: true }); // left within the call: still the leg from Nauvis
  assert.match(off.note!, /about 12000 of each on the way from nauvis\. Fill the tanks first: over the next planet/);
  const full = fake({ fullTank: true, stops: BOTH }), ok = await platformGo(full.h, { dryRun: true });
  assert.deepEqual([ok.note, ok.next], [undefined, 'ready: call platform_go with stops and start true']);
});

test('a look at a platform that is not ready says what it will do by itself and what can be done where it is', async () => {
  const next = async (o: Options) => { const f = fake({ fullTank: true, stops: BOTH, ...o }), r = await platformGo(f.h, { dryRun: true }); assert.equal(r.ok, true, r.reason); assert.deepEqual(f.s.history, []); return r.next!; };
  assert.match(await next({ automatic: true, turret: 0 }), /^it departs by itself although: the gun-turret .*The same stops with start false hold it, then bring what is missing$/);
  assert.match(await next({ automatic: true, turret: 0, at: 'vulcanus' }), /^it departs by itself although: .*start false hold it, but magazines come up only over nauvis$/);
  assert.match(await next({ turret: 0, at: 'vulcanus' }), /^it may depart although: .*nauvis among them for magazines$/);
  assert.match(await next({ turret: 0 }), /^before a departure: the gun-turret/);
  assert.match(await next({ ghosts: { inserter: 1 } }), /^before a departure: still ghosts: 1 inserter/);
  assert.match(await next({ ghosts: { inserter: 1 }, at: 'vulcanus' }), /^it may depart although: still ghosts: 1 inserter .*nauvis among them for parts$/);
  assert.match(await next({ floor: 1, turret: 0, automatic: true, at: 'vulcanus' }), /hold it, but parts and magazines come up only over nauvis$/);
  assert.match(await next({ automatic: true, turret: 0, stops: [{ planet: 'nauvis', conditions: [] }] }), /^before a departure/); // its only stop is here: it stays
  assert.match(await next({ automatic: true, fuel: 0, at: null }), /^it flies on by itself although: the thruster/);
});

test('without a thruster nothing is touched, and the look asks for nothing else', async () => {
  const f = fake({ noThruster: true, automatic: true, turret: 0, hub: 0, ghosts: { inserter: 2 }, stops: BOTH });
  const r = await platformGo(f.h, { stops: [VULCANUS, NAUVIS], start: true });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'this platform has no thruster and cannot fly; nothing was changed. Next: name another platform');
  assert.deepEqual([f.s.history, f.s.automatic, f.s.stops], [[], true, BOTH]);
  ended(f);
  const look = await platformGo(f.h, { dryRun: true });
  assert.deepEqual([look.ok, look.not_ready, look.next, look.note], [true, ['no thruster: it cannot fly'], 'this platform cannot fly: name another platform', undefined]);
});

test('a thruster that is still a ghost: nothing is touched, the next step is platform_build or to wait', async () => {
  const f = fake({ noThruster: true, automatic: true, ghosts: { thruster: 1 }, stops: BOTH }), step = 'finish the platform with platform_build, or wait until the hub has built the thruster';
  const r = await platformGo(f.h, { stops: [VULCANUS, NAUVIS], start: true });
  assert.equal(r.ok, false);
  assert.equal(r.reason, `the thruster of this platform is still a ghost, it cannot fly yet; nothing was changed. Next: ${step}`);
  assert.deepEqual([f.s.history, f.s.automatic, f.s.stops], [[], true, BOTH]);
  ended(f);
  const look = await platformGo(f.h, { dryRun: true });
  assert.deepEqual([look.ok, look.next, look.not_ready![0], look.not_ready!.length], [true, step, 'the thruster is still a ghost: it cannot fly yet', 2]);
});

test('a new plan that reads back differently never becomes automatic', async () => {
  const f = fake({ spoilt: true, automatic: true }), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^the plan reads: 1\. nauvis \(waits 5 s\).*stays paused/);
  assert.deepEqual([f.s.automatic, f.s.history.includes('automatic')], [false, false]);
  ended(f);
});

test('more stops than fit are scrolled to; a tip over a button is waited for, not clicked', async () => {
  const many: Stop[] = Array.from({ length: MAX_STOPS }, (_, i) => ({ ...(i % 2 ? VULCANUS : NAUVIS), wait_seconds: 5 + i }));
  const f = fake({ tip: true });
  const r = await platformGo(f.h, { stops: many, start: false });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.stops, many);
  assert.ok(!f.s.history.includes('tip'));
});

test('a part far from the hub is zoomed to', async () => {
  const f = fake({ far: true });
  assert.equal((await platformGo(f.h, {})).ok, true);
  assert.ok(f.s.zoomed < 0);
});

test('a list of the plan that is not filled at the first read is read again', async () => {
  const f = fake({ slowLists: true }), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: false });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.stops!.map((s) => s.planet), ['nauvis', 'vulcanus']);
});

test('wrong input opens nothing; a list or switch that is not as expected is refused', async () => {
  const f = fake();
  for (const [stop, why] of [[{ planet: 'pluto' }, /not a place/], [{ planet: 'nauvis', count: 5 }, /item and count/]] as [Stop, RegExp][]) assert.match((await platformGo(f.h, { stops: [stop] })).reason!, why);
  assert.equal(f.s.clicks, 0);
  const g = fake({ extraRow: true });
  const r = await platformGo(g.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(r.reason!, /13 rows, not the 12 expected.*unfinished plan/);
  assert.equal(g.s.automatic, false);
  ended(g);
  const d = fake({ deafSwitch: true, stops: BOTH });
  assert.match((await platformGo(d.h, { stops: [NAUVIS, VULCANUS], start: true })).reason!, /did not move/);
  ended(d);
});

test('a read that fails or a stop half way: said, the platform stays paused, nothing stays open', async () => {
  const f = fake({ throwAfter: 6 });
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /unfinished plan/);
  assert.deepEqual([r.plan, r.stops, r.line], [undefined, undefined, undefined]);
  ended(f);
  const stop = new AbortController(), g = fake({ stops: BOTH, automatic: true, onRemove: () => stop.abort() });
  const x = await stoppable(() => platformGo(g.h, { stops: [VULCANUS, NAUVIS], start: true }), { hands: {}, limitMs: 10_000, signals: [stop.signal] });
  await new Promise((d) => setTimeout(d, 1500));
  assert.notEqual(x.why, undefined);
  assert.equal(g.s.automatic, false);
  const was = [g.s.clicks, g.s.stops.length];
  await new Promise((d) => setTimeout(d, 500));
  assert.deepEqual([g.s.clicks, g.s.stops.length], was);
  ended(g);
});

const CARGO = { x: 0, y: 14.5 }, FULGORA: Stop = { planet: 'fulgora', wait_seconds: 30 }, THREE = ['nauvis', 'vulcanus', 'fulgora'];
test('a ready ship is known by its thruster, and only by just that one', () => {
  assert.equal(shipOf([CARGO])!.name, 'cargo-ship');
  assert.equal(shipOf([{ x: -6, y: 18.5 }])!.name, 'vulcanus-ship');
  assert.equal(shipOf([{ x: 10, y: 24.5 }], { x: 10, y: 10 })!.name, 'cargo-ship');
  for (const other of [[], [{ x: 0, y: 14 }], [CARGO, { x: 8, y: 14.5 }]]) assert.equal(shipOf(other), null);
  for (const name of ['cargo-ship', 'vulcanus-ship']) {
    const l = readLayout(name) as Layout;
    assert.deepEqual(l.proven, ['nauvis', 'vulcanus']);
    for (const spare of CRITICAL_SPARES) assert.ok(l.spares[spare] >= 1, name + ' has no spare ' + spare);
  }
});

test('a first flight is one to a planet not proven, not in the plan it has, and where it does not stand', () => {
  const ship = readLayout('cargo-ship') as Layout;
  assert.deepEqual(firstFlights([NAUVIS, VULCANUS], ship, [], 'nauvis'), []);
  assert.deepEqual(firstFlights([FULGORA, NAUVIS, FULGORA], ship, [NAUVIS], 'nauvis'), ['fulgora']);
  assert.deepEqual(firstFlights([FULGORA], ship, [NAUVIS, FULGORA], 'nauvis'), []);
  assert.deepEqual(firstFlights([NAUVIS, FULGORA], ship, [], 'fulgora'), []); // the way home is never held
  assert.deepEqual(firstFlights([FULGORA, VULCANUS], null, [], 'nauvis'), ['fulgora']);
});

test('a ready ship is refused its first flight to a planet it was not proven for, until go_anyway; then the same plan needs no word more', async () => {
  const f = fake({ thruster: CARGO, places: THREE, stops: BOTH, fullTank: true });
  for (const start of [true, false]) {
    const r = await platformGo(f.h, { stops: [NAUVIS, FULGORA], start });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'cargo-ship was flown only between nauvis and vulcanus, never to fulgora: the asteroids there may break it; nothing was changed. Next: stops among nauvis, vulcanus, or the same call again: go_anyway true lets it fly all the same');
    assert.deepEqual([f.s.stops, f.s.history], [BOTH, []]);
    ended(f);
  }
  const look = await platformGo(f.h, { stops: [NAUVIS, FULGORA], dryRun: true });
  assert.deepEqual([look.ok, look.layout], [true, 'cargo-ship']);
  assert.match(look.next!, /^cargo-ship was flown only .*; go_anyway true/);
  const go = await platformGo(f.h, { stops: [NAUVIS, FULGORA], start: true, goAnyway: true });
  assert.deepEqual([go.ok, go.started], [true, true]);
  assert.match(go.note!, /never to fulgora/);
  const again = await platformGo(f.h, { stops: [NAUVIS, FULGORA], start: true });
  assert.equal(again.ok, true, again.reason);
  assert.doesNotMatch(again.note ?? '', /fulgora/);
  const own = fake({ places: THREE, fullTank: true }), free = await platformGo(own.h, { stops: [FULGORA, NAUVIS], start: true }); // no ready layout: said, not held
  assert.equal(free.ok, true, free.reason);
  assert.match(free.note!, /no ship was measured on a flight to fulgora/);
});

test('missing critical spares are named before a departure and hold nothing', async () => {
  assert.equal(lowSpares(Object.fromEntries(CRITICAL_SPARES.map((n) => [n, 1])), 'nauvis'), '');
  assert.equal(lowSpares({}, null), '');
  const f = fake({ thruster: CARGO, stops: BOTH, fullTank: true, spares: ['pipe', 'storage-tank'] }), said = /no spare thruster, space-platform-foundation in the hub: .*launch_rocket brings them up before it departs$/;
  const look = await platformGo(f.h, { dryRun: true });
  assert.match(look.note!, said);
  assert.match(look.next!, said);
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.deepEqual([r.ok, r.started], [true, true]);
  assert.match(r.note!, said);
});

test('a ready ship departs with the magazines of its own layout, one less holds it; go_anyway passes every hold', async () => {
  const ask = { stops: [NAUVIS, VULCANUS], start: true }, depart = (readLayout('cargo-ship') as Layout).depart!;
  assert.equal((await platformGo(fake({ thruster: CARGO, hub: depart, stops: BOTH }).h, ask)).ok, true);
  const f = fake({ thruster: CARGO, hub: depart - 1, turret: 0, stops: BOTH }), r = await platformGo(f.h, ask);
  assert.match(r.reason!, new RegExp(`the hub has ${depart - 1} magazines, ${depart} are needed.*go_anyway true lets it fly all the same$`));
  assert.equal(f.s.automatic, false);
  const go = await platformGo(f.h, { ...ask, goAnyway: true });
  assert.deepEqual([go.ok, go.started, f.s.automatic], [true, true, true]);
  assert.match(go.note!, /^it flies although: the gun-turret/);
});
