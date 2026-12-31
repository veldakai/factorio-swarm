// Unit tests: the pure parts of the research screen and recipe picker hands (layout maths, search text, cell order).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RESEARCH_LAYOUTS, resultPoint, searchText, queueCross, QUEUE_MAX, queuePoint, startResearchAll, judgePacks } from '../../src/research.ts';
import type { Player } from '../../src/player.ts';
import { Looks, SEEN_TICKS } from '../../src/looks.ts';
import { forgetEntity } from '../../../agent/src/known.ts';
import { researchDuty } from '../../../agent/src/research-duty.ts';
import { Board } from '../../../agent/src/board.ts';
import { teamPacks } from '../../../agent/src/run.ts';
import { defaultTools, rememberingFed, validateInput } from '../../../agent/src/tools.ts';
import { fakeHands } from '../../../agent/test/unit/helpers.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PICKER_LAYOUTS, cellPoint, cellOrder, pickerShift, shiftOrder, searchPoint, gridExtra } from '../../src/recipes.ts';

test('search text is the name as the screen writes it', () => {
  assert.equal(searchText('automation'), 'automation');
  assert.equal(searchText('electric-mining-drill'), 'electric mining drill');
});

test('research result cells: first cell, end of the first row, start of the second row', () => {
  const l = RESEARCH_LAYOUTS['1280x720@1.25'];
  assert.deepEqual(resultPoint(l, 0), l.firstResult);
  assert.deepEqual(resultPoint(l, 6), { x: l.firstResult.x + 6 * l.cell.w, y: l.firstResult.y });
  assert.deepEqual(resultPoint(l, 7), { x: l.firstResult.x, y: l.firstResult.y + l.cell.h });
});

test('recipe picker cells step 25 points, ten to a row', () => {
  const l = PICKER_LAYOUTS['1280x720@1.25'];
  assert.deepEqual(cellPoint(l, 0), l.firstCell);
  assert.deepEqual(cellPoint(l, 9), { x: l.firstCell.x + 225, y: l.firstCell.y });
  assert.deepEqual(cellPoint(l, 10), { x: l.firstCell.x, y: l.firstCell.y + 25 });
});

test('cell order tries the predicted cell first, then the rest, at most max, never outside the matches', () => {
  assert.deepEqual(cellOrder(0, 1), [0]);
  assert.deepEqual(cellOrder(2, 5), [2, 0, 1, 3]);
  assert.deepEqual(cellOrder(2, 5, 2), [2, 0]);
  assert.deepEqual(cellOrder(4, 5), [4, 0, 1, 2]); // exactly the last match
  assert.deepEqual(cellOrder(5, 5), [4, 0, 1, 2]); // one past the last is clamped
  assert.deepEqual(cellOrder(-1, 3), [0, 1, 2]);
  assert.deepEqual(cellOrder(0, 0), [0]); // no match known: one blind try
});

test('queue crosses: the current research is drawn apart, the others step 45 points to the seventh at x = 321', () => {
  const l = RESEARCH_LAYOUTS['1280x720@1.25'];
  assert.equal(QUEUE_MAX, 7);
  assert.deepEqual(queueCross(l, 0), { x: 44, y: 86 });
  assert.deepEqual(queueCross(l, 1), { x: 96, y: 86 });
  assert.deepEqual(queueCross(l, 6), { x: 321, y: 86 });
});

test('recipe picker height: the dialog moves half a cell per grid row fewer and half a tab row per extra tab row', () => {
  const l = PICKER_LAYOUTS['1280x720@1.25'];
  assert.equal(pickerShift(l, 4, 4), 0); // the measured one
  assert.equal(pickerShift(l, 3, 4), 12.5); // measured: search box at 258 instead of 246
  assert.equal(pickerShift(l, 7, 5), -37.5); // measured: search box at 208 with 7 grid rows and five tabs (one row)
  assert.equal(pickerShift(l, 9, 5, true), -85.5); // measured: search box at 160 with 9 rows, five tabs and the quality bar
  assert.equal(pickerShift(l, 4, 6), -23); // a sixth tab would wrap (a guess, no machine has that many groups)
  assert.deepEqual([gridExtra(l, 4), gridExtra(l, 5), gridExtra(l, 6), gridExtra(l, 11)], [0, 0, 46, 92]);
  assert.deepEqual(searchPoint(l, 12.5), { x: 705, y: 258.5 });
  assert.deepEqual(cellPoint(l, 0, 12.5), { x: 527, y: 334.5 });
  assert.deepEqual(shiftOrder(10, 12.5, 5), [10, 22.5, -2.5, 35, -15]);
});

test('queue cell centres from the measured table', () => {
  const l = RESEARCH_LAYOUTS['1280x720@1.25'];
  assert.deepEqual(queuePoint(l, 0), { x: 32.5, y: 61 });
  assert.deepEqual(queuePoint(l, 1), { x: 84.5, y: 61 });
});

/** The research screen of the measured table with a force behind it: clicks and drags change the queue as the game does. */
function fakeScreen(pre: Record<string, string[]>, start: string[] = [], opts: { packs?: Record<string, string[]>; onStart?: (queue: string[]) => void; /** Technologies with endless levels: the screen lists them without the number. */ endless?: string[] } = {}) {
  const queue = [...start];
  const l = RESEARCH_LAYOUTS['1280x720@1.25']!;
  let open = false, typed = '', selected = '', held = -1, mouse = { x: 0, y: 0 };
  const at = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 3;
  const way = (n: string, out: string[] = []): string[] => { for (const q of pre[n]!) way(q, out); if (!out.includes(n)) out.push(n); return out; };
  const shown = (n: string) => (opts.endless?.includes(n) ? n.replace(/-\d+$/, '') : n).replace(/-/g, ' ');
  const hits = () => Object.keys(pre).filter((n) => shown(n).includes(typed));
  const answer = (code: string) => {
    const a = JSON.parse(/json_to_table\(\[==\[(.*?)\]==\]\)/.exec(code)![1]!);
    const state = { current: queue[0] ? { name: queue[0], progress: 0 } : undefined, queue: [...queue] };
    if (!code.includes('candidates')) return state;
    if (!pre[a.name]) return { known: false, ...state };
    return { known: true, researched: false, enabled: true, trigger: '\0', candidates: hits().length || 1, typed: opts.endless?.includes(a.name) ? a.text.replace(/ \d+$/, '') : a.text, chain: way(a.name).map((name) => ({ name, enabled: true, packs: opts.packs?.[name] })), ...state };
  };
  const p = {
    name: 'x', window: { w: 1280, h: 720, pxPerPt: 2 },
    bridge: { raw: async (c: { op: string; code?: string }) => (c.op === 'lua' ? { ok: true, result: JSON.stringify(answer(c.code!)) } : { ok: false, error: 'unknown op' }) },
    self: async () => ({ scale: 1.25, render_mode: 'game', cursor: null, selected: open ? null : 'tree' }),
    view: async () => ({ render_mode: 'game' }), nearby: async () => [{ type: 'tree', position: { x: 0, y: 0 } }], toScreen: () => ({ x: 640, y: 360 }),
    clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), releaseAll: async () => {},
    tap: async (c: string) => { open = c === 'open-technology-gui' ? !open : false; },
    type: async (t: string) => { typed = t; },
    moveMouse: async (q: { x: number; y: number }) => { mouse = q; },
    seq: async ([s]: { down: boolean }[]) => {
      const k = [0, 1, 2, 3, 4, 5, 6].find((i) => at(queuePoint(l, i), mouse)) ?? -1;
      if (s!.down) held = k;
      else if (held >= 0 && k >= 0) {
        const next = [...queue];
        next.splice(k, 0, next.splice(held, 1)[0]!);
        if (next.every((n, i) => pre[n]!.every((q) => next.indexOf(q) < i))) queue.splice(0, queue.length, ...next); // the game refuses a move ahead of a prerequisite
        held = -1;
      }
    },
    click: async (q: { x: number; y: number }) => {
      const r = [0, 1, 2, 3, 4, 5].find((i) => at(resultPoint(l, i), q));
      const cross = [0, 1, 2, 3, 4, 5, 6].find((i) => at(queueCross(l, i), q));
      if (r !== undefined) selected = hits()[r] ?? '';
      else if (at(l.start, q) && selected && queue.length < QUEUE_MAX && pre[selected]!.every((n) => queue.includes(n))) { queue.push(selected); opts.onStart?.(queue); }
      else if (cross !== undefined) queue.splice(cross, 1);
    },
    until: async <T>(read: () => Promise<T>, ok: (v: T) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  } as unknown as Player;
  return { p, queue };
}

// The screen's waits take no time here: each moves the clock instead of sleeping.
const realTimeout = globalThis.setTimeout, realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
globalThis.setTimeout = ((f: () => void, ms = 0) => { skew += ms; return realTimeout(f, 0); }) as typeof setTimeout;

const SILO = { alpha: [], bravo: ['alpha'], carol: ['bravo'], delta: ['carol'], laser: [], inserter: [], lamp: [], radar: [], wall: [], gate: [], turret: [], rail: [] };

test('a far technology brings what it needs, in order, in one call', async () => {
  const f = fakeScreen(SILO, ['laser']);
  const r = await startResearchAll(f.p, ['delta']);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['laser', 'alpha', 'bravo', 'carol', 'delta']);
  assert.deepEqual(r.queued, ['alpha', 'bravo', 'carol', 'delta']);
});

test('prerequisites that stand in the queue or are named earlier count; named twice over is queued once', async () => {
  const f = fakeScreen(SILO, ['alpha']);
  const r = await startResearchAll(f.p, ['bravo', 'carol']);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['alpha', 'bravo', 'carol']);
});

test('first: the named technology and what it needs are dragged ahead of the others, also when one of them was queued', async () => {
  const f = fakeScreen(SILO, ['laser', 'inserter', 'alpha']);
  const r = await startResearchAll(f.p, ['bravo'], { first: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['alpha', 'bravo', 'laser', 'inserter']);
  assert.deepEqual(r.queue, f.queue);
});

test('nine steps on an empty queue: the seven first are queued, the two left are named', async () => {
  const names = Array.from({ length: 9 }, (_, i) => 'step' + 'abcdefghi'[i]);
  const f = fakeScreen(Object.fromEntries(names.map((n, i) => [n, i ? [names[i - 1]!] : []])));
  const r = await startResearchAll(f.p, [names[8]!]);
  assert.ok(!r.ok && r.reason === 'research queue is full (7), did not fit: steph, stepi', JSON.stringify(r));
  assert.deepEqual(f.queue, names.slice(0, 7));
});

test('a restart with no remembered packs and an empty production window refuses no red-science technology', async () => {
  const f = fakeScreen({ lamp: [] }, [], { packs: { lamp: ['automation-science-pack'] } });
  const looks = looksOver(f, () => []);
  const r = await looks.startResearch(['lamp']);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['lamp']);
});

test('a technology with endless levels is searched without its number, which the screen does not list', async () => {
  const f = fakeScreen({ 'mining-productivity-3': [] }, [], { endless: ['mining-productivity-3'] });
  const r = await startResearchAll(f.p, ['mining-productivity-3']);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['mining-productivity-3']);
});

test('first on a full queue: the last entries that are not on the way go out and are named', async () => {
  const six = ['laser', 'inserter', 'lamp', 'radar', 'wall', 'gate'];
  const f = fakeScreen(SILO, [...six, 'turret']);
  const r = await startResearchAll(f.p, ['bravo'], { first: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.removed, ['turret', 'gate']);
  assert.deepEqual(f.queue, ['alpha', 'bravo', 'laser', 'inserter', 'lamp', 'radar', 'wall']);
  // the last entry is on the way: it stays, the one before it goes
  const g = fakeScreen(SILO, [...six, 'alpha']);
  const s = await startResearchAll(g.p, ['bravo'], { first: true });
  assert.ok(s.ok, JSON.stringify(s));
  assert.deepEqual(s.removed, ['gate']);
  assert.deepEqual(g.queue, ['alpha', 'bravo', 'laser', 'inserter', 'lamp', 'radar', 'wall']);
});

test('first with after: behind what a human ordered, wherever that stands; what is ahead already stays, and an ordered one is not taken out of a full queue', async () => {
  const f = fakeScreen(SILO, ['laser', 'inserter', 'lamp', 'radar']);
  const r = await startResearchAll(f.p, ['wall'], { first: true, after: ['inserter', 'gate'] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['laser', 'inserter', 'wall', 'lamp', 'radar']);
  const s = await startResearchAll(f.p, ['laser'], { first: true, after: ['inserter'] });
  assert.ok(s.ok, JSON.stringify(s));
  assert.deepEqual(f.queue, ['laser', 'inserter', 'wall', 'lamp', 'radar']);
  const g = fakeScreen(SILO, ['laser', 'inserter', 'lamp', 'radar', 'wall', 'gate', 'turret']);
  const t = await startResearchAll(g.p, ['rail'], { first: true, after: ['turret'] });
  assert.ok(t.ok, JSON.stringify(t));
  assert.deepEqual(t.removed, ['gate']);
  assert.deepEqual(g.queue, ['laser', 'inserter', 'lamp', 'radar', 'wall', 'turret', 'rail']);
});

test('first with keep on a full queue: an ordered one and what it needs are not taken out; when all are kept nothing is', async () => {
  const start = ['laser', 'inserter', 'lamp', 'radar', 'wall', 'alpha', 'bravo'], f = fakeScreen(SILO, start);
  const r = await startResearchAll(f.p, ['rail'], { first: true, keep: ['bravo', 'delta'] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.removed, ['wall']);
  assert.deepEqual(f.queue, ['rail', 'laser', 'inserter', 'lamp', 'radar', 'alpha', 'bravo']);
  const g = fakeScreen(SILO, start), s = await startResearchAll(g.p, ['rail'], { first: true, keep: start });
  assert.ok(!s.ok && /queue is full/.test(s.reason), JSON.stringify(s));
  assert.deepEqual(g.queue, start);
});

test('first with behind: the one that waits stands second, whatever packs it needs', async () => {
  const f = fakeScreen(SILO, ['laser', 'inserter', 'lamp', 'radar'], { packs: { radar: ['red'], inserter: ['red', 'production'] } });
  const r = await startResearchAll(f.p, ['radar'], { first: true, behind: 'inserter', made: async () => ({ ok: true as const, packs: new Set(['red']) }) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['radar', 'inserter', 'laser', 'lamp']);
  assert.deepEqual(r.packs, { radar: ['red'] });
});

test('a full queue: of a chain that does not fit, the first steps are queued and without first nothing is pushed out', async () => {
  const six = ['laser', 'inserter', 'lamp', 'radar', 'wall', 'gate'];
  const f = fakeScreen(SILO, six);
  const r = await startResearchAll(f.p, ['carol']);
  assert.ok(!r.ok && r.reason === 'research queue is full (7), did not fit: bravo, carol', JSON.stringify(r));
  assert.deepEqual(f.queue, [...six, 'alpha']);
});

test('a pack nobody makes anywhere on the way: the whole chain is refused, other names are still queued', async () => {
  const packs = { alpha: ['red'], bravo: ['red'], carol: ['red', 'military'], delta: ['red'], laser: ['military'] };
  const made = async () => ({ ok: true as const, packs: new Set(['red']) });
  const f = fakeScreen(SILO, ['inserter'], { packs });
  const r = await startResearchAll(f.p, ['delta'], { first: true, made });
  assert.ok(!r.ok && r.reason === 'not queued: carol needs military, which nobody makes (none seen made or used in the last hour, and too few in the chests and labs the team has seen); an agent on the planet with the labs can try, or open a lab that holds it with open_entity and call again', JSON.stringify(r));
  assert.deepEqual(f.queue, ['inserter']);
  const s = await startResearchAll(f.p, ['laser'], { first: true, made });
  assert.ok(!s.ok && s.reason === 'not queued: laser needs military, which nobody makes (none seen made or used in the last hour, and too few in the chests and labs the team has seen); an agent on the planet with the labs can try, or open a lab that holds it with open_entity and call again', JSON.stringify(s));
  assert.deepEqual(f.queue, ['inserter']);
  const t = await startResearchAll(f.p, ['delta', 'bravo'], { first: true, made });
  assert.ok(!t.ok);
  assert.deepEqual(f.queue, ['alpha', 'bravo', 'inserter']);
});

/** The real Looks over the fake screen; its production window shows, per frame, what `shown` says now. */
function looksOver(f: ReturnType<typeof fakeScreen>, shown: (frame: '10m' | '1h') => string[]) {
  const looks = new Looks(f.p);
  Object.assign(looks, {
    clock: async () => ({ tick: 1000, wall: 0 }),
    production: async (frame: '10m' | '1h') => ({ ok: true, value: { frame, rows: shown(frame).map((item) => ({ item, produced: 0, consumed: 1 })) } }),
  });
  return looks;
}
const RED = 'automation-science-pack';

test('labs idle for 30 minutes and an empty queue: the next affordable technology is queued with at most 2 model calls', async () => {
  const f = fakeScreen({ lamp: [] }, [], { packs: { lamp: [RED] } });
  const looks = looksOver(f, (frame) => (frame === '1h' ? [RED] : []));
  let t = 0, calls = 0;
  const duty = researchDuty({
    now: () => t, glance: async () => (f.queue[0] ? { name: f.queue[0], progress: 0 } : null), goals: async () => [],
    view: async () => ({ current: null, queue: [...f.queue], by_action: [], researched: [], available: [{ name: 'lamp', units: 1, seconds: 1, packs: { [RED]: 1 }, progress: 0 }] }),
    packs: async () => { const r = await looks.availablePacks(); return r.ok ? [...r.packs] : undefined; },
  });
  for (let i = 0; i < 40 && !f.queue.length; i++, t += 90_000) {
    if (!(await duty.job())) continue;
    calls++;
    await looks.startResearch(['lamp']); // the model does what the job says
  }
  assert.deepEqual(f.queue, ['lamp']);
  assert.ok(calls <= 2, `${calls} model calls`);
});

test('a pack seen made earlier, or held by a looked-at lab, is available when the window shows none', async () => {
  const f = fakeScreen({ lamp: [], laser: [] }, [], { packs: { lamp: [RED], laser: ['military-science-pack'] } });
  let shown = [RED];
  const looks = looksOver(f, () => shown);
  await looks.availablePacks();
  shown = [];
  looks.memory.remember('at', 'lab', { type: 'lab', contents: [{ name: 'military-science-pack', count: 3 }] }, { tick: 1, wall: 0 });
  const r = await looks.startResearch(['lamp', 'laser']);
  assert.ok(r.ok, JSON.stringify(r));
});

test('a pack only in a lab a teammate saw is accepted (space science made on a platform); a pack nowhere is refused', async () => {
  const SPACE = 'space-science-pack';
  const f = fakeScreen({ thruster: [], laser: [] }, [], { packs: { thruster: [SPACE], laser: ['military-science-pack'] } });
  const looks = looksOver(f, () => [RED]);
  looks.labPacks = async () => [SPACE];
  const r = await looks.startResearch(['thruster', 'laser']);
  assert.ok(!r.ok && r.reason === 'laser: not queued: laser needs military-science-pack, which nobody makes (none seen made or used in the last hour, and too few in the chests and labs the team has seen); an agent on the planet with the labs can try, or open a lab that holds it with open_entity and call again', JSON.stringify(r));
  assert.deepEqual(f.queue, ['thruster']);
});

const SPACE_PACK = 'space-science-pack';
const LAB = { name: 'lab', type: 'lab', position: { x: 3, y: 3 }, status: 'working' };
const WINDOW = { ...LAB, inventories: { input: { size: 7, items: [{ slot: 1, name: SPACE_PACK, count: 58 }] } } };
const openLab = (hands: unknown) => defaultTools().get('open_entity')!.run(hands as never, { name: 'lab', x: 3, y: 3 });

test('a lab one agent opened lets a teammate start the research', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labs-'));
  try {
    const board = new Board(dir);
    const a = fakeHands({ openEntity: async () => ({ ok: true, opened: WINDOW }), opened: async () => WINDOW, self: async () => ({ tick: 900 }) });
    (a.hands.looks as Pick<Looks, 'labPacks'>).labPacks = async () => Object.keys((await teamPacks({ agent: 'a', memory: a.memory, tick: 900, team: board, labsOnly: true })).packs);
    await openLab(a.hands);
    const f = fakeScreen({ thruster: [] }, [], { packs: { thruster: [SPACE_PACK] } });
    const b = looksOver(f, () => [RED]);
    b.labPacks = async () => Object.keys((await teamPacks({ agent: 'b', memory: b.memory, tick: 1000, team: board, labsOnly: true })).packs);
    const r = await b.startResearch(['thruster']);
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(f.queue, ['thruster']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('open a lab, hover it: its packs still count, with the age of the window', async () => {
  const f = fakeScreen({ thruster: [] }, [], { packs: { thruster: [SPACE_PACK] } });
  const looks = looksOver(f, () => [RED]);
  const { hands } = fakeHands({ openEntity: async () => ({ ok: true, opened: WINDOW }), opened: async () => WINDOW, self: async () => ({ tick: 500 }) });
  Object.assign(hands, { looks });
  looks.labPacks = async () => Object.keys((await teamPacks({ agent: 'a', memory: looks.memory, tick: 1000, labsOnly: true })).packs);
  await openLab(hands);
  const hovering = new Looks({ ...f.p, hover: async () => ({ ok: true }), bridge: { raw: async (c: { code?: string }) => ({ ok: true, result: c.code!.includes('health') ? JSON.stringify({ ...LAB, health: { now: 150, max: 150 } }) : '1000' }) } } as unknown as Player, looks.memory);
  Object.assign(hovering, { clock: async () => ({ tick: 1000, wall: 0 }) });
  const h = await hovering.at({ name: 'lab', position: LAB.position }, { refresh: true });
  assert.ok(h.ok && !h.value.contents, JSON.stringify(h));
  assert.equal(looks.memory.recall('lab', 'lab@3,3', { tick: 1000, wall: 0 })?.tick, 500);
  const r = await looks.startResearch(['thruster']);
  assert.ok(r.ok, JSON.stringify(r));
});

/** One agent over the real Looks: its lab windows and hovers at chosen ticks, its own record of labs (no board). */
function labAgent() {
  const f = fakeScreen({ thruster: [] }, [], { packs: { thruster: [SPACE_PACK] } });
  const looks = looksOver(f, () => [RED]);
  let tick = 500, win: unknown = WINDOW;
  const { hands } = fakeHands({ openEntity: async () => ({ ok: true, opened: win }), opened: async () => win, self: async () => ({ tick }) });
  Object.assign(hands, { looks });
  Object.assign(looks, { clock: async () => ({ tick, wall: 0 }) });
  looks.labPacks = async () => Object.keys((await teamPacks({ agent: 'a', memory: looks.memory, tick, labsOnly: true })).packs);
  const hoverer = new Looks({ ...f.p, hover: async () => ({ ok: true }), bridge: { raw: async (c: { code?: string }) => ({ ok: true, result: c.code!.includes('health') ? JSON.stringify({ ...LAB, health: { now: 150, max: 150 } }) : String(tick) }) } } as unknown as Player, looks.memory);
  Object.assign(hoverer, { clock: async () => ({ tick, wall: 0 }) });
  return {
    looks,
    open: async (at: number, contents = true) => { tick = at; win = contents ? WINDOW : { ...LAB, inventories: {} }; await openLab(hands); },
    hover: async (at: number) => { tick = at; assert.ok((await hoverer.at({ name: 'lab', position: LAB.position }, { refresh: true })).ok); },
    has: async (at: number) => { tick = at; const r = await looks.availablePacks(); assert.ok(r.ok); return r.packs.has(SPACE_PACK); },
  };
}

test('a lab opened, hovered, then seen empty: its packs do not count, also once that view is invalidated', async () => {
  const a = labAgent();
  await a.open(500);
  await a.hover(600);
  assert.equal(await a.has(650), true);
  await a.open(700, false);
  assert.equal(await a.has(750), false);
  a.looks.memory.invalidate('at');
  assert.equal(await a.has(800), false);
});

test('a lab sighting counts for 30 minutes, not after, also when it was asked about while fresh', async () => {
  const a = labAgent();
  await a.open(500);
  await a.hover(600);
  assert.equal(await a.has(500 + SEEN_TICKS), true);
  assert.equal(await a.has(501 + SEEN_TICKS), false);
});

test('a mined lab does not count', async () => {
  const a = labAgent();
  await a.open(500);
  await a.hover(600);
  forgetEntity(a.looks.memory, 'lab', LAB.position);
  assert.equal(await a.has(700), false);
});

test("a team record of labs that cannot be read is said, not taken as no packs", async () => {
  const f = fakeScreen({ lamp: [] }, [], { packs: { lamp: [RED] } });
  const looks = looksOver(f, () => [RED]);
  looks.labPacks = async () => { throw new Error('locked'); };
  const r = await looks.startResearch(['lamp']);
  assert.ok(!r.ok && /record of labs could not be read: locked/.test(r.reason), JSON.stringify(r));
  assert.deepEqual(f.queue, []);
});

test('a simulated hour in which everything left needs missing packs makes at most 12 model calls', async () => {
  let t = 0, calls = 0;
  const duty = researchDuty({
    now: () => t, glance: async () => null, goals: async () => [], packs: async () => [RED],
    view: async () => ({ current: null, queue: [], by_action: [], researched: [], available: [{ name: 'laser', units: 1, seconds: 1, packs: { 'military-science-pack': 1, 'space-science-pack': 1 }, progress: 0 }] }),
  });
  for (; t < 3_600_000; t += 5_000) if (await duty.job()) calls++;
  assert.ok(calls <= 12, `${calls} model calls`);
});

test('a full queue of 7 is untouched by a refused chain with first (automation-3 without production science)', async () => {
  const full = ['laser', 'inserter', 'lamp', 'radar', 'wall', 'gate', 'automation-2'];
  const pre = { ...SILO, 'automation-2': [], 'production-science-pack': [], 'automation-3': ['production-science-pack'] };
  const f = fakeScreen(pre, full, { packs: { 'automation-3': ['production-science-pack'] } });
  const r = await startResearchAll(f.p, ['automation-3'], { first: true, made: async () => ({ ok: true, packs: new Set([RED]) }) });
  assert.ok(!r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, full);
});

test('a technology standing in a full queue still moves forward (mining-productivity-2)', async () => {
  const full = ['laser', 'inserter', 'lamp', 'radar', 'wall', 'gate', 'mining-productivity-2'];
  const f = fakeScreen({ ...SILO, 'mining-productivity-2': [] }, full);
  const r = await startResearchAll(f.p, ['mining-productivity-2'], { first: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['mining-productivity-2', ...full.slice(0, 6)]);
});

test('what a teammate queued at the same moment stays; the wrong click is taken out', async () => {
  let once = true;
  const f = fakeScreen({ engine: [], 'electric-engine': [], lamp: [] }, [], { onStart: (q) => { if (once) { once = false; q.push('lamp'); } } });
  const r = await startResearchAll(f.p, ['electric-engine'], { search: 'engine' });
  assert.deepEqual(f.queue, ['lamp', 'electric-engine'], JSON.stringify(r));
});

const EM = 'electromagnetic-science-pack', UTIL = 'utility-science-pack';
/** Looks whose production window shows red only, with what is known of the planet with the labs. */
function suppliedBy(f: ReturnType<typeof fakeScreen>, stock: Record<string, number>) {
  const looks = looksOver(f, () => [RED]);
  looks.labSupply = async () => ({ away: false, stock, inLabs: [RED], labsSeen: true, askers: [{ name: 'requester-chest', x: 5, y: 6, asks: [RED, UTIL] }] });
  return looks;
}

test('packs only in the network by the labs: queued, the answer names the lab chest and chest_request, running research stays first', async () => {
  const f = fakeScreen({ lamp: [], scrap: [] }, ['lamp'], { packs: { lamp: [RED], scrap: [EM] } });
  const r = await suppliedBy(f, { [EM]: 1018 }).startResearch(['scrap'], { first: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['lamp', 'scrap']);
  assert.match(r.notes!.join(' | '), /no lab seen holds one.*requester-chest at 5,6.*chest_request.*electromagnetic-science-pack.*not moved ahead/);
});

test('packs the lab chests ask for: queued first, nothing to add', async () => {
  const f = fakeScreen({ lamp: [], laser: [] }, ['lamp'], { packs: { lamp: [RED], laser: [UTIL] } });
  const r = await suppliedBy(f, { [UTIL]: 1700 }).startResearch(['laser'], { first: true });
  assert.ok(r.ok && !r.notes, JSON.stringify(r));
  assert.deepEqual(f.queue, ['laser', 'lamp']);
});

test('no lab looked at lately: stocked packs do not go ahead of the running research, and the answer says why', async () => {
  const f = fakeScreen({ lamp: [], laser: [] }, ['lamp'], { packs: { lamp: [RED], laser: [UTIL] } });
  const looks = suppliedBy(f, { [UTIL]: 1700 });
  const of = looks.labSupply!;
  looks.labSupply = async (p) => ({ ...(await of(p)), inLabs: [], labsSeen: false });
  const r = await looks.startResearch(['laser'], { first: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['lamp', 'laser']);
  assert.match(r.notes!.join(' | '), /no lab was looked at lately.*not moved ahead/);
});

test('too little stock and nobody makes it: the refusal does not say both', async () => {
  const f = fakeScreen({ scrap: [] }, [], { packs: { scrap: [EM] } });
  const r = await suppliedBy(f, { [EM]: 20 }).startResearch(['scrap']);
  assert.ok(!r.ok && /scrap needs electromagnetic-science-pack, and too little of it is at hand: the team saw only 20 /.test(r.reason) && !/nobody makes/.test(r.reason), JSON.stringify(r));
});

test('a pack nobody has or makes is still refused', async () => {
  const f = fakeScreen({ scrap: [] }, [], { packs: { scrap: [EM] } });
  const r = await suppliedBy(f, {}).startResearch(['scrap']);
  assert.ok(!r.ok && /scrap needs electromagnetic-science-pack, which nobody makes/.test(r.reason), JSON.stringify(r));
  assert.deepEqual(f.queue, []);
});

for (const [where, away] of [['on Nauvis', false], ['on another planet', true]] as const) {
  /** No lab on record: research with first, with what is known of the labs' planet, or without it (as main). */
  async function ahead(pack: string, window: string[], stock: Record<string, number>, supply = true) {
    const f = fakeScreen({ lamp: [], laser: [] }, ['lamp'], { packs: { lamp: [RED], laser: [pack] } });
    const looks = looksOver(f, () => window);
    if (supply) looks.labSupply = async () => ({ away, stock, inLabs: [], labsSeen: false, askers: [] });
    const r = await looks.startResearch(['laser'], { first: true });
    assert.ok(r.ok, JSON.stringify(r));
    return { queue: f.queue, notes: r.notes?.join(' | ') ?? '' };
  }

  test(`no lab seen, ${where}: a known red pack with 500 stocked goes first, as on main`, async () => {
    const r = await ahead(RED, [RED], { [RED]: 500 });
    assert.deepEqual([r.queue, r.notes], [['laser', 'lamp'], '']);
    assert.deepEqual((await ahead(RED, [RED], {}, false)).queue, r.queue);
  });

  test(`no lab seen, ${where}: an unknown stocked pack stays behind with the note`, async () => {
    const r = await ahead(UTIL, [RED], { [UTIL]: 700 });
    assert.deepEqual(r.queue, ['lamp', 'laser']);
    assert.match(r.notes, /no lab was looked at lately.*not moved ahead/);
  });

  test(`no lab seen and no pack known, ${where}: the stock refuses and holds back nothing main moves ahead`, async () => {
    for (const pack of [RED, UTIL]) {
      const r = await ahead(pack, [], { [RED]: 700 });
      assert.deepEqual(r.queue, ['laser', 'lamp'], r.notes);
      assert.deepEqual((await ahead(pack, [], {}, false)).queue, r.queue);
    }
  });
}

const AGRI = 'agricultural-science-pack';
const AGRI_PACKS = { carol: [AGRI] };
/** carol needs agricultural packs: none made, only in `inLabs`. */
const bySupply = (inLabs: string[]) => async (_p: unknown, needs: string[]) => ({ ok: true as const, ...judgePacks(new Set(inLabs), needs, { away: false, stock: {}, inLabs, labsSeen: true, askers: [{ name: 'requester-chest', x: 0, y: 0, asks: [] }] }) });

test('packs fed into a lab are on its record, and first then puts the research at the head', async () => {
  const memory = new Map<string, { value: unknown }>();
  const h = { self: async () => ({ tick: 100 }), looks: { memory: { recall: (k: string, key: string) => memory.get(`${k} ${key}`), remember: (k: string, key: string, value: unknown) => memory.set(`${k} ${key}`, { value }) } } };
  const feed = rememberingFed({ name: 'feed_lab', run: async () => ({ ok: true, moved: 10 }) } as never);
  await feed.run(h as never, { name: 'lab', x: 50.5, y: 122.5, pack: AGRI });
  const seen = [...memory].filter(([k]) => k.startsWith('lab ')).flatMap(([, f]) => (f.value as { contents: { name: string }[] }).contents.map((c) => c.name));
  assert.deepEqual(seen, [AGRI]);
  const f = fakeScreen(SILO, ['laser', 'carol'].slice(0, 1), { packs: AGRI_PACKS });
  const r = await startResearchAll(f.p, ['carol'], { first: true, made: bySupply(seen) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['alpha', 'bravo', 'carol', 'laser']);
});

test('first on a full queue moves a name that stands in it to the head, and takes nothing out', async () => {
  const f = fakeScreen(SILO, ['laser', 'lamp', 'radar', 'wall', 'gate', 'turret', 'rail']);
  const r = await startResearchAll(f.p, ['turret'], { first: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(f.queue, ['turret', 'laser', 'lamp', 'radar', 'wall', 'gate', 'rail']);
  assert.equal(r.removed, undefined);
});

test('remove takes the named entry out of the queue, and says so of one that is not in it', async () => {
  const f = fakeScreen(SILO, ['laser', 'lamp', 'radar']);
  const r = await startResearchAll(f.p, [], { remove: ['laser'] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([f.queue, r.removed], [['lamp', 'radar'], ['laser']]);
  const gone = await startResearchAll(f.p, [], { remove: ['wall'] });
  assert.equal(gone.ok, false);
  assert.equal(!gone.ok && gone.reason, 'wall is not in the research queue');
  assert.deepEqual(f.queue, ['lamp', 'radar']);
});

test('start_research: remove is optional and reaches the screen', async () => {
  const tool = defaultTools().get('start_research')!;
  assert.equal(validateInput(tool.input_schema, { names: ['lamp'], first: false }), null);
  const calls: unknown[][] = [];
  const h = { looks: { changed: () => {}, startResearch: async (...a: unknown[]) => { calls.push(a); return { ok: true }; } } };
  await tool.run(h as never, { names: [], first: false, remove: ['laser'] });
  await tool.run(h as never, { names: ['lamp'], first: false, remove: [] });
  assert.deepEqual(calls, [[[], { remove: ['laser'] }], [['lamp']]]);
});

test('a pack no lab holds and nobody makes: the research is not moved ahead', async () => {
  const f = fakeScreen(SILO, ['laser', 'alpha', 'bravo', 'carol'], { packs: AGRI_PACKS });
  const r = await startResearchAll(f.p, ['carol'], { first: true, made: async (_p, needs) => ({ ok: true, ...judgePacks(new Set(['automation-science-pack']), needs, { away: false, stock: {}, inLabs: [], labsSeen: true, askers: [] }) }) });
  assert.equal(r.ok, false);
  assert.deepEqual(f.queue, ['laser', 'alpha', 'bravo', 'carol']);
});
