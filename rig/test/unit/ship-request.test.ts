// ship_request and silo_auto: the request with its planet and smallest load is set, changed and cleared in the hub's window, what keeps
// rockets away is said in the order to put it right, the silo's box is ticked, and no window or view stays open however a call ends.
import './skip-waits.ts';
import { after, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { originCells, padWindow, parseTree, requestPicker, siloBox } from '../../src/layout.ts';
import { leastFor, mostSlots, obstacles, requestsOf, shipRequest, whyWaits, type OriginSilo, type Ship, type ShipHands } from '../../src/routines/ship-request.ts';
import { leftOff, readGroups, recordOff } from '../../src/routines/ship-groups.ts';
import { autoText, siloAuto, type SiloHands } from '../../src/routines/silo-auto.ts';

const SILO: OriginSilo = { x: 1, y: 2, box: true, covered: true, robots: 10, has: { coal: 500 }, stage: 'rocket_ready', parts: 3, needed: 50 };
const ship = (o: Partial<Ship> = {}, silo: Partial<OriginSilo> | null = {}): Ship => ({
  platform: 'Ramon', over: 'vulcanus', size: 59, free: 30, items: [], way: {}, construction: {}, loads: { coal: { load: 500, stack: 50 } },
  sections: [{ on: true, manual: false, slots: [] }, { on: true, manual: true, slots: [{ slot: 1, name: 'coal', min: 1000, plain: true, from: 'vulcanus' }] }],
  silos: { vulcanus: silo ? [{ ...SILO, ...silo }] : [] }, ...o,
});
const says = (p: Ship) => obstacles(p, requestsOf(p)[0]);

test('what keeps a request away: silo, box, roboport, robots, chest, too few for a load; nothing when all is there', () => {
  assert.deepEqual(says(ship()), []);
  assert.deepEqual(says(ship({}, null)), ['you have no rocket silo on vulcanus']);
  assert.match(says(ship({}, { box: false }))[0], /box for automatic requests of the silo at 1, 2 is off: call silo_auto/);
  assert.match(says(ship({}, { covered: false, robots: 0, has: {} })).join('; '), /^no roboport covers the silo at 1, 2: place one within 25 tiles of it$/);
  assert.match(says(ship({}, { robots: 0 }))[0], /no logistic-robot/);
  assert.match(says(ship({}, { has: {} }))[0], /no chest in the area of its roboport holds coal/);
  assert.match(says(ship({}, { has: { coal: 499 } }))[0], /hold only 499 coal and a rocket starts with 500 or more: bring more, or give smallest_load/);
  const least = ship({}, { has: { coal: 200 } });
  least.sections[1].slots[0].least = 200;
  assert.deepEqual(says(least), []);
});

test('enough in the hub or on the way needs nothing; the exact number is enough; of two silos the readier one counts', () => {
  assert.deepEqual(says(ship({ items: [{ name: 'coal', count: 500 }], way: { coal: 500 } }, null)), []);
  assert.equal(says(ship({ items: [{ name: 'coal', count: 500 }], way: { coal: 499 } }, null)).length, 1);
  assert.deepEqual(says(ship({ silos: { vulcanus: [{ ...SILO, box: false }, SILO] } })), []);
});

const LOADS = { 'processing-unit': { load: 300, stack: 100 }, 'low-density-structure': { load: 200, stack: 50 }, coal: { load: 500, stack: 50 }, 'plastic-bar': { load: 2000, stack: 100 } };
/** The hub that stood for ever: 1333 of 2000 plastic-bar, the rest is there. */
const tail = (o: { least?: number; has?: Record<string, number>; coal?: number; free?: number; target?: string; fills?: Record<string, number> } = {}) => ship({ free: o.free ?? 29, loads: LOADS,
  items: Object.entries({ 'processing-unit': 100, 'low-density-structure': 200, coal: o.coal ?? 500, 'plastic-bar': 1333 }).map(([name, count]) => ({ name, count })),
  sections: [{ on: true, manual: true, slots: [['processing-unit', 100], ['low-density-structure', 200], ['coal', 500], ['plastic-bar', 2000]].map(([name, min], i) => ({ slot: i + 1, name: name as string, min: min as number, plain: true, from: 'vulcanus', ...(name === 'plastic-bar' && o.least ? { least: o.least } : {}) })) }],
}, { has: o.has ?? { 'plastic-bar': 835 }, ...(o.target ? { target: o.target } : {}), ...(o.fills ? { fills: o.fills } : {}) });
const open = (p: Ship) => requestsOf(p).flatMap((r) => obstacles(p, r));

test('the smallest load chosen: a third of a load or a smaller count, nothing under a tenth or for a load of one', () => {
  assert.deepEqual([[2000, 2000], [100, 300], [200, 200], [500, 500], [50, 300], [30, 300], [29, 300], [5, 2000], [4, 1], [3, 2], [5, 0]].map(([n, load]) => leastFor(n, load)), [667, 100, 67, 167, 50, 30, 0, 0, 0, 1, 0]);
});

test('a tail under a full ton is named with its numbers; with a smallest load, a full chest or a rocket shared to the brim it is none', () => {
  assert.deepEqual(open(tail()), ['plastic-bar 1333 of 2000: the missing 667 are under a full ton and its smallest load is not set; its chests hold only 835 plastic-bar and a rocket starts with 2000 or more: bring more, or set the same request again, smallest_load 0 then sets 667']);
  assert.deepEqual(open(tail({ least: 667 })), []);
  assert.match(open(tail({ least: 900 }))[0], /^its chests hold only 835 plastic-bar and a rocket starts with 900 or more$/);
  assert.deepEqual(open(tail({ has: { 'plastic-bar': 2000 } })), []);
  // Robots have carried most of it into the rocket already: seen in the game, 515 of 835 left.
  assert.deepEqual([open(tail({ least: 667, has: { 'plastic-bar': 515 }, target: 'Ramon', fills: { 'plastic-bar': 835 } })), open(tail({ least: 667, has: {}, target: 'Other' })).length], [[], 1]);
  // 334 missing coal and 667 plastic-bar are a ton; 333 coal fall short, but for a chest with more plastic-bar.
  assert.deepEqual(open(tail({ coal: 166, has: { coal: 334, 'plastic-bar': 667 } })), []);
  assert.equal(open(tail({ coal: 400, has: { coal: 100, 'plastic-bar': 667 } })).length, 2);
  assert.deepEqual(open(tail({ coal: 400, has: { coal: 100, 'plastic-bar': 1600 } })), []);
});

test('room in the hub: with a smallest load for what the chests hold, not for a full ton', () => {
  assert.match(open(tail({ free: 19 }))[0], /^the hub has 19 free slots and a rocket of plastic-bar needs 20 \(2000\), also with a smallest_load/);
  assert.deepEqual(open(tail({ free: 8, least: 667 })), []);
  assert.match(open(tail({ free: 7, least: 667 }))[0], /^the hub has 7 free slots and a rocket of plastic-bar needs 8 \(835\): nothing comes/);
});

test('why a stop waits for an item: said with the finished rocket that stands idle, silent when it comes', () => {
  assert.match(whyWaits(tail(), 'plastic-bar'), /^the plastic-bar does not come: a finished rocket stands on vulcanus and fills no request; plastic-bar 1333 of 2000: the missing 667/);
  assert.match(whyWaits(tail({ target: 'Other' }), 'plastic-bar'), /^the plastic-bar does not come: plastic-bar 1333/);
  assert.deepEqual([whyWaits(tail(), 'coal'), whyWaits(tail(), 'pipe'), whyWaits(tail({ least: 667 }), 'plastic-bar'), whyWaits({ ...tail(), over: 'nauvis' }, 'plastic-bar')], ['', '', '', '']);
});

test('the hub needs room for a full load, also with a smaller one asked; open stacks count; a request without a planet is called out', () => {
  assert.deepEqual(says(ship({ free: 10 })), []);
  assert.match(says(ship({ free: 9 }))[0], /9 free slots and a rocket of coal needs 10 \(500\), also with a smallest_load/);
  assert.deepEqual(says(ship({ free: 9, items: [{ name: 'coal', count: 1 }], sections: [{ on: true, manual: true, slots: [{ slot: 1, name: 'coal', min: 1000, plain: true, from: 'vulcanus' }] }] })), ['the hub has 9 free slots and a rocket of coal needs 10 (500), also with a smallest_load: nothing comes until they are free (orbital_drop, or let the pad on the other planet take it)']);
  const any = ship();
  delete any.sections[1].slots[0].from;
  assert.match(says(any)[0], /names no planet: every planet with an automatic silo fills it/);
  const off = ship();
  off.sections[1].on = false;
  assert.match(says(off)[0], /switched off/);
});

test('the slots the requests can take: one load less one on top of each, beside what else is in the hub', () => {
  assert.equal(mostSlots(ship({ free: 59 })), 30); // 1499 coal
  assert.equal(mostSlots(ship({ free: 39, items: [{ name: 'coal', count: 250 }] })), 45); // 15 slots of other goods
});

const SHIPS = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ships-')), 'ships.json');
process.env.FSWARM_SHIPS_FILE = SHIPS;
after(() => fs.rmSync(path.dirname(SHIPS), { recursive: true, force: true }));
type Req = { name: string; min: number; from?: string; least?: number };
const PLANETS = ['nauvis', 'vulcanus', 'gleba'];
/** A hub window with its fixed and its own section, the selection window and the list of planets. */
function fake(o: { /** What the landing pad below requests; 'lost': the read throws. */ pad?: string[] | 'lost'; reqs?: Req[]; loseAt?: string; wrongPlanets?: boolean; /** Reads until a window is gone after Escape. */ slow?: number; /** The hub that opens belongs to this platform. */ opens?: string; /** A late click on another row: the view shows its surface from this look on. */ lateAfter?: number; /** The check mark takes no click. */ deafCheck?: boolean; /** Whether the own group is ticked. */ group?: boolean } = {}) {
  const box = { on: o.group ?? true, clicks: 0 };
  const s = { looks: 0, hubClicks: 0, mode: 1, hub: false, closing: 0, menu: false, reqs: [...(o.reqs ?? [])] as (Req | null)[], pick: null as null | { slot: number; name: string; low: string; least: string; box: boolean; from: string; focus: string; text: string; field: boolean; planets: boolean }, seen: [] as string[] };
  const gui = () => {
    const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]];
    const add = (cls: string, x: number, y: number, ww: number, h: number, depth: number, parent: number) => w.push([cls, x, y, ww, h, depth, 0, parent]) - 1;
    if (s.mode === 3 && !s.hub) add('N11SurfaceList13SurfaceButtonE', 10, 100, 150, 18, 1, 0);
    if (s.hub) {
      const part = add('15ItemLogisticGui', 515, 195, 250, 238, 2, add('19SpacePlatformHubGui', 228, 165, 825, 330, 1, 0));
      for (const y of [238, 288]) { const sec = add('18LogisticGuiSection', 515, y - 25, 250, 50, 3, part); for (let i = 0; i < 10; i++) add('26ChooseOrbitalRequestButton', 515 + 25 * i, y, 25, 25, 4, sec); if (y === 288 && o.group !== undefined) add('N4agui8CheckBoxE', 520, 268, 88, 13, 4, sec); }
      add('N4agui10TextButtonE', 518, 317, 245, 18, 3, part);
    }
    if (s.pick) {
      const win = add('23OrbitalRequestSelectGui', 515, 313, 280, 395, 1, 0);
      if (!s.pick.text || 'coal'.includes(s.pick.text)) add('10SimpleSlot', 530, 390, 25, 25, 2, win);
      add('N4agui9TextFieldE', 530, 613, 50, 18, 2, win); add('N4agui12DoubleSliderE', 585, 615, 118, 13, 2, win); add('N4agui9TextFieldE', 708, 613, 50, 18, 2, win);
      add('N4agui8CheckBoxE', 530, 633, 115, 13, 2, win); add('N4agui6SliderE', 530, 650, 173, 13, 2, win); add('N4agui9TextFieldE', 708, 648, 50, 18, 2, win);
      add('12ChooseButton', 530, 668, 25, 25, 2, win); add('10IconButton', 763, 675, 18, 18, 2, win); add('9SearchBar', 753, 318, 15, 15, 2, win);
      if (s.pick.field) add('N4agui9TextFieldE', 680, 318, 65, 18, 3, add('11SearchPopup', 678, 318, 70, 18, 2, win));
      if (s.pick.planets) { const l = add('13SelectListGui', 530, 490, 280, 178, 1, 0); for (let i = 0; i < PLANETS.length + (o.wrongPlanets ? 1 : 0); i++) add('10SimpleSlot', 545 + 25 * i, 523, 25, 25, 2, l); add('11CloseButton', 788, 495, 15, 15, 2, l); }
    }
    return { ok: true, widgets: w };
  };
  const lua = (code: string): unknown => {
    if (code.includes('physical_position')) return { health: 300, now: 0, alerts: [] };
    if (code.includes('cursor_ghost') && s.closing && !--s.closing) s.hub = false;
    if (code.includes('cursor_ghost')) return { surface: s.mode !== 3 ? 'vulcanus' : o.lateAfter !== undefined && s.looks++ >= o.lateAfter ? 'platform-2' : 'platform-1', mode: s.mode, zoom: 0.5, opened: s.hub ? 1 : 0, tick: 1 };
    if (code.includes('space_platform_state')) return { here: 'vulcanus', list: [{ index: 1, name: 'Ramon', location: 'vulcanus', state: 'paused', hub: true }] };
    if (code.includes('q.surface.name')) return { name: 'platform-1' };
    if (code.includes('tileGhosts')) return { surface: 'platform-1', hub: { x: 0, y: 0 }, tiles: [], tileGhosts: [], things: [] };
    if (code.includes('unknown = p == nil')) return { stack: 50, weight: 2000, lift: 1_000_000 };
    if (code.includes('space_location) do')) return PLANETS.map((n) => ({ n, planet: true }));
    if (code.includes('#groups')) return s.hub ? { on: [box.on], ship: 1, tick: 1, map: '7' } : {};
    if (code.includes('cargo-landing-pad')) { if (o.pad === 'lost') throw new Error('lost'); return { planet: 'vulcanus', items: o.pad }; }
    if (code.includes('get_logistic_sections')) {
      if (o.loseAt && s.seen.includes(o.loseAt)) throw new Error('lost');
      if (!s.hub) return {};
      const slots = s.reqs.flatMap((r, i) => (r ? [{ slot: i + 1, plain: true, ...r }] : []));
      return { platform: o.opens ?? 'Ramon', over: 'vulcanus', size: 59, free: 40, items: [], way: {}, construction: { 'repair-pack': 50 }, loads: slots.length ? { coal: { load: 500, stack: 50 } } : {}, sections: [{ on: true, manual: false, slots: {} }, { on: box.on, manual: true, slots }], silos: { vulcanus: [SILO] } };
    }
    return { list: [{ n: 'coal', g: 'items', go: 'c', so: 'a', o: '1', shown: true }], groups: { items: 'c' }, unknown: [] };
  };
  const press = (x: number, y: number, right: boolean) => {
    const p = s.pick;
    // As the game does it (2.1.28): the planet that is chosen already takes no click, and a click beside the list only closes the list.
    if (p?.planets) { const n = y >= 523 && y < 548 ? PLANETS[Math.floor((x - 545) / 25)] : undefined; if (!n) p.planets = false; else if (n !== p.from) { p.from = n; p.planets = false; s.seen.push(n); } return; }
    if (p) {
      if (y > 665 && x < 560) p.planets = true;
      else if (y > 665) { if (o.deafCheck) return; s.reqs[p.slot] = { name: p.name, min: Number(p.low), from: p.from || undefined, ...(p.box ? { least: Number(p.least) } : {}) }; s.pick = null; s.seen.push('set'); }
      else if (y > 645) { p.focus = 'least'; if (right) p.least = ''; }
      else if (y > 631) p.box = !p.box;
      else if (y > 600) { p.focus = 'low'; if (right) p.low = ''; }
      else if (y > 388) p.name = 'coal';
      else { p.field = true; p.focus = 'text'; }
      return;
    }
    if (!s.hub) { if (s.mode === 3 && x > 600) { s.hub = true; s.hubClicks++; } return; }
    if (o.group !== undefined && y >= 268 && y < 281 && x < 608) { box.on = !box.on; box.clicks++; return; }
    const i = Math.floor((x - 515) / 25), r = s.reqs[i];
    if (y < 288 || y > 313) return;
    if (right) { s.reqs[i] = null; s.seen.push('cleared'); } else s.pick = { slot: i, name: r?.name ?? '', low: String(r?.min ?? ''), least: String(r?.least ?? 500), box: !!r?.least, from: r ? r.from ?? '' : 'nauvis', focus: '', text: '', field: false, planets: false };
  };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => (q.op === 'gui' ? gui() : { ok: true, result: JSON.stringify(lua(q.code ?? '')) }) },
    openMap: async () => { s.mode = 3; return { ok: true }; },
    closeMap: async () => { s.mode = 1; s.hub = false; s.pick = null; return { ok: true }; },
    releaseAll: async () => {}, moveMouse: async () => {}, seq: async () => {},
    tap: async () => { if (s.pick?.planets) s.pick.planets = false; else if (s.pick) s.pick = null; else if (!s.hub || s.closing) s.menu = true; else if (o.slow) s.closing = o.slow; else s.hub = false; },
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 0.5, render_mode: 'chart_zoomed_in', density: 2 }),
    toScreen: () => ({ x: 640, y: 360 }),
    click: async (at: { x: number; y: number }, button = 1) => press(at.x, at.y, button === 3),
    type: async (t: string) => { const p = s.pick; if (p?.focus) (p as any)[p.focus] += t; },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
  };
  return { h: h as unknown as ShipHands, box, s, reqs: () => s.reqs.filter(Boolean) };
}
const closed = (f: ReturnType<typeof fake>) => assert.deepEqual([f.s.mode, f.s.hub, f.s.pick], [1, false, null]);

test('an item the landing pad below requests too is said with the request, and only then; a read that fails is said', async () => {
  const note = async (pad?: string[] | 'lost') => { const r = await shipRequest(fake({ pad }).h, { item: 'coal', count: 1000, from: 'gleba' }); assert.equal(r.ok, true, r.reason); return r.note ?? ''; };
  assert.match(await note(['coal']), /^the landing pad on vulcanus requests coal too: it would take it from the hub when the ship stands there/);
  assert.doesNotMatch(await note(['iron-plate']), /landing pad/);
  assert.match(await note('lost'), /^what the landing pad below requests could not be read \(lost\)/);
});

test('a new request with its planet; the same again clicks nothing; another count, planet and smallest load change it; 0 clears it', async () => {
  const f = fake(), ask = (o: object) => shipRequest(f.h, { item: 'coal', count: 1000, from: 'vulcanus', ...o });
  const r = await ask({});
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(f.reqs(), [{ name: 'coal', min: 1000, from: 'vulcanus', least: 167 }]); // chosen by the tool
  assert.match(r.line!, /^request set: the hub of Ramon over vulcanus requests 1000 coal from vulcanus \(0 in the hub, 0 on the way, smallest load 167\); 40 of 59 slots free$/);
  assert.match(r.note!, /also requests for ghosts and repairs 50 repair-pack: .* wait for item and count/);
  closed(f);
  const n = f.s.seen.length;
  assert.match((await ask({})).line!, /^already set/);
  assert.equal(f.s.seen.length, n);
  assert.equal((await ask({ count: 1500, least: 200 })).ok, true);
  assert.deepEqual(f.reqs(), [{ name: 'coal', min: 1500, from: 'vulcanus', least: 200 }]);
  assert.equal((await ask({ count: 1500 })).ok, true);
  assert.deepEqual(f.reqs(), [{ name: 'coal', min: 1500, from: 'vulcanus', least: 167 }]);
  assert.match((await ask({ count: 1500, from: 'gleba', move: true })).note!, /^it came from vulcanus before/);
  assert.deepEqual(f.reqs(), [{ name: 'coal', min: 1500, from: 'gleba', least: 167 }]);
  assert.match((await ask({ count: 0 })).line!, /^there was no such request/);
  assert.match((await ask({ count: 0, from: '' })).line!, /^request taken away/);
  assert.deepEqual(f.reqs(), []);
  closed(f);
});

test('smallest_load 0: the tool chooses and says so; a few pieces get none, with the reason; a full load asked for stays', async () => {
  const f = fake(), ask = (count: number, least = 0) => shipRequest(f.h, { item: 'coal', count, from: 'vulcanus', least });
  assert.match((await ask(1000)).note!, /^smallest load 167 chosen, so that the last ones come too: a rocket starts with 167 or more and takes what the chests hold, up to 500\. /);
  assert.match((await ask(1000)).line!, /^already set/);
  assert.match((await ask(20)).note!, /^no smallest load set, 20 are too few for a rocket of their own \(500 fill it\): they come with other requests that fill it, or when the chests hold 500\. To send them alone give smallest_load/);
  assert.deepEqual(f.reqs(), [{ name: 'coal', min: 20, from: 'vulcanus' }]);
  assert.doesNotMatch((await ask(20, 20)).note!, /smallest load/);
  assert.deepEqual(f.reqs(), [{ name: 'coal', min: 20, from: 'vulcanus', least: 20 }]);
  assert.equal((await ask(1000, 500)).ok, true);
  assert.deepEqual(f.reqs(), [{ name: 'coal', min: 1000, from: 'vulcanus', least: 500 }]);
  assert.match((await shipRequest(fake().h, { item: 'coal', count: 5, from: 'vulcanus', least: 501 })).reason!, /more than the 500 coal/); // not requested before
  closed(f);
});

test('an empty item only looks; no planet, a wrong one, too large a smallest load are refused with nothing changed', async () => {
  const f = fake({ reqs: [{ name: 'coal', min: 1000, from: 'vulcanus' }] });
  const r = await shipRequest(f.h, {});
  assert.deepEqual([r.ok, r.requests, f.s.seen], [true, [{ item: 'coal', count: 1000, from: 'vulcanus', in_hub: 0, on_the_way: 0 }], []]);
  assert.match((await shipRequest(f.h, { item: 'coal', count: 5 })).reason!, /^name the planet the item comes from: nauvis, vulcanus, gleba; nothing was changed/);
  assert.match((await shipRequest(f.h, { item: 'coal', count: 5, from: 'mars' })).reason!, /^mars is no planet/);
  assert.match((await shipRequest(f.h, { item: 'coal', count: 5, from: 'vulcanus', least: 501 })).reason!, /more than the 500 coal/);
  assert.deepEqual(f.s.seen, []);
  closed(f);
});

test('from nauvis, which a new request starts with: the list of planets is closed before the check mark', async () => {
  const f = fake();
  for (const [count, least] of [[1000, 0], [1000, 200], [0, 0]]) {
    const r = await shipRequest(f.h, { item: 'coal', count, from: 'nauvis', least });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(f.reqs(), count ? [{ name: 'coal', min: 1000, from: 'nauvis', least: least || 167 }] : []);
    closed(f);
  }
  assert.equal((await shipRequest(f.h, { item: 'coal', count: 5, from: 'nauvis', least: 100 })).ok, true);
  assert.equal((await shipRequest(f.h, { item: 'coal', count: 5, from: 'gleba', move: true })).ok, true);
  assert.equal((await shipRequest(f.h, { item: 'coal', count: 5, from: 'nauvis', move: true })).ok, true); // back to the first planet of the list
  assert.deepEqual(f.reqs(), [{ name: 'coal', min: 5, from: 'nauvis' }]);
});

test('a window that takes nothing: the answer says what was seen, the second failure in a row another way, a success starts anew', async () => {
  const o = { deafCheck: true }, f = fake(o); // failures are counted by agent: one of its own
  (f.h as any).name = 'b';
  const ask = () => shipRequest(f.h, { platform: 'Ramon', item: 'coal', count: 700, from: 'gleba' });
  const first = await ask();
  assert.match(first.reason!, /^the selection window did not take coal: the search for "coal" showed 1 item in the tab items and its cell was clicked, the selection window is still open, the hub has no request of coal\. Next: call again$/);
  const second = await ask();
  assert.match(second.reason!, /no request of coal\. This failed 2 times in a row\. Next: by hand: silo_auto at the silo with on "false", launch_rocket to Ramon with this cargo, then silo_auto with on "true"$/);
  assert.match((await shipRequest(f.h, { platform: 'Ramon', item: 'coal', count: 700, from: 'mars' })).reason!, /^mars is no planet/);
  o.deafCheck = false;
  assert.equal((await ask()).ok, true);
  o.deafCheck = true;
  assert.match((await shipRequest(f.h, { platform: 'Ramon', item: 'coal', count: 800, from: 'gleba' })).reason!, /^the selection window did not take the number: .*still open, the hub requests 700 coal from gleba\. Next: call again$/);
  closed(f);
});

test('the open hub of another platform is refused with nothing changed or told of it', async () => {
  const f = fake({ opens: 'Ship', reqs: [{ name: 'coal', min: 300, from: 'gleba' }] });
  for (const o of [{ item: 'coal', count: 800, from: 'vulcanus' }, { item: 'coal', count: 0 }, {}]) {
    const r = await shipRequest(f.h, { platform: 'Ramon', ...o });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /^the hub window that opened is of Ship, not of Ramon: changed nothing there\. Next: call again/);
    assert.deepEqual([r.requests, r.hub], [undefined, undefined]);
  }
  assert.deepEqual([f.reqs(), f.s.seen], [[{ name: 'coal', min: 300, from: 'gleba' }], []]);
  closed(f);
});

test('a view that turned to another platform before the click on the hub: nothing is clicked there', async () => {
  const all = fake({ lateAfter: 1e9 });
  await shipRequest(all.h, {}); // counts the looks of a call up to its end
  let refused = 0;
  for (let n = 1; n < all.s.looks; n++) {
    const f = fake({ lateAfter: n }), r = await shipRequest(f.h, {});
    if (/^the remote view turned to another platform/.test(r.reason ?? '')) { refused++; assert.equal(f.s.hubClicks, 0); closed(f); }
  }
  assert.ok(refused > 0, 'no look right before the click');
});

test('five slots stay for magazines: silent up to 54 of 59, from 55 on the note says how many are left', async () => {
  const note = async (free: number) => {
    const f = fake({ reqs: [{ name: 'coal', min: 1, from: 'vulcanus' }] }), raw = f.h.bridge.raw.bind(f.h.bridge);
    (f.h.bridge as any).raw = async (q: any) => { const a: any = await raw(q); return a.result?.includes('"platform":"Ramon"') ? { ...a, result: a.result.replace('"free":40', `"free":${free}`) } : a; };
    return (await shipRequest(f.h, {})).note ?? '';
  };
  // One coal missing brings a ton: 10 slots.
  assert.doesNotMatch(await note(15), /magazine/);
  assert.match(await note(14), /can take 55 of 59 slots and leave 4: keep 5 free for firearm-magazine/);
  assert.match(await note(10), /can take 59 of 59 slots and leave 0: keep 5 free for firearm-magazine/);
  assert.match(await note(9), /can take 60 slots and it has 59: .*wait for ever.*no slot is left for firearm-magazine/);
});

test('a flying ship over a planet with a full hub: the note only says the request loads as room frees up', async () => {
  const note = async (free: number) => {
    const f = fake(), raw = f.h.bridge.raw.bind(f.h.bridge);
    (f.h.bridge as any).raw = async (q: any) => { const a: any = await raw(q); return a.result?.includes('"platform":"Ramon"') ? { ...a, result: a.result.replace('"free":40', `"free":${free}`) } : a; };
    return (await shipRequest(f.h, {})).note ?? '';
  };
  const full = await note(0);
  assert.match(full, /^the hub of Ramon is full: the request loads as room frees up(\. |$)/);
  assert.doesNotMatch(full, /flies|another planet|platforms|platform_go/);
  assert.doesNotMatch(await note(1), /is full/);
});

test('a window that is slow to close gets one Escape: a second would open the game menu', async () => {
  const f = fake({ slow: 5 });
  assert.equal((await shipRequest(f.h, {})).ok, true);
  assert.equal(f.s.menu, false);
  closed(f);
});

test('a list of planets that looks different is not clicked; a read that fails in the middle leaves the view', async () => {
  const f = fake({ wrongPlanets: true });
  assert.match((await shipRequest(f.h, { item: 'coal', count: 5, from: 'vulcanus' })).reason!, /the list of planets shows 4 places, not the 3 expected: chose nothing/);
  assert.deepEqual(f.reqs(), []);
  closed(f);
  const g = fake({ loseAt: 'vulcanus' });
  assert.equal((await shipRequest(g.h, { item: 'coal', count: 5, from: 'vulcanus' })).ok, false);
  closed(g);
});

test('no window, no parts of one', () => {
  const none = parseTree({ widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]] }, 1);
  assert.deepEqual([padWindow(none), requestPicker(none), originCells(none), siloBox(none)], [null, null, null, null]);
});

/** A silo window with its box. */
function silo(o: { on?: boolean; covered?: boolean; robots?: number; deaf?: boolean; far?: boolean; lose?: boolean; cargo?: Record<string, number>; trash?: Record<string, number>; /** Reads until the cargo has moved. */ late?: number; ready?: boolean } = {}) {
  const s = { cargo: o.cargo ?? {}, trash: { ...o.trash }, late: o.late ?? 0, on: o.on ?? false, open: false, clicks: 0, walked: false };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 }, closeMap: async () => ({ ok: true }),
    nearby: async () => (o.far ? [] : [{ name: 'rocket-silo', position: { x: 1, y: 2 }, reachable: s.walked }]),
    walkTo: async () => { s.walked = true; return { ok: true }; },
    openEntity: async () => { s.open = true; return { ok: true, opened: {} }; }, closeGui: async () => { s.open = false; return { ok: true }; },
    click: async (at: { x: number; y: number }) => { s.clicks++; if (!o.deaf && at.x > 795 && at.y > 364 && at.y < 377) s.on = !s.on; },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
    bridge: { raw: async (q: { op: string }) => {
      if (q.op === 'gui') return { ok: true, widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['13RocketSiloGui', 228, 164, 825, 333, 1, 0, 0], ['18LogisticGuiSection', 788, 359, 250, 50, 2, 0, 1], ['N4agui8CheckBoxE', 795, 364, 240, 13, 3, 0, 2]] };
      if (o.lose) throw new Error('lost');
      if (s.open && s.on && s.late-- <= 0) { for (const [n, k] of Object.entries(s.cargo)) s.trash[n] = (s.trash[n] ?? 0) + k; s.cargo = {}; }
      return { ok: true, result: JSON.stringify(s.open ? { x: 1, y: 2, on: s.on, asks: {}, cargo: s.cargo, trash: s.trash, covered: o.covered ?? true, robots: o.robots ?? 10, ready: o.ready } : {}) };
    } },
  };
  return { h: h as unknown as SiloHands, s };
}

test('the box is ticked and read back, left alone when it is as asked, only looked at without on; the window closes', async () => {
  const f = silo(), at = { x: 1, y: 2 };
  assert.match((await siloAuto(f.h, { at })).line!, /its box for automatic requests is off/);
  assert.equal(f.s.clicks, 0);
  assert.deepEqual([(await siloAuto(f.h, { at, on: true })).automatic, f.s.on, f.s.open], [true, true, false]);
  assert.match((await siloAuto(f.h, { at, on: true })).line!, /^nothing to change/);
  assert.equal(f.s.clicks, 1);
  assert.equal((await siloAuto(f.h, { at, on: false })).automatic, false);
  assert.match((await siloAuto(silo({ covered: false, robots: 0 }).h, { at, on: true })).next!, /^no roboport covers the silo: place one within 25 tiles of 1, 2$/);
  assert.match((await siloAuto(silo({ robots: 0 }).h, { at, on: true })).next!, /no logistic-robot/);
});

test('cargo put in by hand goes to the trash when the box is ticked: said with name and count, also when it moves a moment later', async () => {
  const at = { x: 1, y: 2 }, cargo = { 'plastic-bar': 300 };
  for (const late of [0, 2]) {
    const f = silo({ cargo, trash: { coal: 5 }, late }), r = await siloAuto(f.h, { at, on: true });
    assert.equal(r.ok, true, r.reason);
    assert.match(r.line!, /^box ticked: .*; it moved 300 plastic-bar from the rocket into the silo's trash$/);
    assert.deepEqual(r.to_trash, { 'plastic-bar': 300 });
    assert.match((await siloAuto(f.h, { at })).line!, /; in its trash: 5 coal, 300 plastic-bar$/);
  }
  const none = await siloAuto(silo().h, { at, on: true });
  assert.doesNotMatch(none.line!, /trash/);
  assert.equal(none.to_trash, undefined);
});

test('a box that does not change, no silo there and a lost read end with a reason and a closed window', async () => {
  const deaf = silo({ deaf: true }), lost = silo({ lose: true }), at = { x: 1, y: 2 };
  assert.match((await siloAuto(deaf.h, { at, on: true })).reason!, /the box did not change/);
  assert.match((await siloAuto(silo({ far: true }).h, { at })).reason!, /no rocket silo stands at 1, 2/);
  assert.equal((await siloAuto(lost.h, { at, on: true })).ok, false);
  assert.deepEqual([deaf.s.open, lost.s.open], [false, false]);
});

test('a finished rocket that fills no request: the look says so and where to ask', async () => {
  const at = { x: 1, y: 2 }, r = await siloAuto(silo({ on: true, ready: true }).h, { at });
  assert.match(r.line!, /none is being filled now, though a finished rocket stands in it$/);
  assert.match(r.next!, /^a rocket waits here when .*: ship_request with an empty item says which$/);
  assert.doesNotMatch((await siloAuto(silo({ on: true }).h, { at })).line!, /finished/);
});

test('what a silo with its box on does, in words', () => {
  const a = { x: 1, y: 2, on: true, for: 'Ramon', asks: { coal: 500 }, cargo: { coal: 120 }, covered: true, robots: 10 };
  assert.equal(autoText(a), 'the silo fills a request of Ramon by itself: 120 coal in the rocket of 500 coal, it starts when that is in');
  assert.match(autoText({ ...a, for: null }), /none is being filled now/);
  assert.equal(autoText({ ...a, on: false }), '');
});

test('a request group that a stopped platform_go left off is on again after a look or a request, and it is said; one switched off by a person stays off', async () => {
  const reqs = [{ name: 'coal', min: 300, from: 'vulcanus' }], key = async (f: ReturnType<typeof fake>) => { f.s.hub = true; const g = await readGroups(f.h); f.s.hub = false; return g!.key; };
  for (const ask of [{}, { item: 'coal', count: 1000, from: 'vulcanus' }]) {
    const f = fake({ group: false, reqs }), k = await key(f);
    recordOff(k, [0]);
    const r = await shipRequest(f.h, ask);
    assert.deepEqual([r.ok, f.box.on, f.box.clicks, leftOff(k)], [true, true, 1, []], r.reason);
    assert.match(r.note!, /^request group 1 of the hub was still off from a call of platform_go that was stopped: it is on again/);
    assert.ok(!r.requests![0].off);
  }
  const person = fake({ group: false, reqs }), r = await shipRequest(person.h, {});
  assert.deepEqual([r.requests![0].off, person.box.clicks], [true, 0]);
  const on = fake({ group: true, reqs }), k = await key(on);
  recordOff(k, [0]);
  await shipRequest(on.h, {});
  assert.deepEqual([on.box.clicks, leftOff(k)], [0, []]); // a person ticked it meanwhile
});

test('an item requested from another planet is not moved: the refusal names the request and the call; move true and the same planet pass', async () => {
  const f = fake({ reqs: [{ name: 'coal', min: 900, from: 'nauvis' }] }), ask = (o: object) => shipRequest(f.h, { item: 'coal', count: 900, from: 'vulcanus', ...o });
  const r = await ask({});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'Ramon\'s hub already requests 900 coal from nauvis, and a hub keeps one request per item: asking from vulcanus moves it, so the ship no longer keeps coal at nauvis and the landing pad there may take it. Nothing was changed. To move it anyway: ship_request {"platform":"Ramon","item":"coal","count":900,"from":"vulcanus","smallest_load":0,"move":true}');
  assert.deepEqual([f.reqs(), f.s.seen], [[{ name: 'coal', min: 900, from: 'nauvis' }], []]);
  closed(f);
  assert.equal((await ask({ from: 'nauvis', count: 800 })).ok, true);
  assert.equal(f.reqs()[0]!.from, 'nauvis');
  assert.equal((await ask({ move: true })).ok, true);
  assert.equal(f.reqs()[0]!.from, 'vulcanus');
});
