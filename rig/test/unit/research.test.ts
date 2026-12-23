// Unit tests: the pure parts of the research screen and recipe picker hands (layout maths, search text, cell order).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RESEARCH_LAYOUTS, resultPoint, searchText, queueCross, QUEUE_MAX, queuePoint, startResearchAll } from '../../src/research.ts';
import type { Player } from '../../src/player.ts';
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
function fakeScreen(pre: Record<string, string[]>, start: string[] = [], opts: { packs?: Record<string, string[]>; onStart?: (queue: string[]) => void } = {}) {
  const queue = [...start];
  const l = RESEARCH_LAYOUTS['1280x720@1.25']!;
  let open = false, typed = '', selected = '', held = -1, mouse = { x: 0, y: 0 };
  const at = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 3;
  const way = (n: string, out: string[] = []): string[] => { for (const q of pre[n]!) way(q, out); if (!out.includes(n)) out.push(n); return out; };
  const hits = () => Object.keys(pre).filter((n) => n.replace(/-/g, ' ').includes(typed));
  const answer = (code: string) => {
    const a = JSON.parse(/json_to_table\(\[==\[(.*?)\]==\]\)/.exec(code)![1]!);
    const state = { current: queue[0] ? { name: queue[0], progress: 0 } : undefined, queue: [...queue] };
    if (!code.includes('candidates')) return state;
    if (!pre[a.name]) return { known: false, ...state };
    return { known: true, researched: false, enabled: true, trigger: '\0', candidates: hits().length || 1, chain: way(a.name).map((name) => ({ name, enabled: true, packs: opts.packs?.[name] })), ...state };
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

test('a full queue: what did not fit is named; with first the last others make room and are named', async () => {
  const six = ['laser', 'inserter', 'lamp', 'radar', 'wall', 'gate'];
  const f = fakeScreen(SILO, six);
  const r = await startResearchAll(f.p, ['carol']);
  assert.ok(!r.ok && r.reason === 'research queue is full (7), did not fit: bravo, carol', JSON.stringify(r));
  assert.deepEqual(f.queue, [...six, 'alpha']);
  const g = fakeScreen(SILO, [...six, 'turret']);
  const s = await startResearchAll(g.p, ['bravo'], { first: true });
  assert.ok(s.ok, JSON.stringify(s));
  assert.deepEqual(g.queue, ['alpha', 'bravo', 'laser', 'inserter', 'lamp', 'radar', 'wall']);
  assert.deepEqual(s.removed, ['turret', 'gate']);
});

test('a pack nobody makes: refused at the first step, else queued up to the step that needs it', async () => {
  const packs = { alpha: ['red'], bravo: ['red'], carol: ['red', 'military'], delta: ['red'], laser: ['military'] };
  const made = async () => ({ ok: true as const, packs: new Set(['red']) });
  const f = fakeScreen(SILO, ['inserter'], { packs });
  const r = await startResearchAll(f.p, ['delta'], { first: true, made });
  assert.ok(!r.ok && r.reason === 'queued only up to carol: it needs military, which nobody makes', JSON.stringify(r));
  assert.deepEqual(f.queue, ['alpha', 'bravo', 'inserter']);
  const s = await startResearchAll(f.p, ['laser'], { first: true, made });
  assert.ok(!s.ok && s.reason === 'not queued: laser needs military, which nobody makes', JSON.stringify(s));
  assert.deepEqual(f.queue, ['alpha', 'bravo', 'inserter']);
});

test('what a teammate queued at the same moment stays; the wrong click is taken out', async () => {
  let once = true;
  const f = fakeScreen({ engine: [], 'electric-engine': [], lamp: [] }, [], { onStart: (q) => { if (once) { once = false; q.push('lamp'); } } });
  const r = await startResearchAll(f.p, ['electric-engine'], { search: 'engine' });
  assert.deepEqual(f.queue, ['lamp', 'electric-engine'], JSON.stringify(r));
});
