import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTree, parseTree, demangle, entitySlot, entitySlots, picker, recipeButton, researchScreen, queueCrossOf, choose, windows, centre } from '../../src/layout.ts';

// Real widget trees read from a client (2.1.25, 1280x720, 2 pixels per point, scale 1.25, nothing researched).
const fx = JSON.parse(readFileSync(new URL('./fixtures/gui-2.1.25-1280x720.json', import.meta.url), 'utf8'));
const tree = (k: string) => parseTree({ widgets: fx.trees[k] }, 2);
const MAIN = 80;

test('demangle: plain, nested and templated class names', () => {
  assert.equal(demangle('16InventoryGuiSlot'), 'InventoryGuiSlot');
  assert.equal(demangle('N4agui6ButtonE'), 'agui::Button');
  assert.equal(demangle('N4agui12TopContainerE'), 'agui::TopContainer');
  assert.equal(demangle('weird'), 'weird');
});

test('parseTree: points, parents and clipping to a scrolled list', () => {
  const t = tree('research');
  assert.equal(t.widgets[0].cls, 'agui::TopContainer');
  assert.deepEqual(t.widgets[0].rect, { x: 0, y: 0, w: 1280, h: 720 });
  assert.ok(windows(t).some((w) => w.cls === 'TechnologyGui'));
  for (const w of t.widgets.slice(1)) assert.ok(w.parent >= 0 && w.parent < w.i);
});

test('entity slots: burner mining drill fuel and the inventory beside it', () => {
  const t = tree('burner-mining-drill');
  const s = { fuel: 1, modules: 0, burnt: 0, character: MAIN };
  assert.deepEqual(entitySlot(t, s, 'fuel', 1)?.at, { x: 663.5, y: 386 });
  assert.deepEqual(entitySlot(t, s, 'character', 1)?.at, { x: 391, y: 258.5 });
  assert.deepEqual(entitySlot(t, s, 'character', 11)?.at, { x: 391, y: 283.5 });
  assert.equal(entitySlot(t, s, 'fuel', 2), null);
});

test('entity slots: furnace input, output and fuel; chest; lab input and modules', () => {
  const f = tree('stone-furnace');
  const fs = { fuel: 1, input: 1, output: 1, modules: 0, burnt: 0, trash: 0, character: MAIN };
  assert.deepEqual(entitySlot(f, fs, 'input', 1)?.at, { x: 663.5, y: 383.5 });
  assert.deepEqual(entitySlot(f, fs, 'output', 1)?.at, { x: 888.5, y: 383.5 });
  assert.deepEqual(entitySlot(f, fs, 'fuel', 1)?.at, { x: 663.5, y: 421 });
  const c = entitySlots(tree('wooden-chest'), { contents: 16, character: MAIN })!;
  assert.equal(c.contents.length, 16); // the bar button after the last slot is not a slot
  assert.deepEqual(centre(c.contents[10].rect), { x: 663.5, y: 383.5 });
  const l = entitySlots(tree('lab'), { input: 12, modules: 2, trash: 0, character: MAIN })!;
  assert.equal(l.input.length, 12);
  assert.equal(l.modules.length, 2);
  assert.deepEqual(centre(l.input[0].rect), { x: 663.5, y: 387.5 });
});

test('entity slots: burner inserter (hand slot outside a table), assembler input and output', () => {
  const b = entitySlots(tree('burner-inserter'), { fuel: 1, burnt: 0, character: MAIN })!;
  assert.deepEqual(centre(b.fuel[0].rect), { x: 663.5, y: 365 });
  const a = entitySlots(tree('assembling-machine-1'), { input: 1, output: 1, modules: 0, trash: 0, character: MAIN })!;
  assert.deepEqual(centre(a.input[0].rect), { x: 663.5, y: 396 });
  assert.deepEqual(centre(a.output[0].rect), { x: 888.5, y: 396 });
});

test('entity slots: sizes that do not match the window give null, never a guess', () => {
  assert.equal(entitySlots(tree('stone-furnace'), { fuel: 1, input: 2, output: 1, character: MAIN }), null);
  assert.equal(entitySlots(tree('wooden-chest'), { contents: 32, character: MAIN }), null);
  assert.equal(entitySlots(tree('research'), { contents: 16 }), null); // no entity window open
  const noChar = entitySlots(tree('wooden-chest'), { contents: 16, character: 90 })!;
  assert.equal(noChar.character, undefined); // a main inventory of another size is not claimed
});

test('recipe picker: search button, field once opened, visible results; recipe button in the machine', () => {
  const p = picker(tree('picker'))!;
  assert.deepEqual(centre(p.search), { x: 705, y: 258.5 });
  assert.ok(p.field);
  assert.equal(p.cells.length, 1);
  assert.deepEqual(centre(p.cells[0]), { x: 527.5, y: 336 });
  assert.equal(picker(tree('stone-furnace')), null);
  assert.deepEqual(centre(recipeButton(tree('assembling-machine-1'))!), { x: 888.5, y: 358.5 });
  assert.equal(recipeButton(tree('stone-furnace')), null);
});

test('research screen: search, start button, visible results only, seven queue cells', () => {
  const r = researchScreen(tree('research'))!;
  assert.deepEqual(centre(r.search), { x: 327.5, y: 288.5 });
  assert.ok(r.field);
  assert.deepEqual(centre(r.start!), { x: 298.75, y: 263.75 });
  assert.equal(r.queue.length, 7);
  assert.ok(r.results.length > 0);
  for (const c of r.results) assert.ok(c.y + c.h / 2 < 695); // inside the list's scrolled area
  assert.deepEqual(queueCrossOf(r.queue[0]), { x: 44, y: 86 });
  assert.equal(researchScreen(tree('picker')), null);
});

test('choose: widget wins and reports its distance to the table; table alone is the fallback; none is null', () => {
  assert.deepEqual(choose({ at: { x: 10, y: 10 } }, { x: 13, y: 14 }), { at: { x: 10, y: 10 }, rect: undefined, method: 'widget', confidence: 1, table: { x: 13, y: 14 }, off: 5 });
  assert.deepEqual(choose(null, { x: 1, y: 2 }), { at: { x: 1, y: 2 }, method: 'table', confidence: 0.5 });
  assert.equal(choose(null, null), null);
});

test('readTree: a bridge without the gui op gives null (and is not asked again); other errors throw', async () => {
  let asked = 0;
  const old = { raw: async () => { asked++; return { ok: false, error: 'unknown op gui' }; } } as any;
  assert.equal(await readTree(old, 2), null);
  assert.equal(await readTree(old, 2), null);
  assert.equal(asked, 1);
  const broken = { raw: async () => ({ ok: false, error: 'gui symbols missing (unsupported Factorio version)' }) } as any;
  await assert.rejects(readTree(broken, 2), /gui symbols missing/);
  const ok = { raw: async () => ({ ok: true, widgets: fx.trees.picker }) } as any;
  assert.ok((await readTree(ok, 2))!.widgets.length > 10);
});
