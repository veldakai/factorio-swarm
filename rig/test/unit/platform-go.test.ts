// platform_go: what keeps a platform from departing, how a plan is checked, set and read back, and that every end leaves the remote view.
import './skip-waits.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { parseTree, scheduleList, scheduleNumber, schedulePane, schedulePart, type SchedulePart } from '../../src/layout.ts';
import { readLayout, shipOf, type Layout } from '../../src/routines/platform-layout.ts';
import { inputStop, stoppable } from '../../src/cancel.ts';
import { asStop, BACK_LEAST, BACK_MAGAZINES, checkStops, holdStop, turning, CRITICAL_SPARES, firstFlights, flightText, holds, HUB_MAGAZINES, LEG_FLUID, lowFuel, lowSpares, madeIn, MAX_STOPS, needOf, notReady, planText, platformGo, conditionLoss, lossRefusal, templateConditions, refillSeconds, byClock, loadsOf, wirable, boundSeconds, sameWay, stricter, unawaited, unloadSeconds, standsAs, type GoOptions, type Wires, gunsUse, dropStale, magazinesGone, stayMagazines, stayNote, OUT_MAGAZINES, STAY_MINUTES, LOAD_WAIT, loadWords, safeStops, samePlan, unsafePlan, waitsThere, sameRound, waitsSafely, toGo, type Flight, type GoHands, type Ready, type Stop, notAboard, LAUNCHED_TICKS, LOSE_SHIP, legsToLoad } from '../../src/routines/platform-go.ts';

const SHIPS = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ships-')), 'ships.json');
process.env.FSWARM_SHIPS_FILE = SHIPS;
const { shipLook } = await import('../../../agent/src/ship-wait-tool.ts');
after(() => fs.rmSync(path.dirname(SHIPS), { recursive: true, force: true }));
const MAG = 'firearm-magazine';
const NAUVIS: Stop = { planet: 'nauvis', wait_seconds: 30 }, VULCANUS: Stop = { planet: 'vulcanus', wait_seconds: 30 };
const good: Ready = { fuel: 12_000, oxidizer: 12_000, thrusters: [{ x: 0, y: 8.5, fuel: 1, oxidizer: 1 }], turrets: [{ x: 3, y: -6, magazines: 10 }], hub_magazines: HUB_MAGAZINES };

test('ready at exactly the limits; each thing short of them is named', () => {
  assert.deepEqual(notReady(good), []);
  assert.deepEqual(notReady({ ...good, hub_magazines: HUB_MAGAZINES - 1 }), ['the hub has 899 magazines, 900 are needed']);
  assert.deepEqual(notReady({ ...good, hub_magazines: 50 }, 'nauvis', needOf(null, 50)), []);
  assert.deepEqual(notReady({ ...good, turrets: [{ x: 3, y: -6, magazines: 9 }] }), ['the gun-turret at 3, -6 has 9 magazines, 10 are needed']);
  assert.deepEqual(notReady({ ...good, thrusters: [{ x: 0, y: 8.5, fuel: 0, oxidizer: 500 }, { x: 5, y: 8.5, fuel: 0, oxidizer: 0 }] }),
    ['the thruster at 0, 8.5 has no thruster-fuel', 'the thruster at 5, 8.5 has no thruster-fuel and no thruster-oxidizer']);
  assert.equal(notReady({ fuel: 0, oxidizer: 0, thrusters: [], turrets: [], hub_magazines: 0 }).length, 4);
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

type Cond = { type: string; mode: string; ticks?: number; item?: string; kind?: string; sign?: string; count?: number };
type FakeStop = { planet: string; conditions: Cond[] };
type Options = { /** More parts of the platform, as their panels read. */ extra?: { name: string; x: number; y: number; ammo?: Record<string, number>; temperature?: number; fuel?: Record<string, number>; burnt?: Record<string, number> }[]; /** So many ms after the key the hand still reads as before (195 and more seen). */ lateHand?: number; /** What the open hub requests and its planet has. */ asks?: unknown; stops?: FakeStop[]; automatic?: boolean; at?: string | null; fuel?: number; turret?: number; hub?: number; far?: boolean; tip?: boolean; deafSwitch?: boolean; onRemove?: () => void; throwAfter?: number; slowLists?: boolean; extraRow?: boolean; /** ghosts of parts and of foundation */ ghosts?: Record<string, number>; floor?: number; noThruster?: boolean; /** The own side's other platforms, after Pelican in the list. */ others?: { name: string; location: string | null }[]; fullTank?: boolean; /** So much of each fluid in the tank. */ tank?: number; /** the first stop changes when the second is set */ spoilt?: boolean; /** it is under way as soon as it is automatic */ leaves?: boolean; /** what the hub holds beside magazines; one of each critical spare unless given */ spares?: string[]; drop?: { slot: number; name: string; count: number }[]; /** where the thruster stands, from the hub's middle */ thruster?: { x: number; y: number }; places?: string[]; /** the stop it waits at or heads for */ current?: number; /** where it is between two planets */ way?: { from: string; to: string; km: number; length: number; speed: number }; /** free slots of the hub, and what else it holds: item, count, slots */ free?: number; cargo?: [string, number, number][]; /** the platform's things with their health */ things?: unknown[]; /** the wires of its tanks as the game shows them; none: not read */ wires?: Wires; /** the click on the hub while a wire is drawn is lost */ deafWire?: boolean | number[]; /** A silo below loads a rocket for it: a touched plan stands still while a request group is on. */ loading?: boolean; /** That rocket is on its way up. */ rising?: boolean; /** It comes after so many switchings to automatic. */ risen?: number; groups?: boolean[]; /** The index of the platform: the record of a ship belongs to it. */ ship?: number; later?: number; /** A box that is off stays off. */ deafBox?: boolean; /** The silo loads again as soon as a group is on: no moment for the switch. */ prompt?: boolean; /** What the pad below asks for and the hub holds. */ below?: { goods: { item: string; count: number }[]; way: number; tick: number; waited: number; load?: string }; /** the hub's requests */ asked?: unknown[]; interrupts?: number };
/** A platform and its hub window: the list of stops scrolls, a click reaches what is drawn there and in sight. */
function fake(o: Options = {}) {
  const s = { mode: 1, open: false, automatic: o.automatic ?? false, stops: structuredClone(o.stops ?? []) as FakeStop[], scroll: 0, zoomed: 0, cursor: { x: 0, y: 0 }, clicks: 0, tip: o.tip ?? false, now: 0, history: [] as string[], current: o.current ?? 1, blocked: !!o.loading, loads: !!o.loading, /** Sent off by a stop whose requests held with none asked for. */ left: false, groups: [...(o.groups ?? [])],
    popup: null as null | { kind: 'stations' | 'conditions' | 'compare' | 'seconds' | 'constant' | 'signal'; i: number; k: number; text: string; focus: boolean; picked?: string; drawn?: boolean } };
  let turns = 0;
  const wires = structuredClone(o.wires), FLUIDS = ['thruster-fuel', 'thruster-oxidizer', 'water'];
  const hold = { hand: '', drag: '', drawn: [] as string[], hubs: 0, ghost: '', gone: 0, keys: 0 };
  const parts = [{ name: 'thruster', ...(o.thruster ?? { x: 0, y: 8.5 }) }, { name: 'gun-turret', x: 3, y: -6 }, { name: 'storage-tank', x: o.far ? 60 : -3.5, y: 5.5 }].filter((p) => !o.noThruster || p.name !== 'thruster');
  for (const x of o.extra ?? []) parts.push(x);
  const places = o.places ?? ['nauvis', 'vulcanus'], items = [MAG, 'piercing-firearm-magazine'];
  type Hot = { x: number; y: number; w: number; h: number; act: () => void };
  const draw = () => {
    const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]], hot: Hot[] = [];
    const mangle = (c: string) => { const p = c.split('::').map((x) => `${x.length}${x}`).join(''); return c.includes('::') ? `N${p}E` : p; };
    const add = (cls: string, x: number, y: number, ww: number, h: number, parent: number, act?: () => void, index = 0) => { if (act) hot.push({ x, y, w: ww, h, act }); return w.push([mangle(cls), x, y, ww, h, (w[parent][5] as number) + 1, index, parent]) - 1; };
    if (!s.open) { if (s.mode === 3) add('SurfaceList::SurfaceButton', 13, 125, 150, 18, 0); return { widgets: w, hot }; }
    const win = add('SpacePlatformHubGui', 228, 165, 825, 330, 0), sw = add('LabeledSwitch', 793, 218, 115, 13, win);
    const turn = (on: boolean) => () => { if (!o.deafSwitch) { s.automatic = on; if (on) { turns++; s.blocked = !!o.loading && (o.rising ? !(o.risen && turns > o.risen) : s.loads && s.groups.some(Boolean)); const p = s.stops[s.current - 1]; if (s.groups.length && !s.groups.some(Boolean) && p?.planet === o.at && p?.conditions.some((c) => c.type === 'all_requests_satisfied')) s.left = true; } s.history.push(on ? 'automatic' : 'paused'); } };
    add('agui::Label', 793, 218, 38, 13, sw, turn(true)); add('agui::Label', 856, 218, 52, 13, sw, turn(false));
    s.groups.forEach((_, k) => add('agui::CheckBox', 449, 255 + 60 * k, 88, 12, add('LogisticGuiSection', 442, 250 + 60 * k, 250, 50, win), () => { if (!(o.deafBox && !s.groups[k])) s.groups[k] = !s.groups[k]; s.loads = s.groups.some(Boolean) && (s.loads || !!o.prompt); s.history.push(`group ${k + 1} ${s.groups[k] ? 'on' : 'off'}`); }));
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
        add('IconButton', 1023, y, 10, 18, head, inSight(() => { s.stops.splice(i, 1); s.history.push(`removed ${stop.planet}`); if (s.current > i + 1) s.current--; else if (s.current === i + 1) s.current = 1; o.onRemove?.(); }));
      }
      y += 25;
      const drag = stop.conditions.length && seen(y, 25 * stop.conditions.length) ? add('ConditionDragPane', 790, y, 245, 25 * stop.conditions.length, st) : 0;
      stop.conditions.forEach((c, k) => {
        const pop = (kind: 'seconds' | 'signal' | 'compare' | 'constant') => inSight(() => { s.popup = { kind, i, k, text: kind === 'seconds' ? '30' : '0', focus: false }; });
        if (seen(y, 23)) {
          const row = add('ScheduleConditionGui', 795, y, 240, 23, drag, undefined, k);
          if (k) add('agui::TextButton', 815, y - 10, 35, 18, add('agui::Frame', 813, y - 12, 40, 23, row), inSight(() => { c.mode = c.mode === 'or' ? 'and' : 'or'; }));
          if (c.type === 'time') add('agui::TextButton', 858, y, 53, 18, add('ScheduleConditionGui::TimeConditionEdit', 858, y, 120, 18, row), pop('seconds'));
          if (c.type === 'item_count' || c.type === 'circuit') { const e = add('CircuitConditionGui', 907, y, 71, 18, row); add('ChooseButton', 907, y, 18, 18, e, pop('signal')); add('agui::DropDown', 930, y, 26, 18, e, pop('compare')); add('ChooseSignalOrNumberButton', 960, y, 18, 18, e, pop('constant')); }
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
      (cond().type === 'circuit' ? FLUIDS : items).filter((x) => !p.focus || x.replace(/-/g, ' ').includes(p.text)).forEach((x, k) => add('SimpleSlot', 922 + 25 * k, 78, 25, 25, n, () => { p.picked = x; }));
      add('SearchBar', 1145, 5, 15, 15, n, () => { p.focus = true; p.text = ''; });
      if (p.focus) add('agui::TextField', 1074, 4, 65, 18, n);
      const q = add('agui::Frame', 915, 435, 265, 23, n); add('QualityGui', 920, 438, 238, 18, q);
      add('IconButton', 1160, 438, 18, 18, q, () => { if (p.picked) { Object.assign(cond(), { item: p.picked, sign: '<', count: 0, ...(cond().type === 'circuit' ? { kind: 'fluid' } : {}) }); s.popup = null; } });
    }
    return { widgets: w, hot };
  };
  const reply = (code: string): unknown => {
    if (code.includes('can_wires_reach')) return wires ?? {};
    if (code.includes('#groups')) return s.open ? { on: s.groups, ship: o.ship ?? 1, tick: (o.below?.tick ?? 0) + (o.later ?? 0), map: '7' } : {};
    if (code.includes('cargo-landing-pad')) return o.below ?? {};
    if (code.includes('is_manual and s.active')) return o.asked ?? [];
    if (code.includes('c.valid_for_read and c.name')) { const e = [...parts, ...(wires?.tanks ?? []).map((t) => ({ name: 'storage-tank', x: t.x, y: t.y })), { name: 'space-platform-hub', x: 0, y: 0 }].find((x) => Math.hypot(640 + x.x * 5 - s.cursor.x, 360 + x.y * 5 - s.cursor.y) < 3); return { hand: hold.hand || (o.lateHand && Date.now() < hold.gone + o.lateHand ? 'red-wire' : ''), alt: true, name: '', x: 0, y: 0, ...e }; }
    if (code.includes('physical_position')) return { health: 300, now: 0, alerts: [] };
    if (code.includes('cursor_ghost')) return { ...(hold.ghost ? { ghost: hold.ghost } : {}), surface: s.mode === 3 ? 'platform-1' : 'nauvis', mode: s.mode, zoom: 0.5, opened: s.open ? 1 : 0, tick: 1 };
    if (code.includes('interrupt_count')) {
      if (o.throwAfter !== undefined && s.clicks > o.throwAfter) throw new Error('lost');
      return s.open ? { name: 'Pelican', current: s.current, automatic: s.automatic, stops: s.stops, interrupts: 0 } : {};
    }
    if (code.includes('space_connection')) { const at = s.automatic && (s.left || o.leaves || (o.loading && !s.blocked && s.stops[s.current - 1]?.planet !== o.at)) ? null : o.at; return { state: s.automatic ? (at === null ? 'on_the_path' : s.blocked ? 'no_schedule' : 'waiting_at_station') : 'paused', paused: !s.automatic, speed: at === null ? 150 : 0, tons: 80, ...(at === null ? o.way ?? { from: 'nauvis', to: 'vulcanus', km: 5000, length: 15000 } : { at: at ?? 'nauvis' }) }; }
    if (code.includes('space_platform_state')) return { here: 'nauvis', list: [{ index: 1, name: 'Pelican', location: 'nauvis', state: 'paused', hub: true }, ...(o.others ?? []).map((p, i) => ({ index: i + 2, ...p, state: 'paused', hub: true }))] };
    if (code.includes('is_space_location_unlocked')) return places;
    if (code.includes('damaged_tiles')) return { parts, damaged: [{ name: 'gun-turret', x: 3, y: -6, health: 0.456 }], tiles: 2, ghosts: o.ghosts ?? [], floor: o.floor ?? 0 };
    if (code.includes('turret_ammo')) {
      const e = parts.find((x) => Math.hypot(640 + x.x * 5 - s.cursor.x, 360 + x.y * 5 - s.cursor.y) < 3);
      return !e || s.open ? {} : o.extra?.includes(e) ? { ...e, fluids: {}, ammo: (e as { ammo?: object }).ammo ?? {} } : { ...e, fluids: e.name === 'thruster' ? { ...(o.fuel === 0 ? {} : { 'thruster-fuel': o.fuel ?? 900.7 }), 'thruster-oxidizer': 900 } : e.name === 'storage-tank' ? (o.tank !== undefined ? { 'thruster-fuel': o.tank, 'thruster-oxidizer': o.tank } : o.fullTank === undefined ? { 'thruster-fuel': 25000, 'thruster-oxidizer': 24000 } : o.fullTank ? { 'thruster-fuel': 25000, 'thruster-oxidizer': 25000 } : {}) : {}, ammo: e.name === 'gun-turret' ? { [MAG]: o.turret ?? 10 } : {} };
    }
    if (code.includes('hub_trash')) return s.open ? { size: 59, free: o.free ?? 50, stacks: [...(o.cargo ?? []).flatMap(([name, count, slots], k) => Array.from({ length: slots }, (_, i) => ({ slot: 100 * (k + 1) + i, name, count: count / slots }))), { slot: 1, name: MAG, count: o.hub ?? HUB_MAGAZINES }, ...(o.spares ?? CRITICAL_SPARES).map((name, i) => ({ slot: i + 2, name, count: 1 }))], dropSize: 10, drop: o.drop ?? [] } : {};
    if (code.includes('q.surface.name')) return { name: 'platform-1' };
    if (code.includes('tileGhosts')) return { surface: 'platform-1', hub: { x: 0, y: 0 }, things: o.things ?? [] };
    if (o.asks && code.includes('transitional_request_target')) return o.asks;
    if (code.includes('p.stack_size')) return { stack: 100 };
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
    tap: async (key: string) => { if (key === 'clear-cursor') { hold.keys++; if (hold.drag) hold.drag = ''; else if (hold.hand) { hold.hand = ''; hold.gone = Date.now(); } else hold.ghost = !hold.ghost && !s.open && s.cursor.x === 640 && s.cursor.y === 360 ? 'space-platform-hub' : ''; } if (key === 'toggle-menu') { if (s.popup) s.popup = null; else s.open = false; } },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 0.5, render_mode: 'chart_zoomed_in', density: 1 }),
    toScreen: (p: { x: number; y: number }) => ({ x: 640 + p.x * 5, y: 360 + p.y * 5 }),
    moveMouse: async (p: { x: number; y: number }) => { s.cursor = p; },
    zoom: async (n: number) => { s.zoomed += n; return { ok: true }; },
    wheel: async (n: number) => { s.scroll = Math.max(0, s.scroll - n); },
    type: async (t: string) => { if (s.popup?.focus) s.popup.text += t; },
    click: async (at: { x: number; y: number }, button = 1) => {
      s.clicks++;
      if (!s.open && hold.hand) {
        const t = wires!.tanks.find((x) => Math.hypot(640 + x.x * 5 - at.x, 360 + x.y * 5 - at.y) < 3), to = t ? `${t.x}, ${t.y}` : 'hub';
        if (to === 'hub' && (o.deafWire === true || (o.deafWire || []).includes(++hold.hubs))) return;
        if (hold.drag) { hold.drawn.push(`${hold.drag} to ${to}`); for (const x of wires!.tanks) if (to === 'hub' && `${x.x}, ${x.y}` === hold.drag) x.wired = !x.wired; }
        hold.drag = to;
        return;
      }
      if (!s.open && hold.ghost) return; // it would build
      if (!s.open) { s.open = true; return; }
      if (button === 3) { if (s.popup) s.popup.text = ''; return; }
      draw().hot.filter((r) => (s.popup || at.y >= 235 || at.x < 790 || r.h === 13) && at.x >= r.x && at.x < r.x + r.w && at.y >= r.y && at.y < r.y + r.h).pop()?.act();
    },
    seq: async (steps: { key?: string; down?: boolean }[]) => { const down = steps.filter((x) => x.down).map((x) => x.key); if (down.join() === 'Left Option,R') hold.hand = 'red-wire'; },
  };
  /** The rocket has come up and all requests are there. */
  const arrive = () => { o.loading = false; o.prompt = false; s.loads = false; o.below = { goods: [], way: 0, tick: 5000, waited: 0 }; };
  return { arrive, h: h as unknown as GoHands, s, hold, wires, tree: () => parseTree({ widgets: draw().widgets }, 1) };
}
const ended = (f: ReturnType<typeof fake>) => assert.deepEqual([f.s.mode, f.s.open, f.s.popup], [1, false, null]);
const CARGO = { x: 0, y: 14.5 };
const time = (n: number): Cond => ({ type: 'time', mode: 'and', ticks: n * 60 });
const BOTH: FakeStop[] = [{ planet: 'nauvis', conditions: [time(30)] }, { planet: 'vulcanus', conditions: [time(30)] }];
const magazines = (count: number): Cond => ({ type: 'item_count', mode: 'and', item: MAG, sign: '≥', count });
/** Only so many are left, enough for the way home. */
const SINKS: Cond[] = [{ type: 'item_count', mode: 'or', item: MAG, sign: '≤', count: 440 }, magazines(400)];
/** BOTH as the tool sets it for a ship without a layout: from elsewhere, and with the ship over Nauvis. */
const SAFE: FakeStop[] = [{ planet: 'nauvis', conditions: [time(2100), magazines(900)] }, BOTH[1]], HERE: FakeStop[] = [SAFE[1], SAFE[0]];
/** The stop over Vulcanus of a ready ship: also the magazines for the way home. */
const BACK: FakeStop = { planet: 'vulcanus', conditions: [time(30), magazines(BACK_MAGAZINES)] };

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
    assert.deepEqual([r.at, r.fuel, r.oxidizer, r.hub_magazines, r.turrets![0].magazines, r.damaged], ['nauvis', 25900, 24900, 900, 10, ['gun-turret 3, -6: 45 % health', 'foundation tiles: 2']]);
    assert.match(r.line!, /^Pelican: waiting at nauvis\. Plan: 1\. nauvis \(waits 30 s\), 2\. vulcanus/);
    assert.deepEqual([f.s.stops, f.s.automatic, f.s.history], [BOTH, true, []]);
    ended(f);
  }
});

test('a new plan replaces the old one while paused, with every kind of condition, and starts', async () => {
  const f = fake({ stops: BOTH, automatic: true });
  const r = await platformGo(f.h, { stops: [{ planet: 'vulcanus', wait_seconds: 45, item: MAG, count: 600 }, { planet: 'nauvis', requests: true }], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.s.stops, [{ planet: 'vulcanus', conditions: [time(45), { type: 'item_count', mode: 'and', item: MAG, sign: '≥', count: 600 }] }, { planet: 'nauvis', conditions: [time(2100), magazines(900), { type: 'all_requests_satisfied', mode: 'and' }] }]);
  assert.deepEqual(f.s.history, ['paused', 'removed nauvis', 'removed vulcanus', 'added vulcanus', 'added nauvis', 'automatic']);
  assert.match(r.line!, /^plan set, automatic\. /);
  ended(f);
});

test('after a cut-off call only what is missing is clicked: stops that stand as wanted stay', async () => {
  const opts = { places: ['nauvis', 'vulcanus', 'gleba'] }, stops: Stop[] = [{ planet: 'vulcanus', wait_seconds: 45 }, { planet: 'gleba', wait_seconds: 40 }, { planet: 'nauvis', wait_seconds: 30 }];
  const whole = fake(opts);
  assert.equal((await platformGo(whole.h, { stops, start: true })).ok, true);
  // Cut off while the second stop was typed.
  const f = fake({ ...opts, stops: [whole.s.stops[0], { planet: 'gleba', conditions: [] }] }), r = await platformGo(f.h, { stops, start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.s.stops, whole.s.stops);
  assert.deepEqual(f.s.history, ['removed gleba', 'added gleba', 'added nauvis', 'automatic']);
});

test('a same-round change keeps the following stops that already wait as wanted', async () => {
  const opts = { places: ['nauvis', 'vulcanus', 'gleba'], at: 'vulcanus' }, stops: Stop[] = [{ planet: 'vulcanus', wait_seconds: 45 }, { planet: 'gleba', wait_seconds: 40 }, { planet: 'nauvis', wait_seconds: 30 }];
  const whole = fake(opts);
  assert.equal((await platformGo(whole.h, { stops, start: true })).ok, true);
  const old = structuredClone(whole.s.stops);
  old[2]!.conditions.push({ type: 'all_requests_satisfied', mode: 'and' }); // one too many: that stop is typed anew
  const f = fake({ ...opts, stops: old, automatic: true }), r = await platformGo(f.h, { stops, start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.s.stops, whole.s.stops);
  assert.deepEqual(f.s.history.filter((x) => /removed|added/.test(x)), ['removed nauvis', 'added nauvis']);
});

test('the same plan again only moves the switch', async () => {
  const f = fake({ stops: HERE, automatic: true });
  assert.match((await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: false })).line!, /^the plan was set already, paused/);
  assert.equal((await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true })).started, true);
  assert.deepEqual(f.s.history, ['paused', 'automatic']);
});

test('not ready over a planet: the plan is set, it does not start and stands paused; under way it flies on with a note', async () => {
  const f = fake({ automatic: true, fuel: 0, turret: 9 });
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^not started: the thruster at 0, 8\.5 has no thruster-fuel; the gun-turret at 3, -6 has 9 magazines, 10 are needed\. The plan is set/);
  assert.deepEqual([f.s.stops, f.s.automatic], [HERE, false]);
  ended(f);
  const g = fake({ at: null, automatic: true, stops: BOTH, turret: 9, current: 2 }); // on the way to vulcanus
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
  for (const [shown, stops] of [[SAFE, [NAUVIS, VULCANUS]], [HERE, [NAUVIS, VULCANUS]], [single, [{ planet: 'nauvis' }]]] as [FakeStop[], Stop[]][]) {
    const f = fake({ at: 'vulcanus', automatic: true, hub: 350, turret: 9, stops: shown });
    const r = await platformGo(f.h, { stops, start: true });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual([f.s.automatic, f.s.history, r.started], [true, [], true]);
    assert.match(r.note!, /^it flies although: the gun-turret at 3, -6 has 9 magazines, 10 are needed; the hub has 350 magazines, 900 are needed/);
    ended(f);
  }
  const g = fake({ hub: 350, stops: HERE }), r = await platformGo(g.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(r.reason!, /^not started: the hub has 350 magazines, 900 are needed; min_magazines .*Next: wait about 79 minutes \(at once when launch_rocket brings the magazines\): if it works like our measured ship it makes the missing 550 magazines by itself, then call again with the same stops/);
  const v = fake({ at: 'vulcanus', fuel: 0, stops: BOTH, automatic: true }), held = await platformGo(v.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(held.reason!, /^not started: the thruster at 0, 8\.5 has no thruster-fuel\. .*Next: put it right on board/);
  assert.equal(v.s.automatic, false);
});

test('a part or a tile that is only a ghost keeps it paused over Nauvis; elsewhere it departs and the note names the ghosts', async () => {
  for (const [o, why] of [[{ ghosts: { inserter: 1 } }, /still ghosts: 1 inserter \(platform_build/], [{ floor: 3 }, /still ghosts: 3 foundation tiles \(platform_build/]] as [Options, RegExp][]) {
    const f = fake({ ...o, stops: HERE }), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.match(r.not_ready!.join('; '), why);
    assert.deepEqual([f.s.automatic, f.s.history], [false, []]);
    const v = fake({ ...o, at: 'vulcanus', stops: SAFE }), left = await platformGo(v.h, { stops: [NAUVIS, VULCANUS], start: true });
    assert.equal(left.ok, true, left.reason);
    assert.deepEqual([v.s.automatic, v.s.history, left.started], [true, ['automatic'], true]);
    assert.match(left.note!, /^it flies although: still ghosts: /);
    assert.match(left.note!, why);
    assert.match(left.not_ready!.join('; '), why);
  }
});

test('a stop that waits for cargo that does not come: the look says why, with the finished rocket that stands idle', async () => {
  const waits = (least?: number, at = 'vulcanus') => fake({ at, automatic: true, cargo: [['plastic-bar', 1333, 14]], stops: [{ planet: 'vulcanus', conditions: [{ type: 'item_count', mode: 'and', item: 'plastic-bar', sign: '≥', count: 2000 }] }, SAFE[0]],
    asks: { platform: 'Pelican', over: at, size: 59, free: 29, items: [{ name: 'plastic-bar', count: 1333 }], loads: { 'plastic-bar': { load: 2000, stack: 100 } }, sections: [{ on: true, manual: true, slots: [{ slot: 1, name: 'plastic-bar', min: 2000, plain: true, from: 'vulcanus', least }] }],
      silos: { vulcanus: [{ x: 1, y: 2, box: true, covered: true, robots: 10, has: { 'plastic-bar': 835 }, stage: 'rocket_ready', parts: 0, needed: 50 }] } } });
  const said = /the plastic-bar does not come: a finished rocket stands on vulcanus and fills no request; plastic-bar 1333 of 2000: the missing 667 are under a full ton and its smallest load is not set; .*smallest_load 0 then sets 667/;
  assert.match((await platformGo(waits().h, { dryRun: true })).note!, said);
  for (const f of [waits(667), waits(undefined, 'nauvis')]) assert.doesNotMatch((await platformGo(f.h, { dryRun: true })).note ?? '', /does not come/);
});

test('away from Nauvis less fuel than the way back used is said by the start and by the look, and holds nothing; exactly that much is enough', async () => {
  assert.deepEqual([LEG_FLUID, BACK_LEAST], [{ out: 12_000, back: 6_500 }, 6000]);
  assert.deepEqual([lowFuel(6500, 6500, 'vulcanus', 'here'), lowFuel(6500, 6500, null, 'next'), lowFuel(0, 0, 'nauvis', 'here')], ['', '', '']); // over Nauvis it is held
  for (const at of ['vulcanus', null]) assert.match(lowFuel(6500, 6499, at, ''), /about 6500 of each on the way back to nauvis; with less it is slower\. Under 6000 fill the tanks first$/);
  const f = fake({ fuel: 1, fullTank: false, stops: SAFE, at: 'vulcanus' }), said = /low fuel: 1 thruster-fuel and 900 thruster-oxidizer .* about 6500 of each on the way back to nauvis; .*fill the tanks first/;
  const look = await platformGo(f.h, { dryRun: true });
  assert.match(look.note!, said);
  assert.match(look.next!, said);
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true }); // no layout: nobody knows whether it makes fuel there, it must not be locked in
  assert.deepEqual([r.ok, f.s.automatic], [true, true], r.reason);
  assert.match(r.next!, /fill the tanks first: the same stops with start false hold it here/);
  const gone = fake({ fuel: 1, fullTank: false, stops: SAFE, at: null }), left = await platformGo(gone.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(left.note!, /fill the tanks first: over the next planet the same stops with start false hold it$/); // paused under way it would drift
  const full = fake({ fullTank: true, stops: HERE }), ok = await platformGo(full.h, { dryRun: true });
  assert.deepEqual([ok.note, ok.next], [undefined, 'ready: call platform_go with stops and start true']);
});

test('over Nauvis it is held until both fluids are on board, exactly at the limit; the way home of a ship without a layout is free', () => {
  const cargo = needOf(readLayout('cargo-ship') as Layout), old = needOf(null), at = (fuel: number, oxidizer: number, place: string | null, need = cargo): string[] => holds({ ...good, fuel, oxidizer }, place, need);
  assert.deepEqual([cargo.magazines, cargo.fluid, old.magazines, old.fluid], [800, 13_000, 900, 12_000]);
  assert.deepEqual([at(13_000, 13_000, 'nauvis'), at(12_000, 12_000, 'nauvis', old), at(0, 0, null)], [[], [], []]);
  assert.deepEqual(at(12_999, 13_000, 'nauvis'), ['12999 thruster-fuel and 13000 thruster-oxidizer are on board, 13000 of each are needed']);
  assert.equal(at(13_000, 12_999, 'nauvis').length, 1);
  assert.equal(at(12_000, 11_999, 'nauvis', old).length, 1);
  assert.deepEqual([at(6000, 6000, 'vulcanus'), at(6000, 5999, 'vulcanus').length], [[], 1]);
  assert.deepEqual([at(1, 1, 'gleba'), at(1, 1, 'gleba', old), at(1, 1, 'vulcanus', old)], [[], [], []]); // not seen to make its own there
});

test('one sentence says what is missing and how long the ship needs to make it', () => {
  const cargo = needOf(readLayout('cargo-ship') as Layout), r: Ready = { ...good, fuel: 674, oxidizer: 674, hub_magazines: 800 };
  assert.equal(madeIn(r, 'nauvis', cargo), 'wait about 31 minutes: at its measured rate it makes the missing 12326 thruster-fuel, 12326 thruster-oxidizer by itself');
  assert.match(madeIn({ ...r, hub_magazines: 100 }, 'nauvis', cargo), /^wait about 100 minutes \(about 31 when launch_rocket brings the magazines\): .*, 700 magazines by itself$/);
  assert.match(madeIn(r, 'nauvis', needOf(null)), /^wait about 33 minutes: if it works like our measured ship it makes the missing 11326 thruster-fuel, 11326 thruster-oxidizer, 100 magazines /);
  assert.equal(madeIn({ ...r, hub_magazines: 500 }, 'vulcanus', cargo), 'wait about 49 minutes: at its measured rate it makes the missing 5326 thruster-fuel, 5326 thruster-oxidizer by itself. Its guns use about 8 magazines a minute more than it makes: bring 292 with launch_rocket from a silo on vulcanus');
  assert.match(madeIn({ ...r, hub_magazines: 792 }, 'vulcanus', cargo), /8 magazines a minute more than it makes$/);
  assert.deepEqual([madeIn(r, 'gleba', cargo), madeIn(r, null, cargo), madeIn({ ...r, fuel: 13_000, oxidizer: 13_000 }, 'nauvis', cargo)], ['', '', '']);
});

test('a round trip waits over Nauvis for magazines and as long as empty tanks fill; checked over Nauvis that stop goes last', () => {
  const need = needOf(readLayout('cargo-ship') as Layout), home = { planet: 'nauvis', wait_seconds: 1980, item: MAG, count: 800 }, there = { ...VULCANUS, item: MAG, count: 400 };
  assert.deepEqual([refillSeconds(need), refillSeconds(needOf(readLayout('vulcanus-ship') as Layout)), refillSeconds(needOf(null))], [1980, 3780, 2100]);
  assert.deepEqual(safeStops([NAUVIS, VULCANUS], need, false), [home, there]);
  assert.deepEqual(safeStops([NAUVIS, VULCANUS], need, true), [there, home]);
  assert.deepEqual(safeStops(safeStops([NAUVIS, VULCANUS], need, true), need, true), [there, home]);
  assert.deepEqual(safeStops([{ planet: 'nauvis', wait_seconds: 9000, item: MAG, count: 1000 }, VULCANUS], need, false)[0], { planet: 'nauvis', wait_seconds: 9000, item: MAG, count: 1000 });
  const coal = { planet: 'nauvis', item: 'coal', count: 1000 }; // it waits there for cargo first
  assert.deepEqual(safeStops([coal, VULCANUS], need, true), [{ ...coal, wait_seconds: 1980, magazines: 800 }, there]);
  assert.deepEqual([safeStops([{ planet: 'nauvis' }], need, true), safeStops([VULCANUS], need, true)], [[{ planet: 'nauvis' }], [VULCANUS]]);
  const plan = { current: 1, automatic: true, interrupts: 0, stops: [home, VULCANUS] };
  assert.deepEqual([plan, { ...plan, current: 2 }, { ...plan, automatic: false }, { ...plan, stops: [{ ...home, wait_seconds: 1979 }, VULCANUS] }, { ...plan, stops: [{ ...home, count: 799 }, VULCANUS] }].map((s) => waitsSafely(s, need)), [true, false, false, false, false]);
});

test('674 of each fluid over Nauvis: the ship is held with one sentence to wait by; go_anyway passes it with the same safe plan', async () => {
  const empty = { fuel: 674, fullTank: false, thruster: CARGO, hub: 800, stops: BOTH }, f = fake(empty), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^not started: 674 thruster-fuel and 900 thruster-oxidizer are on board, 13000 of each are needed\. The plan is set and the platform stays paused\. Next: wait about 31 minutes: .*, then call again with the same stops; only go_anyway with min_magazines 1 flies all the same/);
  assert.equal(f.s.automatic, false);
  assert.match((await platformGo(f.h, { dryRun: true })).next!, /^before a departure: 674 .*\. Next: wait about 31 minutes: /);
  const go = fake(empty), left = await platformGo(go.h, { stops: [VULCANUS, NAUVIS], start: true, goAnyway: true, minMagazines: LOSE_SHIP });
  assert.deepEqual([left.ok, go.s.automatic, go.s.stops], [true, true, [BACK, { planet: 'nauvis', conditions: [time(1980), magazines(800)] }]]);
  assert.match(left.note!, /^it flies although: 674 /);
  assert.doesNotMatch(left.note!, /does not wait/);
  const v = fake({ ...empty, at: 'vulcanus', stops: [] }), held = await platformGo(v.h, { stops: [NAUVIS], start: true });
  assert.match(held.reason!, /^not started: 674 .* 6000 of each are needed\. .*Next: wait about 49 minutes: /);
});

test('on later trips it waits over Nauvis by its plan: a look and a start leave it so; once it is ready a start lets it leave at once', async () => {
  const home: FakeStop = { planet: 'nauvis', conditions: [time(1980), magazines(800)] }, stops = [BACK, home];
  const o: Options = { thruster: CARGO, fuel: 674, fullTank: false, hub: 200, stops, automatic: true, current: 2 }, f = fake(o);
  assert.match((await platformGo(f.h, { dryRun: true })).next!, /^nothing: over nauvis it waits by its plan\. If it shall leave: wait about 86 minutes /);
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.deepEqual([r.ok, f.s.automatic, f.s.history], [true, true, []], r.reason);
  assert.match(r.note!, /^over nauvis it waits by its plan: wait about 86 minutes/);
  const p = fake({ ...o, automatic: false, fuel: 900, fullTank: true, hub: 800 }), go = await platformGo(p.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.deepEqual([go.ok, p.s.current, p.s.stops, p.s.automatic], [true, 1, stops, true], go.reason);
  const w = fake({ ...o, fuel: 900, fullTank: true, hub: 800 }), now = await platformGo(w.h, { stops: [NAUVIS, VULCANUS], start: true }); // waiting, and ready before its time
  assert.deepEqual([now.ok, w.s.current, w.s.stops, w.s.automatic], [true, 1, stops, true], now.reason);
});

test('a first stop over Nauvis that waits safely is in force there too: an unchanged call never pauses the ship; full tanks let it leave at once', async () => {
  const home: FakeStop = { planet: 'nauvis', conditions: [time(1980), magazines(800)] }, stops = [home, BACK], ask = { stops: [NAUVIS, VULCANUS], start: true };
  const o: Options = { thruster: CARGO, fuel: 674, fullTank: false, hub: 800, stops, automatic: true, current: 1 }, f = fake(o), r = await platformGo(f.h, ask);
  assert.deepEqual([r.ok, f.s.automatic, f.s.history, f.s.stops], [true, true, [], stops], r.reason);
  assert.match(r.note!, /^over nauvis it waits by its plan/);
  const w = fake({ ...o, fuel: 900, fullTank: true }), now = await platformGo(w.h, ask);
  assert.deepEqual([now.ok, w.s.current, w.s.stops, w.s.automatic], [true, 1, [BACK, home], true], now.reason);
});

test('the safe plan in force asked from its other stop on: held over Nauvis it is the same plan and is not paused; ready, or not waiting safely, it is set anew', async () => {
  const home: FakeStop = { planet: 'nauvis', conditions: [time(1980), magazines(800)] }, stops = [home, BACK], ask = { stops: [VULCANUS, NAUVIS], start: true };
  const o: Options = { thruster: CARGO, fuel: 674, fullTank: false, hub: 800, stops, automatic: true, current: 1 }, f = fake(o), r = await platformGo(f.h, ask);
  assert.deepEqual([r.ok, f.s.automatic, f.s.history, f.s.stops], [true, true, [], stops], r.reason);
  assert.match(r.line!, /^the plan was set already, automatic/);
  assert.match(r.note!, /^over nauvis it waits by its plan/);
  const w = fake({ ...o, fuel: 900, fullTank: true }), now = await platformGo(w.h, ask);
  assert.deepEqual([now.ok, w.s.stops, w.s.automatic], [true, [BACK, home], true], now.reason);
  const other = fake(o), longer = await platformGo(other.h, { stops: [{ ...VULCANUS, wait_seconds: 31 }, NAUVIS], start: true }); // another plan
  assert.deepEqual([longer.ok, other.s.history[0], other.s.automatic], [false, 'paused', false]);
  const three = [NAUVIS, VULCANUS, { planet: 'gleba', wait_seconds: 5 }];
  assert.deepEqual([[1, 2, 0], [2, 0, 1], [0, 2, 1]].map((k) => sameRound(k.map((i) => three[i]), three)), [true, true, false]);
  assert.equal(sameRound([NAUVIS, VULCANUS], three), false);
});

test('a wreck over Vulcanus, its collector only a ghost, gets no minutes to wait: platform_build first, launch_rocket once', async () => {
  const cargo = needOf(readLayout('cargo-ship') as Layout), low: Ready = { ...good, fuel: 0, oxidizer: 0, hub_magazines: 20 };
  assert.deepEqual([madeIn({ ...low, ghosts: { 'asteroid-collector': 1 } }, 'vulcanus', cargo), madeIn({ ...low, floor: 1 }, 'vulcanus', cargo)], ['', '']);
  assert.match(madeIn(low, 'vulcanus', cargo), /^wait about 55 minutes/);
  assert.match(madeIn({ ...low, ghosts: { 'asteroid-collector': 1 } }, 'nauvis', cargo), /^wait about /);
  const o: Options = { thruster: CARGO, at: 'vulcanus', fuel: 0, fullTank: false, hub: 20, spares: [], stops: SAFE, ghosts: { 'asteroid-collector': 1 } };
  const told = /platform_build first, parts of it are only ghosts: it names what is missing\. Send that and magazines up with launch_rocket from a silo on vulcanus/;
  const f = fake(o), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  const says = [r.reason!, (await platformGo(fake(o).h, { dryRun: true })).next!, (await platformGo(fake({ ...o, automatic: true }).h, { dryRun: true })).next!];
  assert.deepEqual([r.ok, f.s.automatic], [false, false]);
  for (const text of says) {
    assert.match(text, told);
    assert.doesNotMatch(text, /minutes|by itself it|makes the missing/);
    assert.equal(text.split('launch_rocket').length, 2, text);
  }
  assert.match(r.note!, /^no spare thruster/); // the spares are still said, beside it
  const fed = await platformGo(fake({ ...o, hub: 400 }).h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(fed.reason!, /it names what is missing\. Send that up with launch_rocket/);
});

test('over Vulcanus a ready ship is held under 400 magazines in the hub or 10 in a turret; other planets and other ships are free', async () => {
  const cargo = needOf(readLayout('cargo-ship') as Layout), at = (hub: number, turret: number, place: string | null, need = cargo): string[] => holds({ ...good, turrets: [{ x: 3, y: -6, magazines: turret }], hub_magazines: hub }, place, need);
  assert.equal(BACK_MAGAZINES, 400);
  assert.deepEqual([at(400, 10, 'vulcanus'), at(0, 0, 'gleba'), at(0, 0, null), at(0, 0, 'vulcanus', needOf(null))], [[], [], [], []]);
  assert.deepEqual(at(399, 10, 'vulcanus'), ['the hub has 399 magazines, 400 are needed']);
  assert.deepEqual(at(400, 9, 'vulcanus'), ['the gun-turret at 3, -6 has 9 magazines, 10 are needed']);
  assert.deepEqual(at(50, 10, 'vulcanus', needOf(readLayout('cargo-ship') as Layout, 50)), []); // min_magazines
  const o: Options = { thruster: CARGO, at: 'vulcanus', fullTank: true, stops: SAFE, hub: 399 }, ask = { stops: [NAUVIS, VULCANUS], start: true }, f = fake(o), r = await platformGo(f.h, ask);
  assert.match(r.reason!, /^not started: the hub has 399 magazines, 400 are needed; min_magazines .* Next: bring magazines with launch_rocket from a silo on vulcanus, then call again .*go_anyway true lets it fly/);
  assert.equal(f.s.automatic, false);
  const go = fake(o), left = await platformGo(go.h, { ...ask, goAnyway: true });
  assert.deepEqual([left.ok, go.s.automatic], [true, true], left.reason);
  assert.equal((await platformGo(fake({ ...o, hub: 400 }).h, ask)).ok, true);
});

test('under way the plan in force is kept, whichever order the tool gave it; an older one is named', async () => {
  for (const stops of [HERE, SAFE, BOTH]) {
    const f = fake({ at: null, automatic: true, fullTank: true, stops }), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
    assert.deepEqual([r.ok, f.s.history], [true, []], r.reason);
    assert.equal(/does not wait over nauvis .* over the next planet$/.test(r.note ?? ''), stops === BOTH);
  }
});

test('cargo to wait for over Nauvis and the magazines are two conditions of one stop', async () => {
  const f = fake({ fullTank: true }), r = await platformGo(f.h, { stops: [{ planet: 'nauvis', item: 'piercing-firearm-magazine', count: 50 }, VULCANUS], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.s.stops[0], { planet: 'nauvis', conditions: [time(2100), { ...magazines(50), item: 'piercing-firearm-magazine' }, magazines(900)] });
  assert.match(r.plan!, /until the hub holds 50 piercing-firearm-magazine, and until the hub holds 900 firearm-magazine\)/);
});

test('a look at a platform that is not ready says what it will do by itself and what can be done where it is', async () => {
  const next = async (o: Options) => { const f = fake({ fullTank: true, stops: HERE, ...o }), r = await platformGo(f.h, { dryRun: true }); assert.equal(r.ok, true, r.reason); assert.deepEqual(f.s.history, []); return r.next!; };
  assert.match(await next({ automatic: true, turret: 0 }), /^it departs by itself although: the gun-turret .*The same stops with start false hold it, then the hub holds firearm-magazine: look at the inserter of the gun-turret at 3, -6$/);
  assert.match(await next({ automatic: true, turret: 9, at: 'vulcanus' }), /^it departs by itself although: .*start false hold it; magazines come up from a silo on vulcanus, or over nauvis$/);
  assert.match(await next({ turret: 9, at: 'vulcanus' }), /^it may depart although: .*with start true and stops; magazines come up from a silo on vulcanus, or over nauvis$/);
  assert.match(await next({ turret: 0 }), /^before a departure: the gun-turret/);
  assert.match(await next({ ghosts: { inserter: 1 } }), /^before a departure: still ghosts: 1 inserter/);
  assert.match(await next({ ghosts: { inserter: 1 }, at: 'vulcanus' }), /^it may depart although: still ghosts: 1 inserter .*; parts come up from a silo on vulcanus, or over nauvis$/);
  assert.match(await next({ floor: 1, turret: 9, automatic: true, at: 'vulcanus' }), /hold it; parts and magazines come up from a silo on vulcanus, or over nauvis$/);
  assert.match(await next({ automatic: true, turret: 0, stops: [{ planet: 'nauvis', conditions: [] }] }), /^before a departure/); // its only stop is here: it stays
  assert.match(await next({ automatic: true, fuel: 0, at: null }), /^it flies on by itself although: the thruster/);
});

test('without a thruster nothing is touched, and the look asks for nothing else', async () => {
  const f = fake({ noThruster: true, automatic: true, turret: 0, hub: 0, ghosts: { inserter: 2 }, stops: BOTH });
  const r = await platformGo(f.h, { stops: [VULCANUS, NAUVIS], start: true });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'this platform has no thruster and cannot fly; nothing was changed. Next: finish it with platform_build. It is your only platform with a hub');
  assert.deepEqual([f.s.history, f.s.automatic, f.s.stops], [[], true, BOTH]);
  ended(f);
  const look = await platformGo(f.h, { dryRun: true });
  assert.deepEqual([look.ok, look.not_ready, look.next, look.note], [true, ['no thruster: it cannot fly'], 'this platform cannot fly. It is your only platform with a hub', undefined]);
});

test('without a thruster the answer ends with the other platforms of the list it read, and says their thrusters were not read', async () => {
  const f = fake({ noThruster: true, others: [{ name: 'Nirahiel', location: 'nauvis' }, { name: 'Binaryblade', location: null }] });
  const end = 'Your other platforms: Nirahiel (at nauvis), Binaryblade (travelling). The list shows no thrusters: platform_go with dry_run true and a name says whether that one flies';
  const r = await platformGo(f.h, { platform: 'Pelican', stops: [VULCANUS, NAUVIS], start: true });
  assert.equal(r.reason, `this platform has no thruster and cannot fly; nothing was changed. Next: where the order means a ship that flies, name that one. ${end}`);
  assert.equal((await platformGo(f.h, { platform: 'Pelican', dryRun: true })).next, `this platform cannot fly. ${end}`);
});

test('a thruster that is still a ghost: nothing is touched, the next step is platform_build or to wait', async () => {
  const f = fake({ noThruster: true, automatic: true, ghosts: { thruster: 1 }, stops: BOTH }), step = 'finish the platform with platform_build, or wait until the hub has built the thruster';
  const r = await platformGo(f.h, { stops: [VULCANUS, NAUVIS], start: true });
  assert.equal(r.ok, false);
  assert.equal(r.reason, `the thruster of this platform is still a ghost, it cannot fly yet; nothing was changed. Next: ${step}. It is your only platform with a hub`);
  assert.deepEqual([f.s.history, f.s.automatic, f.s.stops], [[], true, BOTH]);
  ended(f);
  const look = await platformGo(f.h, { dryRun: true });
  assert.deepEqual([look.ok, look.next, look.not_ready![0], look.not_ready!.length], [true, `${step}. It is your only platform with a hub`, 'the thruster is still a ghost: it cannot fly yet', 2]);
});

test('a new plan that reads back differently never becomes automatic', async () => {
  const f = fake({ spoilt: true, automatic: true }), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^the plan reads: 1\. vulcanus \(waits 5 s\).*stays paused/);
  assert.deepEqual([f.s.automatic, f.s.history.includes('automatic')], [false, false]);
  ended(f);
});

test('more stops than fit are scrolled to; a tip over a button is waited for, not clicked', async () => {
  const many: Stop[] = Array.from({ length: MAX_STOPS }, (_, i) => ({ ...(i % 2 ? VULCANUS : NAUVIS), wait_seconds: 5 + i }));
  const f = fake({ tip: true, at: 'vulcanus' });
  const r = await platformGo(f.h, { stops: many, start: false });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.stops, many.map((s) => (s.planet === 'nauvis' ? { ...s, wait_seconds: 2100, item: MAG, count: 900 } : s)));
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
  assert.deepEqual(r.stops!.map((s) => s.planet), ['vulcanus', 'nauvis']);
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

const AQUILO: Stop = { planet: 'aquilo', wait_seconds: 30 }, THREE = ['nauvis', 'vulcanus', 'aquilo'];
test('a ready ship is known by its thruster, and only by just that one', () => {
  assert.equal(shipOf([CARGO])!.name, 'cargo-ship');
  assert.equal(shipOf([{ x: -6, y: 18.5 }])!.name, 'vulcanus-ship');
  assert.equal(shipOf([{ x: 10, y: 24.5 }], { x: 10, y: 10 })!.name, 'cargo-ship');
  for (const other of [[], [{ x: 0, y: 14 }], [CARGO, { x: 8, y: 14.5 }]]) assert.equal(shipOf(other), null);
  for (const name of ['cargo-ship', 'vulcanus-ship']) {
    const l = readLayout(name) as Layout;
    assert.deepEqual(l.proven, name === 'cargo-ship' ? ['nauvis', 'vulcanus', 'fulgora', 'gleba'] : ['nauvis', 'vulcanus']);
    for (const spare of CRITICAL_SPARES) assert.ok(l.spares[spare] >= 1, name + ' has no spare ' + spare);
  }
});

test('a first flight is one to a planet not proven, and where it does not stand; under way the plan it has is let through', () => {
  const ship = readLayout('cargo-ship') as Layout;
  assert.deepEqual(firstFlights([NAUVIS, VULCANUS], ship, [], 'nauvis'), []);
  assert.deepEqual(firstFlights([{ planet: 'gleba' }, NAUVIS], ship, [], 'nauvis'), []); // measured 29 Dec 2026
  assert.deepEqual(legsToLoad('nauvis', ['gleba', 'nauvis'], (p) => !!ship.no_supply?.[p]).map((l) => [l.to, l.least, l.most]), [['gleba', 104, 186], ['nauvis', 104, 186]]); // no silo there: the way home is counted too
  assert.deepEqual(firstFlights([AQUILO, NAUVIS, AQUILO], ship, [NAUVIS], 'nauvis'), ['aquilo']);
  assert.deepEqual(firstFlights([AQUILO], ship, [NAUVIS, AQUILO], null), []); // under way
  assert.deepEqual(firstFlights([AQUILO], ship, [NAUVIS, AQUILO], 'nauvis'), ['aquilo']);
  assert.deepEqual(firstFlights([NAUVIS, AQUILO], ship, [], 'aquilo'), []); // the way home is never held
  assert.deepEqual(firstFlights([AQUILO, VULCANUS], null, [], 'nauvis'), ['aquilo']);
});

test('a ready ship is refused its first flight to a planet it was not proven for, until the gamble; the plan it then has lets nothing through while it stands', async () => {
  const f = fake({ thruster: CARGO, places: THREE, stops: BOTH, fullTank: true });
  for (const start of [true, false]) {
    const r = await platformGo(f.h, { stops: [NAUVIS, AQUILO], start });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'cargo-ship was flown only between nauvis and vulcanus and fulgora and gleba, never to aquilo: the asteroids there may break it; nothing was changed. Next: stops among nauvis, vulcanus, fulgora, gleba; only go_anyway with min_magazines 1 flies all the same, and the ship may be lost (operator, or an order with \'This once: go_anyway\'; else wait or ask the lead)');
    assert.deepEqual([f.s.stops, f.s.history], [BOTH, []]);
    ended(f);
  }
  const look = await platformGo(f.h, { stops: [NAUVIS, AQUILO], dryRun: true });
  assert.deepEqual([look.ok, look.layout], [true, 'cargo-ship']);
  assert.match(look.next!, /^cargo-ship was flown only .*; only go_anyway with min_magazines 1/);
  assert.equal((await platformGo(f.h, { stops: [NAUVIS, AQUILO], start: true, goAnyway: true })).ok, false);
  const go = await platformGo(f.h, { stops: [NAUVIS, AQUILO], start: true, goAnyway: true, minMagazines: LOSE_SHIP, replaceSchedule: true });
  assert.deepEqual([go.ok, go.started], [true, true]);
  assert.match(go.note!, /never to aquilo/);
  const again = await platformGo(f.h, { stops: [NAUVIS, AQUILO], start: true });
  assert.equal(again.ok, false);
  assert.match(again.reason!, /never to aquilo/);
  const own = fake({ places: THREE, fullTank: true }), free = await platformGo(own.h, { stops: [AQUILO, NAUVIS], start: true }); // no ready layout: said, not held
  assert.equal(free.ok, true, free.reason);
  assert.match(free.note!, /no ship was measured on a flight to aquilo/);
});

test('aquilo in the plan of a cargo-ship that stands over nauvis is refused without min_magazines 1', async () => {
  const stops: FakeStop[] = [BOTH[0], { ...BOTH[1], planet: 'aquilo' }], ask = { stops: [NAUVIS, AQUILO], start: true };
  for (const goAnyway of [false, true]) {
    const f = fake({ thruster: CARGO, places: THREE, stops, fullTank: true, hub: 900 }), r = await platformGo(f.h, { ...ask, goAnyway });
    assert.match(r.reason!, /never to aquilo.*only go_anyway with min_magazines 1/);
    assert.deepEqual([r.ok, f.s.automatic, f.s.history], [false, false, []]);
  }
  const flown = await platformGo(fake({ thruster: CARGO, places: THREE, stops, fullTank: true, hub: 900 }).h, { ...ask, goAnyway: true, minMagazines: LOSE_SHIP, replaceSchedule: true });
  assert.deepEqual([flown.ok, flown.started], [true, true], flown.reason);
});

test('over fulgora ghosts and a hurt thruster hold the way to vulcanus, not the way home', async () => {
  const thruster = { name: 'thruster', health: 0.2, ghost: false, x: 0, y: 14, dir: 0, w: 1, h: 1 };
  const make = () => fake({ thruster: CARGO, places: ALL_THREE, at: 'fulgora', stops: [SHORT(600), FACTS], automatic: true, hub: 900, fullTank: true, wires: WIRED, things: [thruster], ghosts: { inserter: 1 } });
  for (const goAnyway of [false, true]) {
    const f = make(), r = await platformGo(f.h, { stops: [VULCANUS, FULGORA], start: true, goAnyway });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /cannot go on to vulcanus like this: thruster at 20 percent; still ghosts: 1 inserter/);
    assert.deepEqual(f.s.history, []);
    const home = await platformGo(make().h, { stops: [NAUVIS, FULGORA], start: true, goAnyway });
    assert.deepEqual([home.ok, home.started], [true, true], home.reason);
  }
});

test('a refusal for a hurt thruster of a ship on automatic says that its plan may still fly it', async () => {
  const thruster = { name: 'thruster', health: 0.2, ghost: false, x: 0, y: 14, dir: 0, w: 1, h: 1 };
  const f = fake({ thruster: CARGO, fullTank: true, hub: 900, stops: BOTH, automatic: true, things: [thruster] });
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(r.reason!, /Its plan may still fly it: the same stops with start false hold it\. Nothing was changed$/);
  assert.equal(f.s.automatic, true);
});

test('pausing the plan a ship has is not refused for an unproven planet in it; a new one still is', async () => {
  const stops: FakeStop[] = [{ ...BOTH[1], planet: 'aquilo' }, BOTH[0]], make = () => fake({ thruster: CARGO, places: ALL_THREE.concat('aquilo', 'shattered-planet'), stops, automatic: true, fullTank: true, hub: 900 });
  const f = make(), r = await platformGo(f.h, { stops: [AQUILO, NAUVIS], start: false });
  assert.equal(r.ok, true, r.reason);
  assert.equal(f.s.automatic, false);
  const g = make(), no = await platformGo(g.h, { stops: [{ planet: 'shattered-planet', wait_seconds: 30 }, NAUVIS], start: false });
  assert.equal(no.ok, false);
  assert.match(no.reason!, /never to shattered-planet/);
  assert.deepEqual([g.s.history, g.s.automatic], [[], true]);
});

const ALL_THREE = ['nauvis', 'vulcanus', 'fulgora'], FULGORA: Stop = { planet: 'fulgora', wait_seconds: 600 };
const few: Cond = { type: 'item_count', mode: 'or', item: MAG, sign: '≤', count: 440 };
/** A stop over Fulgora as the tool sets it. */
const SHORT = (seconds = 900, ...cargo: Cond[]): FakeStop => ({ planet: 'fulgora', conditions: [time(seconds), few, ...cargo] });
/** Whether the game lets a ship go: one of the groups between two "or" holds. Fluids are nought. */
const letsGo = (stop: FakeStop, seconds: number, hub: Record<string, number>): boolean => {
  const holds1 = (c: Cond): boolean => { const n = hub[c.item!] ?? 0; return c.type === 'time' ? seconds * 60 >= c.ticks! : c.type === 'item_count' ? (c.sign === '≤' ? n <= c.count! : c.sign === '≥' ? n >= c.count! : n === c.count!) : false; };
  const groups: Cond[][] = [];
  for (const [i, c] of stop.conditions.entries()) if (!i || c.mode === 'or') groups.push([c]); else groups.at(-1)!.push(c);
  return groups.some((g) => g.every(holds1));
};
test('cargo-ship flies to Fulgora without go_anyway; vulcanus-ship and a ship that is no ready layout are told that it is a first flight', async () => {
  assert.deepEqual(firstFlights([NAUVIS, FULGORA], readLayout('vulcanus-ship') as Layout, [], 'nauvis'), ['fulgora']);
  assert.deepEqual(firstFlights([NAUVIS, FULGORA, VULCANUS], null, [], 'nauvis'), ['fulgora']);
  const f = fake({ thruster: CARGO, places: ALL_THREE, stops: BOTH, fullTank: true }), go = await platformGo(f.h, { stops: [NAUVIS, FULGORA], start: true, replaceSchedule: true });
  assert.deepEqual([go.ok, go.started], [true, true], go.reason);
  assert.doesNotMatch(go.note ?? '', /never to|no ship was measured/);
  const other = await platformGo(fake({ places: ALL_THREE, fullTank: true }).h, { stops: [FULGORA, NAUVIS], start: true });
  assert.match(other.note!, /no ship was measured on a flight to fulgora/);
});

test('every stop over Fulgora ends: after 900 s, with 440 magazines or fewer, or with its cargo, whichever comes first; read back from the window', async () => {
  const need = needOf(readLayout('cargo-ship') as Layout), cargo = PLASTIC.item!;
  for (const [asked, seconds, loads1] of [[{ planet: 'fulgora' }, 900, false], [FULGORA, 600, false], [{ planet: 'fulgora', wait_seconds: 3600 }, 900, false], [{ planet: 'fulgora', item: MAG, count: 5000 }, 900, false],
    [{ planet: 'fulgora', item: cargo, count: 500 }, 900, true], [{ planet: 'fulgora', item: cargo, count: 500, wait_seconds: 3600 }, 900, true], [{ planet: 'fulgora', requests: true, wait_seconds: 5000 }, 900, false]] as [Stop, number, boolean][]) {
    for (const wires of [undefined, WIRED]) {
      const f = fake({ thruster: CARGO, places: ALL_THREE, fullTank: true, wires }), id = JSON.stringify(asked), r = await platformGo(f.h, { stops: [NAUVIS, asked], start: true });
      assert.equal(r.ok, true, `${id}: ${r.reason}`);
      const stop = f.s.stops.find((x) => x.planet === 'fulgora')!, shown = r.stops!.find((x) => x.planet === 'fulgora')!;
      assert.deepEqual([shown.ends, shown.other, shown.magazines, shown.fluid], [seconds, undefined, undefined, undefined], id);
      assert.deepEqual([399, 440, 441].map((n) => letsGo(stop, 0, { [MAG]: n })), [true, true, false], id);
      assert.deepEqual([seconds - 1, seconds].map((n) => letsGo(stop, n, { [MAG]: 560 })), [false, true], id);
      assert.equal(letsGo(stop, 0, { [MAG]: 560, [cargo]: 500 }), loads1, id);
      assert.match(r.note!, /over fulgora nothing can be sent up to it, so it leaves by itself: after \d+ s, or as soon as only 440 firearm-magazine are left/);
      assert.match(r.note!, /with a passenger or goods to go down give min_magazines 800 in every call/);
      assert.equal(/is cut to 900/.test(r.note!), (asked.wait_seconds ?? 0) > 900, id);
      assert.equal(unsafePlan({ current: 1, automatic: true, interrupts: 0, stops: r.stops! }, { ...needOf(readLayout('cargo-ship') as Layout, undefined, true, [asked]), wired: !!wires }, 'nauvis'), '', id);
      const n = f.s.history.length;
      if (wires) { await platformGo(f.h, { stops: [NAUVIS, asked], start: true }); assert.equal(f.s.history.length, n, id); } // it is in force
    }
  }
  for (const odd of [[time(900), { ...few, count: 300 }], [time(900), few, magazines(400)], [time(900), { ...few, mode: 'and' }]]) assert.ok(asStop('fulgora', odd as never).other?.length);
  const bad = (s: Stop) => unsafePlan({ current: 1, automatic: true, interrupts: 0, stops: [{ planet: 'nauvis', wait_seconds: 1980, item: MAG, count: 800 }, s] }, need, null);
  assert.deepEqual([bad({ planet: 'fulgora', ends: 900 }), ...[{ planet: 'fulgora', ends: 901 }, { planet: 'fulgora', wait_seconds: 600, item: MAG, count: 400 }].map((s) => /^its plan may keep it over fulgora/.test(bad(s)))], ['', true, true]);
});

test('over Fulgora the start for home needs no go_anyway and nothing on board holds it: 0, 399, 440 and 441 magazines, no fluid, empty guns; the texts send it home and never name a silo', async () => {
  const older: FakeStop = { planet: 'fulgora', conditions: [time(3600), magazines(400)] };
  for (const hub of [0, 399, 440, 441]) for (const stops of [[older, FACTS], [SHORT(), FACTS], [SHORT()], []]) for (const automatic of [true, false]) {
    const make = () => fake({ thruster: CARGO, places: ALL_THREE, at: 'fulgora', stops, automatic, hub, fuel: 0, tank: 0, turret: 0, wires: WIRED, spares: [], ghosts: { pipe: 1 } }), id = `${hub}, ${stops.length} stops, ${automatic}`;
    const look = await platformGo(make().h, { dryRun: true }), own = automatic && stops.length === 2 && stops[0] !== older;
    assert.match(look.next!, own && hub > 440 ? /^nothing: it leaves by its plan\. Sooner: fly home now/ : /^fly home now: stops nauvis, then fulgora, with start true/, id);
    assert.equal(look.not_ready!.some((x) => x.includes(' are needed') && x.startsWith('the hub')), false, id);
    if (stops.length === 1) assert.match(look.note!, /its plan has only one stop, fulgora/);
    const f = make(), r = await platformGo(f.h, { stops: [NAUVIS, FULGORA], start: true, minMagazines: 900 });
    assert.deepEqual([r.ok, f.s.automatic, f.s.stops[f.s.current - 1]?.planet, f.s.stops.length, r.stops![1].ends], [true, true, 'nauvis', 2, 600], `${id}: ${r.reason}`);
    const g = make(), stay = await platformGo(g.h, { stops: [FULGORA, NAUVIS], start: true });
    assert.deepEqual([stay.ok, g.s.automatic, g.s.stops[g.s.current - 1].planet, letsGo(g.s.stops[g.s.current - 1], 900, { [MAG]: 700 })], [true, true, 'fulgora', true], `${id}: ${stay.reason}`);
    const down = await platformGo(make().h, { stops: [FULGORA, NAUVIS], start: false });
    assert.match(down.next!, /^fly home now/, id);
    for (const x of [look, r, stay, down]) assert.doesNotMatch(JSON.stringify([x.line, x.next, x.note, x.reason, x.warning, x.advice, x.not_ready]), /silo|iron-plate|fill the tanks|nothing to click/, id);
  }
});

test('over Fulgora a single stop is refused, goods for the pad hold it only while it has magazines, a hold is cut to 900 s and takes no magazines', async () => {
  const at = (o: Options = {}) => fake({ thruster: CARGO, places: ALL_THREE, at: 'fulgora', stops: [SHORT(600), FACTS], automatic: true, hub: 600, fullTank: true, wires: WIRED, ...o });
  for (const o of [{}, { at: 'nauvis', stops: BOTH }]) for (const start of [true, false]) {
    const f = at(o), r = await platformGo(f.h, { stops: [{ planet: 'fulgora' }], start, goAnyway: true });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /with a single stop it would stay there until its guns are empty: give nauvis as the second stop/);
    assert.deepEqual(f.s.history, []);
  }
  const below = { goods: [{ item: PLASTIC.item!, count: 500 }], way: 0, tick: 0, waited: 0 }, home = { stops: [NAUVIS, FULGORA], start: true };
  assert.deepEqual([(await platformGo(at({ below, hub: 441 }).h, home)).ok, (await platformGo(at({ below, hub: 440 }).h, home)).ok], [false, true]);
  for (const [wait, ends] of [[899, 899], [900, 900], [901, 900], [3600, 900]]) {
    const f = at(), r = await platformGo(f.h, { stops: [{ planet: 'fulgora', wait_seconds: wait }], hold: true });
    assert.deepEqual([r.ok, f.s.automatic, f.s.stops[0]], [true, true, SHORT(ends)], r.reason);
    assert.equal(/is cut to 900/.test(r.note!), wait > 900);
  }
  const f = at(), cargo = await platformGo(f.h, { stops: [{ planet: 'fulgora', item: PLASTIC.item, count: 500 }], hold: true, minMagazines: 900 });
  assert.deepEqual([cargo.ok, f.s.stops[0]], [true, SHORT(900, { ...magazines(500), item: PLASTIC.item!, mode: 'or' })], cargo.reason);
  for (const hub of [440, 441]) {
    const h = await platformGo(at({ hub }).h, { stops: [{ planet: 'fulgora', wait_seconds: 900 }], hold: true });
    assert.equal(h.ok, hub === 441, `${hub}: ${h.reason}`);
    if (hub === 440) assert.match(h.reason!, /^only 440 firearm-magazine are left, so it leaves fulgora at once and nothing holds it.*fly home now/);
  }
  assert.match((await platformGo(at().h, { stops: [{ planet: 'fulgora', item: MAG, count: 900 }], hold: true })).reason!, /^no number of magazines holds it over fulgora.*fly home now/);
  assert.match((await platformGo(at({ stops: [{ planet: 'fulgora', conditions: [time(3600)] }, FACTS] }).h, { stops: [FULGORA], hold: true })).reason!, /does not end the stop over fulgora by itself.*fly home now/);
});

test('Nauvis to Fulgora starts with 600 magazines and 13000 of each fluid, also at the latest time; a round that goes to Vulcanus too with 800 as before', async () => {
  const go = async (o: Options, stops: Stop[]) => { const f = fake({ thruster: CARGO, places: ALL_THREE, stops: BOTH, fullTank: true, ...o }); return { f, r: await platformGo(f.h, { stops, start: true, replaceSchedule: true }) }; };
  for (const [hub, tank, ok] of [[600, 12_100, true], [599, 12_100, false], [600, 12_099, false]] as [number, number, boolean][]) { // the thruster holds 900 more
    const { r } = await go({ hub, tank }, [NAUVIS, FULGORA]);
    assert.deepEqual([r.ok, r.min_magazines], [ok, 600], r.reason);
  }
  assert.equal((await go({ hub: 799 }, [NAUVIS, FULGORA, VULCANUS])).r.ok, false);
  assert.equal((await go({ hub: 799 }, [NAUVIS, VULCANUS])).r.ok, false);
  const { f, r } = await go({ hub: 600, wires: WIRED }, [NAUVIS, FULGORA]), home = r.stops!.find((x) => x.planet === 'nauvis')!;
  assert.deepEqual([r.ok, home.count, home.fluid, home.least], [true, 600, 13_000, 13_000], r.reason);
  assert.equal(f.s.stops.length, 2);
  // The old plan is mended on the way too.
  const way = fake({ thruster: CARGO, places: ALL_THREE, at: null, way: { from: 'nauvis', to: 'fulgora', km: 5000, length: 15000, speed: 150 }, stops: [{ planet: 'fulgora', conditions: [time(3600)] }, FACTS], automatic: true, hub: 430, tank: 5000, wires: WIRED });
  assert.doesNotMatch((await platformGo(way.h, { dryRun: true })).next!, /start false/);
  assert.equal((await platformGo(way.h, { stops: [NAUVIS, { planet: 'fulgora', wait_seconds: 3600 }], start: true })).ok, true);
  assert.deepEqual([way.s.automatic, way.s.stops[way.s.current - 1]], [true, SHORT()]);
});

test('Nauvis to Gleba starts with 600 magazines and 13000 of each fluid, one less holds it; go_anyway does not fly with fewer than the two legs use', async () => {
  const go = async (o: Options, ask: Partial<GoOptions> = {}) => { const f = fake({ thruster: CARGO, places: ['nauvis', 'vulcanus', 'gleba'], stops: BOTH, fullTank: true, ...o }); return { f, r: await platformGo(f.h, { stops: [NAUVIS, { planet: 'gleba' }], start: true, replaceSchedule: true, ...ask }) }; };
  for (const [hub, tank, ok] of [[600, 12_100, true], [599, 12_100, false], [600, 12_099, false]] as [number, number, boolean][]) { // the thruster holds 900 more
    const { f, r } = await go({ hub, tank });
    assert.deepEqual([r.ok, r.min_magazines, f.s.automatic], [ok, 600, ok], r.reason);
  }
  // 104 a leg at the least, out and back.
  const low = { stops: [{ planet: 'gleba' }, NAUVIS], goAnyway: true, minMagazines: 200 }, held = await go({ hub: 207 }, low);
  assert.deepEqual([held.r.ok, held.f.s.automatic], [false, false]);
  assert.match(held.r.reason!, /the magazines do not last: 207 magazines aboard, at least 208 are needed/);
  const sent = await go({ hub: 208 }, low);
  assert.deepEqual([sent.r.ok, sent.f.s.automatic], [true, true], sent.r.reason);
});

test('missing critical spares are named before a departure and hold nothing', async () => {
  assert.equal(lowSpares(Object.fromEntries(CRITICAL_SPARES.map((n) => [n, 1])), 'nauvis'), '');
  assert.equal(lowSpares({}, null), '');
  const f = fake({ thruster: CARGO, stops: [BACK, { planet: 'nauvis', conditions: [time(1980), magazines(800)] }], fullTank: true, spares: ['pipe', 'storage-tank'] }), said = /no spare thruster, space-platform-foundation in the hub: .*launch_rocket brings them up before it departs$/;
  const look = await platformGo(f.h, { dryRun: true });
  assert.match(look.note!, said);
  assert.match(look.next!, said);
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.deepEqual([r.ok, r.started], [true, true]);
  assert.match(r.note!, /no spare thruster, space-platform-foundation in the hub: .*launch_rocket brings them up before it departs/);
});

test('a ready ship departs with the magazines of its own layout, one less holds it; go_anyway passes every hold', async () => {
  const ask = { stops: [NAUVIS, VULCANUS], start: true }, depart = (readLayout('cargo-ship') as Layout).depart!;
  assert.equal((await platformGo(fake({ thruster: CARGO, hub: depart, stops: BOTH }).h, ask)).ok, true);
  const f = fake({ thruster: CARGO, hub: depart - 1, turret: 9, stops: BOTH }), r = await platformGo(f.h, ask);
  assert.match(r.reason!, new RegExp(`the hub has ${depart - 1} magazines, ${depart} are needed.*go_anyway true with vulcanus as first stop sends it off all the same \\(operator, or an order with 'This once: go_anyway'; else wait or ask the lead\\)$`));
  assert.equal(f.s.automatic, false);
  const go = await platformGo(f.h, { ...ask, goAnyway: true });
  assert.deepEqual([go.ok, go.started, f.s.automatic], [true, true, true]);
  assert.match(go.note!, /^it flies although: the gun-turret/);
});

const HOME_400: FakeStop = { planet: 'nauvis', conditions: [time(1980), magazines(400)] };
test('ready but for fuel, the gamble: it leaves at once, and the plan set is the safe one at both stops', async () => {
  const f = fake({ thruster: CARGO, fuel: 11_880, fullTank: false, hub: 800 });
  const r = await platformGo(f.h, { stops: [{ planet: 'vulcanus', wait_seconds: 60 }, { planet: 'nauvis', wait_seconds: 60 }], start: true, minMagazines: LOSE_SHIP, goAnyway: true });
  assert.deepEqual([r.ok, r.started, f.s.current], [true, true, 1], r.reason);
  assert.deepEqual(f.s.stops, [{ planet: 'vulcanus', conditions: [time(60), magazines(400)] }, { planet: 'nauvis', conditions: [time(1980), magazines(800)] }]); // the plan's own numbers, vulcanus first
  assert.match(r.note!, /^it flies although: 11880 thruster-fuel .*over vulcanus it leaves only with 400 firearm-magazine in the hub, and its guns use about 8 a minute more than it makes: 100 last about 12 minutes\. .*over vulcanus it waits 60 s for cargo, too short to load it by rocket: better give that stop item and count/);
  assert.doesNotMatch(r.note!, /does not wait/);
  ended(f);
});

test('go_anyway leaves at once where the ship waits by its safe plan already, over Nauvis and over Vulcanus, when the next stop is named first; without it that plan goes on', async () => {
  const low: Options = { thruster: CARGO, fuel: 900, fullTank: true, hub: 258, automatic: true }, ask = { stops: [NAUVIS, VULCANUS], start: true };
  for (const [at, current, first] of [['nauvis', 2, 'vulcanus'], ['vulcanus', 1, 'nauvis']] as const) {
    const o: Options = { ...low, at, current, stops: [BACK, { planet: 'nauvis', conditions: [time(1980), magazines(800)] }] };
    const stay = fake(o), r = await platformGo(stay.h, ask);
    assert.deepEqual([r.ok, stay.s.history, stay.s.automatic], [true, [], true], r.reason);
    assert.match(r.note!, new RegExp(`^over ${at} it waits by its plan`));
    for (const stops of [ask.stops, [...ask.stops].reverse()]) {
      const go = fake(o), left = await platformGo(go.h, { stops, start: true, goAnyway: true });
      if (stops[0].planet === at) { // it has come to the stop the call names first: the order is carried out
        assert.deepEqual([left.ok, go.s.history, go.s.automatic], [true, [], true], left.reason);
        assert.match(left.line!, /^done already, nothing was changed/);
        assert.match(left.next!, new RegExp(`with ${first} first and go_anyway true`));
        continue;
      }
      assert.deepEqual([left.ok, go.s.automatic, go.s.current, go.s.stops[0].planet], [true, true, 1, first], left.reason);
      assert.ok(go.s.stops.every((s) => s.conditions.some((c) => c.item === MAG)));
    }
  }
});

test('cargo to wait for over Vulcanus and the magazines for the way home are two conditions of that stop; magazines asked for are never fewer', async () => {
  const f = fake({ thruster: CARGO, fullTank: true, hub: 800 }), r = await platformGo(f.h, { stops: [NAUVIS, { planet: 'vulcanus', item: 'piercing-firearm-magazine', count: 50 }], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.s.stops[0], { planet: 'vulcanus', conditions: [time(1200), magazines(400), ...SINKS, { ...magazines(50), item: 'piercing-firearm-magazine', mode: 'or' }, magazines(400)] });
  assert.doesNotMatch(r.note!, /better give/);
  assert.match(r.note!, /over vulcanus it waits for its cargo until 1200 s after it came at the latest, then it leaves without the rest as soon as 400 firearm-magazine are on board/);
  const need = needOf(readLayout('cargo-ship') as Layout), count = (n: number): Stop => safeStops([NAUVIS, { planet: 'vulcanus', item: MAG, count: n }], need, false)[1];
  assert.deepEqual([count(399), count(401)].map((s) => s.count), [400, 401]);
  assert.deepEqual(safeStops([NAUVIS, AQUILO], need, false)[1], AQUILO); // not measured there: it must not be locked in
  assert.deepEqual(safeStops([NAUVIS, VULCANUS], needOf(null), false)[1], VULCANUS);
});

test('a stop over Vulcanus that names nothing waits long enough to be loaded, and item and count are proposed; elsewhere 30 s', async () => {
  const f = fake({ thruster: CARGO, fullTank: true, hub: 800 }), r = await platformGo(f.h, { stops: [{ planet: 'nauvis' }, { planet: 'vulcanus' }], start: true });
  assert.deepEqual([r.ok, f.s.stops[0]], [true, { planet: 'vulcanus', conditions: [time(LOAD_WAIT), magazines(400)] }], r.reason);
  assert.match(r.note!, /over vulcanus it waits 600 s for cargo: better give that stop item and count, as in "until the hub holds 2000 plastic-bar"/);
  const need = needOf(readLayout('cargo-ship') as Layout), words = (s: number): string => loadWords([NAUVIS, { planet: 'vulcanus', wait_seconds: s }], [NAUVIS, { planet: 'vulcanus', wait_seconds: s }], [NAUVIS, { planet: 'vulcanus', wait_seconds: s }], need);
  assert.deepEqual([words(600), /waits 599 s for cargo, too short/.test(words(599))], ['', true]);
  const own = fake({ fullTank: true }), free = await platformGo(own.h, { stops: [{ planet: 'nauvis' }, { planet: 'vulcanus' }], start: true });
  assert.deepEqual([free.ok, own.s.stops[0]], [true, BOTH[1]], free.reason);
  assert.doesNotMatch(free.note ?? '', /over vulcanus/);
});

test('an older loose plan is named at both kinds of stops, exactly at the limit it is safe', () => {
  const need = needOf(readLayout('cargo-ship') as Layout), home = { planet: 'nauvis', wait_seconds: 1980, item: MAG, count: 800 }, there = (count: number) => ({ ...VULCANUS, item: MAG, count });
  const says = (at: string | null, ...stops: Stop[]): string => unsafePlan({ current: 1, automatic: true, interrupts: 0, stops }, need, at);
  assert.equal(says('nauvis', NAUVIS, VULCANUS), 'its plan does not wait over nauvis for magazines and full tanks nor over vulcanus for 400 magazines, for cargo only up to a latest time: give the same stops again');
  assert.equal(says(null, home, VULCANUS), 'its plan does not wait over vulcanus for 400 magazines, for cargo only up to a latest time: give the same stops again over the next planet');
  assert.match(says('nauvis', { ...home, wait_seconds: 1979 }, there(400)), /^its plan does not wait over nauvis /);
  // set with min_magazines 400, or fewer: it does wait, so no advice to set it anew
  assert.equal(says('vulcanus', { ...home, count: 400 }, there(400)), 'over nauvis its plan waits for 400 magazines, 800 are what this ship needs: min_magazines sets that');
  assert.match(says(null, home, there(399)), /^over vulcanus its plan waits for 399 magazines, 400 are what this ship needs/);
  assert.deepEqual([says('nauvis', home, there(400)), says('nauvis', home, { ...VULCANUS, item: 'coal', count: 5, magazines: 400, bound: 1200, sinks: 440 }), says('nauvis', home, AQUILO), says('nauvis', VULCANUS)], ['', '', '', '']);
});

test('waiting over Vulcanus: how long the magazines last and what to send up, in a look and after a start', async () => {
  const cargo = needOf(readLayout('cargo-ship') as Layout), plates = cargo, bought = { ...cargo, plates: false };
  assert.equal(cargo.plates, true); // its inserter for iron-plate is in the layout
  assert.match(gunsUse(258, 'vulcanus', bought, true), /^over vulcanus it waits until the hub holds 400 firearm-magazine, it has 258, and its guns use about 8 a minute more than it makes: these last about 32 minutes, .*Send up now firearm-magazine with launch_rocket from a silo on vulcanus, 100 a rocket$/);
  assert.match(gunsUse(0, 'vulcanus', cargo, true), /none are left/);
  assert.match(gunsUse(400, 'vulcanus', cargo, true), /in about 0 minutes the hub is under the 400/);
  assert.match(gunsUse(258, 'vulcanus', plates, true), /Send up now iron-plate with launch_rocket from a silo on vulcanus: 1000 become 250 firearm-magazine/);
  assert.deepEqual([gunsUse(1, 'nauvis', cargo, true), gunsUse(1, 'gleba', cargo, true), gunsUse(1, 'vulcanus', needOf(null), true)], ['', '', '']);
  const plan = { current: 2, automatic: true, interrupts: 0, stops: [NAUVIS, { ...VULCANUS, item: MAG, count: 400 }] };
  assert.deepEqual([waitsThere(plan, 'vulcanus', cargo), waitsThere({ ...plan, current: 1 }, 'vulcanus', cargo), waitsThere({ ...plan, automatic: false }, 'vulcanus', cargo), waitsThere(plan, null, cargo)], [true, false, false, false]);
  const o: Options = { thruster: CARGO, at: 'vulcanus', fullTank: true, hub: 258, automatic: true, current: 2, stops: [{ planet: 'nauvis', conditions: [time(1980), magazines(800)] }, BACK] }, f = fake(o);
  const look = await platformGo(f.h, { dryRun: true });
  assert.match(look.note!, /it has 258, and its guns use about 8 a minute .* about 32 minutes/);
  assert.match(look.next!, /^nothing to click: over vulcanus it waits by its plan\. over vulcanus it waits until .*Send up now iron-plate/);
  const many = await platformGo(fake({ ...o, hub: 480 }).h, { dryRun: true });
  assert.match(many.note!, /in about 10 minutes the hub is under the 400/);
  const loose = await platformGo(fake({ ...o, stops: BOTH }).h, { dryRun: true });
  assert.match(loose.note!, /does not wait over nauvis .* nor over vulcanus for 400 magazines/);
});

test('under way an older plan of a ready ship is left in force, bare stops or not, and named', async () => {
  const old: FakeStop[] = [{ planet: 'nauvis', conditions: [time(1980), magazines(800)] }, BOTH[1]];
  for (const stops of [BOTH, old, [...old].reverse()]) for (const ask of [[NAUVIS, VULCANUS], [{ planet: 'nauvis' }, { planet: 'vulcanus' }]]) for (const goAnyway of [false, true]) {
    const f = fake({ thruster: CARGO, at: null, automatic: true, fullTank: true, stops }), r = await platformGo(f.h, { stops: ask, start: true, goAnyway });
    assert.deepEqual([r.ok, f.s.history], [true, []], r.reason);
    assert.match(r.note!, /does not wait .*over vulcanus for 400 magazines, for cargo only up to a latest time: give the same stops again over the next planet$/);
  }
});

/** The ship of 2026-12-25: a cargo-ship waiting over Vulcanus for 500 magazines, and two calls of an agent. */
const WAITING: Options = { thruster: CARGO, at: 'vulcanus', fullTank: true, hub: 473, automatic: true, current: 2,
  stops: [{ planet: 'nauvis', conditions: [time(10), magazines(400)] }, { planet: 'vulcanus', conditions: [time(600), magazines(500)] }] };
const SEND: Stop[] = [{ planet: 'nauvis', wait_seconds: 10, item: MAG, count: 400 }, { planet: 'vulcanus', wait_seconds: 600, item: MAG, count: 500 }];
/** 3314 km before Nauvis with 188 magazines, by the plan that first call had set. */
const FLYING: Options = { ...WAITING, at: null, hub: 188, current: 1, way: { from: 'nauvis', to: 'vulcanus', km: 3314, length: 15000, speed: 146 },
  stops: [{ planet: 'nauvis', conditions: [time(1980), magazines(570)] }, WAITING.stops![1]] };

test('min_magazines 570 holds the ship over Vulcanus: refused with 473 and nothing is changed, said by a look first; with exactly 570 its plan is set', async () => {
  const f = fake(WAITING), r = await platformGo(f.h, { stops: SEND, start: true, minMagazines: 570 });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^not started: the hub has 473 of 570 magazines, and its plan lets it leave with 500\. It waits on by its plan\. To keep it here longer: hold true with vulcanus as the only stop .*Nothing was changed$/);
  assert.deepEqual([f.s.history, f.s.stops, f.s.automatic, r.min_magazines], [[], WAITING.stops, true, 570]);
  ended(f);
  const look = await platformGo(f.h, { stops: SEND, start: true, minMagazines: 570, dryRun: true });
  assert.match(look.note!, /^with start true refused: the hub has 473 of 570 magazines, and its plan lets it leave with 500/);
  assert.equal((await platformGo(fake({ ...WAITING, hub: 569 }).h, { stops: SEND, start: true, minMagazines: 570 })).ok, false);
  const full = fake({ ...WAITING, hub: 570 }), go = await platformGo(full.h, { stops: SEND, start: true, minMagazines: 570 });
  assert.deepEqual([go.ok, full.s.stops, full.s.current, full.s.automatic], [true, [{ planet: 'nauvis', conditions: [time(1980), magazines(800)] }, WAITING.stops![1]], 2, true], go.reason); // no stop is looser than the ship needs, and it still waits its time over Vulcanus
  assert.match((await platformGo(fake(WAITING).h, { stops: SEND, start: true, dryRun: true })).note!, /^with start true the plan is changed where it differs, over vulcanus it goes on waiting/);

});

test('the same plan again with a min_magazines over what its stop waits for: refused, not paused; a ship without a layout is held by the number too', async () => {
  const stops = [{ planet: 'nauvis', conditions: [time(1980), magazines(800)] }, WAITING.stops![1]], f = fake({ ...WAITING, stops });
  const same: Stop[] = [{ planet: 'nauvis', wait_seconds: 1980, item: MAG, count: 800 }, SEND[1]], r = await platformGo(f.h, { stops: same, start: true, minMagazines: 570 });
  assert.match(r.reason!, /the hub has 473 of 570 magazines, and its plan lets it leave with 500/);
  assert.deepEqual([f.s.history, f.s.automatic], [[], true]);
  assert.equal((await platformGo(fake({ ...WAITING, stops }).h, { stops: same, start: true, minMagazines: 500 })).ok, true);
  const own = fake({ at: 'vulcanus', hub: 899, stops: BOTH }), held = await platformGo(own.h, { stops: [NAUVIS, VULCANUS], start: true, minMagazines: 900 });
  assert.match(held.reason!, /the hub has 899 magazines, 900 are needed/);
  assert.equal(own.s.automatic, false);
});

test('a ship between planets is not turned round; turn_round turns it only when its magazines last for the way back', async () => {
  const back: Stop[] = [{ planet: 'vulcanus', wait_seconds: 900 }];
  for (const start of [true, false]) {
    const f = fake(FLYING), r = await platformGo(f.h, { stops: back, start });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /it is not turned round: it flies to nauvis, 3314 km to go, has 188 magazines and lands in about 23 s; turning round to vulcanus costs as many shots as flying on: 11686 km back, about 312 magazines, and the way so far is lost; turn_round true does it\. Set the new plan when it is there, or now with nauvis as the first stop\. Nothing was changed$/);
    assert.deepEqual([f.s.history, f.s.stops, f.s.automatic, r.min_magazines], [[], FLYING.stops, true, 800]);
    ended(f);
  }
  for (const [hub, ok] of [[188, false], [311, false], [312, true]] as const) { // 400 a crossing, 11686 of 15000 km
    const f = fake({ ...FLYING, hub }), r = await platformGo(f.h, { stops: back, start: true, turnRound: true, replaceSchedule: true });
    assert.deepEqual([r.ok, f.s.stops[0].planet], [ok, ok ? 'vulcanus' : 'nauvis'], r.reason);
    if (!ok) assert.match(r.reason!, /the 11686 km to vulcanus take about 312 magazines, so turn_round does not turn it either/);
  }
  assert.match((await platformGo(fake(FLYING).h, { stops: back, start: true, dryRun: true })).note!, /^with start true refused: it is not turned round/);
  const own = fake({ at: null, automatic: true, stops: BOTH, current: 2, hub: 1 }); // nobody measured this ship
  assert.equal((await platformGo(own.h, { stops: [NAUVIS], start: true, goAnyway: true })).ok, false);
  assert.equal((await platformGo(own.h, { stops: [NAUVIS], start: true, turnRound: true, replaceSchedule: true })).ok, true);
  const f: Flight = { state: 'paused', paused: true, at: null, from: 'nauvis', to: 'vulcanus', km: 3314, length: 15000, speed: 10, tons: 80 }, s = { current: 1, automatic: false, interrupts: 0, stops: [NAUVIS] };
  assert.doesNotMatch(turning(f, s, 'vulcanus', 188, needOf(null), false), /lands/);
  assert.equal(turning(f, { ...s, stops: [] }, 'vulcanus', 188, needOf(null), false), '');
  // to a third planet nobody knows the way from here: a measured ship is not sent there
  assert.match(turning(f, s, 'gleba', 900, { ...needOf(null), known: true }, true), /the way to gleba from here is not known, so turn_round does not turn it either/);
});

test('under way a later stop and the waits may change while the stop it flies to stays the first', async () => {
  const f = fake(FLYING), r = await platformGo(f.h, { stops: [{ planet: 'nauvis' }, { planet: 'vulcanus', wait_seconds: 900 }], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([f.s.stops, f.s.automatic], [[{ planet: 'nauvis', conditions: [time(1980), magazines(800)] }, { planet: 'vulcanus', conditions: [time(900), magazines(400)] }], true]);
});

test('min_magazines under what the ship needs is refused for every start without go_anyway, also with one stop; exactly that many pass; the number used is told', async () => {
  for (const [min, ok] of [[0, false], [399, false], [400, true], [undefined, true]] as const) for (const stops of [[{ planet: 'nauvis' }], SEND]) {
    const f = fake(WAITING), r = await platformGo(f.h, { stops, start: true, minMagazines: min, replaceSchedule: true });
    assert.deepEqual([r.ok, r.min_magazines], [ok, 400], r.reason);
    if (!ok) { assert.match(r.reason!, new RegExp(`min_magazines ${min} is under the 400 this ship needs over vulcanus: go_anyway true sets it lower \\(operator, or an order with 'This once: go_anyway'; else wait or ask the lead\\), 0 takes the safe number.*Nothing was changed$`)); assert.deepEqual(f.s.history, []); }
  }
  const home = fake({ hub: 899 }), r = await platformGo(home.h, { stops: [{ planet: 'vulcanus' }], start: true, minMagazines: 899 });
  assert.match(r.reason!, /899 is under the 900 this ship needs over nauvis/);
  const any = await platformGo(home.h, { stops: [{ planet: 'vulcanus' }], start: true, minMagazines: 899, goAnyway: true, replaceSchedule: true });
  assert.deepEqual([any.ok, any.min_magazines], [true, 899], any.reason);
});

test('hold: the stop where it is waits longer, the rest of the plan stays and it never leaves; a higher number does not even pause it', async () => {
  const hold = async (o: Options, ...stops: Stop[]) => { const f = fake({ ...WAITING, ...o }), r = await platformGo(f.h, { stops, start: true, hold: true }); ended(f); return { f, r, there: f.s.stops[1]?.conditions }; };
  const more = await hold({}, { planet: 'vulcanus', item: MAG, count: 570 });
  assert.deepEqual([more.r.ok, more.there, more.f.s.history, more.f.s.stops[0], more.f.s.current], [true, [time(600), magazines(570)], [], WAITING.stops![0], 2], more.r.reason);
  assert.match(more.r.line!, /^held over vulcanus\. .*2\. vulcanus \(waits 600 s, and until the hub holds 570/);
  const long = await hold({}, { planet: 'vulcanus', wait_seconds: 900 });
  assert.deepEqual([long.r.ok, long.there, long.f.s.history], [true, [time(900), magazines(500)], ['paused', 'automatic']], long.r.reason);
  assert.match(long.r.line!, /^held over vulcanus, its time counts from now/);
  const cargo = await hold({}, { planet: 'vulcanus', item: 'piercing-firearm-magazine', count: 50, requests: true });
  assert.deepEqual([cargo.r.ok, cargo.there], [true, [time(600), magazines(500), { ...magazines(50), item: 'piercing-firearm-magazine' }, { type: 'all_requests_satisfied', mode: 'and' }]], cargo.r.reason);
  assert.equal(cargo.r.stops![1].other, undefined);
  const paused = await hold({ automatic: false }, { planet: 'vulcanus', wait_seconds: 900 });
  assert.deepEqual([paused.r.ok, paused.f.s.automatic, paused.there], [true, false, [time(900), magazines(500)]], paused.r.reason);
  const one = await hold({ stops: [{ planet: 'vulcanus', conditions: [] }], current: 1 }, { planet: 'vulcanus', wait_seconds: 900 });
  assert.deepEqual([one.r.ok, one.f.s.history], [true, []]);
});

test('hold: what cannot be held is refused and changes nothing; cut in the middle the ship is left paused', async () => {
  const no = async (o: Options, why: RegExp, ...stops: Stop[]) => { const f = fake({ ...WAITING, ...o }), r = await platformGo(f.h, { stops, hold: true }); assert.equal(r.ok, false); assert.match(r.reason!, why); assert.deepEqual(f.s.history, []); assert.match(r.reason!, /Nothing was changed/); };
  const stay: Stop = { planet: 'vulcanus', wait_seconds: 900 };
  await no(FLYING, /under way and can be held only over a planet/, stay);
  await no({}, /hold takes one stop, vulcanus/, { ...stay, planet: 'nauvis' });
  await no({}, /hold takes one stop, vulcanus/, ...SEND);
  await no({}, /hold needs what to wait for/, { planet: 'vulcanus' });
  await no({}, /the hub holds 473 firearm-magazine already/, { planet: 'vulcanus', item: MAG, count: 473 });
  await no({ current: 1 }, /does not wait over vulcanus now/, stay);
  await no({ stops: [WAITING.stops![0], { planet: 'vulcanus', conditions: [time(600), { type: 'all_requests_satisfied', mode: 'or' }] }] }, /conditions this tool does not know/, stay);
  const f = fake({ ...WAITING, throwAfter: 3 }), r = await platformGo(f.h, { stops: [stay], hold: true });
  assert.deepEqual([r.ok, f.s.automatic], [false, false]);
  assert.match(r.reason!, /the platform is paused/);
  ended(f);
  await platformGo(fake(WAITING).h, { hold: true }).then((x) => assert.match(x.reason!, /hold takes one stop/));
});

test('a longer wait never drops or lowers what the stop waits for', () => {
  const p: Stop = { planet: 'vulcanus', wait_seconds: 600, item: MAG, count: 500 }, coal = { planet: 'vulcanus', item: 'coal', count: 50 };
  assert.deepEqual(holdStop(p, { planet: 'vulcanus', wait_seconds: 60, item: MAG, count: 499 }), p);
  assert.deepEqual(holdStop(p, coal), { ...p, item: 'coal', count: 50, magazines: 500 });
  assert.deepEqual(holdStop({ ...coal, magazines: 400 }, { planet: 'vulcanus', item: MAG, count: 570 }), { ...coal, magazines: 570 });
  assert.equal(holdStop({ ...coal, magazines: 400 }, { planet: 'vulcanus', item: 'stone', count: 5 }), null);
});

/** Over Vulcanus with 100 magazines, by an older plan that only waits a minute there. */
const OLD: Options = { ...WAITING, hub: 100, stops: [{ planet: 'nauvis', conditions: [time(30)] }, { planet: 'vulcanus', conditions: [time(60)] }] };

test('too few magazines over Vulcanus: refused only while the plan in force holds the ship; else the safe plan is set and it is paused', async () => {
  const f = fake(OLD), look = await platformGo(f.h, { stops: SEND, start: true, dryRun: true });
  assert.match(look.note!, /^with start true this plan is set and the ship is paused here: the hub has 100 magazines, 400 are needed/);
  const r = await platformGo(f.h, { stops: SEND, start: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^not started: the hub has 100 magazines, 400 are needed; .*The plan is set and the platform stays paused/);
  assert.deepEqual([f.s.automatic, f.s.stops[f.s.current - 1]], [false, { planet: 'vulcanus', conditions: [time(600), magazines(500)] }]);
  ended(f);
  const at = (...conditions: Cond[]): FakeStop[] => [OLD.stops![0], { planet: 'vulcanus', conditions }], or = { ...time(60), mode: 'or' };
  for (const [stops, hub, kept] of [
    [at(time(60), magazines(500)), 399, 'waits'], [at(time(60), magazines(400)), 399, 'waits'], // it goes on waiting, by the safe plan
    [at(time(60), magazines(101)), 100, 'paused'], // one magazine more and it goes, with far too few
    [at(magazines(500), or), 100, 'paused'], // the time alone sends it off
    [[{ planet: 'vulcanus', conditions: [] }], 100, 'refused'], // a single stop has no end
  ] as [FakeStop[], number, 'waits' | 'paused' | 'refused'][]) {
    const g = fake({ ...OLD, stops, hub, current: stops.length }), x = await platformGo(g.h, { stops: SEND, start: true });
    assert.deepEqual([x.ok, g.s.automatic, g.s.history.length === 0, g.s.stops[g.s.current - 1].planet], [kept === 'waits', kept !== 'paused', kept === 'refused', 'vulcanus'], x.reason ?? x.line);
    assert.equal(/It waits on by its plan/.test(x.reason ?? ''), kept === 'refused', x.reason);
  }
  const over = fake({ ...WAITING, hub: 500 }), held = await platformGo(over.h, { stops: SEND, start: true, minMagazines: 570 }); // the 500 it waits for are there
  assert.deepEqual([held.ok, over.s.automatic], [false, false], held.reason);
});

test('hold with min_magazines: the stop where it is waits for that many too, and the number told is what it waits for', async () => {
  const hold = async (min: number | undefined, stop: Omit<Stop, 'planet'>, o: Options = {}) => { const f = fake({ ...WAITING, ...o }), r = await platformGo(f.h, { stops: [{ planet: 'vulcanus', ...stop }], hold: true, minMagazines: min }); return { r, there: f.s.stops[1].conditions, history: f.s.history }; };
  const a = await hold(570, { wait_seconds: 900 });
  assert.deepEqual([a.r.ok, a.r.min_magazines, a.there], [true, 570, [time(900), magazines(570)]], a.r.reason);
  const b = await hold(570, {}); // the number alone is something to wait for
  assert.deepEqual([b.r.ok, b.r.min_magazines, b.there, b.history], [true, 570, [time(600), magazines(570)], []], b.r.reason);
  const c = await hold(450, { wait_seconds: 900 }); // never lowered
  assert.deepEqual([c.r.min_magazines, c.there], [500, [time(900), magazines(500)]]);
  const d = await hold(570, { item: 'piercing-firearm-magazine', count: 50 });
  assert.deepEqual([d.r.ok, d.there], [true, [time(600), magazines(570), { ...magazines(50), item: 'piercing-firearm-magazine' }]], d.r.reason);
  const e = await hold(473, {});
  assert.match(e.r.reason!, /the hub holds 473 firearm-magazine already, that keeps it no longer/);
  assert.deepEqual([e.r.min_magazines, e.history], [undefined, []]);
  assert.equal((await hold(474, {})).r.ok, true);
  const none = await hold(undefined, { wait_seconds: 900 }, { stops: OLD.stops });
  assert.deepEqual([none.r.ok, none.r.min_magazines], [true, undefined]);
});

test('turn_round turns a ship without magazines when the way back is at most half of the way on', async () => {
  for (const [km, ok] of [[100, true], [5000, true], [5001, false], [14_000, false]] as const) { // from Vulcanus, 15000 to Nauvis
    const f = fake({ ...FLYING, hub: 0, way: { from: 'vulcanus', to: 'nauvis', km, length: 15_000, speed: 40 } });
    const r = await platformGo(f.h, { stops: [{ planet: 'vulcanus' }], start: true, turnRound: true, replaceSchedule: true });
    assert.deepEqual([r.ok, f.s.stops[0].planet], [ok, ok ? 'vulcanus' : 'nauvis'], `${km} km: ${r.reason}`);
    assert.equal((await platformGo(fake({ ...FLYING, hub: 0, way: { from: 'vulcanus', to: 'nauvis', km, length: 15_000, speed: 40 } }).h, { stops: [{ planet: 'vulcanus' }], start: true, goAnyway: true })).ok, false);
  }
});

test('a plan set anew under way says that it pauses the ship, a look beforehand; an unchanged one and one over a planet say nothing', async () => {
  const stops: Stop[] = [{ planet: 'nauvis' }, { planet: 'vulcanus', wait_seconds: 900 }], f = fake(FLYING);
  assert.match((await platformGo(f.h, { stops, start: true, dryRun: true })).note!, /with start true this plan is set anew, which pauses the ship under way for about 8 s/);
  assert.match((await platformGo(f.h, { stops, start: true })).note!, /to set the plan the ship was paused under way for about \d+ s and lost speed/);
  assert.doesNotMatch((await platformGo(f.h, { stops, start: true })).note ?? '', /was paused/);
  assert.doesNotMatch((await platformGo(fake({ ...WAITING, hub: 900 }).h, { stops: SEND, start: true })).note ?? '', /was paused/);
});

test('a longer wait over Nauvis: the answer says that the whole long wait starts anew and that it stays for later trips', async () => {
  const f = fake({ ...WAITING, at: 'nauvis', current: 1, stops: [{ planet: 'nauvis', conditions: [time(1980), magazines(800)] }, WAITING.stops![1]] });
  const r = await platformGo(f.h, { stops: [{ planet: 'nauvis', wait_seconds: 300 }], hold: true });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /^held over nauvis, its time counts from now: all 1980 s\. /);
  assert.match(r.next!, /the new wait stays in the plan for later trips too/);
});

/** The hub of 2026-12-25: every slot taken, 700 iron-plate in it. */
const FULL: Options = { ...WAITING, free: 0, hub: 100, cargo: [['plastic-bar', 1800, 18], ['electronic-circuit', 3400, 17], ['iron-plate', 700, 20]] };

test('what hangs in the drop slots over a planet is warned of by the dry run and the start, and refuses nothing', async () => {
  const drop = [{ slot: 1, name: 'calcite', count: 50 }, { slot: 2, name: 'calcite', count: 50 }];
  const said = /the drop slots still hold 100 calcite: not gone down to vulcanus yet, a ship that leaves takes them along/;
  assert.match((await platformGo(fake({ ...WAITING, drop }).h, { dryRun: true })).warning!, said);
  const start = await platformGo(fake({ ...WAITING, drop }).h, { stops: SEND, start: true });
  assert.match(start.warning!, said);
  assert.equal(start.ok, (await platformGo(fake(WAITING).h, { stops: SEND, start: true })).ok);
  assert.doesNotMatch((await platformGo(fake(WAITING).h, { dryRun: true })).warning ?? '', /drop slots/);
});

test('a full hub is said with what to send down, also by a look; a slot or room on a stack of magazines ends it', async () => {
  const said = /^hub full \(59 of 59 slots\), no firearm-magazine fits in: .*the largest stock no flight needs is 1800 plastic-bar \(18 slots\): over a planet orbital_drop sends it down\. ALARM, tell the team now: over vulcanus the hub has \d+ of the 400/;
  assert.match((await platformGo(fake(FULL).h, { dryRun: true })).warning!, said);
  assert.match((await platformGo(fake({ ...FULL, hub: 0 }).h, { stops: SEND, start: true })).warning!, said);
  assert.match((await platformGo(fake({ ...FULL, free: 1 }).h, { dryRun: true })).warning!, /^ALARM, /);
  assert.match((await platformGo(fake({ ...FULL, hub: 199 }).h, { dryRun: true })).warning!, /^ALARM, /);
});

test('a full hub and a gun under 5 magazines keep it over any planet, not under way and not with go_anyway; at exactly 5 it may go', async () => {
  const own: Options = { free: 0, hub: 100, at: 'vulcanus', stops: BOTH, automatic: true, turret: 4 }, stops = [NAUVIS, VULCANUS]; // no ready layout: few magazines alone do not hold it there
  const f = fake(own), r = await platformGo(f.h, { stops, start: true });
  assert.match(r.reason!, /^not started: the hub is full and the guns are nearly empty\. .*Next: free slots in the hub with orbital_drop, then call again/);
  assert.equal(f.s.automatic, false);
  const full = await platformGo(fake({ ...own, turret: 5 }).h, { stops, start: true }); // five magazines feed the guns, the full hub still keeps it
  assert.match(full.reason!, /^not started: the hub has 0 free slots, 1 needed: a full hub stops the crushers/);
  for (const o of [{ free: 1 }, { at: null, current: 2 }] as Options[]) assert.equal((await platformGo(fake({ ...own, ...o }).h, { stops: o.at === null ? [VULCANUS, NAUVIS] : stops, start: true })).ok, true, JSON.stringify(o));
  assert.equal((await platformGo(fake(own).h, { stops, start: true, goAnyway: true })).ok, true);
  // Over Nauvis nobody waits for magazines a full hub cannot take.
  const home = await platformGo(fake({ free: 0, hub: 100, turret: 4, stops: HERE }).h, { stops, start: true });
  assert.match(home.reason!, /Next: free slots in the hub with orbital_drop, the hub holds firearm-magazine: look at the inserter of the gun-turret at 3, -6, then/);
  assert.doesNotMatch(home.reason!, /by itself/);
});

test('a vital part under half of its health is named with its percent, and the repair packs that are missing', async () => {
  const things = (...l: [string, number | undefined, string?][]) => l.map(([name, health, recipe], i) => ({ name, health, recipe, ghost: false, x: i, y: 0, dir: 0, w: 1, h: 1 }));
  const at = things(['thruster', 0.33], ['space-platform-hub', 0.499], ['assembling-machine-2', 0.2, MAG], ['assembling-machine-2', 0.1, 'iron-gear-wheel'], ['chemical-plant', 0.4], ['chemical-plant', 0.12], ['chemical-plant', 0.5], ['chemical-plant', undefined], ['gun-turret', 0.1]);
  const r = await platformGo(fake({ ...WAITING, things: at }).h, { dryRun: true });
  assert.equal(r.warning, 'damage: thruster at 33 percent, hub at 49 percent, magazine machine at 20 percent, chemical-plant at 12 and 40 percent, without a thruster the ship cannot fly. The hub repairs by itself with repair-pack in it: it holds none, send 20 to 50 with the next rocket (launch_rocket)');
  const packs = await platformGo(fake({ ...WAITING, things: at.slice(1, 2), cargo: [['repair-pack', 20, 1]] }).h, { stops: SEND, start: true });
  assert.equal(packs.warning, 'damage: hub at 49 percent. The hub repairs by itself with repair-pack in it, about 12 health a second, one part after the other');
  assert.equal((await platformGo(fake({ ...WAITING, things: things(['thruster', 0.5]) }).h, { dryRun: true })).warning, undefined);
});

// ---------- a ship whose tanks are wired to the hub ----------
const BOUND = 2376; // 13,000 of each at 400 a minute, and a fifth
const WIRES: Wires = { known: true, sends: true, tanks: [{ x: -3.5, y: 5.5, wired: false, reach: true }] }, WIRED: Wires = { ...WIRES, tanks: [{ ...WIRES.tanks[0], wired: true }] };
const PLASTIC: Stop = { planet: 'vulcanus', item: 'piercing-firearm-magazine', count: 2000 }; // the one other item the fake's window knows
const circuit = (item: string, count = 13_000): Cond => ({ type: 'circuit', mode: 'and', item, kind: 'fluid', sign: '≥', count });
const FACTS: FakeStop = { planet: 'nauvis', conditions: [time(BOUND), magazines(841), circuit('thruster-fuel', 12_000), circuit('thruster-oxidizer', 12_000), { ...time(120), mode: 'or' }, magazines(841), circuit('thruster-fuel'), circuit('thruster-oxidizer')] };
const facts = { planet: 'nauvis', item: MAG, count: 841, fluid: 13_000, bound: BOUND, wait_seconds: 120, least: 12_000 };
/** The stop over Vulcanus of a ship with wired tanks: for a cargo, and for magazines alone. */
const tanks = (n = 6000) => [circuit('thruster-fuel', n), circuit('thruster-oxidizer', n)];
const CARGO_STOP = (item: string, count: number, bound = 1200): FakeStop => ({ planet: 'vulcanus', conditions: [time(bound), magazines(400), ...tanks(), ...SINKS, ...tanks(), { ...magazines(count), item, mode: 'or' }, magazines(400), ...tanks()] });

test('the stop over Nauvis of wired tanks reads back as it is set; one odd number, a lone fluid or a third group is no such stop', () => {
  const read = (c: Cond[]) => asStop('nauvis', c), [t, m, lf, lo, or, mag, f, ox] = FACTS.conditions;
  assert.deepEqual(read(FACTS.conditions), facts);
  assert.deepEqual(read([...FACTS.conditions, { ...magazines(0), item: 'plastic-bar', sign: '=' }]), { ...facts, counts: [{ item: 'plastic-bar', sign: '=', count: 0 }] });
  const { least: _, ...before } = facts;
  assert.deepEqual(read([t, m, or, mag, f, ox]), before); // as it was set before 2026-12-25
  for (const odd of [[t, magazines(799), lf, lo, or, mag, f, ox], [t, m, lf, lo, or, mag, f], [t, m, lf, or, mag, f, ox], [t, m, lf, { ...lo, count: 9999 }, or, mag, f, ox], [t, m, lf, lo, or, mag, f, { ...ox, count: 12_999 }], [t, m, lf, lo, or, mag, f, ox, { ...f, mode: 'or' }], [t, m, lf, lo, or, mag, f, { ...ox, kind: undefined }]]) assert.ok(read(odd).other?.length, JSON.stringify(odd));
  assert.match(planText([read(FACTS.conditions), VULCANUS]), /^1\. nauvis \(waits 120 s, and until the hub holds 841 firearm-magazine, and until the tanks hold 13000 of each fluid, and at the latest after 2376 s once the hub holds 841 firearm-magazine and the tanks 12000 of each fluid\)/);
});

test('with wired tanks the stop over Nauvis waits for facts: fluids, magazines, the cargo gone, loads from Nauvis on board; a time is only the latest', () => {
  const need = { ...needOf(readLayout('cargo-ship') as Layout), wired: true }, plastic = { planet: 'vulcanus', item: 'plastic-bar', count: 2000 }, home = (s: Stop, n = need) => safeStops([s, plastic], n, true)[0];
  const gone = { item: 'plastic-bar', sign: '=', count: 0 };
  assert.deepEqual(home({ planet: 'nauvis' }), { ...facts, counts: [gone] });
  assert.deepEqual([home({ planet: 'nauvis', wait_seconds: 2375 }).bound, home({ planet: 'nauvis', wait_seconds: 2377 }).bound], [2376, 2377]);
  const load = { ...need, load: [{ item: 'coal', count: 1000 }, { item: 'plastic-bar', count: 5 }, { item: 'pipe', count: 9 }] };
  assert.deepEqual(home({ planet: 'nauvis' }, load), { ...facts, item: 'coal', count: 1000, magazines: 841, counts: [gone, { item: 'pipe', sign: '≥', count: 9 }] });
  assert.deepEqual(loadsOf([{ slot: 1, name: 'coal', min: 1000, plain: true, from: 'nauvis' }, { slot: 2, name: 'iron-plate', min: 1000, plain: true }, { slot: 3, name: 'plastic-bar', min: 9, plain: true, from: 'vulcanus' }, { slot: 4, name: MAG, min: 9, plain: true }, { slot: 5, name: 'pipe', min: 0, plain: true }]), [{ item: 'coal', count: 1000 }]);
  const plan = { current: 1, automatic: true, interrupts: 0, stops: [home({ planet: 'nauvis' }), VULCANUS] };
  assert.deepEqual([plan, { ...plan, stops: [{ ...plan.stops[0], fluid: 12_999 }, VULCANUS] }, { ...plan, stops: [{ ...plan.stops[0], count: 799 }, VULCANUS] }].map((s) => waitsSafely(s, need)), [true, false, false]);
  const old = { ...plan, stops: [{ planet: 'nauvis', wait_seconds: 3300, item: MAG, count: 900 }, VULCANUS] };
  assert.match(byClock(old, need, 'vulcanus'), /^over nauvis its plan waits 3300 s by the clock: the same stops with start true/);
  assert.match(byClock(old, need, null), /by the clock: over the next planet the same stops/);
  assert.deepEqual([byClock(old, { ...need, wired: false }, 'nauvis'), byClock(plan, need, 'nauvis')], ['', '']);
  assert.deepEqual([wirable(WIRES), wirable(WIRED), wirable({ ...WIRES, known: false }), wirable({ ...WIRED, known: false }), wirable({ ...WIRED, sends: false }), wirable({ ...WIRES, tanks: [] }), wirable({ ...WIRES, tanks: [{ ...WIRES.tanks[0], reach: false }] }), wirable(null)], [true, true, false, true, false, false, false, false]);
});

test('a start over Nauvis draws the wire, sets the facts and leaves it on automatic also while fluids are missing; said again it changes nothing', async () => {
  const f = fake({ thruster: CARGO, fuel: 674, fullTank: false, hub: 800, wires: WIRES, automatic: true, stops: [{ planet: 'nauvis', conditions: [time(3300), magazines(900)] }, BACK] }), ask = { stops: [{ planet: 'nauvis', wait_seconds: 60 }, PLASTIC], start: true };
  const r = await platformGo(f.h, ask);
  assert.deepEqual([r.ok, f.s.automatic, f.s.current], [true, true, 1], r.reason);
  assert.deepEqual([f.hold.drawn, f.hold.hand, f.hold.drag], [['-3.5, 5.5 to hub'], '', '']);
  assert.deepEqual(f.s.stops, [{ ...FACTS, conditions: [...FACTS.conditions, { ...magazines(0), item: 'piercing-firearm-magazine', sign: '=' }] }, CARGO_STOP('piercing-firearm-magazine', 2000)]);
  assert.match(r.note!, /^over nauvis it waits by its plan: wait about /);
  const n = f.s.history.length, twice = await platformGo(f.h, { ...ask, stops: [...ask.stops].reverse() });
  assert.deepEqual([twice.ok, f.s.history.length, f.hold.drawn.length], [true, n, 1], twice.reason); // no wire twice: that would cut it
  ended(f);
});

test('over Vulcanus the plan by the clock becomes one by facts and the stop it waits at gets a latest time and its tanks: it still waits there for its cargo', async () => {
  const stops: FakeStop[] = [{ planet: 'nauvis', conditions: [time(3300), magazines(900)] }, { planet: 'vulcanus', conditions: [{ ...magazines(2000), item: 'piercing-firearm-magazine' }, magazines(400)] }];
  const f = fake({ thruster: CARGO, at: 'vulcanus', fullTank: true, automatic: true, current: 2, wires: WIRED, stops });
  assert.match((await platformGo(f.h, { dryRun: true })).note!, /by the clock: the same stops with start true/);
  const r = await platformGo(f.h, { stops: [{ planet: 'nauvis', wait_seconds: 60 }, PLASTIC], start: true });
  assert.deepEqual([r.ok, f.s.stops, f.s.current, f.s.automatic], [true, [CARGO_STOP('piercing-firearm-magazine', 2000), { ...FACTS, conditions: [...FACTS.conditions, { ...magazines(0), item: 'piercing-firearm-magazine', sign: '=' }] }], 1, true], r.reason);
  assert.deepEqual(f.s.history.filter((x) => /paused|automatic/.test(x)), ['paused', 'automatic']);
  ended(f);
});

test('a request taken away while it stands over Nauvis: the same stops drop its wait, a load the call names and a request that stays are kept', async () => {
  const load = 'piercing-firearm-magazine', asked = (name: string) => [{ slot: 1, name, min: 50, plain: true }], waits = (f: ReturnType<typeof fake>) => f.s.stops[0]!.conditions.filter((c) => c.item === load).map((c) => c.count);
  const stops: Stop[] = [{ planet: 'nauvis' }, VULCANUS];
  const first = fake({ thruster: CARGO, hub: 800, wires: WIRED, asked: asked(load) });
  const set = await platformGo(first.h, { stops, start: true });
  assert.equal(set.ok, true, set.reason);
  for (const [name, o, named, left] of [['gone', { asked: [] }, stops, []], ['stays', { asked: asked(load) }, stops, [50]], ['named', { asked: [] }, [{ planet: 'nauvis', item: load, count: 50 }, VULCANUS], [50]]] as [string, Options, Stop[], number[]][]) {
    const f = fake({ thruster: CARGO, hub: 800, wires: WIRED, automatic: true, current: 1, stops: structuredClone(first.s.stops), ...o });
    assert.deepEqual(waits(f), [50], name);
    const r = await platformGo(f.h, { stops: named, start: true });
    assert.deepEqual([r.ok, waits(f), f.s.stops[0]!.conditions.filter((c) => c.item === MAG).length], [true, left, 2], `${name}: ${r.reason}`);
    ended(f);
  }
});

test('over Nauvis a wait stays: for a requested iron-plate, on a ship tuned with ship_wait, and one added by hold', async () => {
  const load = 'piercing-firearm-magazine', stops: Stop[] = [{ planet: 'nauvis' }, VULCANUS], asked = (name: string) => [{ slot: 1, name, min: 50, plain: true }];
  const waits = (f: ReturnType<typeof fake>, item = load) => f.s.stops[0]!.conditions.filter((c) => c.item === item).map((c) => c.count);
  const first = fake({ thruster: CARGO, hub: 800, wires: WIRED, asked: asked(load) });
  assert.equal((await platformGo(first.h, { stops, start: true })).ok, true);
  const at = (o: Options = {}, plan = first.s.stops) => fake({ thruster: CARGO, hub: 800, wires: WIRED, automatic: true, current: 1, stops: structuredClone(plan), asked: [], ...o });

  const plates = at({ asked: asked('iron-plate') });
  plates.s.stops[0]!.conditions.find((c) => c.item === load)!.item = 'iron-plate';
  await platformGo(plates.h, { stops, start: true });
  assert.deepEqual(waits(plates, 'iron-plate'), [50], 'requested iron-plate');

  const tuned = at();
  const r = await platformGo(tuned.h, { stops: [{ planet: 'nauvis' }, { ...VULCANUS, wait_seconds: 900 }], start: true, replaceSchedule: true, tuned: () => ({ by: 'kit', at: 0 }) });
  assert.deepEqual([r.ok, r.schedule_written, waits(tuned)], [true, true, [50]], `tuned by hand: ${r.reason}`);
  await platformGo(tuned.h, { stops, start: true });
  assert.deepEqual(waits(tuned), [50], 'still kept once the tuned mark is gone');
  fs.rmSync(`${SHIPS}.kept`, { force: true });

  const held = at();
  const h = await platformGo(held.h, { stops: [{ planet: 'nauvis', item: load, count: 900 }], hold: true });
  assert.equal(h.ok, true, h.reason);
  const later = at({}, held.s.stops);
  await platformGo(later.h, { stops, start: true });
  assert.deepEqual(waits(later), [900], 'added by hold');
  fs.rmSync(`${SHIPS}.kept`, { force: true });
});

test('ship_request\'s look before a change finds the only platform when the call names none', async () => {
  const f = fake({ thruster: CARGO, hub: 800, asks: { platform: 'Pelican', size: 59, items: [], sections: [] } });
  const l = await shipLook(f.h as never, '');
  assert.ok(l.seen, l.reason);
  assert.equal(l.seen.ship.platform, 'Pelican');
});

test('dropStale: only the loads of the stop over Nauvis that nobody asks for any more', () => {
  const p = { planet: 'nauvis', item: 'concrete', count: 9, magazines: 841, fluid: 13_000, bound: 2376, counts: [{ item: 'pipe', sign: '≥' as const, count: 2 }, { item: 'calcite', sign: '=' as const, count: 0 }] };
  assert.deepEqual(dropStale(p, new Set(['pipe']), new Set()), { ...p, item: 'pipe', count: 2, counts: [p.counts[1]] });
  assert.deepEqual(dropStale(p, new Set(), new Set()), { planet: 'nauvis', item: MAG, count: 841, fluid: 13_000, bound: 2376, counts: [p.counts[1]] });
  assert.equal(dropStale(p, new Set(['concrete', 'pipe']), new Set()), p);
  assert.equal(dropStale({ ...p, planet: 'vulcanus' }, new Set(), new Set()).item, 'concrete');
});

test('no research, or a wire that does not hold: the plan waits by the clock and says why; the hand is empty', async () => {
  for (const o of [{ wires: { ...WIRES, known: false } }, { wires: WIRES, deafWire: true }] as Options[]) {
    const f = fake({ thruster: CARGO, fullTank: true, hub: 800, ...o }), r = await platformGo(f.h, { stops: [NAUVIS, PLASTIC], start: true });
    assert.deepEqual([r.ok, f.s.stops[1], f.hold.hand], [true, { planet: 'nauvis', conditions: [time(1980), magazines(841)] }, ''], r.reason);
    assert.match(r.note!, o.deafWire ? /by the clock: its tanks could not be wired to the hub/ : /by the clock: circuit-network is not researched/);
  }
  const look = fake({ thruster: CARGO, fullTank: true, wires: WIRES });
  await platformGo(look.h, { stops: [NAUVIS, PLASTIC], dryRun: true });
  assert.deepEqual(look.hold.drawn, []);
});

const LOAD = 'piercing-firearm-magazine', asksFor = (min: number) => [{ slot: 1, name: LOAD, min, plain: true, from: 'nauvis' }];
const ROUND: Stop[] = [{ planet: 'nauvis', wait_seconds: 60 }, { planet: 'vulcanus', wait_seconds: 600, item: MAG, count: 500 }];
/** A cargo-ship over Vulcanus by the plan the tool set over Nauvis while the hub asked for 50 of a load from there. */
const loading = async (o: Options): Promise<ReturnType<typeof fake>> => {
  const f = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: WIRED, asked: asksFor(50) }), r = await platformGo(f.h, { stops: ROUND, start: true });
  assert.deepEqual([r.ok, f.s.stops.map((x) => x.planet)], [true, ['nauvis', 'vulcanus']], r.reason);
  return fake({ thruster: CARGO, at: 'vulcanus', fullTank: true, hub: 450, automatic: true, current: 2, wires: WIRED, asked: asksFor(50), stops: f.s.stops, ...(o.loading && !o.rising ? { below: under(1000, '7:7:334') } : {}), ...o });
};
const under = (tick: number, load?: string) => ({ goods: [], way: 0, tick, waited: 0, load });
const loads = (f: ReturnType<typeof fake>) => f.s.stops.find((x) => x.planet === 'nauvis')!.conditions.filter((c) => c.item === LOAD).map((c) => c.count);

test('over Vulcanus the same stops again never send the ship off: a request from Nauvis changed or gone changes the stop there, a lost wire or tank nothing', async () => {
  for (const [name, o, left, changed] of [['50 to 20', { asked: asksFor(20) }, [20], true], ['gone', { asked: [] }, [], true], ['the same', {}, [50], false], ['no wire holds', { wires: WIRES, deafWire: true }, [50], false], ['no tank stands', { wires: { ...WIRES, tanks: [] } }, [50], false], ['the hub sends nothing', { wires: { ...WIRED, sends: false } }, [50], false]] as [string, Options, number[], boolean][]) {
    const f = await loading(o), before = structuredClone(f.s.stops), r = await platformGo(f.h, { stops: ROUND, start: true });
    assert.equal(r.ok, true, `${name}: ${r.reason}`);
    assert.deepEqual([f.s.stops[f.s.current - 1], f.s.automatic, loads(f)], [before[1], true, left], name);
    if (!changed) assert.deepEqual([f.s.stops, f.s.history], [before, []], name);
    if (o.wires) assert.match(r.note!, /the plan does not see its tanks: .*it leaves no planet by itself any more, .*go_anyway true sends it off/, name);
    ended(f);
  }
});

test('the stop it stands at is kept or made stricter, whichever stop the call names first; go_anyway sends it off', async () => {
  for (const [count, left] of [[499, 500], [500, 500], [501, 501]]) for (const turn of [false, true]) {
    const f = await loading({}), ask = [ROUND[0], { ...ROUND[1], wait_seconds: 60, count }], r = await platformGo(f.h, { stops: turn ? ask.reverse() : ask, start: true });
    assert.deepEqual([r.ok, f.s.stops[f.s.current - 1], f.s.automatic], [true, { planet: 'vulcanus', conditions: [time(600), magazines(left), ...tanks()] }, true], r.reason);
    assert.match(r.note!, /over vulcanus it goes on waiting for all its plan named there before \(vulcanus \(waits 600 s, .*go_anyway true sends it off/);
  }
  const f = await loading({}), r = await platformGo(f.h, { stops: ROUND, start: true, goAnyway: true });
  assert.deepEqual([r.ok, f.s.stops[f.s.current - 1].planet], [true, 'nauvis'], r.reason);
  // Over Nauvis too: a plan by facts is not replaced by one by the clock.
  const home = await loading({ at: 'nauvis', current: 1, wires: { ...WIRES, tanks: [] }, hub: 800 }), before = structuredClone(home.s.stops), stays = await platformGo(home.h, { stops: ROUND, start: true });
  assert.deepEqual([stays.ok, home.s.stops, home.s.history], [true, before, []], stays.reason);
  // An "or" set by hand may let it go: the stop is set anew without it, still the one it stands at. Beside another unknown condition nothing is changed.
  const or: Cond = { type: 'inactivity', mode: 'or', ticks: 600 }, own = await loading({}), was = structuredClone(own.s.stops);
  own.s.stops[1].conditions.push(or);
  assert.equal((await platformGo(own.h, { stops: ROUND, start: true })).ok, true);
  assert.deepEqual([own.s.stops, own.s.current, own.s.automatic], [[was[1], was[0]], 1, true]);
  const odd = await loading({});
  odd.s.stops[1].conditions.push({ ...or, mode: 'and' }, or);
  assert.match((await platformGo(odd.h, { stops: ROUND, start: false })).reason!, /^the stop over vulcanus has conditions this tool does not know .*Nothing was changed$/);
  assert.deepEqual([odd.s.history, odd.s.automatic], [[], true]);
});

test('a plan touched while a silo below loads a rocket: the game does not take it up by itself, also not when that has come; the requests go off for the switch and on again, and it waits on (lab, 2026-12-25)', async () => {
  const taken = ['group 1 off', 'paused', 'automatic', 'group 1 on'];
  const f = await loading({ asked: asksFor(20), loading: true, groups: [true] }), r = await platformGo(f.h, { stops: ROUND, start: true });
  assert.deepEqual([r.ok, f.s.automatic, f.s.blocked, r.at, f.s.groups, f.s.history.slice(-4)], [true, true, false, 'vulcanus', [true], taken], r.reason);
  assert.match(r.note!, /that cargo went back into the silo for a moment, or the game would not take up the plan; it is loaded again/);
  const h = await loading({ loading: true, groups: [true] }), held = await platformGo(h.h, { stops: [{ planet: 'vulcanus', wait_seconds: 900 }], hold: true });
  assert.deepEqual([held.ok, h.s.blocked, h.s.groups, h.s.history.slice(-4)], [true, false, [true], taken], held.reason);
  // On its way up nothing helps before it has come: then the switch once more does.
  const up = await loading({ asked: asksFor(20), loading: true, rising: true, risen: 1, groups: [true] }), x = await platformGo(up.h, { stops: ROUND, start: true });
  assert.deepEqual([x.ok, up.s.automatic, up.s.blocked, up.s.history.includes('group 1 off')], [true, true, false, false], x.reason);
  // Left so by an older call: a look says it, the same stops start it.
  const left = await loading({ loading: true, groups: [true] });
  assert.match((await platformGo(left.h, { dryRun: true })).note!, /the game shows no schedule: .*does not go on by itself\. The same stops with start true start it/);
  assert.deepEqual([[...left.s.history], (await platformGo(left.h, { stops: ROUND, start: true })).ok, left.s.blocked], [[], true, false]);
  assert.doesNotMatch((await platformGo((await loading({})).h, { stops: ROUND, start: true })).note ?? '', /no schedule/);
});

test('a plan not taken up at once is tried once more and then starts; one still not taken up is answered as set, with when to look again, not stayed for (2027-01-02)', async () => {
  const late = await loading({ loading: true, rising: true, risen: 1, groups: [] }), ok = await platformGo(late.h, { stops: ROUND, start: true });
  assert.deepEqual([ok.ok, ok.reason, late.s.blocked, late.s.history.filter((x) => x === 'automatic').length], [true, undefined, false, 2]); // the switch stood on automatic already: two tries
  const never = await loading({ loading: true, rising: true, groups: [] }), no = await platformGo(never.h, { stops: ROUND, start: true });
  assert.equal(no.ok, true, no.reason);
  assert.match(no.line!, /^set, leaves when the rocket is in and this call is made again\. /);
  assert.match(no.note!, /It does not move by itself.*look again in about 40 s, do other work until then/);
  assert.equal(no.cargo_checked, undefined); // it has not left: the launch records stay
});

test('a look at a hanging ship begins with SCHEDULE NOT RUNNING and the call that starts it; a flying or waiting one has no such line (2026-12-30)', async () => {
  const hung = await platformGo((await loading({ loading: true, groups: [true] })).h, { dryRun: true });
  assert.ok(hung.note!.startsWith('SCHEDULE NOT RUNNING: Pelican stands over vulcanus and will not move. Start it: platform_go with platform Pelican, the same stops as in its plan (nauvis, vulcanus) and start true. '), hung.note);
  assert.match(hung.line!, /^SCHEDULE NOT RUNNING/);
  for (const o of [{}, { at: null }] as Options[]) {
    const r = await platformGo((await loading(o)).h, { dryRun: true });
    assert.doesNotMatch(`${r.line} ${r.note ?? ''}`, /NOT RUNNING/);
  }
});

test('the order of the owner over Vulcanus, first stop where it stands, fewer of the cargo: the stops stay, their conditions change in place, and the game takes the plan up (2026-12-25)', async () => {
  const cargo = PLASTIC.item!, old = (n: number): FakeStop[] => [CARGO_STOP(cargo, n), { planet: 'nauvis', conditions: [...FACTS.conditions, { ...magazines(0), item: cargo, sign: '=' }] }];
  const f = fake({ thruster: CARGO, at: 'vulcanus', fullTank: true, hub: 596, automatic: true, current: 1, wires: WIRED, stops: old(1900), loading: true, groups: [true], below: under(1000, '7:7:998') });
  const r = await platformGo(f.h, { stops: [{ planet: 'vulcanus', item: cargo, count: 800 }, { planet: 'nauvis', wait_seconds: 1200 }], start: true, goAnyway: true, minMagazines: 400 });
  assert.deepEqual([r.ok, f.s.blocked, f.s.automatic, f.s.current, r.at], [true, false, true, 1, 'vulcanus'], r.reason);
  assert.deepEqual(f.s.stops[0], old(800)[0]);
  assert.deepEqual(f.s.history.filter((x) => /removed|added/.test(x)), []);
});

test('go_anyway while a silo below loads a rocket: the requests go off for the moment of the switch and on again, and it leaves (2026-12-25)', async () => {
  const ask = { stops: [{ planet: 'nauvis', wait_seconds: 3300 }, { ...PLASTIC, count: 2500 }], start: true, goAnyway: true };
  const f = await loading({ loading: true, groups: [true, false] }), r = await platformGo(f.h, ask);
  assert.deepEqual([r.ok, r.at, f.s.groups, f.s.automatic, f.s.stops[0].planet], [true, undefined, [true, false], true, 'nauvis'], r.reason);
  assert.deepEqual(f.s.history.slice(-5), ['automatic', 'group 1 off', 'paused', 'automatic', 'group 1 on']);
  assert.match(r.line!, /on the way to nauvis/);
  assert.match(r.note!, /it left without the rocket a silo below was loading for it/);
  // Its rocket is on the way up, or no group to switch: automatic, and it says for what it waits.
  for (const o of [{ groups: [true], rising: true }, { groups: [], rising: true }] as Options[]) {
    const g = await loading({ loading: true, ...o }), x = await platformGo(g.h, ask);
    assert.deepEqual([x.ok, g.s.automatic, g.s.groups], [true, true, o.groups], x.reason);
    assert.match(x.note!, /a rocket for the ship is on its way up, or is being loaded.*start true once more then start it, without that it stays over vulcanus/);
  }
  const deaf = await loading({ loading: true, groups: [true], deafBox: true });
  assert.match((await platformGo(deaf.h, ask)).reason!, /could not be switched on again.*request groups of the hub are off.*the next call of platform_go or ship_request switches them on again/);
});

test('a stop that waits for all requests, touched while a silo loads for it: the requests are on again before the switch, so it stands and is loaded; without them it would leave empty (2026-12-25, against a fake only)', async () => {
  const stops: Stop[] = [{ planet: 'vulcanus', requests: true }, { planet: 'nauvis', wait_seconds: 60 }], taken = ['group 1 off', 'paused', 'group 1 on', 'automatic'];
  const f = await loading({ loading: true, groups: [true, false] }), r = await platformGo(f.h, { stops, start: true });
  assert.deepEqual([r.ok, r.at, f.s.left, f.s.blocked, f.s.automatic, f.s.groups, f.s.history.slice(-4)], [true, 'vulcanus', false, false, true, [true, false], taken], r.reason);
  assert.ok(f.s.stops[f.s.current - 1].conditions.some((c) => c.type === 'all_requests_satisfied'));
  assert.match(r.note!, /it is loaded again/);
  const h = await loading({ loading: true, groups: [true] }), held = await platformGo(h.h, { stops: [{ planet: 'vulcanus', requests: true }], hold: true });
  assert.deepEqual([held.ok, h.s.left, h.s.blocked, h.s.history.slice(-4)], [true, false, false, taken], held.reason);
  // The silo loads again at once: the requests go off once, not every four seconds, and neither the answer nor a repeat empties the silo again. When its cargo has come the same call starts the plan.
  const p = await loading({ loading: true, groups: [true], prompt: true }), x = await platformGo(p.h, { stops, start: true });
  assert.deepEqual([x.ok, p.s.left, p.s.automatic, p.s.groups, p.s.history.filter((y) => y === 'group 1 off').length], [true, false, true, [true], 1]);
  assert.match(x.note!, /it does not move yet: a silo below/);
  assert.match(x.note!, /The silo is not emptied again/);
  for (const call of [{ stops, start: true }, { stops: [stops[0]], hold: true }] as GoOptions[]) {
    const y = await platformGo(p.h, call);
    assert.deepEqual([p.s.automatic, p.s.blocked, p.s.left, p.s.groups, p.s.history.filter((z) => z === 'group 1 off').length], [true, true, false, [true], 1], y.reason);
    assert.match(y.reason ?? y.note!, /(not taken (it )?up|does not move yet).*The silo is not emptied again/);
    assert.doesNotMatch(y.reason ?? y.note!, /half a minute/);
  }
  assert.match((await platformGo(p.h, { dryRun: true })).note!, /shows no schedule: .*The silo is not emptied again/);
  p.arrive();
  const done = await platformGo(p.h, { stops, start: true });
  assert.deepEqual([done.ok, p.s.blocked, p.s.left, p.s.automatic, p.s.history.filter((z) => z === 'group 1 off').length], [true, false, false, true, 1], done.reason);
  assert.doesNotMatch(fs.readFileSync(SHIPS, 'utf8'), /emptied|paused/);
  // The box takes no click: it stays paused with its cargo to come, and never goes on automatic without its requests.
  const deaf = await loading({ loading: true, groups: [true], deafBox: true }), y = await platformGo(deaf.h, { stops, start: true });
  assert.deepEqual([y.ok, deaf.s.left, deaf.s.automatic], [false, false, false]);
  assert.match(y.reason!, /could not be switched on again, so the ship stays paused.*request groups of the hub are off/);
});

const box = (f: ReturnType<typeof fake>) => f.s.groups;
const GO = { stops: [{ planet: 'nauvis', wait_seconds: 3300 }, { ...PLASTIC, count: 2500 }], start: true, goAnyway: true };
test('stopped while the requests are off: they go on again within the cleanup, and nothing is left on record', async () => {
  for (const at of ['group 1 off', 'paused', 'automatic']) {
    const f = await loading({ loading: true, groups: [true, false], ship: 20 }), stop = new AbortController(), log = f.s.history, push = log.push.bind(log);
    log.push = (...x: string[]) => { if (x[0] === at && (at === 'group 1 off' || log.includes('group 1 off'))) stop.abort(); return push(...x); };
    const r = await stoppable(() => platformGo(f.h, GO), { hands: {}, limitMs: 60_000, signals: [stop.signal] });
    await new Promise((d) => setTimeout(d, 3000));
    assert.equal(stop.signal.aborted, true, at);
    assert.deepEqual([box(f), log.at(-1)], [[true, false], 'group 1 on'], `${at}: ${JSON.stringify(r.value?.reason)}`);
    assert.doesNotMatch(fs.readFileSync(SHIPS, 'utf8'), /"off"/);
  }
});

test('groups this tool left off, by a killed agent or a box that took no click: the next call of any kind ticks them and says so; one a person switched off stays off', async () => {
  const f = await loading({ loading: true, groups: [true, false], ship: 21, deafBox: true }), r = await platformGo(f.h, GO);
  assert.match(r.reason!, /request groups of the hub are off/);
  assert.match(fs.readFileSync(SHIPS, 'utf8'), /"off"/); // on disk: a new process of any agent finds it
  for (const call of [{ dryRun: true }, { stops: ROUND, start: true }, { stops: [{ planet: 'vulcanus', wait_seconds: 900 }], hold: true }] as GoOptions[]) {
    fs.writeFileSync(SHIPS, JSON.stringify({ ...JSON.parse(fs.readFileSync(SHIPS, 'utf8')) }));
    const kept = fs.readFileSync(SHIPS, 'utf8'), g = await loading({ groups: [false, false], ship: 21 }), x = await platformGo(g.h, call);
    assert.deepEqual([x.ok, box(g)], [true, [true, false]], x.reason);
    assert.match(x.note!, /^request group 1 of the hub was still off from a call of platform_go that was stopped: it is on again/);
    const twice = await platformGo(g.h, { dryRun: true });
    assert.doesNotMatch(twice.note ?? '', /request group/);
    fs.writeFileSync(SHIPS, kept);
  }
  // Another ship, and a group the record does not name.
  const other = await loading({ groups: [false, true], ship: 22 });
  await platformGo(other.h, { dryRun: true });
  assert.deepEqual(box(other), [false, true]);
  // Still deaf: it says so and keeps the record.
  const deaf = await loading({ groups: [false, false], ship: 21, deafBox: true }), y = await platformGo(deaf.h, { dryRun: true });
  assert.match(y.note!, /could not be switched on: no rocket is loaded for it/);
  assert.match(fs.readFileSync(SHIPS, 'utf8'), /"off"/);
});

test('without go_anyway a rocket that is loaded for the ship is waited for: 180 s without growth, 600 s in all, told in the answer; go_anyway leaves at once', async () => {
  const away: Stop[] = [VULCANUS, NAUVIS], ready = (ship: number, tick: number, load: string) => fake({ thruster: CARGO, fullTank: true, hub: 800, automatic: true, current: 1, stops: BOTH, loading: true, groups: [true], ship, below: under(tick, load) });
  const go = async (ship: number, tick: number, load: string, o: GoOptions = {}) => { const f = ready(ship, tick, load); return { f, r: await platformGo(f.h, { stops: away, start: true, ...o }) }; };
  for (const [tick, left] of [[1000, 180], [11_740, 1], [11_800, 0]]) {
    const { f, r } = await go(30, tick, '7:7:334');
    if (left) {
      assert.deepEqual([r.ok, f.s.history, f.s.automatic], [false, [], true], `${tick}: ${r.reason}`);
      assert.match(r.reason!, new RegExp(`a silo on nauvis loads a rocket for this ship, and it is waited for\\. When it has not come in ${left} s, the same stops with start true let the ship go without it \\(180 s without growth of the load, 600 s in all\\); go_anyway true at once`));
    } else assert.deepEqual([r.ok, f.s.stops[0].planet, f.s.groups, f.s.blocked, f.s.automatic], [true, 'vulcanus', [true], false, true], r.reason);
  }
  // It grows: 600 s in all. A rocket with less in it is another one.
  for (const [k, tick] of [1000, 10_000, 19_000, 28_000, 36_999].entries()) assert.equal((await go(31, tick, `7:7:${100 * (k + 1)}`)).r.ok, false, String(tick));
  assert.equal((await go(31, 37_000, '7:7:600')).r.ok, true);
  assert.equal((await go(32, 1000, '7:7:900')).r.ok, false);
  assert.equal((await go(32, 40_000, '7:7:10')).r.ok, false);
  const now = await go(33, 1000, '7:7:334', { goAnyway: true });
  assert.deepEqual([now.r.ok, now.f.s.stops[0].planet, now.f.s.groups, now.f.s.blocked], [true, 'vulcanus', [true], false], now.r.reason);
});

test('under way the same round in another order changes nothing, also with go_anyway; other numbers change in place and the stop it flies to stays next; only turn_round turns it (2026-12-25)', async () => {
  const cargo = PLASTIC.item!, home: FakeStop = { planet: 'nauvis', conditions: [...FACTS.conditions, { ...magazines(0), item: cargo, sign: '=' }] };
  const fly = (): ReturnType<typeof fake> => fake({ thruster: CARGO, at: null, fullTank: true, hub: 700, automatic: true, current: 2, wires: WIRED, stops: [CARGO_STOP(cargo, 800), home], way: { from: 'vulcanus', to: 'nauvis', km: 9000, length: 15_000, speed: 120 } });
  const order = (count: number): Stop[] => [{ planet: 'vulcanus', item: cargo, count }, { planet: 'nauvis', wait_seconds: 1200 }];
  for (const goAnyway of [true, false]) for (const turn of [false, true]) {
    const f = fly(), was = structuredClone(f.s.stops), r = await platformGo(f.h, { stops: turn ? order(800).reverse() : order(800), start: true, goAnyway });
    assert.deepEqual([r.ok, f.s.history, f.s.stops, f.s.current], [true, [], was, 2], r.reason);
    assert.match(r.line!, /^the ship is already under way to nauvis, nothing was changed\. /);
  }
  const f = fly(), r = await platformGo(f.h, { stops: order(1900), start: true, goAnyway: true });
  assert.deepEqual([r.ok, f.s.stops, f.s.current, f.s.automatic], [true, [CARGO_STOP(cargo, 1900), home], 2, true], r.reason);
  assert.match(r.line!, /^the ship is already under way to nauvis, only what its stops wait for was changed\. /);
  assert.deepEqual(f.s.history.filter((x) => /removed|added/.test(x)), []);
  const g = fly(), back = await platformGo(g.h, { stops: order(800), start: true, turnRound: true });
  assert.deepEqual([back.ok, g.s.stops[g.s.current - 1].planet], [true, 'vulcanus'], back.reason);
});

test('no stop lets the ship go with less than a leg and a reserve, also not at its latest time: 12000 of each over Nauvis, 6000 over Vulcanus; cargo holds it there 1200 s or as long as the call says', () => {
  const need = { ...needOf(readLayout('cargo-ship') as Layout), wired: true }, coal: Stop = { planet: 'vulcanus', item: 'coal', count: 1000 };
  const [home, there] = safeStops([NAUVIS, coal], need, false) as (Stop & { least?: number; bound?: number; fluid?: number })[];
  assert.deepEqual([home.least, home.fluid, there.least, there.fluid, there.bound], [12_000, 13_000, 6000, 6000, 1200]);
  for (const [wait, bound] of [[60, 1200], [1200, 1200], [1201, 1201], [3600, 3600]]) assert.equal((safeStops([NAUVIS, { ...coal, wait_seconds: wait }], need, false)[1] as { bound?: number }).bound, bound);
  assert.equal((safeStops([NAUVIS, coal], { ...need, wired: false }, false)[1] as { bound?: number }).bound, 1200); // without a wire too
  const says = (...stops: Stop[]): string => unsafePlan({ current: 1, automatic: true, interrupts: 0, stops }, need, 'nauvis');
  assert.equal(says(home, there), '');
  for (const [a, b] of [[{ ...home, least: undefined }, there], [{ ...home, least: 9999 }, there], [home, { ...there, least: 5999 }], [home, { ...there, fluid: undefined, least: undefined }], [home, { ...there, bound: undefined }]] as Stop[][]) assert.match(says(a, b), /^its plan does not wait over /, JSON.stringify([a, b]));
});

test('a stop for cargo ends before its magazines do: at 440 it goes while 400 last for the way; with fewer every answer alarms with what to load and how long there is (2026-12-25)', async () => {
  const need = needOf(readLayout('cargo-ship') as Layout), coal: Stop = { planet: 'vulcanus', item: 'coal', count: 1000 }, set = (n: Need2, s = coal) => safeStops([NAUVIS, s], n, false)[1];
  assert.deepEqual([set(need).sinks, set({ ...need, wired: true }).sinks, set(need, VULCANUS).sinks], [440, 440, undefined]);
  for (const wired of [false, true]) { // read back as it is set; one odd number is another stop
    const c = CARGO_STOP('coal', 1000).conditions.filter((x) => wired || x.type !== 'circuit'), s = set({ ...need, wired });
    assert.deepEqual(asStop('vulcanus', c), { ...s });
    const k = c.findIndex((x) => x.sign === '≤');
    for (const odd of [c.with(k + 1, magazines(399)), c.with(k, { ...c[k], sign: '=' }), c.with(k, { ...c[k], item: 'coal' })]) assert.ok(asStop('vulcanus', odd).other?.length);
  }
  const plan = (s: Stop): string => unsafePlan({ current: 1, automatic: true, interrupts: 0, stops: [{ planet: 'nauvis', wait_seconds: 1980, item: MAG, count: 800 }, s] }, need, 'nauvis');
  assert.deepEqual([plan(set(need)), /^its plan does not wait over vulcanus/.test(plan({ ...set(need), sinks: undefined }))], ['', true]);
  assert.equal(holdStop(set(need), { planet: 'vulcanus', item: MAG, count: 570 })!.sinks, 610);
  // How long they last, by the end of that stop and not by a wait for more.
  assert.match(gunsUse(441 + 80, 'vulcanus', need, true, 440), /: in about 10 minutes only 440 firearm-magazine are left, then it leaves with the cargo it has\. To keep it there longer send up iron-plate/);
  assert.match(gunsUse(440, 'vulcanus', need, true, 440), /: only 440 firearm-magazine are left, so it leaves with the cargo it has/);
  assert.match(gunsUse(399, 'vulcanus', need, true, 440), /it waits until the hub holds 400/);
  assert.match(gunsUse(521, 'vulcanus', need, true), /then it waits until more come up/);
  assert.deepEqual([magazinesGone(400, 'vulcanus', need), magazinesGone(399, 'nauvis', need), magazinesGone(399, null, need)], ['', '', '']);
  assert.match(magazinesGone(399, 'vulcanus', need), /^ALARM, tell the team now: over vulcanus the hub has 399 of the 400 firearm-magazine .*used them up in about 49 minutes, then it breaks up\. Load 1000 iron-plate with launch_rocket from a silo on vulcanus/);
  const cargo = PLASTIC.item!, low = (o: Options = {}) => fake({ thruster: CARGO, at: 'vulcanus', fullTank: true, hub: 320, automatic: true, current: 1, wires: WIRED, stops: [CARGO_STOP(cargo, 800), { planet: 'nauvis', conditions: [...FACTS.conditions, { ...magazines(0), item: cargo, sign: '=' }] }], ...o });
  const stops: Stop[] = [{ planet: 'vulcanus', item: cargo, count: 800 }, { planet: 'nauvis', wait_seconds: 60 }];
  for (const call of [{ dryRun: true }, { stops, start: true }, { stops, start: true, goAnyway: true }, { stops: [{ planet: 'vulcanus', item: 'coal', count: 1 }], hold: true }] as GoOptions[])
    assert.match((await platformGo(low().h, call)).warning!, /ALARM, tell the team now: over vulcanus the hub has 320 of the 400 .*in about 40 minutes, then it breaks up\. Load 1000 iron-plate/, JSON.stringify(call));
  assert.equal((await platformGo(low({ hub: 400 }).h, { dryRun: true })).warning, undefined);
});
type Need2 = Parameters<typeof safeStops>[1];

test('a ship that goes for cargo leaves Nauvis with magazines enough to stay ten minutes: the old plan turns round at once, a look says so and the same stops mend it (2026-12-25)', async () => {
  const need = needOf(readLayout('cargo-ship') as Layout), plastic: Stop = { planet: 'vulcanus', item: PLASTIC.item!, count: 1000 };
  const [home, there] = safeStops([NAUVIS, plastic], need, false), shot = -need.per_minute.vulcanus.magazines!;
  assert.deepEqual([home.count, there.sinks, stayMagazines([NAUVIS, plastic], need)], [841, 440, 841]);
  assert.ok((home.count! - OUT_MAGAZINES - there.sinks!) / shot >= STAY_MINUTES);
  assert.ok(home.count! <= HUB_MAGAZINES); // 900 are known to fit the hub
  assert.equal(safeStops([NAUVIS, plastic], { ...need, wired: true }, false)[0].magazines ?? safeStops([NAUVIS, plastic], { ...need, wired: true }, false)[0].count, 841);
  const old = [{ ...home, count: 664 }, there];
  assert.match(stayNote(old, need), /^this plan lets it leave nauvis with 664 firearm-magazine: it arrives over vulcanus with about 343 and turns round at once on arrival, .*It needs 841: up to 321 for the way out, 400 for the way home, 40 spare and 80 for 10 minutes of its guns over vulcanus\. The same stops with start true set that$/);
  assert.match(stayNote([{ ...home, count: 840 }, there], need), /stays only about 9 minutes/);
  assert.match(stayNote([home, there], need), /^for cargo it leaves nauvis only with 841 firearm-magazine \(at least 841: /);
  assert.equal(stayNote([home, { ...VULCANUS, item: MAG, count: 400 }], need), ''); // no cargo there
  const f = fake({ thruster: CARGO, fullTank: true, hub: 850, automatic: true, current: 1, stops: [{ planet: 'nauvis', conditions: [time(1980), magazines(664)] }, { planet: 'vulcanus', conditions: [time(1200), magazines(400), ...SINKS, { ...magazines(1000), item: PLASTIC.item!, mode: 'or' }, magazines(400)] }] });
  const order: Stop[] = [NAUVIS, plastic], look = await platformGo(f.h, { dryRun: true });
  assert.match(look.note!, /turns round at once on arrival.*The same stops with start true set that/);
  const r = await platformGo(f.h, { stops: order, start: true });
  assert.equal(r.ok, true, r.reason);
  assert.ok(f.s.stops.find((s) => s.planet === 'nauvis')!.conditions.some((c) => c.item === MAG && c.count === 841), JSON.stringify(f.s.stops));
  assert.match(r.note!, /leaves nauvis only with 841/);
});

test('a tank wire is lost over a planet: a look says the plan is blind and how to mend it; the same order draws it again instead of done already (2026-12-25)', async () => {
  const cargo = PLASTIC.item!, stops: Stop[] = [{ planet: 'vulcanus', item: cargo, count: 800 }, { planet: 'nauvis', wait_seconds: 60 }];
  const ship = (wires: Wires, o: Options = {}) => fake({ thruster: CARGO, at: 'vulcanus', fullTank: true, hub: 600, automatic: true, current: 1, wires, stops: [CARGO_STOP(cargo, 800), { planet: 'nauvis', conditions: [...FACTS.conditions, { ...magazines(0), item: cargo, sign: '=' }] }], ...o });
  const f = ship(WIRES), was = structuredClone(f.s.stops), look = await platformGo(f.h, { dryRun: true });
  assert.match(look.note!, /^its plan waits for fuel it does not see, so it may never leave by itself: the tank at -3\.5, 5\.5 has no wire to the hub\. The same stops with start true draw the wire again/);
  assert.match(look.next!, /^its plan waits for fuel it does not see/);
  assert.match((await platformGo(f.h, { stops, start: true, goAnyway: true, dryRun: true })).note!, /its plan waits for fuel it does not see/);
  const r = await platformGo(f.h, { stops, start: true, goAnyway: true });
  assert.deepEqual([r.ok, f.hold.drawn, f.wires!.tanks[0].wired, f.s.stops, f.s.automatic], [true, ['-3.5, 5.5 to hub'], true, was, true], r.reason);
  assert.match(r.line!, /^a tank had lost its wire to the hub: drawn again\. /);
  assert.doesNotMatch(r.line!, /done already/);
  const whole = await platformGo(f.h, { stops, start: true, goAnyway: true });
  assert.match(whole.line!, /^done already/);
  assert.doesNotMatch((await platformGo(f.h, { dryRun: true })).note ?? '', /does not see/);
  // It cannot be drawn: no word of a departure by itself while the plan in force is blind.
  const gone = ship({ ...WIRES, tanks: [] }), x = await platformGo(gone.h, { dryRun: true });
  assert.match(x.note!, /it has no storage-tank\. Build the tank again with platform_build, or go_anyway true with the next planet first sends it off/);
  const set = await platformGo(gone.h, { stops, start: true, goAnyway: true });
  assert.deepEqual([set.ok, /done already/.test(set.line!), gone.s.stops.some((y) => y.conditions.some((z) => z.type === 'circuit'))], [true, false, false], set.reason);
});

test('a plan changed in place half way: it stays paused and says so', async () => {
  const f = await loading({ asked: [], extraRow: true }), r = await platformGo(f.h, { stops: ROUND, start: true });
  assert.deepEqual([r.ok, f.s.automatic, f.s.stops[0].planet, f.s.current], [false, false, 'vulcanus', 1], r.reason);
  assert.match(r.reason!, /unfinished plan/);
});

const GOODS = [{ item: 'low-density-structure', count: 200 }, { item: 'processing-unit', count: 100 }];
const pad = (tick: number, goods = GOODS, way = 0) => ({ goods, way, tick, waited: 480 });
test('the order given again after the ship has come to its first stop: done already, nothing is changed (2026-12-25, a reloaded agent sent the ship off with the cargo)', async () => {
  const over = (o: Options = {}) => fake({ thruster: CARGO, fullTank: true, hub: 800, automatic: true, current: 1, stops: [{ planet: 'nauvis', conditions: [time(3300), magazines(841)] }, { planet: 'vulcanus', conditions: [time(1200), magazines(400), ...SINKS, { ...magazines(2500), item: PLASTIC.item!, mode: 'or' }, magazines(400)] }], below: pad(100_000), ...o });
  const order: Stop[] = [{ planet: 'nauvis', wait_seconds: 3300 }, { planet: 'vulcanus', item: PLASTIC.item!, count: 2500 }];
  const f = over(), r = await platformGo(f.h, { stops: order, start: true, goAnyway: true });
  assert.deepEqual([r.ok, f.s.history, f.s.automatic], [true, [], true], r.reason);
  assert.equal(r.cargo_checked, undefined); // the hub was not looked through: the launches stay
  assert.equal((await platformGo(over().h, { start: true })).cargo_checked, undefined);
  assert.match(r.line!, /^done already, nothing was changed: .*arrived here, its wait began 8 s ago, unloading: 200 low-density-structure, 100 processing-unit still on board\. It leaves when all of this holds: nauvis \(waits 3300 s/);
  // For another first stop it is a new order that sends it off. Paused it keeps the stop it stands at and goes on automatic.
  for (const [ask, automatic, first] of [[[order[1], order[0]], true, 'vulcanus'], [order, false, 'nauvis']] as [Stop[], boolean, string][]) {
    const g = over({ automatic, below: pad(100_000, []) }), x = await platformGo(g.h, { stops: ask, start: true, goAnyway: true });
    assert.deepEqual([x.ok, g.s.stops[g.s.current - 1].planet, g.s.automatic], [true, first, true], x.reason);
    assert.doesNotMatch(x.line!, /done already/);
    if (!automatic) assert.match(x.note!, /the ship was paused, and over nauvis the ship leaves when its wait holds\. To send it off now: the same stops with vulcanus first and go_anyway true/);
  }
});

test('the ship stands at the first stop named and the plan in force is another: this one is set and it stays; the tanks are wired, so it no longer sits out the 3300 s (plan of the owner, 2026-12-25)', async () => {
  const cargo = PLASTIC.item!, old: FakeStop[] = [{ planet: 'vulcanus', conditions: [{ ...magazines(1900), item: cargo }, magazines(400)] }, { planet: 'nauvis', conditions: [time(3300), magazines(400)] }];
  const order: Stop[] = [{ planet: 'nauvis', wait_seconds: 60 }, { planet: 'vulcanus', item: cargo, count: 1900 }], over = (o: Options = {}) => fake({ thruster: CARGO, fullTank: true, hub: 800, automatic: true, current: 2, stops: old, wires: WIRES, ...o });
  const f = over(), r = await platformGo(f.h, { stops: order, start: true, goAnyway: true });
  assert.deepEqual([r.ok, f.s.stops, f.s.current, f.s.automatic], [true, [{ ...FACTS, conditions: [...FACTS.conditions, { ...magazines(0), item: cargo, sign: '=' }] }, CARGO_STOP(cargo, 1900)], f.s.current, true], r.reason);
  assert.equal(f.s.stops[f.s.current - 1].planet, 'nauvis');
  assert.match(r.note!, /the plan in force was another \(1\. vulcanus .*nauvis \(waits 3300 s.*over nauvis the ship leaves when its new wait holds\. To send it off now: the same stops with vulcanus first/);
  // The same once more: now it is the one. One magazine, one of the cargo more: another plan, also when the one in force waits for more.
  const n = f.s.history.length, again = await platformGo(f.h, { stops: order, start: true, goAnyway: true });
  assert.deepEqual([/^done already/.test(again.line!), f.s.history.length], [true, n], again.reason ?? again.line);
  for (const [count, done] of [[1899, false], [1900, true], [1901, false]] as const) {
    const g = fake({ thruster: CARGO, fullTank: true, hub: 800, automatic: true, current: 1, wires: WIRED, stops: f.s.stops }), x = await platformGo(g.h, { stops: [order[0], { ...order[1], count }], start: true, goAnyway: true });
    assert.deepEqual([x.ok, /^done already/.test(x.line!), g.s.stops[0].planet], [true, done, 'nauvis'], x.reason);
  }
  // The wire does not hold: by the clock the plan in force waits longer than this one.
  const deaf = over({ deafWire: true }), y = await platformGo(deaf.h, { stops: order, start: true, goAnyway: true });
  assert.deepEqual([y.ok, deaf.s.stops[0], deaf.s.current], [true, { planet: 'nauvis', conditions: [time(1980), magazines(841)] }, 1], y.reason);
});

test('no departure while the pad below still asks for goods in the hub, also not with go_anyway; it may when nothing has gone down for 60 s', async () => {
  const away: Stop[] = [{ planet: 'vulcanus', item: PLASTIC.item!, count: 2500 }, NAUVIS], base: Options = { thruster: CARGO, fullTank: true, hub: 800, automatic: true, current: 1, stops: [{ planet: 'nauvis', conditions: [time(3300), magazines(800)] }, BACK] };
  const go = async (name: string, below: Options['below'], o: Options = {}, call: GoOptions = {}) => { const f = fake({ ...base, ...o, below }); Object.assign(f.h, { name }); const r = await platformGo(f.h, { stops: away, start: true, goAnyway: true, ...call }); return { r, f }; };
  for (const goAnyway of [true, false]) {
    const { r, f } = await go(`pad-${goAnyway}`, pad(1000), {}, { goAnyway });
    assert.deepEqual([r.ok, f.s.history, f.s.automatic], [false, [], true]);
    assert.match(r.reason!, /^not started: the landing pad on nauvis asks for what the hub still holds: 200 low-density-structure, 100 processing-unit\. They go down by themselves in about \d+ s.*Nothing was changed$/);
    const look = await go(`look-${goAnyway}`, pad(1000), {}, { goAnyway, dryRun: true });
    assert.match(look.r.note!, /with start true refused: the landing pad on nauvis asks/);
  }
  // The clock runs while the goods stand still: 60 s after the look, not 59.
  await go('still', pad(1000));
  assert.equal((await go('still', pad(1000 + 3599))).r.ok, false);
  const free = await go('still', pad(1000 + 3600));
  assert.deepEqual([free.r.ok, free.f.s.stops[0].planet, free.f.s.automatic], [true, 'vulcanus', true], free.r.reason);
  // Something on its way down, or gone since: it starts anew.
  await go('moves', pad(1000)); await go('moves', pad(3000, GOODS, 10));
  assert.equal((await go('moves', pad(4600))).r.ok, false);
  await go('less', pad(1000)); await go('less', pad(3000, [GOODS[0]]));
  assert.equal((await go('less', pad(4600, [GOODS[0]]))).r.ok, false);
  // Still without go_anyway: it says how.
  await go('told', pad(1000));
  assert.match((await go('told', pad(4600), {}, { goAnyway: false })).r.reason!, /Nothing has gone down for 60 s, the pad may be full: make room in it, or go_anyway true/);
  // Nothing asked for below, or it only waits here: no refusal.
  assert.equal((await go('none', pad(1000, []))).r.ok, true);
  assert.equal((await go('fuel', pad(1000), { fullTank: false, wires: WIRED }, { goAnyway: false, stops: [NAUVIS, PLASTIC] })).r.ok, true);
});

test('a stop by facts lasts 120 s at least, so all the pad asks for is down: the start is not refused, and a plan without it gets it', async () => {
  const f = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: WIRED, below: pad(1000) }), r = await platformGo(f.h, { stops: [NAUVIS, PLASTIC], start: true });
  assert.deepEqual([r.ok, f.s.automatic, f.s.stops[0].conditions[4]], [true, true, { ...time(120), mode: 'or' }], r.reason);
  const bare: Cond[] = [...FACTS.conditions.slice(0, 4), { ...magazines(841), mode: 'or' }, ...FACTS.conditions.slice(6), { ...magazines(0), item: PLASTIC.item!, sign: '=' }];
  const old = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: WIRED, automatic: true, stops: [{ planet: 'nauvis', conditions: bare }, BACK], below: pad(1000) }), x = await platformGo(old.h, { stops: [NAUVIS, PLASTIC], start: true });
  assert.deepEqual([x.ok, old.s.stops[0].conditions, old.s.current, old.s.automatic], [true, [...bare, time(120)], 1, true], x.reason);
});

test('the seconds until the goods are down: 10 stacks of one item a pod, three pods at a time', () => {
  const s = (...goods: [number, number][]) => unloadSeconds({ goods: goods.map(([count, stack]) => ({ item: 'x', count, stack })), way: 0, tick: 0, waited: 0 });
  assert.deepEqual([s([3000, 100]), s([3001, 100]), s([500, 50], [100, 100], [121, 200]), s([501, 50], [100, 100], [121, 200])], [22, 44, 22, 44]);
});

test('sameWay turns the call to the stop it stands at; stricter adds and raises, never drops or lowers', () => {
  const n = { planet: 'nauvis' }, v = { planet: 'vulcanus' }, g = { planet: 'gleba' };
  assert.deepEqual([sameWay([n, v], [n, v], 1), sameWay([v, n], [n, v], 1), sameWay([n, v, g], [g, n, v], 2), sameWay([n, g, v], [g, n, v], 2), sameWay([n], [n], 0), sameWay([n, v], [n], 0)], [[v, n], [v, n], [v, g, n], null, null, null]);
  const p: Stop = { ...v, item: 'plastic-bar', count: 2000, magazines: 400 };
  assert.deepEqual(stricter(p, { ...v, item: 'plastic-bar', count: 1999, magazines: 399 }), p);
  assert.deepEqual(stricter(p, { ...v, wait_seconds: 600, requests: true, item: 'coal', count: 5, magazines: 401 }), { ...p, wait_seconds: 600, requests: true, magazines: 401, counts: [{ item: 'coal', sign: '≥', count: 5 }] });
  assert.deepEqual(stricter({ ...v, item: MAG, count: 500 }, p), { ...p, magazines: 500 });
  // Unloading and loading the same thing would never hold: what is in force stays.
  const gone: Stop = { ...facts, counts: [{ item: 'coal', sign: '=', count: 0 }] };
  assert.deepEqual(stricter(gone, { ...facts, item: 'coal', count: 5, magazines: 800, bound: 2377 }), { ...gone, bound: 2377 });
  assert.deepEqual(stricter(facts, { ...n, wait_seconds: 1980, item: MAG, count: 800 }), facts); // the clock of a ship without wires is only the latest
});

test('the latest time comes from the layout, a refill and a fifth: a vulcanus-ship low on fuel waits by its plan instead of standing paused', async () => {
  const layout = readLayout('vulcanus-ship') as Layout, need = needOf(layout);
  assert.deepEqual([boundSeconds(need), boundSeconds(needOf(readLayout('cargo-ship') as Layout)), boundSeconds(needOf(null))], [4536, 2376, 2520]);
  const plan = (bound: number) => ({ current: 1, automatic: true, interrupts: 0, stops: [{ planet: 'nauvis', item: MAG, count: 900, fluid: 22_000, bound, least: 22_000 }, { planet: 'vulcanus', item: MAG, count: 400 }] });
  assert.deepEqual([3779, 3780, 4536].map((b) => waitsSafely(plan(b), need)), [false, true, true]);
  const engine = layout.groups.flatMap((g) => g.rows).find((r) => r.name === 'thruster')!;
  const f = fake({ thruster: { x: engine.x, y: engine.y }, fuel: 674, hub: 900, wires: WIRED }), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.deepEqual([r.layout, r.ok, f.s.automatic, f.s.stops[0].conditions[0]], ['vulcanus-ship', true, true, time(4536)], r.reason);
});

const TWO: Wires = { ...WIRES, tanks: [...WIRES.tanks, { x: 3.5, y: 9.5, wired: false, reach: true }] }, wire = ['-3.5, 5.5 to hub', '3.5, 9.5 to hub'];
test('wires are drawn only over a planet and only when nothing refuses the call', async () => {
  const drawn = async (o: Options, call: GoOptions) => { const f = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: TWO, ...o }), r = await platformGo(f.h, { stops: [NAUVIS, PLASTIC], start: true, ...call }); assert.deepEqual([f.hold.hand, f.hold.drag], ['', '']); return [r.ok, f.hold.drawn]; };
  assert.deepEqual(await drawn({}, {}), [true, wire]);
  assert.deepEqual(await drawn({ at: null, automatic: true, current: 1, stops: BOTH, way: { from: 'vulcanus', to: 'nauvis', km: 5000, length: 15_000, speed: 100 } }, {}), [true, []]);
  assert.deepEqual(await drawn({}, { minMagazines: 799 }), [false, []]);
  assert.deepEqual(await drawn({ places: ['nauvis', 'vulcanus', 'aquilo'] }, { stops: [NAUVIS, { planet: 'aquilo' }] }), [false, []]);
  assert.deepEqual(await drawn({ stops: [FACTS, BACK], automatic: true }, { stops: [{ planet: 'nauvis', wait_seconds: 9 }], hold: true }), [true, []]);
});

test('the hand reads as before for a moment after the key that empties it: no second key, which would pick the hub as a ghost, and the hub opens (live, 2026-12-25); a ghost that is there all the same is put away', async () => {
  for (const [lateHand, keys, clicks] of [[0, 3, 1], [195, 3, 1], [1100, 3, 1], [1300, 5, 2]]) {
    const f = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: TWO, lateHand }), at = [0], click = f.h.click.bind(f.h);
    Object.assign(f.h, { click: async (...x: Parameters<typeof click>) => { if (f.hold.drawn.length === 2 && !f.hold.hand && !f.s.open) at[0]++; return click(...x); } });
    const r = await platformGo(f.h, { stops: [NAUVIS, PLASTIC], start: true });
    assert.deepEqual([r.ok, f.hold.drawn, f.hold.keys, at[0], f.hold.ghost], [true, wire, keys, clicks, ''], `${lateHand}: ${r.reason}`); // a key ends each wire, one empties the hand
    ended(f);
  }
});

test('the second of two wires does not hold: the first is taken away again; when that fails too the answer names the wire that stands', async () => {
  const f = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: TWO, deafWire: [2] }), r = await platformGo(f.h, { stops: [NAUVIS, PLASTIC], start: true });
  assert.deepEqual([r.ok, f.hold.drawn, f.wires!.tanks.map((t) => t.wired), f.hold.hand], [true, [wire[0], wire[0]], [false, false], ''], r.reason);
  assert.match(r.note!, /by the clock: its tanks could not be wired to the hub(\.|$)/);
  const g = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: TWO, deafWire: [2, 3] }), s = await platformGo(g.h, { stops: [NAUVIS, PLASTIC], start: true });
  assert.deepEqual(g.wires!.tanks.map((t) => t.wired), [true, false]);
  assert.match(s.note!, /could not be wired to the hub, only the one at -3\.5, 5\.5 is/);
  const h = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: TWO, extraRow: true }), broken = await platformGo(h.h, { stops: [NAUVIS, PLASTIC], start: true });
  assert.match(broken.reason!, /this call wired the tank at -3\.5, 5\.5 and the one at 3\.5, 9\.5 to the hub; the wire stays/);
});

test('all requests from Nauvis are waited for, up to eight; more, and those of a quality, are named', () => {
  const asked = [...'abcdefghi'].map((name, i) => ({ slot: i + 1, name, min: 5, plain: name !== 'b' }));
  assert.deepEqual([loadsOf(asked).map((x) => x.item).join(''), unawaited(asked)], ['acdefghi', ['b']]);
  assert.deepEqual(unawaited([...asked, { slot: 10, name: 'j', min: 5, plain: true }, { slot: 11, name: 'iron-plate', min: 5, plain: true }, { slot: 12, name: 'k', min: 5, plain: true, from: 'vulcanus' }]), ['b', 'j']);
});

test('hold over Nauvis goes above both groups of a stop by facts: seconds in each, a cargo or the requests lift the latest time to a day', async () => {
  const hold = async (stop: Partial<Stop>, stops = [FACTS, BACK]) => { const f = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: WIRED, automatic: true, stops }), r = await platformGo(f.h, { stops: [{ planet: 'nauvis', ...stop }], hold: true }); return { f, r, set: f.s.stops[0].conditions }; };
  const long = await hold({ wait_seconds: 7200 });
  assert.deepEqual([long.r.ok, long.set], [true, [time(7200), ...FACTS.conditions.slice(1, 4), { ...time(7200), mode: 'or' }, ...FACTS.conditions.slice(5)]], long.r.reason);
  assert.match(long.r.line!, /its time counts from now: all 7200 s/);
  const day = time(86_400), cargo = await hold({ item: LOAD, count: 20 });
  assert.deepEqual([cargo.r.ok, cargo.set, cargo.f.s.automatic], [true, [day, ...FACTS.conditions.slice(1), { ...magazines(20), item: LOAD }], true], cargo.r.reason);
  assert.deepEqual((await hold({ requests: true })).set[0], day);
  const both = await hold({ item: MAG, count: 900 });
  assert.deepEqual(both.set, [time(BOUND), magazines(900), ...FACTS.conditions.slice(2, 5), magazines(900), ...FACTS.conditions.slice(6)]);
  const gone = await hold({ item: LOAD, count: 20 }, [{ ...FACTS, conditions: [...FACTS.conditions, { ...magazines(0), item: LOAD, sign: '=' }] }, BACK]);
  assert.match(gone.r.reason!, /^the stop over nauvis waits until no piercing-firearm-magazine is left\. Nothing was changed/);
  assert.deepEqual(gone.f.s.history, []);
});

test('hold adds to the facts and leaves the latest time as it is', async () => {
  const f = fake({ thruster: CARGO, fullTank: true, hub: 800, wires: WIRED, automatic: true, stops: [FACTS, BACK] }), r = await platformGo(f.h, { stops: [{ planet: 'nauvis', wait_seconds: 600 }], hold: true });
  assert.deepEqual([r.ok, f.s.automatic, f.s.stops[0].conditions], [true, true, [...FACTS.conditions.slice(0, 4), { ...time(600), mode: 'or' }, ...FACTS.conditions.slice(5)]], r.reason);
});

/** What an order ends with: where the ship goes next, its plan from there on, the switch, the request groups. */
const outcome = (f: ReturnType<typeof fake>) => ({ automatic: f.s.automatic, plan: [...f.s.stops.slice(f.s.current - 1), ...f.s.stops.slice(0, f.s.current - 1)], groups: f.s.groups, blocked: f.s.blocked, left: f.s.left });
/** Runs the call until its n-th input, and says which inputs changed the ship: chat, stopped as by a chat line, its cleanup may still act; killed, nothing of it acts any more and the client starts anew. */
async function stoppedAt(f: ReturnType<typeof fake>, call: GoOptions, n: number, how: 'chat' | 'killed'): Promise<number[]> {
  const stop = new AbortController(), h = f.h as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>, was = { ...h }, bridge = f.h.bridge as unknown as { raw: (q: unknown) => Promise<unknown> }, raw = bridge.raw;
  const steps: number[] = [], seen = () => JSON.stringify([f.s.stops, f.s.automatic, f.s.groups, f.wires]);
  let inputs = 0, dead = false, last = seen();
  for (const k of ['click', 'tap', 'type', 'seq']) h[k] = async (...a) => {
    if (dead) throw new Error('dead');
    const no = inputStop();
    if (no) throw no;
    const r = await was[k](...a);
    inputs++;
    if (seen() !== last) { steps.push(inputs); last = seen(); }
    if (inputs === n) { if (how === 'chat') stop.abort(); else dead = true; }
    return r;
  };
  bridge.raw = async (q) => { if (dead) throw new Error('dead'); return raw(q); };
  await stoppable(() => platformGo(f.h, call), { hands: {}, limitMs: 200_000, signals: [stop.signal] });
  await new Promise((d) => setTimeout(d, 5000));
  Object.assign(h, was); bridge.raw = raw;
  if (dead) { Object.assign(f.s, { open: false, popup: null, mode: 1, scroll: 0 }); Object.assign(f.hold, { hand: '', drag: '', ghost: '' }); }
  return steps;
}
const V_PLASTIC = (count: number): Stop => ({ planet: 'vulcanus', item: PLASTIC.item!, count }), REQUESTS: Stop = { planet: 'vulcanus', requests: true };
const HOME_FACTS: FakeStop = { planet: 'nauvis', conditions: [...FACTS.conditions, { ...magazines(0), item: PLASTIC.item!, sign: '=' }] };
const over = (at: string | null, stops: FakeStop[], o: Options = {}): Options => ({ thruster: CARGO, at, fullTank: true, hub: 700, automatic: true, current: 1, wires: WIRED, stops, ...o });
const LOADED: Options = { loading: true, groups: [true, false], below: under(1000, '7:7:334') }, ONLY: FakeStop = { planet: 'vulcanus', conditions: [magazines(400)] };
/** The plan of the version before the wired tanks: by the clock. */
const CLOCK_THERE: FakeStop = { planet: 'vulcanus', conditions: [time(600), magazines(400)] }, CLOCK_HOME: FakeStop = { planet: 'nauvis', conditions: [time(1980), magazines(800)] };
/** The long ones build a plan from nothing: every sixth change of theirs is taken, all with FSWARM_ALL_STOPS=1. */
const ORDERS: [string, Options, GoOptions][] = [
  ['go_anyway over Vulcanus where it stands, by time', over('vulcanus', [BACK, FACTS]), { stops: [{ planet: 'vulcanus', wait_seconds: 900 }, NAUVIS], start: true, goAnyway: true }],
  ['go_anyway over Nauvis where it stands, few magazines, cargo on board', over('nauvis', [FACTS, BACK], { hub: 150, cargo: [[PLASTIC.item!, 700, 7]] }), { stops: [NAUVIS, V_PLASTIC(800)], start: true, goAnyway: true }],
  ['the same by the clock', over('nauvis', BOTH, { hub: 150, wires: undefined }), { stops: [NAUVIS, V_PLASTIC(800)], start: true, goAnyway: true }],
  ['go_anyway sends it off from Vulcanus', over('vulcanus', [BACK, FACTS], LOADED), { stops: [NAUVIS, V_PLASTIC(800)], start: true, goAnyway: true }],
  ['go_anyway sends it off from Nauvis', over('nauvis', [FACTS, BACK], { hub: 150 }), { stops: [V_PLASTIC(800), NAUVIS], start: true, goAnyway: true }],
  ['new conditions over Vulcanus, a silo loads', over('vulcanus', [ONLY, FACTS], LOADED), { stops: [V_PLASTIC(800), NAUVIS], start: true }],
  ['fewer of the cargo in place', over('vulcanus', [CARGO_STOP(PLASTIC.item!, 1900), HOME_FACTS], LOADED), { stops: [V_PLASTIC(800), NAUVIS], start: true, goAnyway: true }],
  ['a requests stop, a silo loads', over('vulcanus', [ONLY, FACTS], LOADED), { stops: [REQUESTS, NAUVIS], start: true }],
  ['hold by time over Vulcanus', over('vulcanus', [BACK, FACTS]), { stops: [{ planet: 'vulcanus', wait_seconds: 900 }], hold: true }],
  ['hold by requests over Vulcanus, a silo loads', over('vulcanus', [BACK, FACTS], LOADED), { stops: [REQUESTS], hold: true }],
  ['hold by cargo over Vulcanus', over('vulcanus', [CARGO_STOP(PLASTIC.item!, 800), FACTS]), { stops: [V_PLASTIC(1500)], hold: true }],
  ['hold by cargo beside a time', over('vulcanus', [BACK, FACTS]), { stops: [V_PLASTIC(1500)], hold: true }],
  ['under way, other numbers', over(null, [CARGO_STOP(PLASTIC.item!, 1900), HOME_FACTS]), { stops: [NAUVIS, V_PLASTIC(2500)], start: true }],
  ['under way, other conditions', over(null, [BACK, FACTS]), { stops: [NAUVIS, V_PLASTIC(800)], start: true }],
  ['start false holds it', over('vulcanus', [ONLY, FACTS]), { stops: [V_PLASTIC(800), NAUVIS], start: false }],
  ['the first plan of a paused ship', over('nauvis', [], { automatic: false, hub: 800 }), { stops: [NAUVIS, V_PLASTIC(800)], start: true }],
  ['the first plan, its tank gets a wire', over('nauvis', [], { automatic: false, hub: 800, wires: WIRES }), { stops: [NAUVIS, V_PLASTIC(800)], start: true }],
  ['go_anyway over Nauvis where it stands, the plan is one stop', over('nauvis', [FACTS], { hub: 150 }), { stops: [NAUVIS, V_PLASTIC(800)], start: true, goAnyway: true }],
  ['main\'s plan over Vulcanus, little fuel', over('vulcanus', [CLOCK_THERE, CLOCK_HOME], { hub: 520, tank: 4100 }), { stops: [VULCANUS, NAUVIS], start: true }],
  ['main\'s plan over Vulcanus, little fuel and few magazines', over('vulcanus', [CLOCK_THERE, CLOCK_HOME], { hub: 300, tank: 4100 }), { stops: [VULCANUS, NAUVIS], start: true }],
  ['home from Fulgora', over('fulgora', [{ planet: 'fulgora', conditions: [time(3600), magazines(400)] }, FACTS], { hub: 399, places: ALL_THREE }), { stops: [NAUVIS, FULGORA], start: true }],
  ['a plan that ends over Fulgora', over('fulgora', [{ planet: 'fulgora', conditions: [time(3600)] }, FACTS], { places: ALL_THREE }), { stops: [{ ...PLASTIC, planet: 'fulgora' }, NAUVIS], start: true }],
  ['longer over Fulgora in place', over('fulgora', [SHORT(600), FACTS], { places: ALL_THREE }), { stops: [{ planet: 'fulgora', wait_seconds: 900 }, NAUVIS], start: true }],
  ['hold by time over Fulgora', over('fulgora', [SHORT(600), FACTS], { places: ALL_THREE }), { stops: [{ planet: 'fulgora', wait_seconds: 900 }], hold: true }],
];
/** Whether a stop waits for what it shall: no condition is missing or half set. */
const whole = (stops: FakeStop[]): boolean => stops.length < 2 || stops.every((x) => x.conditions.length > 0 && !asStop(x.planet, x.conditions as never).other);
/** FSWARM_ALL_STOPS=1 tries every change of every order, also in pairs: some 20 minutes. Else samples, half a minute. */
const ALL = process.env.FSWARM_ALL_STOPS === '1';
test('every order stopped at any input, by a chat line or a killed agent, and given again: the ship ends as if it had not been stopped, its request groups on (2026-12-25)', async () => {
  const wrong: string[] = [];
  let ship = 1000;
  for (const [name, options, call] of ORDERS) {
    const make = () => fake({ ...structuredClone(options), ship: ++ship }), whole = make();
    const steps = await stoppedAt(whole, call, Infinity, 'chat'), want = outcome(whole);
    if (options.groups) assert.deepEqual(want.groups, options.groups, name);
    assert.ok(steps.length, `${name}: changes nothing`);
    for (const how of ['chat', 'killed'] as const) for (const n of [1, ...steps].filter((_, k, all) => all.length < 30 || k % 6 === (how === 'chat' ? 0 : 3) || ALL)) {
      const f = make();
      await stoppedAt(f, call, n, how);
      const between = f.s.automatic && f.s.stops.length > 1 && f.s.stops[f.s.current - 1]?.planet, stays = want.plan[0]?.planet;
      const r = await platformGo(f.h, call), got = outcome(f);
      if (between && between !== stays && options.at === stays) wrong.push(`${name}, ${how} at ${n}: automatic to ${between} before the repeat`);
      if (!isDeepStrictEqual(got, want)) wrong.push(`${name}, ${how} at ${n} of ${steps.at(-1)}: ${got.automatic ? 'automatic' : 'paused'}, ${got.plan.map((x) => `${x.planet} ${x.conditions.length}`).join(' ')}, groups ${got.groups}, blocked ${got.blocked}, left ${got.left}: ${r.reason ?? r.line}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('a ship paused at the first stop named, its plan pointing elsewhere, half set or gone: go_anyway keeps that stop and goes on automatic, over both planets (2026-12-25)', async () => {
  for (const [here, there] of [['nauvis', 'vulcanus'], ['vulcanus', 'nauvis']]) for (const [current, stops] of [[2, [BACK, FACTS]], [1, [BACK, FACTS]], [1, [FACTS]], [1, [BACK]], [1, []]] as [number, FakeStop[]][]) {
    const f = fake({ ...over(here, stops, { automatic: false, hub: 150, cargo: [[PLASTIC.item!, 700, 7]] }), current }), order: Stop[] = [{ planet: here, wait_seconds: 60 }, { planet: there, wait_seconds: 60 }];
    const r = await platformGo(f.h, { stops: order, start: true, goAnyway: true });
    assert.deepEqual([r.ok, f.s.automatic, f.s.stops[f.s.current - 1].planet, f.s.stops.length], [true, true, here, 2], r.reason);
    assert.doesNotMatch(r.line!, /done already/);
    const n = f.s.history.length;
    assert.match((await platformGo(f.h, { stops: order, start: true, goAnyway: true })).line!, /^done already/);
    assert.equal(f.s.history.length, n);
  }
});

test('a ship that leaves Nauvis at the latest time with the least fuel can leave Vulcanus: what is missing is made before its magazines fall under those of the way home (2026-12-25)', () => {
  const need = { ...needOf(readLayout('cargo-ship') as Layout), wired: true }, [home, there] = safeStops([NAUVIS, V_PLASTIC(2000)], need, false), rate = need.per_minute.vulcanus, shot = rate.magazines!;
  // docs/ship.md: a leg from 10400 used 5400, from 12500 6000 and more; the way out took up to 321 magazines.
  const fuel = home.least! - 6_100, magazines = 800 - 321, minutes = Math.max(0, there.least! - fuel) / rate.fluid;
  assert.ok(magazines + shot * minutes >= BACK_MAGAZINES, `${minutes} minutes`);
  assert.ok(500 + shot * ((there.least! - 4_600) / rate.fluid) < BACK_MAGAZINES); // from 10000, as it was
});

test('a hold after a stopped order to hold the ship back (start false) does not set it going', async () => {
  const f = fake({ ...over('vulcanus', [ONLY, FACTS]), ship: 990 });
  await stoppedAt(f, { stops: [V_PLASTIC(800), NAUVIS], start: false }, 3, 'killed');
  const r = await platformGo(f.h, { stops: [{ planet: 'vulcanus', wait_seconds: 900 }], hold: true });
  assert.equal(f.s.automatic, false, r.reason ?? r.line);
});

test('a hold after any other stopped order never sets a half-set plan going: it stays paused and asks for all stops; after a stopped hold it goes on (2026-12-25)', async () => {
  const wrong: string[] = [];
  let ship = 5000, asks = 0;
  for (const [name, options, call] of ORDERS.filter(([, o]) => o.at !== null)) {
    const at = options.at!, make = () => fake({ ...structuredClone(options), ship: ++ship }), done = make(), steps = await stoppedAt(done, call, Infinity, 'chat');
    for (const how of ['chat', 'killed'] as const) for (const n of steps.filter((_, k) => ALL || k % 6 === (how === 'chat' ? 1 : 4))) for (const wait of [{ wait_seconds: 7200 }, { item: MAG, count: 901 }]) {
      const f = make(), id = `${name}, ${how} at ${n}, hold ${Object.keys(wait)[0]}`;
      await stoppedAt(f, call, n, how);
      // Stopped while it still drew the wire, an order has touched no plan yet.
      const cut = !f.s.automatic && (!!options.automatic || f.s.history.length > 0), before = structuredClone(f.s.stops), r = await platformGo(f.h, { stops: [{ planet: at, ...wait }], hold: true });
      if (f.s.automatic && !whole(f.s.stops)) wrong.push(`${id}: automatic with a half-set plan: ${r.plan}`);
      if (cut && !call.hold) {
        asks++;
        if (r.ok || f.s.automatic || !isDeepStrictEqual(f.s.stops, before) || !/stays paused.*Nothing was changed\. Next: call with all stops and start true/.test(r.reason!)) wrong.push(`${id}: ${r.reason ?? r.line}`);
      }
      if (cut && call.hold && r.ok && !f.s.automatic) wrong.push(`${id}: left paused`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(asks > 20, String(asks));
});

test('go_anyway with the planet first where it stands never sends an automatic ship off, also when its plan is another round (2026-12-25)', async () => {
  const third: FakeStop = { planet: 'aquilo', conditions: [time(60)] };
  for (const [here, there] of [['nauvis', 'vulcanus'], ['vulcanus', 'nauvis']]) for (const [stops, current] of [[[FACTS], 1], [[BACK], 1], [[FACTS, BACK, third], 1], [[FACTS, BACK, third], 2], [[BACK, third, FACTS], 1], [[BACK, FACTS], 1], [[BACK, FACTS], 2]] as [FakeStop[], number][]) for (const more of [[], [AQUILO]]) {
    const f = fake({ ...over(here, stops, { hub: 150, places: THREE }), current }), order: Stop[] = [{ planet: here, wait_seconds: 60 }, { planet: there, wait_seconds: 60 }, ...more], id = `${here}, ${stops.map((x) => x.planet)} at ${current}`;
    // Aquilo was never flown to: only the gamble sets such a plan.
    const call: GoOptions = { stops: order, start: true, goAnyway: true, replaceSchedule: true, ...(more.length ? { minMagazines: LOSE_SHIP } : {}) };
    const r = await platformGo(f.h, call);
    assert.deepEqual([r.ok, f.s.automatic, f.s.stops[f.s.current - 1].planet, f.s.stops.length, whole(f.s.stops)], [true, true, here, order.length, true], `${id}: ${r.reason}`);
    const n = f.s.history.length;
    assert.match((await platformGo(f.h, call)).line!, /^done already/, id);
    assert.equal(f.s.history.length, n);
  }
  // A single stop where it stands is just set, as ever.
  const one = fake(over('nauvis', [FACTS, BACK], { hub: 150 })), x = await platformGo(one.h, { stops: [{ planet: 'nauvis' }], start: true, goAnyway: true, replaceSchedule: true });
  assert.deepEqual([x.ok, one.s.stops], [true, [{ planet: 'nauvis', conditions: [] }]], x.reason);
  assert.equal((await platformGo(one.h, { stops: [{ planet: 'nauvis' }], start: true, goAnyway: true })).ok, true);
});

test('over Vulcanus with too little fuel the new stop waits for it itself: the ship goes on automatic, set and said again; without wires it stays paused (2026-12-25)', async () => {
  const set = async (o: Options) => { const f = fake(over('vulcanus', [CLOCK_THERE, CLOCK_HOME], { hub: 520, tank: 4100, ...o })), ask = { stops: [VULCANUS, NAUVIS], start: true }, r = await platformGo(f.h, ask), first = f.s.automatic, twice = await platformGo(f.h, ask); return { f, r, first, twice }; };
  const look = await platformGo(fake(over('vulcanus', [CLOCK_THERE, CLOCK_HOME], { hub: 520, tank: 4100 })).h, { stops: [VULCANUS, NAUVIS], start: true, dryRun: true });
  assert.match(look.note!, /^with start true the plan is changed where it differs, over vulcanus it goes on waiting/);
  const a = await set({});
  assert.deepEqual([a.r.ok, a.first, a.twice.ok, a.f.s.automatic, a.f.s.stops[a.f.s.current - 1].planet], [true, true, true, true, 'vulcanus'], a.r.reason ?? a.twice.reason);
  assert.deepEqual(asStop('vulcanus', a.f.s.stops[a.f.s.current - 1].conditions as never).fluid, BACK_LEAST);
  assert.match(a.r.note!, /over vulcanus it waits by its plan/);
  const paused = await set({ automatic: false });
  assert.deepEqual([paused.r.ok, paused.f.s.automatic], [true, true], paused.r.reason);
  // Nothing on board tells the plan of the fuel; a gun without magazines no condition sees.
  for (const o of [{ wires: undefined }, { turret: 9 }] as Options[]) { const b = await set(o); assert.deepEqual([b.r.ok, b.f.s.automatic], [false, false], b.r.line); assert.match(b.r.reason!, /stays paused/); }
});

/** What an order says that the plan must hold, whatever was there before. */
const asSaid = (f: ReturnType<typeof fake>, call: GoOptions): boolean => {
  const now = f.s.stops.map((x) => asStop(x.planet, x.conditions as never)), n = now.length, has = (x: Stop, p: Stop): boolean => p.planet === x.planet && (!x.requests || !!p.requests) && (!x.item || p.item === x.item && p.count! >= x.count! || !!p.counts?.some((c) => c.item === x.item && c.count >= x.count!)) && Math.max(p.wait_seconds ?? 0, p.bound ?? 0, p.ends ?? 0) >= (x.wait_seconds ?? 0);
  return call.hold ? has(call.stops![0], now[f.s.current - 1]) : call.stops!.length === n && now.some((_, k) => call.stops!.every((x, j) => has(x, now[(k + j) % n])));
};
/** Beside a hold after another kind of order: where a ship stays paused although the second order alone ends automatic, and what it must be told then. All of them, by FSWARM_ALL_STOPS=1. */
const UNFINISHED = /left unfinished\. Next: call with all stops and start true/, STAYS_PAUSED: [string, string, RegExp][] = [
  // The condition the first hold has added and not filled in is none the second one names.
  ['hold by cargo beside a time', 'hold by time over Vulcanus', UNFINISHED],
  ['hold by cargo beside a time', 'hold by requests over Vulcanus, a silo loads', UNFINISHED],
  // Stopped between the switch off and on that makes the game take up the plan: the load of the silo is waited for before anything is clicked.
  ['go_anyway sends it off from Vulcanus', 'new conditions over Vulcanus, a silo loads', /^not started: a silo on vulcanus loads a rocket for this ship.*go_anyway true at once\. Nothing was changed/],
];
test('a stopped order and then another one: never a half-set plan on automatic, never off against its words, and it ends as that order alone would have (2026-12-25)', async () => {
  const wrong: string[] = [];
  let ship = 20_000, pairs = 0;
  for (const [i, [first, options, one]] of ORDERS.entries()) {
    const make = () => fake({ ...structuredClone(options), ship: ++ship }), steps = await stoppedAt(make(), one, Infinity, 'chat');
    for (const [k, [second, other, two]] of ORDERS.entries()) {
      if (k === i || other.at !== options.at || isDeepStrictEqual(one, two)) continue;
      const alone = make();
      await platformGo(alone.h, two);
      const want = outcome(alone);
      for (const how of ['chat', 'killed'] as const) for (const n of steps.filter((_, j) => ALL || j % 48 === (5 * i + 7 * k + (how === 'chat' ? 0 : 24)) % Math.min(48, steps.length))) {
        const f = make(), id = `${first}, ${how} at ${n} of ${steps.at(-1)}, then ${second}`;
        await stoppedAt(f, one, n, how);
        // An order that came as far as the switch is done, and may have sent the ship off: then the next one finds that plan.
        const cut = !f.s.automatic, done = f.s.history.includes('automatic'), gone = !cut && !!options.loading && !f.s.blocked && f.s.stops[f.s.current - 1]?.planet !== options.at, r = await platformGo(f.h, two), got = outcome(f), said = `${got.automatic ? 'automatic' : 'paused'}, next ${got.plan[0]?.planet}, ${r.reason ?? r.line}`;
        pairs++;
        const paused = !got.automatic && want.automatic && !(two.hold && cut && !one.hold), may = paused && STAYS_PAUSED.find(([a, b]) => a === first && b === second);
        if (got.automatic && !whole(f.s.stops)) wrong.push(`${id}: half set, ${said}`);
        else if (paused && !(may && !r.ok && may[2].test(r.reason!))) wrong.push(`${id}: left paused, alone automatic, ${said}`);
        else if (options.groups && !isDeepStrictEqual(got.groups, options.groups)) wrong.push(`${id}: groups ${got.groups}, ${said}`);
        else if (r.ok && !asSaid(f, two)) wrong.push(`${id}: not as said, ${said}`);
        else if (two.hold && cut && !one.hold) { if (got.automatic || r.ok) wrong.push(`${id}: a hold went on, ${said}`); }
        else if (two.hold && cut && !whole(f.s.stops)) { if (r.ok || got.automatic || !/left unfinished\. Next: call with all stops and start true/.test(r.reason!)) wrong.push(`${id}: ${said}`); }
        else if (done) { if (!gone && two.goAnyway && two.stops![0].planet === options.at && !(got.automatic && got.plan[0]?.planet === options.at)) wrong.push(`${id}: does not stay, ${said}`); }
        else if (got.automatic !== want.automatic || got.plan[0]?.planet !== want.plan[0]?.planet) wrong.push(`${id}: ${said}, alone ${want.automatic ? 'automatic' : 'paused'}, next ${want.plan[0]?.planet}`);
      }
    }
  }
  assert.ok(pairs > 100, String(pairs));
  assert.deepEqual(wrong, []);
});

test('cargo launched and gone: not started once, named as not aboard; the same call again starts it', async () => {
  const f = fake({ stops: HERE, below: { goods: [], way: 0, tick: 90_000, waited: 0 } });
  const launched = [{ tick: 89_000, platform: 'Pelican', over: 'nauvis', items: { 'plastic-bar': 2000 } }];
  const input = { stops: [NAUVIS, VULCANUS], start: true, launched };
  const r = await platformGo(f.h, input);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /not all aboard Pelican: the hub holds 0 of 2000 plastic-bar.*same call again within 2 minutes/);
  assert.ok(r.hub_cargo![MAG] > 0);
  assert.deepEqual([f.s.automatic, f.s.history], [false, []]);
  ended(f);
  assert.equal(r.cargo_checked, undefined);
  const again = await platformGo(f.h, input);
  assert.deepEqual([again.started, again.cargo_checked], [true, true], again.reason);
});

test('cargo launched and there, or launched long ago, to another ship, elsewhere or in another game: it starts and lists the hub', async () => {
  const sent = (o: object) => ({ tick: 89_000, platform: 'Pelican', over: 'nauvis', items: { 'plastic-bar': 2000 }, ...o });
  const f = fake({ stops: HERE, below: { goods: [], way: 0, tick: 90_000, waited: 0 } });
  const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true, launched: [sent({ items: { [MAG]: 100 } }), sent({ tick: 90_000 - LAUNCHED_TICKS - 1 }), sent({ platform: 'Gull' }), sent({ over: 'fulgora' }), sent({ tick: 90_001 })] });
  assert.equal(r.started, true, r.reason);
  assert.equal(r.hub_cargo![MAG], 900);
  assert.deepEqual(notAboard([sent({ tick: 90_000 - LAUNCHED_TICKS })], 'Pelican', 'nauvis', 90_000, {}), ['0 of 2000 plastic-bar']);
});

test('foundation the ship lays itself is not looked for', () => {
  const launched = [{ tick: 100, platform: 'Pelican', over: 'nauvis', items: { 'space-platform-foundation': 200, pipe: 5 } }];
  assert.deepEqual(notAboard(launched, 'Pelican', 'nauvis', 100, {}), ['0 of 5 pipe']);
});

test('half of the launched cargo gone is named; ammunition, fuel, repair packs and the plates of a magazine maker are not', () => {
  const launched = [{ tick: 100, platform: 'Pelican', over: 'nauvis', items: { 'plastic-bar': 2000, 'iron-plate': 100, [MAG]: 500, 'uranium-fuel-cell': 10, rocket: 50, 'repair-pack': 20 } }];
  const held = { 'plastic-bar': 1000, 'iron-plate': 40 };
  assert.deepEqual(notAboard(launched, 'Pelican', 'nauvis', 100, held, true), ['1000 of 2000 plastic-bar']);
  assert.deepEqual(notAboard(launched, 'Pelican', 'nauvis', 100, held), ['1000 of 2000 plastic-bar', '40 of 100 iron-plate']);
  assert.deepEqual(notAboard(launched, 'Pelican', 'nauvis', 100, { 'plastic-bar': 2000, 'iron-plate': 100 }), []);
});

test('go_anyway does not send a ship out whose magazines cannot last to the next planet that resupplies it (2026-12-27, cargo-ship lost)', async () => {
  const options = (hub: number): Options => ({ thruster: CARGO, places: ALL_THREE, at: 'vulcanus', stops: [BACK, FACTS], automatic: true, current: 1, hub, fullTank: true, wires: WIRED });
  const ask = { stops: [FULGORA, NAUVIS], start: true, minMagazines: 450, goAnyway: true, replaceSchedule: true };
  for (const goAnyway of [true, false]) {
    const f = fake(options(528)), r = await platformGo(f.h, { ...ask, goAnyway });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /528 magazines aboard, at least 630 are needed until it can load again over nauvis \(vulcanus to nauvis 150, nauvis to fulgora 240, fulgora to nauvis 240\), it runs dry on the way from fulgora to nauvis; send up 262 firearm-magazine .*go_anyway true with min_magazines 1/);
    assert.deepEqual([f.s.history, f.s.automatic], [[], true]);
  }
  assert.match((await platformGo(fake(options(528)).h, { ...ask, dryRun: true })).note!, /with start true refused: the magazines do not last/);
  const full = await platformGo(fake(options(900)).h, ask);
  assert.deepEqual([full.ok, full.started], [true, true], full.reason);
  assert.equal((await platformGo(fake(options(630)).h, ask)).ok, true);
  assert.equal((await platformGo(fake(options(629)).h, ask)).ok, false);
  assert.match((await platformGo(fake(options(700)).h, ask)).note!, /the magazines may not last: 700 magazines aboard, up to 790/);
  // Plates count only for what the legs have time for: 24 a leg.
  const plates = (hub: number, n: number) => platformGo(fake({ ...options(hub), cargo: [['iron-plate', n, 20]] }).h, ask);
  assert.equal((await plates(560, 408)).ok, true);
  for (const [hub, n] of [[528, 40], [528, 408], [150, 2000]]) assert.equal((await plates(hub, n)).ok, false, `${hub}, ${n}`);
  assert.match((await plates(150, 2000)).reason!, /222 magazines aboard \(150 in the hub, 72 made from iron-plate on the way\).*iron-plate on board needs time, and waiting over vulcanus does not gain magazines/);
  assert.doesNotMatch((await plates(528, 40)).reason!, /needs time/);
  const home = await platformGo(fake({ ...options(150), at: 'nauvis', stops: [FACTS, BACK], cargo: [['iron-plate', 2000, 20]] }).h, ask);
  assert.match(home.reason!, /iron-plate needs time to become magazines, about 41 minutes here over nauvis/);
  const gamble = fake(options(528)), lost = await platformGo(gamble.h, { ...ask, minMagazines: LOSE_SHIP });
  assert.deepEqual([lost.ok, lost.started], [true, true], lost.reason);
  assert.ok(gamble.s.stops.every((x) => x.conditions.every((c) => c.item !== MAG || c.count! > LOSE_SHIP)));
  // Straight home is never refused.
  assert.equal((await platformGo(fake(options(20)).h, { stops: [NAUVIS, VULCANUS], start: true, goAnyway: true })).ok, true);
});

test('where the ship stands named first does not let it out later with too few magazines', async () => {
  const options = (hub: number): Options => ({ thruster: CARGO, places: ALL_THREE, at: 'vulcanus', stops: [BACK, FACTS], automatic: true, current: 1, hub, fullTank: true, wires: WIRED });
  const ask = { stops: [{ planet: 'vulcanus', wait_seconds: 1 }, FULGORA, NAUVIS], start: true };
  for (const goAnyway of [true, false]) {
    const f = fake(options(528)), r = await platformGo(f.h, { ...ask, goAnyway });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /528 magazines aboard, at least 630 are needed/);
    assert.deepEqual([f.s.history, f.s.automatic, f.s.stops], [[], true, [BACK, FACTS]]);
    const full = await platformGo(fake(options(900)).h, { ...ask, goAnyway });
    assert.equal(full.ok, true, full.reason);
  }
  // The stop itself waits for enough, or the plan only comes home.
  const waits = fake(options(528)), held = await platformGo(waits.h, { stops: [{ planet: 'vulcanus', item: MAG, count: 900 }, FULGORA, NAUVIS], start: true, goAnyway: true });
  assert.equal(held.ok, true, held.reason);
  assert.equal(held.stops![0].magazines ?? held.stops![0].count, 900);
  const home = await platformGo(fake({ ...options(100), at: 'nauvis', stops: [FACTS, BACK] }).h, { stops: [NAUVIS, FULGORA], start: true });
  assert.doesNotMatch(home.reason ?? '', /do not last/);
  const back = await platformGo(fake(options(100)).h, { stops: [{ planet: 'vulcanus', wait_seconds: 1 }, NAUVIS], start: true, goAnyway: true });
  assert.equal(back.ok, true, back.reason);
  const gamble = await platformGo(fake(options(528)).h, { ...ask, goAnyway: true, minMagazines: LOSE_SHIP });
  assert.equal(gamble.ok, true, gamble.reason);
});

test('go_anyway alone does not send a ship on to an unproven planet, with parts hurt or ghosts, or short of fluids (2026-12-29, platform lost)', async () => {
  const thruster = { name: 'thruster', health: 0.2, ghost: false, x: 0, y: 14, dir: 0, w: 1, h: 1 };
  const cases: [Options, Stop, RegExp][] = [
    [{ places: THREE }, { planet: 'aquilo', wait_seconds: 30 }, /never to aquilo/],
    [{ things: [thruster] }, VULCANUS, /thruster at 20 percent\. platform_build and repair-pack/],
    [{ ghosts: { inserter: 1 } }, VULCANUS, /still ghosts: 1 inserter/],
    [{ turret: 0, noThruster: false, fuel: 900, fullTank: false }, VULCANUS, /900 thruster-oxidizer are on board, 13000 of each are needed\. wait about/],
  ];
  for (const [o, to, why] of cases) {
    const options: Options = { thruster: CARGO, fullTank: true, hub: 900, stops: BOTH, ...o }, ask = { stops: [NAUVIS, to], start: true, goAnyway: true };
    const f = fake(options), r = await platformGo(f.h, ask);
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.match(r.reason!, /[Oo]nly go_anyway with min_magazines 1 flies all the same, and the ship may be lost/);
    assert.deepEqual([f.s.history, f.s.automatic], [[], false]);
    const flown = await platformGo(fake(options).h, { ...ask, minMagazines: LOSE_SHIP, replaceSchedule: true });
    assert.deepEqual([flown.ok, flown.started], [true, true], flown.reason);
  }
  // Without go_anyway hurt parts hold it too, over any planet.
  const out = fake({ thruster: CARGO, fullTank: true, hub: 900, stops: BOTH, things: [thruster] });
  assert.equal((await platformGo(out.h, { stops: [NAUVIS, VULCANUS], start: true })).ok, false);
  // Straight home stays free.
  const home = fake(over('vulcanus', [BACK, FACTS], { things: [thruster], ghosts: { inserter: 1 }, fuel: 100, fullTank: false }));
  const back = await platformGo(home.h, { stops: [NAUVIS, VULCANUS], start: true, goAnyway: true });
  assert.deepEqual([back.ok, back.started], [true, true], back.reason);
});

test('a ship over Fulgora with 200 magazines is let home', async () => {
  const f = fake({ thruster: CARGO, places: ALL_THREE, at: 'fulgora', stops: [SHORT(600), FACTS], automatic: true, current: 1, hub: 200, fullTank: true, wires: WIRED });
  const r = await platformGo(f.h, { stops: [NAUVIS, FULGORA], start: true, goAnyway: true });
  assert.deepEqual([r.ok, r.started], [true, true], r.reason);
});

test('a plan that replaces one set not long ago says what cargo that one still waited for', async () => {
  const note = async (waited: number, cargo: [string, number, number][] = []) => {
    const f = fake({ thruster: CARGO, at: 'vulcanus', stops: [CARGO_STOP(PLASTIC.item!, 1900), FACTS], automatic: true, current: 1, hub: 900, fullTank: true, wires: WIRED, cargo, below: { goods: [], way: 0, tick: 90_000, waited } });
    const r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true, goAnyway: true });
    assert.equal(r.ok, true, r.reason);
    return r.note ?? '';
  };
  const said = /the plan this replaces still waited over vulcanus for 1900 piercing-firearm-magazine \(the hub has 0\)/;
  assert.match(await note(600), said);
  assert.doesNotMatch(await note(20 * 3600), /this replaces/);
  assert.doesNotMatch(await note(600, [[PLASTIC.item!, 1900, 19]]), /this replaces/);
});

/** Rex2432 on 2026-12-28: tuned with ship_wait, then what platform_go wrote over it (the fluid conditions left out). */
const at = (s: number) => ({ type: 'time', ticks: s }), has = (item: string, sign: string, count: number) => ({ type: 'item_count', item, sign, count });
const or = <T>(c: T) => ({ ...c, mode: 'or' });
const TUNED = [
  { planet: 'vulcanus', conditions: [at(72000), has(MAG, '≥', 3000), or(has(MAG, '≤', 0)), has(MAG, '≥', 400), or(has('tungsten-plate', '≥', 1000)), has(MAG, '≥', 400), has('calcite', '≥', 1000)] },
  { planet: 'nauvis', conditions: [at(142560), has(MAG, '≥', 400), or(at(7200)), has('processing-unit', '≥', 300), has(MAG, '≥', 300), has('tungsten-plate', '=', 0)] },
];
const WRITTEN: Stop[] = [
  { planet: 'vulcanus', bound: 1200, sinks: 440, item: 'calcite', count: 2000, magazines: 400 },
  { planet: 'nauvis', bound: 2376, wait_seconds: 120, item: 'processing-unit', count: 300, magazines: 841, counts: [{ item: 'calcite', sign: '=', count: 0 }, { item: 'plastic-bar', sign: '≥', count: 1000 }] },
];

const WHO = { by: 'mira', at: Date.UTC(2026, 11, 28, 14, 53) }, tuned = () => WHO;
const STOPS: Stop[] = [{ planet: 'vulcanus', wait_seconds: 1200, item: MAG, count: 400 }, { planet: 'nauvis', wait_seconds: 120 }];
const ship = () => fake({ stops: structuredClone(TUNED) as never, at: 'vulcanus' });
test('the real schedules: what platform_go would have taken from the tuned one is named, up to four, with one next call', () => {
  assert.deepEqual(templateConditions(WRITTEN[0]).map((c) => [c.ticks ?? c.item, c.sign, c.count].filter((x) => x !== undefined).join(' ')),
    ['72000', `${MAG} ≥ 400`, `${MAG} ≤ 440`, `${MAG} ≥ 400`, 'calcite ≥ 2000', `${MAG} ≥ 400`]);
  const loss = conditionLoss(TUNED, [WRITTEN[1], WRITTEN[0]]); // any order
  assert.deepEqual(loss.filter((l) => !l.endsWith('added')), [
    `vulcanus ${MAG} ≥ 3000 would become 400`, `vulcanus ${MAG} ≤ 0 would become 440`, 'vulcanus tungsten-plate ≥ 1000 would be removed', 'vulcanus calcite ≥ 1000 would become 2000',
    `nauvis ${MAG} ≥ 400 would become 841`, `nauvis ${MAG} ≥ 300 would become 841`, 'nauvis tungsten-plate = 0 would be removed',
  ]);
  const said = lossRefusal(WHO, loss);
  assert.equal(said, `these stops would replace tuned wait conditions: ${loss.slice(0, 4).join('; ')}; and ${loss.length - 4} more (mira tuned them with ship_wait at 14:53 UTC). To fly these stops instead, send the same call with replace_schedule true (your tuned waits are then written anew by the tool)`);
  assert.match(lossRefusal(WHO, loss, 'stands'), /more \(mira tuned them with ship_wait at 14:53 UTC\)\. The plan stands; to change one wait use ship_wait action set with stop, group, item and value \(action look numbers them\)$/);
  assert.doesNotMatch(lossRefusal(WHO, loss, 'stands'), /replace_schedule/);
  assert.ok(said.length < 600);
});

test('the standing plan is told from other stops: the same round with nothing that is not in it', () => {
  assert.ok(standsAs([{ planet: 'nauvis' }, { planet: 'vulcanus', wait_seconds: 1200, item: MAG, count: 3000 }], TUNED));
  assert.ok(!standsAs([{ planet: 'vulcanus', wait_seconds: 1200, item: MAG, count: 500 }, { planet: 'nauvis' }], TUNED));
  assert.ok(!standsAs([{ planet: 'vulcanus', wait_seconds: 60 }, { planet: 'nauvis' }], TUNED));
  assert.ok(!standsAs([{ planet: 'nauvis' }, { planet: 'fulgora' }, { planet: 'nauvis' }], TUNED));
});

test('the refusal names the call that fits what was asked', async () => {
  const said = async (stops: Stop[], start: boolean, more: Partial<GoOptions> = {}, automatic = true) => (await platformGo(fake({ stops: structuredClone(TUNED) as never, at: 'vulcanus', automatic }).h, { stops, start, goAnyway: true, tuned, ...more })).reason!;
  const same: Stop[] = [{ planet: 'vulcanus' }, { planet: 'nauvis' }];
  assert.match(await said([{ ...STOPS[0], wait_seconds: 900 }, STOPS[1]], true), /To fly these stops instead/);
  assert.match(await said(same, false, {}, false), /The plan stands; to change one wait/);
  assert.match(await said(same, true, {}, false), /The plan stands, paused; to start it send the same call with replace_schedule true/);
  assert.match(await said([{ planet: 'vulcanus', wait_seconds: 2400 }], false, { hold: true }), /The plan stands; to change one wait/);
});

test('a pause of a tuned automatic ship is told the call that pauses it', async () => {
  const same: GoOptions = { stops: [{ planet: 'vulcanus' }, { planet: 'nauvis' }], start: false, tuned }, make = () => fake({ stops: [{ planet: 'vulcanus', conditions: [at(1200), has(MAG, '≥', 3000)] }, { planet: 'nauvis', conditions: [at(120)] }] as never, at: 'vulcanus', automatic: true });
  assert.match((await platformGo(make().h, same)).reason!, /The plan stands; to pause the ship send the same call with replace_schedule true/);
  const f = make(), r = await platformGo(f.h, { ...same, replaceSchedule: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(f.s.automatic, false);
});

test('a go_anyway send-off of a tuned ship is told the call that sends it off', async () => {
  const f = fake({ stops: structuredClone(TUNED) as never, at: 'vulcanus', automatic: true });
  const r = await platformGo(f.h, { stops: [{ planet: 'nauvis' }, { planet: 'vulcanus' }], start: true, goAnyway: true, tuned });
  assert.match(r.reason!, /The plan stands; to send the ship off with go_anyway send the same call with replace_schedule true/);
  assert.deepEqual(f.s.stops, TUNED);
});

test('requests that the standing stop does not wait for make other stops of it', () => {
  assert.ok(!standsAs([{ planet: 'vulcanus', requests: true }, { planet: 'nauvis' }], TUNED));
  const asks = TUNED.map((s) => ({ ...s, conditions: [...s.conditions, { type: 'all_requests_satisfied' }] }));
  assert.ok(standsAs([{ planet: 'vulcanus', requests: true }, { planet: 'nauvis' }], asks));
});

test('a hold that adds an item to a tuned stop names action add', async () => {
  const stops = [{ planet: 'vulcanus', conditions: [at(1200), has(MAG, '≥', 400)] }, { planet: 'nauvis', conditions: [at(120)] }];
  const f = fake({ stops: structuredClone(stops) as never, at: 'vulcanus', automatic: true });
  const r = await platformGo(f.h, { stops: [{ planet: 'vulcanus', item: 'calcite', count: 100 }], hold: true, tuned });
  assert.match(r.reason!, /The plan stands; to add a wait use ship_wait action add with stop, group, item and value/);
  assert.deepEqual(f.s.stops, stops);
});

test('no loss: the same conditions, no plan, a condition not filled in; another planet loses the old one', () => {
  const same = WRITTEN.map((s) => ({ planet: s.planet, conditions: templateConditions(s) }));
  assert.deepEqual(conditionLoss(same, WRITTEN), []);
  assert.deepEqual(conditionLoss([{ ...same[0], conditions: [...same[0].conditions, { type: 'item_count' }] }, same[1]], WRITTEN), []);
  assert.deepEqual(conditionLoss([], WRITTEN), []);
  assert.ok(conditionLoss(TUNED, [WRITTEN[0], { planet: 'fulgora' }]).includes('nauvis tungsten-plate = 0 would be removed'));
});

test('a tuned ship: stops are refused before anything changes, replace_schedule writes, lists and marks it written', async () => {
  {
    const f = ship(), r = await platformGo(f.h, { stops: STOPS, start: true, goAnyway: true, tuned });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /^nothing was changed: these stops would replace tuned wait conditions: vulcanus firearm-magazine ≥ 3000 /);
    assert.equal(r.schedule_written, undefined);
    assert.deepEqual(f.s.history, []);
    assert.deepEqual(f.s.stops, TUNED);
    ended(f);
  }
  const all = ship(), done = await platformGo(all.h, { stops: STOPS, start: true, goAnyway: true, tuned, replaceSchedule: true });
  assert.equal(done.ok, true, done.reason);
  assert.equal(done.schedule_written, true);
  assert.notDeepEqual(all.s.stops, TUNED);
  assert.match(done.note!, /replace_schedule changes these wait conditions: vulcanus firearm-magazine ≥ 3000 /);
});

test('a dry run of new stops over tuned conditions is answered, changes nothing and says what a real call would meet', async () => {
  const f = ship(), r = await platformGo(f.h, { stops: STOPS, start: true, goAnyway: true, tuned, dryRun: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.schedule_written, undefined);
  assert.deepEqual(f.s.history, []);
  assert.deepEqual(f.s.stops, TUNED);
  assert.ok(r.min_magazines);
  assert.match(r.note!, /without replace_schedule true a real call of this is refused: these stops would replace tuned wait conditions: vulcanus /);
  ended(f);
});

const DROPPING = [TUNED[0]!, { planet: 'gleba', conditions: [at(300)] }, TUNED[1]!];
const three = () => fake({ stops: structuredClone(DROPPING) as never, at: 'vulcanus' });

test('a dry run that drops a stop names it, ahead of the conditions', async () => {
  const r = await platformGo(three().h, { stops: STOPS, start: true, goAnyway: true, tuned, dryRun: true });
  assert.match(r.note!, /real call of this is refused: these stops would replace tuned wait conditions: stop gleba is dropped; /);
  assert.equal(r.replaced, undefined);
  const untuned = await platformGo(three().h, { stops: STOPS, start: true, goAnyway: true, dryRun: true });
  assert.match(untuned.note!, /real call of this is refused: these stops would take gleba out of the standing plan/);
});

test('the refusal and a real call name the dropped stop; only replace_schedule hands on a board line', async () => {
  const call: GoOptions = { stops: STOPS, start: true, goAnyway: true, tuned };
  assert.match((await platformGo(three().h, call)).reason!, /^nothing was changed: these stops would replace tuned wait conditions: stop gleba is dropped; /);
  const r = await platformGo(three().h, { ...call, replaceSchedule: true });
  assert.equal(r.ok, true, r.reason);
  assert.match(r.note!, /stop gleba is dropped/);
  assert.deepEqual(r.replaced!.stops.toSorted(), ['nauvis', 'vulcanus']);
  assert.equal(r.replaced!.lost[0], 'stop gleba is dropped');
});

test('replace_schedule that drops nothing and changes no tuned wait hands on no board line', async () => {
  const f = ship(), r = await platformGo(f.h, { stops: STOPS, start: true, goAnyway: true, replaceSchedule: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.replaced, undefined);
});

test('a stopped call is finished by the same stops only: any others are still refused over tuned conditions', async () => {
  const call: GoOptions = { stops: STOPS, start: true, goAnyway: true, tuned, replaceSchedule: true }, make = (n: number) => fake({ stops: structuredClone(TUNED) as never, at: 'vulcanus', automatic: true, ship: n });
  const steps = await stoppedAt(make(90_001), call, Infinity, 'chat'), n = steps[Math.floor(steps.length / 2)];
  const f = make(90_002);
  await stoppedAt(f, call, n, 'chat');
  assert.equal(f.s.automatic, false);
  const left = structuredClone(f.s.stops), other = await platformGo(f.h, { ...call, replaceSchedule: false, stops: [{ ...STOPS[0], wait_seconds: 900 }, STOPS[1]] });
  assert.match(other.reason!, /^nothing was changed: these stops would replace tuned wait conditions: /);
  assert.deepEqual(f.s.stops, left);
  const same = await platformGo(f.h, { ...call, replaceSchedule: false });
  assert.equal(same.ok, true, same.reason);
});

test('a hold writes no wait conditions over: the mark of ship_wait stays', async () => {
  const stops = [{ planet: 'vulcanus', conditions: [at(1200), has(MAG, '≥', 400)] }, { planet: 'nauvis', conditions: [at(120)] }];
  const f = fake({ stops: structuredClone(stops) as never, at: 'vulcanus', automatic: true });
  const r = await platformGo(f.h, { stops: [{ planet: 'vulcanus', wait_seconds: 2400 }], hold: true, tuned, replaceSchedule: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.schedule_written, undefined);
});

test('a stopped hold does not let the same stops without hold past the guard', async () => {
  const stops = [{ planet: 'vulcanus', conditions: [at(1200), has(MAG, '≥', 400)] }, { planet: 'nauvis', conditions: [at(120)] }];
  const make = (n: number) => fake({ stops: structuredClone(stops) as never, at: 'vulcanus', automatic: true, ship: n });
  const hold: GoOptions = { stops: [{ planet: 'vulcanus', wait_seconds: 2400 }], hold: true, tuned, replaceSchedule: true };
  const steps = await stoppedAt(make(91_000), hold, Infinity, 'chat');
  for (const [k, n] of steps.entries()) {
    const f = make(91_001 + k);
    await stoppedAt(f, hold, n, 'chat');
    const left = structuredClone(f.s.stops), r = await platformGo(f.h, { ...hold, hold: false, replaceSchedule: false });
    assert.match(r.reason ?? '', /^nothing was changed: these stops would replace tuned wait conditions: /, `stopped at input ${n}`);
    assert.deepEqual(f.s.stops, left);
  }
});

test('a ship nobody tuned is written as before', async () => {
  const f = ship(), r = await platformGo(f.h, { stops: STOPS, start: true, goAnyway: true, tuned: () => undefined });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.schedule_written, undefined);
  assert.notDeepEqual(f.s.stops, TUNED);
});

// 2026-12-31: a call meant to start a paused ship left its six-stop plan with one stop.
const SIX = ['vulcanus', 'nauvis', 'gleba', 'nauvis', 'gleba', 'nauvis'].map((planet) => ({ planet, conditions: [at(600)] }));
const six = (o: Options = {}) => fake({ thruster: CARGO, places: ['nauvis', 'vulcanus', 'gleba'], stops: structuredClone(SIX) as never, at: 'nauvis', current: 2, fullTank: true, hub: 900, ...o });

test('stops that take planets out of the standing plan, or cut it, are refused without replace_schedule; a dry run says so', async () => {
  const one: GoOptions = { stops: [{ planet: 'vulcanus', wait_seconds: 600, item: MAG, count: 400 }], start: true };
  const f = six(), r = await platformGo(f.h, one);
  assert.equal(r.reason, 'nothing was changed: these stops would take nauvis and gleba out of the standing plan (nauvis, gleba, nauvis, gleba, nauvis, vulcanus). To only start or unpause the ship send stops [] with start true; to really fly the new stops send the same call with replace_schedule true');
  assert.deepEqual([r.ok, f.s.history, f.s.stops], [false, [], SIX]);
  ended(f);
  const look = await platformGo(six().h, { ...one, dryRun: true });
  assert.match(look.note!, /without replace_schedule true a real call of this is refused: these stops would take nauvis and gleba out of the standing plan/);
  const short = await platformGo(six().h, { stops: [{ planet: 'nauvis' }, { planet: 'gleba' }, { planet: 'vulcanus' }], start: true });
  assert.match(short.reason!, /^nothing was changed: these stops would cut the standing plan from 6 stops to 3 /);
});

test('with replace_schedule the stops that take planets away are written and what went is reported', async () => {
  const f = six(), r = await platformGo(f.h, { stops: [{ planet: 'vulcanus' }], start: true, replaceSchedule: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.s.stops.map((x) => x.planet), ['vulcanus']);
  assert.deepEqual(r.replaced, { stops: ['vulcanus'], lost: ['stop nauvis is dropped', 'stop gleba is dropped'] });
});

test('no stops with start true starts a paused ship and leaves its plan as it was; on a running ship it only looks', async () => {
  const f = six(), r = await platformGo(f.h, { stops: [], start: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([f.s.automatic, f.s.stops, f.s.history, r.replaced], [true, SIX, ['automatic'], undefined]);
  ended(f);
  const running = six({ automatic: true }), look = await platformGo(running.h, { stops: [], start: true });
  assert.deepEqual([look.ok, running.s.history, running.s.stops], [true, [], SIX]);
  const poor = six({ hub: 1 }), held = await platformGo(poor.h, { stops: [], start: true });
  assert.deepEqual([held.ok, poor.s.automatic, poor.s.stops], [false, false, SIX], held.reason);
});

test('a bare start after a stopped call is refused, again and again, until the full call is repeated', async () => {
  const stops = [BACK, FACTS], call: GoOptions = { stops: [{ planet: 'vulcanus', wait_seconds: 900 }, NAUVIS], start: true, goAnyway: true };
  const make = (ship: number) => fake({ ...over('vulcanus', structuredClone(stops)), ship });
  const steps = await stoppedAt(make(95_000), call, Infinity, 'chat');
  let cuts = 0;
  for (const [k, n] of steps.entries()) {
    const f = make(95_001 + k);
    await stoppedAt(f, call, n, 'chat');
    if (f.s.automatic || !f.s.history.includes('paused') || f.s.history.includes('automatic') || !f.s.stops.length) continue;
    cuts++;
    const left = structuredClone(f.s.stops);
    for (let again = 0; again < 2; again++) {
      const r = await platformGo(f.h, { stops: [], start: true });
      assert.match(r.reason ?? r.line!, /^a call of platform_go was stopped while it changed the plan.*repeat that full call/, `stopped at input ${n}`);
      assert.deepEqual([r.ok, f.s.automatic, f.s.stops], [false, false, left]);
    }
    const full = await platformGo(f.h, call);
    assert.deepEqual([full.ok, f.s.automatic], [true, true], full.reason);
  }
  assert.ok(cuts > 0);
});

test('following the way home advice on a longer standing plan is not refused', async () => {
  const stops = [SHORT(), FACTS, BOTH[1]!];
  const make = () => fake({ thruster: CARGO, places: ALL_THREE, at: 'fulgora', stops: structuredClone(stops), automatic: false, hub: 700, fullTank: true, wires: WIRED });
  const look = await platformGo(make().h, { dryRun: true });
  assert.match(look.next!, /^fly home now: stops nauvis, then fulgora, with start true and replace_schedule true \(stops \[\] does not turn it home\)/);
  const home: GoOptions = { stops: [NAUVIS, FULGORA], start: true };
  assert.match((await platformGo(make().h, home)).reason!, /^nothing was changed: these stops would take vulcanus out of the standing plan/);
  const f = make(), r = await platformGo(f.h, { ...home, replaceSchedule: true });
  assert.deepEqual([r.ok, f.s.automatic, f.s.stops.map((x) => x.planet)], [true, true, ['nauvis', 'fulgora']], r.reason);
});

test('the same planets in the same number with other waits are written without replace_schedule', async () => {
  const f = fake({ stops: structuredClone(TUNED) as never, at: 'vulcanus' }), r = await platformGo(f.h, { stops: [{ planet: 'nauvis', wait_seconds: 90 }, { planet: 'vulcanus', wait_seconds: 900 }], start: true, goAnyway: true });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.replaced, undefined);
});

const rocket = (x: number, n?: number) => ({ name: 'rocket-turret', x, y: -10, ammo: (n ? { rocket: n } : {}) as Record<string, number> });

test('every turret of every kind must be loaded, each kind as have of need; a minimum of rockets or railgun rounds is judged only when given', async () => {
  const two = { ...good, weapons: [rocket(-3, 12), rocket(3)], rockets: 40, railgun_ammo: 0 };
  assert.deepEqual(holds(two, 'nauvis'), ['rocket-turret: 1 of 2 loaded, all 2 needed (empty or short at 3, -10)']);
  assert.deepEqual(holds(two, 'gleba'), ['rocket-turret: 1 of 2 loaded, all 2 needed (empty or short at 3, -10)']);
  const loaded = { ...two, weapons: [two.weapons[0]!] };
  assert.deepEqual(holds(loaded, 'nauvis'), []);
  assert.deepEqual(holds(loaded, 'nauvis', { ...needOf(null), rockets: 40 }), []);
  assert.deepEqual(holds(loaded, 'nauvis', { ...needOf(null), rockets: 41, railgun: 1 }), ['the hub has 40 rockets, 41 needed (min_rockets)', 'the hub has 0 railgun-ammo, 1 needed (min_railgun_ammo)']);
  assert.deepEqual(holds({ ...good, free: 1 }, 'nauvis'), []);
  assert.deepEqual(holds({ ...good, free: 0 }, 'gleba'), ['the hub has 0 free slots, 1 needed: a full hub stops the crushers and the thrusters starve']);
  assert.deepEqual(holds({ ...good, free: 0 }, null), []); // under way nothing holds it
});

test('a ship with an empty rocket turret or too few rockets does not depart; the refusal and a dry run carry the ledger', async () => {
  const o: Options = { fullTank: true, stops: HERE, extra: [rocket(-3, 12), rocket(3), { name: 'nuclear-reactor', x: 0, y: 2, temperature: 712.4, fuel: { 'uranium-fuel-cell': 8 }, burnt: { 'depleted-uranium-fuel-cell': 3 } }],
    below: { goods: [{ item: 'plastic-bar', count: 200 }], way: 0, tick: 10, waited: 0 }, asked: [{ name: 'plastic-bar', min: 200, from: 'vulcanus' }] };
  const f = fake(o), r = await platformGo(f.h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(r.reason!, /rocket-turret: 1 of 2 loaded, all 2 needed \(empty or short at 3, -10\)/);
  assert.equal(f.s.automatic, false);
  const ledger = r.ledger!.join('\n');
  assert.match(ledger, /^hub: 9 of 59 slots used, 50 free \(cargo bays included\): /);
  assert.match(ledger, /rocket-turret 2: -3, -10 12 rocket \| 3, -10 EMPTY/);
  assert.match(ledger, /reactor: 0, 2 712 C, fuel 8 uranium-fuel-cell, burnt 3 depleted-uranium-fuel-cell/);
  assert.match(ledger, /requests: 200 plastic-bar from vulcanus \(0 aboard\)/);
  assert.match(ledger, /at risk \(the landing pad on nauvis asks for it and takes it\): 200 plastic-bar/);
  assert.match(ledger, /gates have\/need: magazines in the hub 900\/900; gun-turret loaded 1\/1; rocket-turret loaded 1\/2 SHORT; free hub slots 50\/1; thruster-fuel \d+\/\d+; thruster-oxidizer \d+\/\d+$/);
  const dry = await platformGo(fake({ ...o, extra: [rocket(-3, 12)] }).h, { dryRun: true, minRockets: 100 });
  assert.match(dry.ledger!.at(-1)!, /rockets in the hub 0\/100 SHORT/);
});

test('the ledger alone changes nothing: no switch, no plan, no request group', async () => {
  const f = fake({ fullTank: true, stops: HERE, automatic: true, groups: [false] }), r = await platformGo(f.h, { ledgerOnly: true });
  assert.deepEqual([r.ok, f.s.automatic, f.s.history, f.s.groups, f.s.stops], [true, true, [], [false], HERE]);
  assert.match(r.ledger!.join('\n'), /turrets: gun-turret 1: 3, -6 10 firearm-magazine/);
  assert.match(r.ledger!.join('\n'), /reactor: none/);
  ended(f);
});

test('no rockets at all: the refusal and a dry run name the rocket and one step, over Nauvis and over Vulcanus; with rockets in the hub it is the inserter', async () => {
  const empty = [rocket(3)];
  for (const [at, step] of [['nauvis', 'ship_request rocket for the hub (it holds 0)'], ['vulcanus', 'bring rocket with launch_rocket from a silo on vulcanus']] as const) {
    const o: Options = { at, fullTank: true, stops: BOTH, extra: empty };
    const real = await platformGo(fake(o).h, { stops: [NAUVIS, VULCANUS], start: true });
    assert.ok(real.reason!.includes(`Next: ${step}, then call again`), real.reason);
    const dry = await platformGo(fake(o).h, { dryRun: true });
    assert.ok(dry.next!.endsWith(`Next: ${step}`) || dry.next!.includes(`Next: ${step}. `), dry.next);
    assert.doesNotMatch(`${real.reason} ${dry.next}`, /bring what is missing|put it right on board/);
    const held = await platformGo(fake({ ...o, cargo: [['rocket', 100, 1]] }).h, { dryRun: true });
    assert.match(held.next!, /Next: the hub holds rocket: look at the inserter of the rocket-turret at 3, -10/);
  }
});

test('the ledger marks the magazines SHORT only where they hold the ship', async () => {
  const gates = async (o: GoOptions): Promise<string> => (await platformGo(fake({ places: ['nauvis', 'vulcanus', 'gleba'], at: 'gleba', hub: 100, fullTank: true, stops: [{ planet: 'gleba', conditions: [] }] }).h, o)).ledger!.at(-1)!;
  assert.match(await gates({ ledgerOnly: true }), /magazines in the hub 100\/900;/);
  assert.match(await gates({ ledgerOnly: true, minMagazines: 500 }), /magazines in the hub 100\/900 SHORT;/);
});

test('a refusal with an empty turret says what to load and does not offer go_anyway; the switch still works', async () => {
  const o: Options = { at: 'vulcanus', fullTank: true, stops: BOTH, extra: [rocket(3)] };
  const held = await platformGo(fake(o).h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.match(held.reason!, /bring rocket with launch_rocket from a silo on vulcanus/);
  assert.doesNotMatch(held.reason!, /go_anyway/);
  const sent = await platformGo(fake(o).h, { stops: [NAUVIS, VULCANUS], start: true, goAnyway: true });
  assert.equal(sent.ok, true, sent.reason);
});

test('a departure carries its ledger as seen_ledger, for the stall rule', async () => {
  const r = await platformGo(fake({ fullTank: true, stops: HERE }).h, { stops: [NAUVIS, VULCANUS], start: true });
  assert.deepEqual([r.ok, r.ledger], [true, undefined]);
  assert.match((r as { seen_ledger?: string[] }).seen_ledger![0], /^hub: /);
});
