import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFreshness, setSpoilPriority, spoilControls, type SpoilHands } from '../../src/routines/spoil-priority.ts';
import { parseTree } from '../../src/layout.ts';
import { SPOILAGE, PRIORITY } from '../../src/spoilage.ts';

const AT = { x: 1.5, y: 2.5 };
// class, x, y, w, h, depth, index, parent
const WIDGETS = [
  ['agui::TopContainer', 0, 0, 1000, 800, 0, 0, -1],
  ['InserterGui', 100, 100, 500, 400, 1, 0, 0],
  ['agui::HorizontalFlow', 100, 200, 500, 20, 2, 0, 1],
  ['agui::CheckBox', 100, 200, 50, 12, 3, 0, 2], // another row's box
  ['agui::HorizontalFlow', 100, 300, 500, 20, 2, 1, 1],
  ['agui::CheckBox', 100, 300, 80, 12, 3, 0, 4],
  ['agui::RadioButton', 300, 300, 56, 12, 3, 1, 4],
  ['agui::RadioButton', 400, 300, 50, 12, 3, 2, 4],
];

/** A fake window: the box at x 140, "spoiled first" at 328, "fresh first" at 425. */
function fake(start: string, o: { type?: string; dead?: 'radio' } = {}) {
  let priority = start, opened = false;
  const clicks: number[] = [];
  const h = {
    name: 'a1', window: { w: 1000, h: 800, pxPerPt: 1 },
    bridge: {
      raw: async (req: { op: string; code?: string }) => req.op === 'gui'
        ? { ok: true, widgets: WIDGETS }
        : { ok: true, result: JSON.stringify(opened || o.type === 'transport-belt'
          ? (req.code!.includes('inserter_spoil_priority') ? { name: 'inserter', priority } : { name: o.type ?? 'iron-chest', type: o.type ?? 'container', position: AT, items: {} }) : null) },
      call: async () => ({ ok: true }),
    },
    closeGui: async () => { opened = false; return { ok: true }; },
    openEntity: async () => { opened = true; return { ok: true, opened: { name: 'inserter', type: o.type ?? 'inserter', position: AT } }; },
    hover: async () => ({ ok: true }),
    click: async (p: { x: number }) => {
      clicks.push(p.x);
      if (p.x === 140) priority = priority === 'none' ? 'spoiled-first' : 'none';
      else if (!o.dead && priority !== 'none') priority = p.x === 425 ? 'fresh-first' : 'spoiled-first';
    },
    until: async (read: () => Promise<unknown>, ok: (v: unknown) => boolean) => { const value = await read(); return { held: ok(value), value }; },
  };
  return { h: h as unknown as SpoilHands, clicks, priority: () => priority, open: () => opened };
}
const e = { name: 'inserter', position: AT };

test('the box of the radio buttons own row is found', () => {
  const t = parseTree({ widgets: WIDGETS }, 1);
  assert.equal(spoilControls(t)!.tick.y, 300);
});

test('the circuit panel of a wired inserter, with radio buttons of its own, does not hide the box', () => {
  const panel = [
    ['agui::HorizontalFlow', 500, 400, 90, 12, 2, 2, 1],
    ['agui::RadioButton', 500, 400, 30, 12, 3, 0, 8],
    ['agui::RadioButton', 540, 400, 30, 12, 3, 1, 8],
  ];
  const c = spoilControls(parseTree({ widgets: [...WIDGETS, ...panel] }, 1))!;
  assert.deepEqual([c.tick.y, c.spoiled.y, c.fresh.y], [300, 300, 300]);
});

test('fresh first: ticks the box, then the radio button, and closes the window', async () => {
  const f = fake('none');
  assert.deepEqual(await setSpoilPriority(f.h, e, 'fresh-first'), { ok: true, name: 'inserter', position: AT, spoil_priority: 'fresh-first' });
  assert.deepEqual(f.clicks, [140, 425]);
  assert.equal(f.open(), false);
});

test('what is set already is not clicked; none unticks', async () => {
  const f = fake('spoiled-first');
  assert.equal((await setSpoilPriority(f.h, e, 'spoiled-first')).ok, true);
  assert.deepEqual(f.clicks, []);
  assert.equal((await setSpoilPriority(f.h, e, 'none')).ok, true);
  assert.equal(f.priority(), 'none');
});

test('a radio button that does not answer leaves the box off again', async () => {
  const f = fake('none', { dead: 'radio' });
  const r = await setSpoilPriority(f.h, e, 'fresh-first');
  assert.equal(r.ok, false);
  assert.equal(f.priority(), 'none');
  assert.equal(f.open(), false);
});

test('not an inserter: nothing is clicked', async () => {
  const f = fake('none', { type: 'container' });
  assert.equal((await setSpoilPriority(f.h, e, 'fresh-first')).ok, false);
  assert.deepEqual(f.clicks, []);
});

test('freshness: a chest is opened and closed again, a belt is hovered', async () => {
  const chest = fake('none', { type: 'container' });
  const r = await checkFreshness(chest.h, { name: 'container', position: AT });
  assert.deepEqual(r, { ok: true, name: 'container', type: 'container', position: AT, items: [] });
  assert.equal(chest.open(), false);
  const belt = fake('none', { type: 'transport-belt' });
  assert.equal((await checkFreshness(belt.h, { name: 'transport-belt', position: AT })).ok, true);
  assert.equal(belt.open(), false);
});

test('the reads write nothing and see only the open or hovered entity', () => {
  for (const code of [SPOILAGE, PRIORITY]) {
    assert.match(code, /P\.opened[\s\S]*P\.selected/);
    assert.doesNotMatch(code, /find_entit|set_|\.inserter_spoil_priority =[^=]|\.insert\(/);
  }
});
