import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTree, noteFallback, onFallback, fallbacks, lastTreeError, coveringWindows, productionWindow, parseTree, demangle, entitySlot, entitySlots, picker, recipeButton, researchScreen, queueCrossOf, choose, windows, centre, onGui } from '../../src/layout.ts';

// Real widget trees read from a client (2.1.25, 1280x720, 2 pixels per point, scale 1.25, nothing researched).
const fx = JSON.parse(readFileSync(new URL('./fixtures/gui-2.1.25-1280x720.json', import.meta.url), 'utf8'));
const tree = (k: string) => parseTree({ widgets: fx.trees[k] }, 2);
// The same with everything researched (bigger dialogs, quality, 90 inventory slots), plus the production window and game menu.
const ev = JSON.parse(readFileSync(new URL('./fixtures/gui-2.1.25-1280x720-everything.json', import.meta.url), 'utf8'));
const evTree = (k: string) => parseTree(ev.trees[k], 2);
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

test('onGui: a window takes the click, a tooltip and what is drawn in it does not', () => {
  const t = tree('lab');
  assert.equal(onGui(t, { x: 640, y: 330 }), true, 'the window of the lab');
  assert.equal(onGui(t, { x: 980, y: 440 }), false, 'the item tooltip, beside the window');
  assert.equal(onGui(tree('wooden-chest'), { x: 1040, y: 400 }), false, 'a plain tooltip');
  const slot = parseTree({ widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['11ElemToolTipI19IDWithQualityFilterI2IDI13ItemPrototypetEE9ItemStackE', 100, 100, 200, 200, 1, 0, 0], ['8ItemSlot', 110, 110, 40, 40, 2, 0, 1]] }, 1);
  assert.equal(onGui(slot, { x: 120, y: 120 }), false, 'an ingredient shown in a tooltip');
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

test('readTree fails closed: no op, missing symbols, an error reply or a dead socket all give null, never a throw', async () => {
  let asked = 0;
  const old = { raw: async () => { asked++; return { ok: false, error: 'unknown op gui' }; } } as any;
  assert.equal(await readTree(old, 2), null);
  assert.equal(await readTree(old, 2), null);
  assert.equal(asked, 1); // not asked again
  const broken = { raw: async () => ({ ok: false, error: 'gui symbols missing (unsupported Factorio version)' }) } as any;
  assert.equal(await readTree(broken, 2), null);
  assert.match(lastTreeError(), /symbols missing/);
  assert.equal(await readTree({ raw: async () => { throw new Error('socket closed'); } } as any, 2), null);
  assert.equal(await readTree({ raw: async () => ({ ok: true }) } as any, 2), null); // a reply without widgets
  const ok = { raw: async () => ({ ok: true, widgets: fx.trees.picker }) } as any;
  assert.ok((await readTree(ok, 2))!.widgets.length > 10);
});

test('fallbacks are counted and reported to listeners; a throwing listener does not break the hands', () => {
  const seen: string[] = [];
  onFallback(() => { throw new Error('listener bug'); });
  onFallback((what, reason) => seen.push(`${what}|${reason}`));
  noteFallback('slot', 'no gui op');
  noteFallback('slot', 'no gui op');
  assert.equal(fallbacks.get('slot: no gui op'), 2);
  assert.deepEqual(seen, ['slot|no gui op', 'slot|no gui op']);
});

test('everything researched: drill fuel moved, inventory of 90, picker with the quality confirm button', () => {
  const d = entitySlots(evTree('burner-mining-drill'), { fuel: 1, modules: 0, burnt: 0, character: 90 })!;
  assert.deepEqual(centre(d.fuel[0].rect), { x: 663.5, y: 381 }); // 386 on a fresh world
  assert.equal(d.character.length, 90);
  assert.deepEqual(centre(d.character[0].rect), { x: 391, y: 246 }); // 258.5 on a fresh world
  const p = picker(evTree('picker'))!;
  assert.deepEqual(centre(p.search), { x: 705, y: 160 });
  assert.equal(p.cells.length, 1);
  assert.deepEqual(centre(p.confirm!), { x: 761.25, y: 493.75 });
  assert.equal(picker(tree('picker'))!.confirm, null); // no quality on a fresh world
});

test('look-alikes are not picked: module slots, the inventory beside the machine, the selection panel and quick bar', () => {
  const t = evTree('assembling-machine-2');
  const a = entitySlots(t, { input: 1, output: 1, modules: 2, trash: 0, character: 90 })!;
  assert.deepEqual(centre(a.input[0].rect), { x: 663.5, y: 383.5 });
  assert.deepEqual(centre(a.output[0].rect), { x: 888.5, y: 383.5 });
  assert.equal(a.modules.length, 2);
  assert.deepEqual(centre(a.modules[0].rect), { x: 663.5, y: 421 });
  for (const ws of Object.values(a)) for (const w of ws) assert.equal(w.cls, 'InventoryGuiSlot'); // never SimpleSlot (selection panel) or QuickBarItemSlot
  // The player's 90 slots are never taken for the machine's: with a wrong main size they are left out, not shifted onto input.
  const noChar = entitySlots(t, { input: 1, output: 1, modules: 2, character: 80 })!;
  assert.equal(noChar.character, undefined);
  assert.deepEqual(centre(noChar.input[0].rect), { x: 663.5, y: 383.5 });
  assert.equal(entitySlots(t, { input: 1, output: 1, modules: 3, character: 90 }), null); // module count mismatch: no guess
  assert.equal(entitySlots(t, { contents: 90, character: 90 }), null); // a chest-shaped question on a machine window
});

test('open windows: research screen, picker and game menu cover the game; an entity window does not', () => {
  assert.deepEqual(coveringWindows(evTree('research')), ['TechnologyGui']);
  assert.deepEqual(coveringWindows(evTree('picker')), ['AssemblingMachineSelectRecipeGui']);
  assert.deepEqual(coveringWindows(evTree('game-menu')), ['MultiplayerMenuGui']);
  assert.deepEqual(coveringWindows(evTree('burner-mining-drill')), []);
});

test('production window: frame buttons in order with the selected one pressed in, Items tab first', () => {
  const w = productionWindow(evTree('production'))!;
  assert.ok(w.frames.length >= 4);
  assert.deepEqual(w.frames.map((f) => f.toggled).slice(0, 5), [false, false, false, true, false]); // 1h selected
  assert.deepEqual(centre(w.frames[1].rect), { x: 400.75, y: 52.25 }); // 1m, where the measured table clicks
  assert.deepEqual(centre(w.tabs[0]), { x: 314.75, y: 83 });
  assert.equal(w.rows, 1); // one item used, none made
  assert.equal(productionWindow(evTree('research')), null);
  assert.equal(productionWindow(tree('stone-furnace')), null); // old trees have no toggled column
});
