// mall_cell: the string is typed into the import dialog by keys and clicks, the cell comes down once, is read back, and what is wrong
// is undone. The game is a fake: the window trees of the shortcut list and the import dialog are made up from the class names in the
// game's binary, a client has to confirm them.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellOf, cellBlueprint, CELL, decodeBlueprint, PARTS, type Blueprint, type CellState } from '../../src/blueprint.ts';
import { HAND } from '../../src/routines/import-string.ts';
import { CELL_READ, mallCell, mallPlan, SITE, type MallHands, type Site } from '../../src/routines/mall-cell.ts';
import { stoppable } from '../../src/cancel.ts';

const ITEM = 'laser-turret', AT = { x: 20.5, y: 10.5 }, ME = { x: 20.5, y: 18 };
type Set = {
  /** A client started since 'Import string' is first on the bar: it stands there, the other seven docked behind it. */
  first?: boolean; onBar?: boolean; iconOpens?: boolean; importFails?: boolean; noMap?: boolean; me?: { x: number; y: number }; site?: Partial<Site>;
  /** Changes the blueprint the game understood, or what comes down at the click. */
  held?: (b: Blueprint) => void; down?: (b: Blueprint) => void; shift?: number; noUndo?: boolean;
  /** Runs before every input op. */
  input?: (what: string) => void;
};
function game(o: Set = {}) {
  const s = {
    list: false, field: false, search: '', onBar: o.onBar ?? o.first ?? false, listOpens: 0, dialog: false, text: '', focus: '', hand: null as Blueprint | null, map: false,
    ghosts: [] as { name: string; x: number; y: number }[], shown: [] as { left_top: { x: number; y: number }; right_bottom: { x: number; y: number } }[], cell: {} as CellState, pasted: 0, placed: 0, undone: 0, alt: true, keys: new Set<string>(), typed: [] as string[], seen: [] as string[],
  };
  const me = { ...(o.me ?? ME) };
  const act = (what: string) => { s.seen.push(what); o.input?.(what); };
  const names = () => (s.search ? ['import string'].filter((n) => n.includes(s.search)) : ['alt mode', 'undo', 'import string']);
  const gui = () => {
    const w: unknown[][] = [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1]];
    const add = (cls: string, x: number, y: number, ww: number, h: number, depth: number, parent: number) => w.push([cls, x, y, ww, h, depth, 0, parent]) - 1;
    const bar = add('14ShortcutBarGui', 900, 640, 120, 60, 1, 0);
    for (let i = 0; i < (o.first ? 8 : 4); i++) add('14ShortcutButton', 900 + 25 * Math.floor(i / 2), 640 + 25 * (i % 2), 25, 25, 2, bar);
    add('10IconButton', 1010, 640, 12, 50, 2, bar);
    if (s.list) {
      const win = add('N4agui6WindowE', 850, 300, 250, 300, 1, 0);
      add('9SearchBar', 1040, 310, 15, 15, 2, win); add('10IconButton', 1070, 310, 15, 15, 2, win);
      if (s.field) add('N4agui9TextFieldE', 940, 310, 90, 18, 2, win);
      names().forEach((_, i) => { const r = add('N14ShortcutBarGui11ShortcutRowE', 855, 340 + 25 * i, 240, 25, 2, win); add('14ShortcutButton', 856, 341 + 25 * i, 20, 20, 3, r); add('N4agui8CheckBoxE', 880, 344 + 25 * i, 15, 15, 3, r); });
    }
    if (s.dialog) {
      const win = add('15ImportStringGui', 400, 200, 400, 300, 1, 0);
      add('10IconButton', 775, 205, 15, 15, 2, win);
      add('N4agui10TextButtonE', 410, 460, 100, 28, 2, win); add('N4agui10TextButtonE', 690, 460, 100, 28, 2, win);
    }
    return { ok: true, widgets: w };
  };
  const site = (): Site => ({
    version: '2.1.28', visible: true, item: true, stack: 50, full: 2400,
    recipe: { name: ITEM, enabled: true, machines: ['assembling-machine-2', 'assembling-machine-3'], fluid: false, products: 1, ingredients: [{ name: 'steel-plate', amount: 20 }, { name: 'battery', amount: 12 }, { name: 'electronic-circuit', amount: 20 }] },
    blocks: [], ores: [], ghosts: s.ghosts.filter((g) => Math.abs(g.x - AT.x) < 1.5 && g.y > AT.y - 1.5 && g.y < AT.y + 4.5), near: s.ghosts, water: 0, network: { id: 1, free: 5, all: 5 }, unreached: [], port: { x: 0, y: 0, half: 25 }, unpowered: [],
    supply: { 'steel-plate': 100, battery: 100, 'electronic-circuit': 100, 'assembling-machine-2': 1, 'requester-chest': 1, 'buffer-chest': 1, inserter: 2 }, bag: {}, cell: s.cell,
    cells: s.cell.requester && s.cell.buffer ? [{ name: 'assembling-machine-2', ...AT }] : [], unread: [], ...o.site,
  });
  const lua = (code: string): unknown => {
    if (code.endsWith(HAND)) return s.hand ? { name: 'blueprint', temporary: true, entities: s.hand.entities.map((e) => ({ ...e, wires: s.hand!.wires.filter((w) => w[0] === e.entity_number) })) } : {};
    if (code.endsWith(SITE)) return site();
    if (code.endsWith(CELL_READ)) return { cell: s.cell, near: s.ghosts, unread: {} };
    throw new Error('an unknown read');
  };
  const put = (x: number, y: number) => {
    const b = structuredClone(s.hand!);
    o.down?.(b);
    s.placed++;
    const mx = Math.floor(x) + 0.5 + (o.shift ?? 0), my = Math.floor(y - 1) + 0.5; // the middle of the parts' box is one tile south of the machine
    for (const e of b.entities) s.ghosts.push({ name: e.name, x: mx + e.position.x - 0.5, y: my + e.position.y - 0.5 });
    if (mx !== AT.x || my !== AT.y) return;
    s.cell = cellOf(b.entities, b.wires).cell;
    for (const k of PARTS) if (s.cell[k]) s.cell[k]!.ghost = true;
  };
  const inside = (x: number, y: number, r: number[]) => x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3];
  const press = (x: number, y: number) => {
    if (s.dialog && inside(x, y, [400, 200, 400, 300])) {
      if (inside(x, y, [775, 205, 15, 15])) s.dialog = false;
      else if (inside(x, y, [410, 460, 100, 28])) s.pasted++;
      else if (inside(x, y, [690, 460, 100, 28]) && !o.importFails) { s.hand = decodeBlueprint(s.text); o.held?.(s.hand); s.dialog = false; }
      return;
    }
    if (s.list && inside(x, y, [850, 300, 250, 300])) {
      if (y < 335) { if (x > 1069) { s.list = false; s.field = false; } else if (x > 1039) { s.field = true; s.focus = 'search'; s.search = ''; } return; }
      const n = names()[Math.floor((y - 340) / 25)];
      if (n !== 'import string') throw new Error(`the row ${n} was clicked`);
      if (x < 878) { if (o.iconOpens !== false && !s.onBar) open(); } else s.onBar = !s.onBar;
      return;
    }
    if (inside(x, y, [1010, 640, 12, 50])) { s.listOpens++; s.list = !s.list; s.field = false; s.search = ''; return; }
    // Down the first column: place 0, then place 1.
    const [imp, alt] = o.first ? [640, 665] : [665, 640];
    if (inside(x, y, [900, alt, 25, 24])) { s.alt = !s.alt; return; }
    if (inside(x, y, [900, imp, 25, 24])) { if (s.onBar) open(); return; }
    if (s.hand) put((x - 640) / 32 + me.x, (y - 360) / 32 + me.y);
  };
  const open = () => { s.dialog = true; s.text = ''; s.focus = 'dialog'; };
  const h = {
    name: 'a', window: { w: 1280, h: 720, pxPerPt: 1 },
    bridge: { raw: async (q: { op: string; code?: string }) => (q.op === 'gui' ? gui() : { ok: true, result: JSON.stringify(lua(q.code ?? '')) }) },
    self: async () => ({ position: { ...me }, cursor: s.hand ? { name: 'blueprint' } : null }),
    view: async () => ({ position: { ...me }, render_mode: s.map ? 'chart' : 'game' }),
    toScreen: (p: { x: number; y: number }, v: { position: { x: number; y: number } }) => ({ x: 640 + (p.x - v.position.x) * 32, y: 360 + (p.y - v.position.y) * 32 }),
    looks: { map: async (area: (typeof s.shown)[number]) => { act('map'); s.map = true; s.shown.push(area); return o.noMap ? { ok: false, reason: 'area does not fit the map window' } : { ok: true }; } },
    closeMap: async () => { s.map = false; return { ok: true }; },
    closeGui: async () => ({ ok: true }), clearCursor: async () => { act('clear'); s.hand = null; return { ok: true }; }, ensureAltMode: async () => (s.alt = true),
    standForClick: async () => ({ ok: true, moved: false }), walkTo: async (p: { x: number; y: number }) => { Object.assign(me, p); return { ok: true, position: p }; },
    moveMouse: async () => { act('move'); }, click: async (p: { x: number; y: number }) => { act('click'); press(p.x, p.y); }, tap: async (k: string) => { act(`tap ${k}`); },
    type: async (t: string) => { act('type'); s.typed.push(t); if (s.focus === 'search') s.search += t; else s.text += t; },
    seq: async (steps: { op: string; key?: string; down?: boolean }[]) => {
      for (const x of steps) if (x.op === 'key') { if (x.down) s.keys.add(x.key!); else s.keys.delete(x.key!); act(`key ${x.key} ${x.down}`); }
      s.undone++;
      if (!o.noUndo) { s.ghosts = s.ghosts.slice(0, -5); s.cell = {}; }
    },
    releaseAll: async () => { s.keys.clear(); },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
  };
  return { h: h as unknown as MallHands, s, me };
}
const run = (g: ReturnType<typeof game>, more: object = {}) => mallCell(g.h, { item: ITEM, at: { x: 20, y: 10 }, ...more });
const tidy = (g: ReturnType<typeof game>) => assert.deepEqual([g.s.dialog, g.s.list, g.s.hand, g.s.map, g.s.keys.size, g.s.pasted], [false, false, null, false, 0, 0], 'no window, hand, map or key left, the clipboard button never touched');

test('the cell is placed with every setting, once; the same call again places nothing', async () => {
  const g = game();
  const r = await run(g);
  assert.deepEqual([r.ok, r.reason, g.s.placed, g.s.undone], [true, undefined, 1, 0]);
  assert.deepEqual(r.placed, ['assembling-machine-2 20.5, 10.5', 'requester-chest 19.5, 13.5', 'inserter 19.5, 12.5', 'buffer-chest 21.5, 13.5', 'inserter 21.5, 12.5']);
  assert.deepEqual(r.cell, { machine: 'assembling-machine-2', recipe: ITEM, at: '20.5, 10.5', target: 50, requests: { 'steel-plate': 22, battery: 13, 'electronic-circuit': 22 }, full_chest: 2400 });
  assert.equal(r.waits!.length, 5);
  assert.match(r.next!, /robots build it/);
  assert.equal(g.s.text, g.s.typed.filter((t) => t !== 'import string').join(''));
  assert.ok(g.s.typed.every((t) => t.length <= 200));
  tidy(g);
  const again = await run(g);
  assert.deepEqual([again.ok, g.s.placed], [true, 1]);
  assert.match(again.line!, /is here already; nothing was changed/);
  tidy(g);
});

test('a dry run clicks and types nothing and says what is missing', async () => {
  const g = game({ site: { unpowered: ['machine'], supply: { 'steel-plate': 5 }, bag: { inserter: 1 } } });
  const r = await run(g, { dryRun: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.not_in_network, ['battery', 'electronic-circuit']);
  assert.deepEqual(r.missing_parts, { 'assembling-machine-2': 1, 'requester-chest': 1, inserter: 1, 'buffer-chest': 1 });
  assert.match(r.notes!.join(' '), /no power at the machine/);
  assert.deepEqual(g.s.seen, ['map']);
  tidy(g);
});

/** What the read's own condition on the collision layers keeps of these, each on the lower layer only as in the game. */
function blockers(there: (Site['blocks'][number] & { type: string })[]): Site['blocks'] {
  const test = /if (l\..*) then o\.blocks/.exec(SITE)![1].replace(/\bor\b/g, '||').replace(/\band\b/g, '&&').replace(/~=/g, '!==');
  const blocks = new Function('l', 'e', `return !!(${test})`) as (l: object, e: object) => boolean;
  return there.filter((e) => blocks({ is_lower_object: true }, e)).map(({ type, ...at }) => at);
}

test('what stops it: each reason is said and nothing is clicked', async () => {
  const base = game();
  const recipe = (await base.h.bridge.raw({ op: 'lua', code: SITE } as never) as unknown as { result: string });
  const r0 = JSON.parse(recipe.result).recipe;
  const cases: [Partial<Site>, RegExp][] = [
    [{ item: false }, /no such item/],
    [{ recipe: undefined, otherwise: ['steel-plate'] }, /not made in an assembling machine/],
    [{ recipe: { ...r0, enabled: false } }, /not unlocked/],
    [{ recipe: { ...r0, fluid: true } }, /has a fluid/],
    [{ network: undefined }, /not inside one roboport's logistic square \(the nearest roboport, at 0, 0, carries 25/],
    [{ blocks: [{ name: 'iron-chest', x: 20.5, y: 10.5 }] }, /not free: iron-chest at 20.5, 10.5/],
    [{ ghosts: [{ name: 'pipe', x: 20.5, y: 10.5 }] }, /never overwritten: pipe/],
    [{ cells: [{ name: 'assembling-machine-2', x: -89.5, y: 170.5 }] }, /already has a cell: assembling-machine-2 at -89.5, 170.5/],
    [{ water: 3 }, /3 tiles there are water/],
    [{ ores: [{ name: 'iron-ore', x: 20.5, y: 10.5 }, { name: 'iron-ore', x: 21.5, y: 10.5 }] }, /ore there: iron-ore$/],
    [{ blocks: blockers([{ name: 'pipe-to-ground', type: 'pipe-to-ground', x: 20.5, y: 14.5 }, { name: 'iron-plate', type: 'item-entity', x: 20.5, y: 13.5 }]) }, /not free: pipe-to-ground at 20.5, 14.5$/],
    [{ visible: false }, /not in sight/],
  ];
  for (const [site, why] of cases) for (const dryRun of [true, false]) {
    const g = game({ site }), r = await run(g, { dryRun });
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.deepEqual([g.s.seen, g.s.placed], [['map'], 0]);
    tidy(g);
  }
});

// The fake does not run Lua: this holds the read to the filter.
test('the read returns resources apart', () => {
  assert.match(SITE, /e\.type == 'resource' then o\.ores\[#o\.ores\+1\] = at/);
});

test('the map shows the place wherever it is; a map that does not show it is closed again', async () => {
  for (const at of [AT, { x: 300.5, y: -199.5 }]) {
    const g = game();
    await mallCell(g.h, { item: ITEM, at, dryRun: true });
    const [a] = g.s.shown;
    assert.ok(a.left_top.x < at.x && a.right_bottom.x > at.x && a.left_top.y < at.y && a.right_bottom.y > at.y + 4);
  }
  const bad = game({ noMap: true }), r = await run(bad);
  assert.match(r.reason!, /the map did not show the place: area does not fit/);
  tidy(bad);
});

test('the target: 0 is a stack, at most 50; a full chest is the most', async () => {
  const site = JSON.parse((await game().h.bridge.raw({ op: 'lua', code: SITE } as never) as unknown as { result: string }).result) as Site;
  const plan = (asked: number, stack = 50) => mallPlan({ ...site, stack }, ITEM, AT, asked);
  assert.deepEqual([plan(0).spec!.target, plan(0, 10).spec!.target, plan(0, 200).spec!.target, plan(7).spec!.target], [50, 10, 50, 7]);
  assert.deepEqual([plan(2400).stop, plan(2401).stop.length], [[], 1]);
});

test('too far: the reason the wrapper walks on, at just over 30 tiles', async () => {
  assert.equal((await run(game({ me: { x: AT.x, y: AT.y + 30 } }))).ok, true);
  const g = game({ me: { x: AT.x, y: AT.y + 30.1 } }), r = await run(g);
  assert.deepEqual([r.ok, r.reason, g.s.placed], [false, 'out of reach', 0]);
});

test('standing on the place it steps off before the click', async () => {
  const g = game({ me: { x: AT.x, y: AT.y } });
  assert.equal((await run(g)).ok, true);
  assert.ok(g.me.y >= AT.y + 5);
});

test('the shortcut opens from the bar when its icon does not, and when it stood there from before', async () => {
  for (const o of [{ iconOpens: false }, { onBar: true }, { onBar: true, iconOpens: true }]) {
    const g = game(o), r = await run(g);
    assert.deepEqual([r.ok, r.reason, g.s.alt], [true, undefined, true]);
    tidy(g);
  }
});

test('first on the bar: the dialog opens from there, the list is never opened', async () => {
  const g = game({ first: true }), r = await run(g);
  assert.deepEqual([r.ok, r.reason, g.s.listOpens, g.s.alt, g.s.typed.includes('import string')], [true, undefined, 0, true, false]);
  tidy(g);
});

test('a client not restarted since: alt mode stands first, the click is taken back and the list serves', async () => {
  for (const onBar of [false, true]) {
    const g = game({ onBar }), r = await run(g);
    assert.deepEqual([r.ok, r.reason, g.s.alt], [true, undefined, true]);
    assert.ok(g.s.listOpens > 0);
    tidy(g);
  }
});

test('a string the game does not take: nothing is placed and the dialog is closed', async () => {
  const g = game({ importFails: true }), r = await run(g);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /did not take the string/);
  assert.equal(g.s.placed, 0);
  tidy(g);
});

test('a blueprint in the hand that is not the cell is not placed', async () => {
  const g = game({ held: (b) => { b.wires = []; } }), r = await run(g);
  assert.match(r.reason!, /nothing was placed: the blueprint in the hand is not the cell: .*no red wire/);
  assert.equal(g.s.placed, 0);
  tidy(g);
});

test('a cell that comes down wrong, or beside its place, is undone', async () => {
  for (const o of [{ down: (b: Blueprint) => { b.wires = []; } }, { shift: 1 }]) {
    const g = game(o), r = await run(g);
    assert.equal(r.ok, false);
    assert.match(r.reason!, /came out wrong .*it was undone/);
    assert.deepEqual([g.s.placed, g.s.undone, g.s.ghosts], [1, 1, []]);
    tidy(g);
  }
  const g = game({ shift: 1, noUndo: true }), r = await run(g);
  assert.match(r.reason!, /undone in part, still there: assembling-machine-2 at 21.5, 10.5/);
});

test('a teammate\'s ghost that appears near meanwhile is no reason to undo', async () => {
  const g = game({ down: () => { g.s.ghosts.push({ name: 'pipe', x: 27.5, y: 10.5 }); } });
  assert.equal((await run(g)).ok, true);
  assert.equal(g.s.undone, 0);
});

test('undo cut in the middle leaves no key held', async () => {
  const g = game({ shift: 1, input: (w) => { if (w === 'key Z true') throw new Error('the client went away'); } });
  const r = await run(g);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /the client went away/);
  assert.equal(g.s.keys.size, 0);
});

test('a call stopped while it types closes the dialog, empties the hand and sends nothing afterwards', async () => {
  const stop = new AbortController();
  const g = game({ input: (w) => { if (w === 'type' && g.s.dialog && !stop.signal.aborted) { stop.abort(); throw new Error('stopped'); } } });
  const r = await stoppable(() => run(g), { signals: [stop.signal], hands: {}, limitMs: 90_000 });
  tidy(g);
  assert.deepEqual([r.settled, r.value?.ok], [true, false]);
  assert.equal(g.s.placed, 0);
  const n = g.s.seen.length;
  await new Promise((done) => setTimeout(done, 10_000));
  assert.equal(g.s.seen.length, n);
});

test('the parts lie where the owner drew them', () => {
  assert.deepEqual(CELL, { machine: { x: 0, y: 0, direction: 0 }, requester: { x: -1, y: 3, direction: 0 }, feeder: { x: -1, y: 2, direction: 8 }, buffer: { x: 1, y: 3, direction: 0 }, taker: { x: 1, y: 2, direction: 0 } });
  assert.equal(cellBlueprint({ item: ITEM, recipe: ITEM, machine: 'assembling-machine-3', target: 50, full: 2400, requests: [] }, '2.1.28').entities[0].name, 'assembling-machine-3');
});
