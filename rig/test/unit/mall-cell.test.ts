// mall_cell: the string is typed into the import dialog by keys and clicks, the cell comes down once, is read back, and what is wrong
// is undone. The game is a fake: the window trees of the shortcut list and the import dialog are made up from the class names in the
// game's binary, a client has to confirm them.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellOf, cellBlueprint, cellFaults, CELL, decodeBlueprint, PARTS, type Blueprint, type CellState } from '../../src/blueprint.ts';
import { HAND } from '../../src/routines/import-string.ts';
import { BARE, CELL_READ, mallCell, mallPlan, RING, ROOM, SITE, WALK, type MallHands, type MallOptions, type Site } from '../../src/routines/mall-cell.ts';
import { openTo, type Pole, type Ring, type Standing } from '../../src/routines/mall-more.ts';
import { useKnown, type Known } from '../../src/threats.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { stoppable } from '../../src/cancel.ts';

const ITEM = 'laser-turret', AT = { x: 20.5, y: 10.5 }, ME = { x: 20.5, y: 18 };
type Set = {
  /** A client started since 'Import string' is first on the bar: it stands there, the other seven docked behind it. */
  first?: boolean; onBar?: boolean; iconOpens?: boolean; importFails?: boolean; noMap?: boolean; me?: { x: number; y: number }; site?: Partial<Site>;
  /** Changes the blueprint the game understood, or what comes down at the click. */
  held?: (b: Blueprint) => void; down?: (b: Blueprint) => void; shift?: number; noUndo?: boolean;
  /** Cells that stand; places the ground is free at, besides none; the poles of the network. */
  stand?: Standing[]; free?: (p: { x: number; y: number }) => boolean; /** Spots with a pipe on the pipe's tile. */ laid?: (p: { x: number; y: number }) => boolean; /** Spots whose pipe run was not fully read. */ cut?: (p: { x: number; y: number }) => boolean; poles?: Pole[]; /** Turrets and machines round the place. */ ring?: Ring | 'fails';
  /** The used blueprint cannot be deleted. */ noBin?: boolean;
  /** Free slots of the bag at each look, the last one kept: [1, 0] is a bag that fills up in between. */ room?: number[];
  /** Runs before every input op. */
  input?: (what: string) => void;
};
function game(o: Set = {}) {
  const s = {
    list: false, field: false, search: '', onBar: o.onBar ?? o.first ?? false, listOpens: 0, dialog: false, text: '', focus: '', hand: null as Blueprint | null, map: false,
    ghosts: [] as { name: string; x: number; y: number }[], shown: [] as { left_top: { x: number; y: number }; right_bottom: { x: number; y: number } }[], cells: {} as Record<string, CellState>, pasted: 0, placed: 0, undone: 0, alt: true, keys: new Set<string>(), typed: [] as string[], seen: [] as string[], binned: [] as string[],
  };
  const me = { ...(o.me ?? ME) }, room = [...(o.room ?? [5])];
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
  const cellAt = (p: { x: number; y: number }) => s.cells[`${p.x},${p.y}`] ?? {};
  const site = (at: { x: number; y: number }): Site => ({
    version: '2.1.28', visible: true, item: true, stack: 50, full: 2400,
    recipe: { name: ITEM, enabled: true, machines: ['assembling-machine-2', 'assembling-machine-3'], fluid: false, products: 1, built: true, rate: { energy: 20, amount: 1, bonus: 0 }, ingredients: [{ name: 'steel-plate', amount: 20 }, { name: 'battery', amount: 12 }, { name: 'electronic-circuit', amount: 20 }] },
    blocks: [], ores: [], ghosts: s.ghosts.filter((g) => Math.abs(g.x - at.x) < 1.5 && g.y > at.y - 1.5 && g.y < at.y + 4.5), near: s.ghosts, water: 0, network: { id: 1, free: 5, all: 5 }, unreached: [], port: { x: 0, y: 0, half: 25 }, unpowered: [],
    supply: { 'steel-plate': 100, battery: 100, 'electronic-circuit': 100, 'assembling-machine-2': 1, 'requester-chest': 1, 'buffer-chest': 1, inserter: 2 }, bag: {}, cell: cellAt(at),
    cells: [...(o.stand ?? []), ...Object.entries(s.cells).filter(([, c]) => c.requester && c.buffer).map(([k]) => ({ name: 'assembling-machine-2', x: Number(k.split(',')[0]), y: Number(k.split(',')[1]), ghost: true }))],
    kinds: { 'assembling-machine-2': { speed: 0.75, slots: 2 }, 'assembling-machine-3': { speed: 1.25, slots: 4 } }, speeds: { 'speed-module': 0.2 }, load: 4, unread: [], ...o.site,
  });
  const lua = (code: string): unknown => {
    const A = JSON.parse(/\[==\[(.*?)\]==\]/s.exec(code)?.[1] ?? '{}');
    if (code.endsWith(ROOM)) return { free: A.spots.map(o.free ?? (() => false)), piped: A.spots.map(o.laid ?? (() => false)), unchecked: A.spots.map(o.cut ?? (() => false)), poles: o.poles ?? [{ name: 'substation', x: 24, y: 12, half: 9, wire: 18 }], kinds: { 'medium-electric-pole': { half: 3.5, wire: 9, width: 1, known: true }, substation: { half: 9, wire: 18, width: 2, known: true } } };
    if (code.endsWith(RING)) { if (o.ring === 'fails') throw new Error('the look broke off'); return o.ring ?? {}; }
    if (code.endsWith(BARE)) return A.boxes.map(() => true);
    if (code.endsWith(HAND)) return s.hand ? { name: 'blueprint', temporary: true, entities: s.hand.entities.map((e) => ({ ...e, wires: s.hand!.wires.filter((w) => w[0] === e.entity_number) })) } : {};
    if (code.endsWith(SITE)) return site(A);
    if (code.endsWith(CELL_READ)) return { cell: cellAt(A), near: s.ghosts, unread: {} };
    throw new Error('an unknown read');
  };
  const put = (x: number, y: number) => {
    const b = structuredClone(s.hand!);
    o.down?.(b);
    s.placed++;
    const mx = Math.floor(x) + 0.5 + (o.shift ?? 0), my = Math.floor(y - 1) + 0.5; // the middle of the parts' box is one tile south of the machine
    for (const e of b.entities) s.ghosts.push({ name: e.name, x: mx + e.position.x - 0.5, y: my + e.position.y - 0.5 });
    const cell = s.cells[`${mx},${my}`] = cellOf(b.entities, b.wires).cell;
    for (const k of PARTS) if (cell[k]) cell[k]!.ghost = true;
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
    binBlueprint: async (label: string) => { if (o.noBin) return { ok: false, reason: 'the bin was not found in its window: clicked nothing' }; s.binned.push(label); return { ok: true }; },
    freeSlots: async () => (room.length > 1 ? room.shift()! : room[0]!),
    moveMouse: async () => { act('move'); }, click: async (p: { x: number; y: number }) => { act('click'); press(p.x, p.y); }, tap: async (k: string) => { act(`tap ${k}`); },
    type: async (t: string) => { act('type'); s.typed.push(t); if (s.focus === 'search') s.search += t; else s.text += t; },
    seq: async (steps: { op: string; key?: string; down?: boolean }[]) => {
      for (const x of steps) if (x.op === 'key') { if (x.down) s.keys.add(x.key!); else s.keys.delete(x.key!); act(`key ${x.key} ${x.down}`); }
      s.undone++;
      if (!o.noUndo) { s.ghosts = s.ghosts.slice(0, -5); delete s.cells[Object.keys(s.cells).at(-1)!]; }
    },
    releaseAll: async () => { s.keys.clear(); },
    until: async (read: () => Promise<unknown>, ok: (v: any) => boolean) => { for (let i = 0; ; i++) { const value = await read(); if (ok(value) || i > 3) return { held: ok(value), value }; } },
  };
  return { h: h as unknown as MallHands, s, me };
}
const run = (g: ReturnType<typeof game>, more: Partial<MallOptions> = {}) => mallCell(g.h, { item: ITEM, at: { x: 20, y: 10 }, ...more });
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
  const g = game({ site: { supply: { 'steel-plate': 5 }, bag: { inserter: 1 } } });
  const r = await run(g, { dryRun: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.not_in_network, ['battery', 'electronic-circuit']);
  assert.deepEqual(r.missing_parts, { 'assembling-machine-2': 1, 'requester-chest': 1, inserter: 1, 'buffer-chest': 1 });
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

// ---------- further cells ----------

/** The case of 2026-12-25 on Vulcanus: one cell of advanced circuits at 96.5, 118.5, a cliff west of it, three wanted. */
const CASE: Standing = { name: 'assembling-machine-2', x: 96.5, y: 118.5, net: 1, ghost: false, status: 'working', speed: 0.75, bonus: 0, slots: 2, empty: 2, have: 12, target: 200, lacks: [], asks: [{ name: 'electronic-circuit', count: 16 }, { name: 'plastic-bar', count: 16 }, { name: 'copper-cable', count: 32 }] };
const CASE_ITEM = 'advanced-circuit';
const recipe = { name: CASE_ITEM, enabled: true, machines: ['assembling-machine-2', 'assembling-machine-3'], fluid: false, products: 1, built: false, rate: { energy: 6, amount: 1, bonus: 0 }, ingredients: [{ name: 'electronic-circuit', amount: 2 }, { name: 'plastic-bar', amount: 2 }, { name: 'copper-cable', amount: 4 }] };
const stock = { 'electronic-circuit': 90, 'plastic-bar': 90, 'copper-cable': 90, 'assembling-machine-2': 3, 'requester-chest': 3, 'buffer-chest': 3, inserter: 6 };
const POLE: Pole = { name: 'medium-electric-pole', x: 94, y: 116.5, half: 3.5, wire: 9 };
/** East of the cliff only. */
const east = (p: { x: number; y: number }) => p.x > 95;
const vulcanus = (o: Set = {}) => game({ me: { x: 99.5, y: 126 }, stand: [CASE], free: east, poles: [{ ...POLE, x: 98.5, y: 118.5 }], ...o, site: { recipe, supply: { ...stock, 'medium-electric-pole': 5 }, ...o.site } });
const three = (g: ReturnType<typeof game>, more: Partial<MallOptions> = {}) => mallCell(g.h, { item: CASE_ITEM, target: 200, cells: 3, draw: async (_h, d) => { g.s.seen.push(`poles ${d.entities.map((e) => `${e.name} ${e.x},${e.y}`).join(' ')}`); return { ok: true }; }, ...more });

test('cells 3 beside one that works: two more on its grid, east of the cliff, powered first, one import', async () => {
  const g = vulcanus(), r = await three(g);
  assert.deepEqual([r.ok, r.reason, g.s.placed], [true, undefined, 2]);
  const at = Object.keys(g.s.cells).map((k) => k.split(',').map(Number));
  for (const [x, y] of at) { assert.equal(Math.abs(x! - 96.5) % 5, 0); assert.equal(Math.abs(y! - 118.5) % 6, 0); assert.ok(x! > 95); }
  assert.deepEqual([r.cells!.length, r.per_minute], [3, 22.5]);
  assert.match(r.cells![0]!, /^assembling-machine-2 at 96\.5, 118\.5: up to 7\.5 a minute, at work$/);
  assert.match(r.line!, /2 cells of advanced-circuit are placed at .*3 cells then make 22\.5 a minute together/);
  assert.equal(g.s.typed.filter((x) => x.startsWith('0')).length, 1, 'the string is typed once');
  assert.ok(r.poles!.length && g.s.seen.findIndex((x) => x.startsWith('poles')) < g.s.seen.indexOf('type'), 'poles come first');
  tidy(g);
  const again = await three(g);
  assert.deepEqual([again.ok, g.s.placed], [true, 2]);
  assert.match(again.line!, /3 cells of advanced-circuit stand already, 3 were asked for; nothing was changed/);
});

test('without cells a second one is refused with the rate now and the ways to more', async () => {
  const r = await three(vulcanus({ site: { supply: { ...stock, 'assembling-machine-3': 1, 'speed-module': 9 } } }), { cells: undefined, at: { x: 96.5, y: 110.5 } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'nothing was placed: advanced-circuit already has a cell: assembling-machine-2 at 96.5, 118.5, 7.5 a minute now. For more, a minute then: upgrade it to assembling-machine-3: 12.5; insert_into 2 speed-module: 10.5; call again with cells 2: 15');
});

test('the right form is told before the build: at the 5th cell in the dry run, the refusal and the answer; it stops nothing', async () => {
  const said = /5 cells make up to 37\.5 a minute, for which robots carry about 338 items a minute: .*belt-fed rows .*with productivity modules/, red = { recipe: { ...recipe, productive: true } };
  const row = (n: number) => Array.from({ length: n }, (_, i) => ({ ...CASE, x: 96.5 + 5 * i }));
  for (const [stand, cells, many] of [[1, 4, false], [1, 5, true], [4, undefined, true], [3, undefined, false]] as const) {
    const r = await three(vulcanus({ stand: row(stand), site: red }), { cells, dryRun: true });
    assert.equal(r.ok, cells !== undefined, r.reason);
    (many ? assert.match : assert.doesNotMatch)(r.notes?.join() ?? '', many ? said : /belt-fed/);
    if (cells === undefined) assert.doesNotMatch(r.reason!, /insert_into/);
  }
  const g = vulcanus({ site: { ...red, supply: { ...stock, 'assembling-machine-2': 9, 'requester-chest': 9, 'buffer-chest': 9, inserter: 18, 'medium-electric-pole': 9 } } }), r = await three(g, { cells: 5 });
  assert.deepEqual([r.ok, g.s.placed], [true, 4], r.reason);
  assert.match(r.notes!.join(), said);
  // a read that failed is said
  assert.match((await three(vulcanus({ site: { recipe, unread: ['modules of advanced-circuit: no such key'] } }), { dryRun: true })).notes!.join(), /not read whether the recipe takes productivity modules: modules of advanced-circuit: no such key/);
});

test('the read says whether the recipe takes productivity', { skip: spawnSync('lua', ['-v']).status !== 0 && 'no lua here' }, () => {
  const line = SITE.split('\n').filter((l) => l.includes('q.productive')), helper = SITE.split('\n').find((l) => l.startsWith('local function try('))!;
  assert.equal(line.length, 1);
  const ask = (effects: string) => execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `local unread, q = {}, {}\n${helper}\nlocal pick = {name = 'x', prototype = ${effects}}\n${line[0]}\nprint(tostring(q.productive) .. ' ' .. #unread)` }).trim();
  assert.deepEqual(['{allowed_effects = {speed = true, productivity = true}}', '{allowed_effects = {speed = true, productivity = false}}', '{}', "setmetatable({}, {__index = function() error('gone') end})"].map(ask), ['true 0', 'false 0', 'false 0', 'nil 1']);
});

test('a cell that stands still is not doubled: no material, no power, target reached; one that waits for robots is', async () => {
  const cases: [Partial<Standing>, Partial<Site>, RegExp][] = [
    [{ status: 'item_ingredient_shortage', lacks: ['plastic-bar'] }, { supply: { ...stock, 'plastic-bar': 0 } }, /96\.5, 118\.5 has no material: the network holds no plastic-bar: more machines do not help/],
    [{ status: 'working', lacks: ['plastic-bar'] }, { supply: { ...stock, 'plastic-bar': 0 } }, /has no material/],
    [{ status: 'item_ingredient_shortage', lacks: ['plastic-bar'] }, { supply: { ...stock, 'plastic-bar': 1 } }, /has no material/], // one craft takes 2
    [{ status: 'no_power' }, {}, /has no power/],
    [{ status: 'low_power' }, {}, /too little power/],
    [{ have: 200 }, {}, /has reached its target \(200 in its chest, target 200\)/],
  ];
  for (const [state, site, why] of cases) for (const cells of [3, undefined]) {
    const g = vulcanus({ stand: [{ ...CASE, ...state }], site }), r = await three(g, { cells });
    assert.equal(r.ok, false);
    assert.match(r.reason!, why);
    assert.ok(r.next);
    assert.deepEqual([g.s.placed, g.s.seen], [0, ['map']]);
  }
  assert.equal((await three(vulcanus({ stand: [{ ...CASE, have: 199 }] }))).ok, true, 'one below its target it works');
  const slow = await three(vulcanus({ stand: [{ ...CASE, status: 'item_ingredient_shortage', lacks: ['plastic-bar'] }] }), { dryRun: true });
  assert.equal(slow.ok, true, 'the network has the material: another chest brings more of it');
  assert.match(slow.cells![0]!, /waits for robots to bring plastic-bar$/);
});

test('the given place is not free, or none is given: the next free one is taken and named', async () => {
  const cliff = { blocks: [{ name: 'cliff-vulcanus', x: 20, y: 14.5 }] };
  const g = game({ free: (p) => p.x === 24.5 && p.y === 10.5, poles: [{ name: 'substation', x: 24, y: 12, half: 9, wire: 18 }] }), raw = g.h.bridge.raw.bind(g.h.bridge);
  g.h.bridge.raw = (async (q: { op: string; code?: string }) => { // the cliff lies at the place given only
    const a = await raw(q as never) as unknown as { result: string };
    return q.code?.endsWith(SITE) && q.code.includes('"x":20.5') ? { ok: true, result: JSON.stringify({ ...JSON.parse(a.result), ...cliff }) } : a;
  }) as never;
  const r = await run(g);
  assert.deepEqual([r.ok, r.reason, Object.keys(g.s.cells)], [true, undefined, ['24.5,10.5']]);
  assert.match(r.notes!.join(), /20\.5, 10\.5 was not taken: the place is not free: cliff-vulcanus at 20, 14\.5/);
  assert.match(r.line!, /placed at 24\.5, 10\.5/);
  const none = game({ free: (p) => p.x === 24.5 && p.y === 10.5 }), n = await run(none, { at: undefined });
  assert.deepEqual([n.ok, Object.keys(none.s.cells)], [true, ['24.5,10.5']]);
});

test('called from outside the network: the cells are judged by the stock of their own', async () => {
  const g = vulcanus({ me: { x: 130.5, y: 126.5 } }), raw = g.h.bridge.raw.bind(g.h.bridge);
  g.h.bridge.raw = (async (q: { op: string; code?: string }) => {
    const a = await raw(q as never) as unknown as { result: string };
    if (!q.code?.endsWith(SITE) || !q.code.includes('"x":130.5')) return a;
    const { network, ...rest } = JSON.parse(a.result) as Site;
    return { ok: true, result: JSON.stringify({ ...rest, supply: {}, cells: [{ ...CASE, lacks: ['plastic-bar'] }] }) };
  }) as never;
  const r = await three(g);
  assert.deepEqual([r.ok, r.reason, g.s.placed, r.missing_parts], [true, undefined, 2, undefined]);
  assert.ok(g.me.x < 110, 'it walked there');
});

test('ground a teammate claims is passed over', async () => {
  const g = vulcanus(), r = await three(g, { cells: 2, claimed: async (b) => (b.left_top.y === 117 ? 'claimed by kit' : undefined) });
  assert.equal(r.ok, true, r.reason);
  assert.ok(Object.keys(g.s.cells).every((k) => !k.endsWith(',118.5')));
});

test('no pole for the way: nothing is placed and what is missing is named, in a dry run too', async () => {
  for (const dryRun of [true, false]) {
    const g = vulcanus({ poles: [{ ...POLE, x: 80 }], site: { supply: { ...stock, 'medium-electric-pole': 1 } } }), r = await three(g, { dryRun });
    assert.equal(r.ok, false);
    assert.match(r.reason!, /no pole reaches the place, and \d+ of \d+ (medium-electric-pole|substation) are neither in the network nor in your bag \(they go to /);
    assert.deepEqual([g.s.placed, g.s.seen.filter((x) => x !== 'map')], [0, []]);
  }
  const g = vulcanus({ poles: [] }), r = await three(g);
  assert.match(r.reason!, /no pole of the network is within sight/);
  const b = vulcanus({ site: { network: { id: 1, free: 0, all: 0 } } }), s = await three(b);
  assert.match(s.reason!, /no construction robots to set them/);
  assert.match(s.next!, /^build_plan with these poles: medium-electric-pole /);
  assert.equal(b.s.placed, 0);
});

test('the poles could not be drawn: no cell is placed', async () => {
  const g = vulcanus(), r = await three(g, { draw: async () => ({ ok: false, reason: 'an enemy is near' }) });
  assert.match(r.reason!, /no cell was placed: its poles could not be drawn: an enemy is near/);
  assert.equal(g.s.placed, 0);
});

test('the second cell comes down wrong: it is undone, the first stays and is told', async () => {
  let n = 0;
  const g = vulcanus({ down: (b) => { if (++n === 2) b.wires = []; } }), r = await three(g);
  assert.match(r.reason!, /^placed so far: 1 \(see placed\), then: the cell came out wrong .*it was undone/);
  assert.deepEqual([Object.keys(g.s.cells).length, g.s.undone, r.placed!.length], [1, 1, 5]);
  tidy(g);
});

test('cells: 1 to 10', async () => {
  for (const [cells, ok] of [[0, false], [1, true], [10, true], [11, false], [1.5, false]] as const) {
    const g = vulcanus({ free: () => true, site: { supply: { ...stock, 'medium-electric-pole': 99 } } });
    assert.equal((await three(g, { cells, dryRun: true })).ok, ok, String(cells));
  }
});

// ---------- requests too small ----------

/** As mall_cell had set them on 2026-12-25: one craft, and the machine waited for a robot after each. */
const FEW: Standing = { ...CASE, status: 'item_ingredient_shortage', lacks: ['plastic-bar'], asks: [{ name: 'electronic-circuit', count: 3 }, { name: 'plastic-bar', count: 3 }, { name: 'copper-cable', count: 5 }] };
const asker = () => { const asked: string[] = []; return { asked, request: (async (_h: unknown, q: { name: string; at: { x: number; y: number }; item: string; count: number }) => { asked.push(`${q.name} ${q.at.x},${q.at.y} ${q.count} ${q.item}`); return { ok: true }; }) as unknown as MallOptions['request'] }; };
const RAISED = ['requester-chest 95.5,121.5 16 electronic-circuit', 'requester-chest 95.5,121.5 16 plastic-bar', 'requester-chest 95.5,121.5 32 copper-cable'];

test('a cell that asks for too little: the refusal says it first, a dry run changes nothing, cells raises it and goes on', async () => {
  const a = asker(), no = await three(vulcanus({ stand: [FEW] }), { cells: undefined, at: { x: 96.5, y: 110.5 }, request: a.request });
  assert.match(no.reason!, /a minute then: first call again with x 96\.5, y 118\.5, dry_run false: its requester chest asks for only 3 electronic-circuit \(16 keep it at work\), 3 plastic-bar \(16 .*, 5 copper-cable \(32 .*, that call raises it; /);
  const dry = await three(vulcanus({ stand: [FEW] }), { dryRun: true, request: a.request });
  assert.match(dry.cells![0]!, /waits for robots to bring plastic-bar; its requester chest asks for only/);
  assert.deepEqual(a.asked, []);
  const g = vulcanus({ stand: [FEW] }), r = await three(g, { request: a.request });
  assert.deepEqual([r.ok, a.asked, g.s.placed, r.mended!.length], [true, RAISED, 2, 3]);
  const kept = asker(), k = await three(vulcanus({ stand: [FEW] }), { cells: 1, request: kept.request, claimed: async () => 'claimed by kit' });
  assert.deepEqual([k.ok, kept.asked], [true, []]);
  assert.match(k.notes!.join(), /stay too small: claimed by kit/);
});

test('called at the cell itself: a dry run says what is too small, the next call raises it', async () => {
  const cell = cellOf(cellBlueprint({ item: CASE_ITEM, recipe: CASE_ITEM, machine: 'assembling-machine-2', target: 200, full: 2400, requests: FEW.asks! }, '2.1.28').entities, [[3, 1, 4, 1]]).cell;
  const a = asker(), at = { x: 96.5, y: 118.5 };
  const dry = await three(vulcanus({ stand: [FEW], site: { cell } }), { cells: undefined, at, dryRun: true, request: a.request });
  assert.equal(dry.ok, false);
  assert.match(dry.reason!, /requests 3 electronic-circuit, 3 plastic-bar, 5 copper-cable instead of/);
  assert.match(dry.next!, /dry_run false: it raises the requests/);
  const g = vulcanus({ stand: [FEW], site: { cell } });
  g.s.cells['96.5,118.5'] = cell;
  const r = await three(g, { cells: undefined, at, request: a.request });
  assert.deepEqual([a.asked, g.s.placed, r.mended!.length], [RAISED, 0, 3]);
  const big = asker(), more = await three(vulcanus({ stand: [{ ...CASE, asks: CASE.asks!.map((x) => ({ ...x, count: x.count * 9 })) }] }), { cells: 1, request: big.request });
  assert.deepEqual([more.ok, big.asked, more.mended], [true, [], undefined], 'more than needed is left alone');
});

test('cells raises only what mall_cell itself wrote: one craft; what somebody set or cleared stays', async () => {
  const set = [{ name: 'electronic-circuit', count: 5 }, { name: 'plastic-bar', count: 5 }, { name: 'copper-cable', count: 5 }];
  for (const asks of [set, [], FEW.asks!.slice(1), FEW.asks!.map((x, k) => (k ? x : { ...x, count: 4 }))]) {
    const a = asker(), g = vulcanus({ stand: [{ ...FEW, asks }] }), r = await three(g, { request: a.request });
    assert.deepEqual([r.ok, a.asked, r.mended, g.s.placed], [true, [], undefined, 2]);
    const b = asker(), at = await three(vulcanus({ stand: [{ ...FEW, asks }] }), { cells: 3, at: { x: 96.5, y: 118.5 }, request: b.request });
    assert.deepEqual([at.ok, b.asked.length > 0], [true, true], 'the call names the cell');
  }
  const two = asker(), other = { ...FEW, x: 101.5, asks: set };
  assert.equal((await three(vulcanus({ stand: [FEW, other] }), { request: two.request })).ok, true);
  assert.deepEqual(two.asked, RAISED, 'only the one of the two');
});

test('the target is the stock of all cells together: shared, rounded up, said; one that stands keeps its own', async () => {
  const conditions = (g: ReturnType<typeof game>) => Object.values(g.s.cells).map((c) => c.feeder!.condition!.constant);
  const all = vulcanus({ stand: [] }), r = await three(all);
  assert.deepEqual([r.ok, conditions(all)], [true, [67, 67, 67]]);
  assert.match(r.line!, /while there are fewer than 67 in its own chest, all 3 cells together stop at 201/);
  assert.doesNotMatch(String(r.notes), /the target is shared/);
  for (const dryRun of [true, false]) {
    const g = vulcanus(), more = await three(g, { dryRun });
    assert.deepEqual(conditions(g), dryRun ? [] : [67, 67]);
    assert.match(more.line!, /all 3 cells together stop at 334/);
    assert.match(more.notes!.join(), /the target is shared, 67 for each new cell; the one at 96\.5, 118\.5 keeps its 200/);
  }
  const unnamed = vulcanus();
  assert.equal((await three(unnamed, { target: 0 })).ok, true);
  assert.deepEqual(conditions(unnamed), [67, 67], 'none named: what the standing one has, not one stack');
  const one = vulcanus({ stand: [] }), single = await three(one, { cells: undefined, at: { x: 96.5, y: 118.5 } });
  assert.deepEqual([single.ok, conditions(one)], [true, [200]]);
  assert.match(single.line!, /works while there are fewer than 200, its chest/);
});

test('shallows and shallow oil count as water: a player walks there, nothing can be built', () => {
  for (const lua of [SITE, ROOM, BARE]) assert.match(lua, /find_tiles_filtered\{area = area, collision_mask = \{'player', 'water_tile'\}\}/);
});

test('a claim that comes while it walks, draws the poles or types stops it before the next click', async () => {
  const late = (g: ReturnType<typeof game>, from: (seen: string[]) => boolean) => async () => (from(g.s.seen) ? 'claimed by kit' : undefined);
  const typed = vulcanus(), r = await three(typed, { claimed: late(typed, (l) => l.includes('type')) });
  assert.deepEqual([r.ok, typed.s.placed, typed.s.hand], [false, 0, null]);
  assert.match(r.reason!, /^nothing was placed: .*: claimed by kit\. Next: call again/);
  tidy(typed);
  let asked = 0;
  const walked = vulcanus({ me: { x: 99.5, y: 160 } }), poles = await three(walked, { claimed: async () => (walked.me.y < 150 && ++asked ? 'claimed by kit' : undefined) });
  assert.deepEqual([poles.ok, asked, walked.s.placed, walked.s.seen.some((x) => x.startsWith('poles'))], [false, 1, 0, false], 'nor are the poles drawn');
  const second = vulcanus(), s = await three(second, { claimed: async () => (second.s.placed ? 'claimed by kit' : undefined) });
  assert.deepEqual([s.ok, second.s.placed, second.s.hand], [false, 1, null]);
  assert.match(s.reason!, /^placed so far: 1 /);
});

test('a cell whose requester chest does not take from buffer chests gets the tick, whoever set its requests; a dry run says it', async () => {
  const off = { ...CASE, asks: CASE.asks!.map((x) => ({ ...x, count: x.count * 2 })), buffers: false, status: 'item_ingredient_shortage', lacks: ['electronic-circuit'] };
  const ticks = () => { const asked: string[] = []; return { asked, request: (async (_h: unknown, q: { at: { x: number; y: number }; item: string; count: number }) => { asked.push(`${q.at.x},${q.at.y} ${q.count} ${q.item}`); return { ok: true, ticked: true, line: 'already set' }; }) as unknown as MallOptions['request'] }; };
  const d = ticks(), dry = await three(vulcanus({ stand: [off] }), { dryRun: true, request: d.request });
  assert.deepEqual(d.asked, []);
  assert.match(dry.cells![0]!, /waits for robots to bring electronic-circuit; its requester chest does not take from buffer chests$/);
  const a = ticks(), r = await three(vulcanus({ stand: [off] }), { request: a.request });
  assert.deepEqual([r.ok, a.asked, r.mended], [true, ['95.5,121.5 32 electronic-circuit'], ['tick for buffer chests at 95.5, 121.5']], r.reason);
  assert.doesNotMatch(r.cells![0]!, /does not take/);
  for (const c of [{ ...off, buffers: true }, { ...off, asks: [] }, { ...off, asks: [{ name: CASE_ITEM, count: 4 }] }, { ...off, ghost: true }]) { const n = ticks(); await three(vulcanus({ stand: [c] }), { request: n.request }); assert.deepEqual(n.asked, []); }
});

test('a cell with a dark inserter is not finished: the part and the nearest pole are named, and more cells wait', async () => {
  const dark = { ...CASE, dark: [{ part: 'taker' as const, x: 97.5, y: 120.5, pole: { name: 'medium-electric-pole', x: 92.5, y: 118.5 } }] };
  const why = /not finished: no power at the inserter to the buffer chest at 97\.5, 120\.5: no pole reaches it, the nearest is the medium-electric-pole at 92\.5, 118\.5/;
  const all = await three(vulcanus({ stand: [dark] }), { cells: 1 }), more = await three(vulcanus({ stand: [dark] }), { cells: 3 });
  for (const r of [all, more]) { assert.equal(r.ok, false); assert.match(r.reason!, why); assert.equal(r.next, 'fix_power with inserter at 97.5, 120.5'); }
  const cell = cellOf(cellBlueprint({ item: CASE_ITEM, recipe: CASE_ITEM, machine: 'assembling-machine-2', target: 200, full: 2400, requests: CASE.asks! }, '2.1.28').entities, [[3, 1, 4, 1]]).cell;
  const own = await three(vulcanus({ stand: [dark], site: { cell } }), { cells: undefined, at: { x: 96.5, y: 118.5 }, dryRun: true });
  assert.deepEqual([own.ok, own.problems!.length, own.next], [false, 1, 'fix_power with inserter at 97.5, 120.5']);
  assert.match(own.reason!, why);
  const dead = { ...CASE, dark: [{ part: 'machine' as const, x: 96.5, y: 118.5, plugged: true, pole: { name: 'substation', x: 90, y: 118 } }] };
  assert.match((await three(vulcanus({ stand: [dead] }), { cells: 1 })).reason!, /no power at the machine at 96\.5, 118\.5: its line gives none \(substation at 90, 118\)/);
});

test('new cells without power yet: each is told as not finished, with the pole it waits for', async () => {
  const r = await three(vulcanus({ site: { unpowered: ['machine', 'taker'] } }));
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.unfinished!.length, 2);
  assert.match(r.line!, /\. Not finished yet: .*: no power before the medium-electric-pole at .* stands/);
  assert.match(r.next!, /call again at .* with cells 3 and dry_run true: it says what has no power$/);
  assert.equal((await three(vulcanus())).unfinished, undefined);
});

test('the place found lies behind the turrets when it can; open ground is taken with a line that says what comes first', async () => {
  const south = { x: 96.5, y: 200 }, known = { dangers: async () => [{ ...south, worm: false }] } as unknown as Known;
  const one = async (ring: Ring, free = east) => { const g = vulcanus({ ring, free }); useKnown(g.h.bridge, known); const r = await three(g, { cells: 2 }); assert.equal(r.ok, true, r.reason); return { r, at: Object.keys(g.s.cells)[0]!.split(',').map(Number) as [number, number] }; };
  // The turrets stand north of the row at y 124.5: a cell there would lie outside of them.
  const row: Ring = { turrets: [90, 96, 102, 108, 114].map((x) => ({ x, y: 123 })), machines: [] };
  const behind = await one(row);
  assert.ok(behind.at[1] < 123, String(behind.at));
  assert.doesNotMatch(behind.r.notes?.join() ?? '', /open ground/);
  const out = await one(row, (p) => p.x > 95 && p.y > 124);
  assert.match(out.r.notes!.join(), /\S+, \S+ is open ground toward the nest at 97, 200, with no turret between: first robot_build a row of laser-turret at about \d+, 1[34]\d\b/);
  const p = { x: 0, y: 0 }, nest = { x: 0, y: 100 }, open = (turrets: Pos2[], machines: Pos2[] = [], nests = [nest]) => openTo(p, nests, { turrets, machines });
  type Pos2 = { x: number; y: number };
  assert.deepEqual([open([]), open([{ x: 0, y: 25 }]), open([{ x: 0, y: 25.1 }]), open([{ x: 0, y: -10 }])], [nest, undefined, nest, nest]);
  assert.deepEqual([open([], [{ x: 2, y: 8 }]), open([], [{ x: 2, y: 5 }]), open([], [], [{ x: 0, y: 151 }]), open([], [], [])], [undefined, nest, undefined, undefined]);
});

test('when the nests or the turrets round the place cannot be read, the cell is placed all the same and the notes say so', async () => {
  const nests = { dangers: async () => [{ x: 96.5, y: 200, worm: false }] } as unknown as Known, broken = { dangers: async () => { throw new Error('the board is gone'); } } as unknown as Known;
  for (const [ring, known, why] of [['fails', nests, 'the look broke off'], [undefined, broken, 'the board is gone']] as const) {
    const g = vulcanus(ring ? { ring } : {});
    useKnown(g.h.bridge, known);
    const r = await three(g, { cells: 2 });
    assert.deepEqual([r.ok, g.s.placed], [true, 1], r.reason);
    assert.match(r.notes!.join('; '), new RegExp(`not read whether turrets stand between the place and the nests: .*${why}`));
    assert.doesNotMatch(r.notes!.join('; '), /open ground/);
    tidy(g);
  }
});

// ---------- a recipe with a fluid ----------

/** A recipe with one fluid ingredient; port as the read takes it from the prototype's fluid box of a machine facing north. */
const WET = { name: ITEM, enabled: true, machines: ['assembling-machine-2', 'assembling-machine-3'], fluid: true, fluids: [{ name: 'water', amount: 100 }], spills: false, port: { direction: 0, x: 0, y: -2 }, products: 1, built: true, rate: { energy: 10, amount: 10, bonus: 0 }, ingredients: [{ name: 'iron-ore', amount: 1 }, { name: 'stone-brick', amount: 5 }] };

test('one fluid: a dry run names the fluid and the pipe tile, and asks only for the solid ingredients', async () => {
  const g = game({ site: { recipe: WET } });
  const r = await run(g, { dryRun: true });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.cell!.fluid, r.cell!.pipe_tile], ['water', '20.5, 8.5']);
  assert.deepEqual(Object.keys(r.cell!.requests as object), ['iron-ore', 'stone-brick']);
  assert.match(r.line!, /water comes by pipe to the tile 20\.5, 8\.5, north of the machine: a pipe must bring it there; none is there yet: route_pipe/);
});

test('one fluid: the cell is placed as any other, facing north, and the next step is the pipe', async () => {
  const g = game({ site: { recipe: WET } });
  const r = await run(g);
  assert.deepEqual([r.ok, r.reason, g.s.placed], [true, undefined, 1]);
  assert.equal(r.placed!.length, 5);
  assert.match(r.next!, /^route_pipe water to the tile 20\.5, 8\.5/);
  assert.match(r.line!, /a pipe must bring it there; none is there yet: route_pipe/);
  tidy(g);
});

test('one fluid: the machine is turned as the port says, and a standing one turned otherwise is a fault', () => {
  const spec = { item: ITEM, recipe: ITEM, machine: 'assembling-machine-2', target: 50, full: 2400, requests: [], fluid: { name: 'water', direction: 4, pipe: { x: 2, y: 0 } } };
  const b = cellBlueprint(spec, '2.1.28');
  assert.equal(b.entities[0]!.direction, 4);
  const cell = cellOf(b.entities, b.wires).cell;
  assert.deepEqual(cellFaults(cell, spec), []);
  assert.match(cellFaults({ ...cell, machine: { ...cell.machine!, direction: 8 } }, spec).join(), /direction 8 instead of 4/);
});

test('two fluids, a fluid product, no fluid input: refused with the reason, nothing clicked', async () => {
  const cases: [Partial<NonNullable<Site['recipe']>>, RegExp][] = [
    [{ fluids: [{ name: 'water', amount: 1 }, { name: 'lubricant', amount: 1 }] }, /has 2 fluids: this cell takes one/],
    [{ spills: true }, /has a fluid product/],
    [{ port: undefined }, /has no fluid input/],
  ];
  for (const [change, want] of cases) {
    const g = game({ site: { recipe: { ...WET, ...change } } });
    const r = await run(g);
    assert.equal(r.ok, false);
    assert.match(r.reason!, want);
    assert.equal(g.s.placed, 0);
  }
});

test('one fluid: a pipe of another fluid beside the pipe tile refuses the place', async () => {
  const g = game({ site: { recipe: WET, foreign: [{ name: 'pipe', x: 21.5, y: 8.5, fluid: 'crude-oil' }] } });
  const r = await run(g, { dryRun: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /a pipe at 20\.5, 8\.5 would join another fluid: crude-oil of the pipe at 21\.5, 8\.5/);
});

test('one fluid: a standing cell without it is said to be without it', async () => {
  const spec = { item: ITEM, recipe: ITEM, machine: 'assembling-machine-2', target: 50, full: 2400, requests: mallPlan({ ...(await dry()).site }, ITEM, AT, 0).spec!.requests, fluid: { name: 'water', direction: 0, pipe: { x: 0, y: -2 } } };
  const b = cellBlueprint(spec, '2.1.28');
  const g = game({ stand: [{ name: 'assembling-machine-2', x: AT.x, y: AT.y, ghost: false, status: 'fluid_ingredient_shortage', dry: 'water', have: 0, target: 50 }], site: { recipe: WET, cell: cellOf(b.entities, b.wires).cell } });
  const r = await run(g, { dryRun: true });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /has no water: no pipe brings it to 20\.5, 8\.5/);
  assert.equal(r.next, 'route_pipe water to the tile 20.5, 8.5');
});
/** The site as the fake reads it, with the fluid recipe. */
async function dry(): Promise<{ site: Site }> {
  const g = game({ site: { recipe: WET } });
  return { site: JSON.parse((await g.h.bridge.raw({ op: 'lua', code: SITE } as never) as unknown as { result: string }).result) as Site };
}

// The fake does not run Lua: this holds both reads to the rule for a pipe on the pipe's tile.
test('one fluid: the reads pass over a pipe on the pipe tile that may bring the fluid, and name another fluid', () => {
  for (const read of [SITE, ROOM]) {
    assert.match(read, /\(t ~= 'pipe' and t ~= 'pipe-to-ground'\) or \(t == 'pipe-to-ground' and e\.direction ~= open\) then return false/);
    assert.match(read, /local open = port\.y < -1 and 8 or port\.x > 1 and 12 or 4/);
    assert.match(read, /if e\.name ~= 'entity-ghost' then/);
    assert.match(read, /local x, other, cut = alien\(e, 1, fluid\)/);
    assert.match(read, /local _, other, cut = alien\(e, i, fluid\)/);
    assert.match(read, /todo\[#todo\+1\] = \{t, c\.target_fluidbox_index\}/);
    assert.match(read, /g\.foreign\[#g\.foreign\+1\] = \{name = x\.name/);
  }
  assert.match(SITE, /ground\(tilebox\(A\.x \+ pipe\.x, A\.y \+ pipe\.y\), o, piped\(pipe, /);
  assert.match(ROOM, /clear\(tilebox\(x, y\), piped\(A\.port, A\.port\.fluid, g\), g\) and not g\.wrong/);
  assert.match(ROOM, /o\.free\[i\] = #other == 0/);
});

test('one fluid: with a pipe there already, route_pipe is not named', async () => {
  for (const dryRun of [true, false]) {
    const g = game({ site: { recipe: WET, piped: true } });
    const r = await run(g, { dryRun });
    assert.equal(r.ok, true, r.reason);
    assert.match(r.line!, /a pipe must bring it there; a pipe is there already/);
    assert.doesNotMatch(`${r.line} ${r.next}`, /route_pipe/);
    if (!dryRun) assert.match(r.next!, /see that the pipe at 20\.5, 8\.5 brings water/);
  }
});

test('one fluid: a row of cells names the pipe tile of every one, and route_pipe only for those without a pipe', async () => {
  for (const [laid, piped] of [[undefined, false], [() => true, true]] as const) {
    const g = game({ site: { recipe: WET, ...(piped ? { piped } : {}) }, free: (p) => p.y === AT.y, ...(laid ? { laid } : {}) });
    const r = await run(g, { cells: 3 });
    assert.equal(r.ok, true, r.reason);
    const tiles = r.placed!.filter((t) => t.startsWith('assembling-machine-2 ')).map((t) => { const [x, y] = t.slice('assembling-machine-2 '.length).split(', ').map(Number); return `${x}, ${y! - 2}`; });
    assert.equal(tiles.length, 3);
    const clause = r.next!.split(', then ')[0]!;
    for (const t of tiles) { assert.ok(clause.includes(t), `${t} not in ${r.next}`); assert.ok(r.line!.includes(t)); }
    assert.match(clause, piped ? /^see that the pipe at / : /^route_pipe water to the tiles /);
    assert.equal(/route_pipe/.test(r.line!), !piped);
  }
});

test('one fluid: when where the pipe joins cannot be read, the refusal has the error', async () => {
  const g = game({ site: { recipe: { ...WET, port: undefined }, unread: ['fluid input of assembling-machine-2: no member positions'] } });
  const r = await run(g);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /where the pipe joins could not be read: fluid input of assembling-machine-2: no member positions/);
  assert.doesNotMatch(r.reason!, /has no fluid input/);
  assert.equal(g.s.placed, 0);
  assert.match(SITE, /o\.visible = true\no\.unread = unread/);
});

test('one fluid: a standing dry cell with a pipe there is told to join it to the fluid', async () => {
  const g = game({ stand: [{ name: 'assembling-machine-2', x: AT.x, y: AT.y, ghost: false, status: 'fluid_ingredient_shortage', dry: 'water', piped: true, have: 0, target: 50 }], site: { recipe: WET } });
  const r = await run(g, { dryRun: true, at: { x: 40, y: 10 } });
  assert.match(r.reason!, /has no water: the pipe at 20\.5, 8\.5 brings none/);
  assert.equal(r.next, 'join the pipe at 20.5, 8.5 to a source of water');
});

test('one fluid: a standing dry cell with something else on its pipe tile says what is there', async () => {
  const cases: [NonNullable<Standing['wrong']>, RegExp][] = [
    [{ fluid: 'crude-oil' }, /on its pipe tile 20\.5, 8\.5 is a pipe that belongs to crude-oil/],
    [{ name: 'pipe-to-ground', ghost: false }, /on its pipe tile 20\.5, 8\.5 is a pipe-to-ground that does not open toward the machine/],
    [{ name: 'iron-chest', ghost: true }, /on its pipe tile 20\.5, 8\.5 is a ghost of iron-chest/],
  ];
  for (const [wrong, want] of cases) {
    const g = game({ stand: [{ name: 'assembling-machine-2', x: AT.x, y: AT.y, ghost: false, status: 'fluid_ingredient_shortage', dry: 'water', wrong, have: 0, target: 50 }], site: { recipe: WET } });
    const r = await run(g, { dryRun: true, at: { x: 40, y: 10 } });
    assert.match(r.reason!, want);
    assert.doesNotMatch(r.reason!, /no pipe brings it/);
    assert.match(r.next!, /^take up what is at 20\.5, 8\.5.*, then route_pipe water to the tile 20\.5, 8\.5$/);
  }
  assert.match(SITE, /q\.wrong = \{fluid = other\.fluid\}/);
});

test('one fluid: a run that was not fully checked is said so, in the dry run, the placed answer and at a cell that stands', async () => {
  const said = /the pipe run at 20\.5, 8\.5 was not fully checked for another fluid \(too long, or partly out of sight\)/;
  for (const dryRun of [true, false]) {
    const g = game({ site: { recipe: WET, piped: true, unchecked: true } });
    const r = await run(g, { dryRun });
    assert.equal(r.ok, true, r.reason);
    assert.match(r.line!, said);
    const whole = await run(game({ site: { recipe: WET, piped: true } }), { dryRun });
    assert.doesNotMatch(`${whole.line} ${whole.notes}`, /not fully checked/);
  }
  const b = cellBlueprint({ item: ITEM, recipe: ITEM, machine: 'assembling-machine-2', target: 50, full: 2400, requests: mallPlan((await dry()).site, ITEM, AT, 0).spec!.requests, fluid: { name: 'water', direction: 0, pipe: { x: 0, y: -2 } } }, '2.1.28');
  const here = await run(game({ stand: [{ name: 'assembling-machine-2', x: AT.x, y: AT.y, ghost: false }], site: { recipe: WET, unchecked: true, cell: cellOf(b.entities, b.wires).cell } }), { dryRun: true });
  assert.match(here.notes!.join(), said);
  // a row: the other places are known from the search for room
  const g = game({ site: { recipe: WET }, free: (p) => p.y === AT.y, cut: (p) => p.x !== AT.x });
  const r = await run(g, { cells: 3, dryRun: true });
  assert.match(r.line!, /the pipe run at [\d.]+, 8\.5 and [\d.]+, 8\.5 was not fully checked/);
  assert.doesNotMatch(r.line!.split('not fully checked')[0]!.split('the pipe run at')[1]!, /^ 20\.5,/);
});

/** The walk of the reads, run by a real Lua on made-up pipes: a chain from the pipe tile at 0, 0 northward. */
const LUA = spawnSync('lua', ['-v']).status === 0;
const walkLua = (lua: string, body: string): string[] => {
  const code = lua.slice(lua.indexOf('local runs, left'), lua.indexOf("-- A pipe on the pipe's tile"));
  return execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `local WALK = ${WALK}
local force = {name = 'player'}
local hidden, reads = {}, 0
function force.is_chunk_visible(_, c) return not hidden[c[2]] end
function force.is_chunk_charted() return true end
local function chunk(x, y) return {math.floor(x / 32), math.floor(y / 32)} end
local things, surf = {}, {}
function surf.find_entities_filtered() return {things[1]} end
${code}
local units = 0
-- n pipes from the tile northward; the last one feeds a machine that holds what
local function run(n, what)
  units = units + 1000000
  local l = {}
  for k = 1, n + 1 do
    local e = {unit_number = units + k, type = k > n and 'assembling-machine' or 'pipe', name = 'x', force = force, fluids_count = 1, position = {x = 0.5, y = 0.5 - k}}
    e.get_fluid = function() reads = reads + 1 end
    e.get_fluid_filter = function() if k > n and what then return {name = what} end end
    e.get_fluid_box_pipe_connections = function()
      local c = {{target = l[k + 1], target_fluidbox_index = 1, target_position = {x = 0.5, y = 0.5 - k - 1}, connection_type = 'normal'}}
      if k == 1 then c[2] = {target_position = {x = 0.5, y = 0.5}, connection_type = 'normal'} else c[2] = {target = l[k - 1], target_fluidbox_index = 1, target_position = {x = 0.5, y = 0.5 - k + 1}, connection_type = 'normal'} end
      return c
    end
    l[k] = e
  end
  things[1] = l[1]
  return l
end
local function ask(y) local out = {} local cut = foreign(0.5, y or 0.5, 'water', out) print((out[1] and out[1].fluid or '-') .. ' ' .. tostring(cut)) end
${body}
` }).trim().split('\n');
};

test('one fluid: the walk says when it did not read the whole run, at the limit and at pipes out of sight', { skip: !LUA && 'no lua here' }, () => {
  for (const lua of [SITE, ROOM]) {
    // the limit: the box asked about is free of it; exactly WALK boxes past it are read
    assert.deepEqual(walkLua(lua, `run(${WALK}, 'crude-oil') ask()`), ['crude-oil false']);
    assert.deepEqual(walkLua(lua, `run(${WALK + 1}, 'crude-oil') ask()`), ['- true']);
    // out of sight: the chunk north of the tile's
    assert.deepEqual(walkLua(lua, `hidden[-2] = true run(40, 'crude-oil') ask()`), ['- true']);
    assert.deepEqual(walkLua(lua, `run(40, 'crude-oil') ask() run(40) ask()`), ['crude-oil false', '- false']);
    // a run is walked once, and one limit holds for the whole query; the box beside the tile is still read
    assert.deepEqual(walkLua(lua, `run(50) ask() local n = reads ask() print(reads - n)`), ['- false', '- false', '0']);
    assert.deepEqual(walkLua(lua, `run(${WALK + 50}) ask() run(5, 'crude-oil') ask() run(0, 'crude-oil') ask()`), ['- true', '- true', 'crude-oil false']);
    // a box that does not lead onto the tile is not walked
    assert.deepEqual(walkLua(lua, `run(50) ask(7.5) print(reads)`), ['- false', '0']);
  }
});

test('the used blueprint does not stay in the bag; when it cannot be deleted a note says so', async () => {
  const g = game();
  assert.equal((await run(g)).ok, true);
  assert.deepEqual(g.s.binned, [`mall ${ITEM}`]);
  const looked = game();
  await run(looked, { dryRun: true });
  assert.deepEqual(looked.s.binned, [], 'nothing was imported');
  const wrong = game({ held: (b) => { b.entities.pop(); } });
  assert.deepEqual([(await run(wrong)).ok, wrong.s.binned], [false, [`mall ${ITEM}`]]);
  const stays = await run(game({ noBin: true }));
  assert.equal(stays.ok, true);
  assert.match(stays.notes!.join(), /the used blueprint "mall laser-turret" stays in your bag: the bin was not found/);
});

test('a full bag: nothing is taken into the hand, nothing is placed', async () => {
  const g = game({ room: [0] });
  const r = await run(g);
  assert.deepEqual([r.ok, r.reason, g.s.placed, g.s.typed.length], [false, 'nothing was placed: your bag is full: put something into a chest first', 0, 0]);
  tidy(g);
});

test('a bag that fills up on the way: the string is not typed either', async () => {
  const g = game({ room: [1, 0] });
  const r = await run(g);
  assert.deepEqual([r.ok, g.s.placed, g.s.typed.length], [false, 0, 0]);
  assert.match(r.reason!, /your bag is full/);
  tidy(g);
});

test('the bag fills up while the cell comes down: the answer begins with the blueprint in the hand', async () => {
  const g = game();
  g.h.clearCursor = async () => (g.s.hand ? { ok: false, reason: 'cursor not cleared: the bag is full' } : { ok: true });
  const r = await run(g);
  assert.equal(r.ok, true, r.reason);
  assert.match(r.line!, /^your hand still holds the blueprint \(cursor not cleared: the bag is full\)\. the cell of laser-turret is placed/);
  assert.match(r.next!, /^walk to open ground and put something from the bag into a chest/);
  const bad = game({ noUndo: true, down: (b) => { b.entities.pop(); } });
  bad.h.clearCursor = async () => (bad.s.hand ? { ok: false, reason: 'cursor not cleared: the bag is full' } : { ok: true });
  assert.match((await run(bad)).reason!, /^your hand may still hold the blueprint/);
});

test('a failure looks at the place: what stands there all the same is named', async () => {
  const g = vulcanus();
  const r = await three(g, { draw: async () => { // as it happened: the clicks of the pole drawing stamped the cell
    const at = { x: 101.5, y: 118.5 };
    g.s.ghosts.push({ name: 'assembling-machine-2', x: at.x, y: at.y }, { name: 'buffer-chest', x: at.x + 5, y: at.y }, { name: 'medium-electric-pole', x: at.x + 2, y: at.y });
    return { ok: false, reason: 'the game did not take the ghost there' };
  } });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /^no cell was placed: its poles could not be drawn: .*\. Of the cell there stands or is a ghost all the same: assembling-machine-2 at 101\.5, 118\.5; buffer-chest at 106\.5, 118\.5$/);
});

test('the same item again, with a cell of it drawn: refused with its place until cells asks for one more', async () => {
  const g = game();
  assert.equal((await run(g)).ok, true);
  const r = await run(g, { at: { x: 40, y: 10 } });
  assert.deepEqual([r.ok, g.s.placed], [false, 1]);
  assert.match(r.reason!, /laser-turret already has a cell: assembling-machine-2 at 20\.5, 10\.5/);
});
