// A blueprint left in the hand comes down once more at every click on the world. The real Player against a fake client: its clicks on the
// ground and the map empty the hand first or are refused, a full bag drops the blueprint, and the usual click asks nothing more.
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { MOUSE } from '../../src/keys.ts';

type World = { hand?: string; count?: number; full?: boolean; map?: boolean; window?: boolean; /** Something stands within 20 tiles on every side. */ crowded?: boolean; /** Things on the ground round the body, by box. */ things?: [number, number, number, number][]; /** Z does nothing. */ noDrop?: boolean; /** The gui op fails. */ blind?: boolean };
/** The client: Q needs room in the bag for what is no throw-away, Z drops, a left click on the world stamps what the hand holds. */
function game(o: World = {}) {
  const s = { hand: o.hand, full: !!o.full, map: !!o.map, window: !!o.window, mouse: { x: 640, y: 360 }, stamps: [] as { x: number; y: number }[], clicks: [] as { x: number; y: number }[], keys: [] as string[], ground: [] as string[], droppedAt: [] as { x: number; y: number }[], reads: [] as string[] };
  const onWindow = () => s.window && s.mouse.x >= 400 && s.mouse.x <= 800 && s.mouse.y >= 100 && s.mouse.y <= 400;
  const onBar = () => s.mouse.y > 680 && s.mouse.x > 400 && s.mouse.x < 440;
  const act = (q: Record<string, any>) => {
    if (q.op === 'seq') { for (const x of q.steps) act(x); return; }
    if (q.op === 'mouse_move') s.mouse = { x: q.x, y: q.y };
    if (q.op === 'mouse_button' && q.down && q.button === MOUSE.left) { s.clicks.push({ ...s.mouse }); if (s.hand && !onWindow() && !onBar()) s.stamps.push({ ...s.mouse }); }
    if (q.op !== 'key' || !q.down) return;
    s.keys.push(q.key);
    if (q.key === 'Q' && !s.full) s.hand = undefined;
    if (q.key === 'Z' && s.hand && !s.map && !o.noDrop) { s.ground.push(s.hand); s.droppedAt.push({ x: (s.mouse.x - 640) / 32, y: (s.mouse.y - 360) / 32 }); s.hand = undefined; }
    if (q.key === 'M') s.map = !s.map;
    if (q.key === 'Escape') s.window = false;
  };
  const lua = (code: string): unknown => {
    if (s.map && code.includes('get_main_inventory()') && !code.includes('crafting_queue_progress')) throw new Error('attempt to get length of a nil value'); // as in the client: no bag in the remote view
    if (code.includes('crafting_queue_progress')) { s.reads.push('self'); return { position: { x: 0, y: 0 }, render_mode: s.map ? 'chart' : 'game', opened: s.window ? 'controller' : 'none', cursor: s.hand ? { name: s.hand, count: o.count ?? 1 } : null, selected: null /* as read in a client with a blueprint in the hand */, inventory: [], walking: { walking: false }, crafting: [] }; }
    if (code.includes('ticks_to_respawn')) { s.reads.push('life'); return { alive: true, tick: 1, position: { x: 0, y: 0 }, hand: s.hand ?? '\0' }; }
    if (code.includes('physical_surface.name')) { s.reads.push('view'); return { position: { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: s.map ? 'chart' : 'game' }; }
    if (code.includes('return tostring(#game')) { s.reads.push('size'); return 3; }
    if (code.includes('get_main_inventory()')) { s.reads.push('slots'); return s.full ? [[1, 'coal', 50], [2, 'coal', 50], [3, 'coal', 50]] : []; }
    if (code.includes('math.sqrt(out[i][2])')) { s.reads.push('nearby'); return (o.crowded ? [[-20, -20, 20, 20]] : o.things ?? []).map(([x, y, a, b]) => ({ name: 'transport-belt', type: 'transport-belt', position: { x: (x! + a!) / 2, y: (y! + b!) / 2 }, box: { left_top: { x, y }, right_bottom: { x: a, y: b } } })); }
    s.reads.push('other'); return {};
  };
  const gui = () => {
    s.reads.push('gui');
    if (o.blind) return { ok: false, error: 'busy' };
    return { ok: true, widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1], ['N4agui6WindowE', 0, 0, 1280, 720, 1, 0, 0], ['8ItemSlot', 400, 680, 40, 40, 2, 0, 1], ...(s.window ? [['12CharacterGui', 400, 100, 400, 300, 1, 0, 0]] : []),
      ...(s.map ? [['N20RemoteControllerView11FrameAroundE', 0, 0, 1280, 720, 1, 0, 0]] : [])] }; // as read in a client
  };
  const bridge = { raw: async (q: Record<string, any>) => { if (q.op === 'lua') return { ok: true, result: JSON.stringify(lua(q.code)) }; if (q.op === 'gui') return gui(); act(q); return { ok: true }; }, close() {} };
  const p = new Player(bridge as any, 'a');
  p.window = { w: 1280, h: 720, pxPerPt: 1 };
  return { p, s };
}
const GROUND = { x: 300, y: 300 };

test('a click with an empty hand asks nothing but the life read there always was', async () => {
  const { p, s } = game();
  await p.click(GROUND);
  await p.click(GROUND);
  await p.ctrlClick(GROUND);
  assert.deepEqual([s.reads, s.clicks.length], [['life'], 3]);
});

test('an ordinary item in the hand is the tool\'s own business: no look, the click goes', async () => {
  const { p, s } = game({ hand: 'inserter' });
  await p.click(GROUND);
  assert.deepEqual([s.reads, s.clicks.length, s.keys], [['life'], 1, []]);
});

for (const hand of ['blueprint', 'blueprint-book', 'deconstruction-planner', 'upgrade-planner']) test(`a ${hand} nobody meant leaves the hand before the first click`, async () => {
  const { p, s } = game({ hand });
  await p.click(GROUND);
  assert.deepEqual([s.stamps, s.clicks, s.hand, s.keys], [[], [GROUND], undefined, ['Q']]);
});

test('the click a tool means to stamp with goes without a look; the next one of another kind does not', async () => {
  const { p, s } = game({ hand: 'blueprint' });
  await p.click(GROUND, MOUSE.left, 40, 'blueprint');
  assert.deepEqual([s.stamps.length, s.reads, s.keys], [1, ['life'], []]);
  await p.click(GROUND);
  assert.deepEqual([s.stamps.length, s.hand], [1, undefined]);
  const q = game({ hand: 'deconstruction-planner' });
  await q.p.click(GROUND, MOUSE.left, 40, 'blueprint');
  assert.equal(q.s.stamps.length, 0, 'a mark for a blueprint does not pass a planner');
});

test('a press without a move: the hand is emptied and the mouse is where it was', async () => {
  const { p, s } = game({ hand: 'blueprint' });
  await p.seq([{ op: 'mouse_move', ...GROUND }]);
  await p.seq([{ op: 'mouse_button', button: MOUSE.left, down: true }]);
  await p.releaseAll();
  assert.deepEqual([s.stamps, s.clicks], [[], [GROUND]]);
});

test('a full bag: the blueprint is dropped on free ground, the click is refused and says so; called again it goes', async () => {
  const { p, s } = game({ hand: 'blueprint', full: true, things: [[-3, -3, 1.6, 3]] }); // belts and chests all round but to the right
  await assert.rejects(p.click(GROUND), /nothing was clicked: your hand held a blueprint\. It is free now \(the bag was full: the blueprint was dropped on the ground\): call again/);
  assert.deepEqual([s.stamps, s.clicks, s.ground], [[], [], ['blueprint']]);
  assert.ok(s.droppedAt[0]!.x >= 2, JSON.stringify(s.droppedAt));
  await p.click(GROUND);
  assert.deepEqual([s.stamps, s.clicks], [[], [GROUND]]);
});

test('a drop the game refuses: one Z, under 3 s', async () => {
  const { p, s } = game({ hand: 'blueprint', full: true, noDrop: true }), t0 = Date.now();
  await assert.rejects(p.click(GROUND), /nothing was clicked: your hand holds a blueprint.*it could not be dropped here: put something from the bag into a chest/);
  assert.equal(s.keys.filter((k) => k === 'Z').length, 1);
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
  assert.deepEqual(s.clicks, []);
});

test('nowhere to drop it: no click, and the reason names the thing and what frees it', async () => {
  for (const o of [{ crowded: true }, { crowded: true, blind: true }]) {
    const { p, s } = game({ hand: 'blueprint', full: true, ...o });
    await assert.rejects(p.click(GROUND), /nothing was clicked: your hand holds a blueprint.*bag is full.*put something from the bag into a chest/);
    await assert.rejects(p.ctrlClick(GROUND), /nothing was clicked/);
    assert.deepEqual([s.clicks, s.ground, s.hand], [[], [], 'blueprint']);
  }
});

test('the drag that pans the open map (look_at): Q frees the hand and the map stays; with a full bag the map closes and the drag is refused', async () => {
  const drag = [{ op: 'mouse_move', ...GROUND }, { op: 'mouse_button', button: MOUSE.left, down: true }, { op: 'mouse_move', x: 400, y: 300 }, { op: 'mouse_button', button: MOUSE.left, down: false }];
  const a = game({ hand: 'blueprint', map: true });
  await a.p.seq(drag);
  assert.deepEqual([a.s.stamps, a.s.clicks.length, a.s.map], [[], 1, true]);
  const b = game({ hand: 'blueprint', map: true, full: true });
  await assert.rejects(b.p.seq(drag), /nothing was clicked: your hand held a blueprint. It is free now.*dropped on the ground.*call again/);
  assert.deepEqual([b.s.stamps, b.s.clicks, b.s.hand, b.s.ground], [[], [], undefined, ['blueprint']]);
  await b.p.seq(drag);
  assert.deepEqual([b.s.stamps, b.s.clicks.length], [[], 1]);
});

test('a click on a window or on a slot of the hotbar passes with the blueprint in the hand', async () => {
  const { p, s } = game({ hand: 'blueprint', full: true, window: true });
  await p.click({ x: 500, y: 200 });
  await p.click({ x: 420, y: 700 });
  assert.deepEqual([s.clicks.length, s.stamps, s.hand, s.keys], [2, [], 'blueprint', []]);
  await p.click(GROUND).catch(() => {});
  assert.deepEqual(s.stamps, [], 'beside the window is the world');
});

test('insert_into and open with a blueprint in the hand and a full bag stamp nothing', async () => {
  const { p, s } = game({ hand: 'blueprint', full: true });
  await p.insertInto({ name: 'iron-chest', position: { x: 2, y: 2 } }, 'coal', 5).catch(() => {});
  await p.openEntity({ name: 'iron-chest', position: { x: 2, y: 2 } }).catch(() => {});
  assert.deepEqual(s.stamps, []);
});

/** A bag of three slots with blueprints by name, the character screen and the window of a blueprint item with its row of buttons. */
function bagWith(names: (string | null)[], o: { noButtons?: boolean } = {}) {
  const s = { bag: [...names], screen: 'none' as 'none' | 'controller' | 'item', open: -1, mouse: { x: 0, y: 0 }, clicks: 0 };
  const act = (q: Record<string, any>) => {
    if (q.op === 'seq') { for (const x of q.steps) act(x); return; }
    if (q.op === 'mouse_move') s.mouse = { x: q.x, y: q.y };
    if (q.op === 'key' && q.down) { if (q.key === 'E') s.screen = s.screen === 'none' ? 'controller' : 'none'; if (q.key === 'Escape') s.screen = 'none'; }
    if (q.op !== 'mouse_button' || !q.down) return;
    s.clicks++;
    const k = Math.floor((s.mouse.x - 400) / 25);
    if (s.screen === 'controller' && q.button === MOUSE.right && s.bag[k]) { s.screen = 'item'; s.open = k; } // as in a client (2.1.28)
    else if (s.screen === 'item' && q.button === MOUSE.left && s.mouse.x > 640 && s.mouse.x < 660) { s.bag[s.open] = null; s.screen = 'controller'; }
  };
  const lua = (code: string): unknown => {
    if (code.includes('s.label == A.label')) { const label = JSON.parse(/\[==\[(.*?)\]==\]/s.exec(code)![1]!).label, l = s.bag.flatMap((n, i) => (n === label ? [i + 1] : [])); return { n: l.length, slot: l[0], open: s.screen === 'item' && s.bag[s.open] === label }; }
    if (code.includes('crafting_queue_progress')) return { position: { x: 0, y: 0 }, render_mode: 'game', opened: s.screen, cursor: null, selected: null, inventory: [], walking: { walking: false }, crafting: [] };
    if (code.includes('ticks_to_respawn')) return { alive: true, tick: 1, position: { x: 0, y: 0 }, hand: '\0' };
    if (code.includes('return tostring(#game')) return 3;
    return {};
  };
  const gui = () => ({ ok: true, widgets: [['12TopContainer', 0, 0, 1280, 720, 0, 0, -1],
    ...(s.screen === 'controller' ? [['13ControllerGui', 390, 90, 400, 300, 1, 0, 0], ['12InventoryGui', 400, 100, 75, 25, 2, 0, 1], ['N4agui5TableE', 400, 100, 75, 25, 3, 0, 2], ...[0, 1, 2].map((i) => ['16InventoryGuiSlot', 400 + 25 * i, 100, 25, 25, 4, i, 3])] : []),
    ...(s.screen === 'item' ? [['17BlueprintSetupGui', 390, 121, 500, 417, 1, 0, 0], ['N4agui14HorizontalFlowE', 400, 147, 265, 18, 2, 0, 1], ...(o.noButtons ? [] : [['10IconButton', 607, 147, 17, 17, 3, 0, 2], ['21ExportBlueprintButton', 627, 147, 17, 17, 3, 1, 2], ['10IconButton', 647, 147, 17, 17, 3, 2, 2]])] : [])] });
  const p = new Player({ raw: async (q: Record<string, any>) => { if (q.op === 'lua') return { ok: true, result: JSON.stringify(lua(q.code)) }; if (q.op === 'gui') return gui(); act(q); return { ok: true }; }, close() {} } as any, 'a');
  p.window = { w: 1280, h: 720, pxPerPt: 1 };
  return { p, s };
}

test('binBlueprint: one of that name goes by the red bin of its window, another one stays, the windows are closed', async () => {
  const a = bagWith(['mine', 'mall inserter', 'mall inserter']);
  assert.deepEqual(await a.p.binBlueprint('mall inserter'), { ok: true });
  assert.deepEqual([a.s.bag, a.s.screen, a.s.clicks], [['mine', null, 'mall inserter'], 'none', 2]);
  const b = bagWith(['mine', null, null]);
  assert.deepEqual([await b.p.binBlueprint('mall inserter'), b.s.bag[0], b.s.clicks], [{ ok: true }, 'mine', 0]);
  const c = bagWith(['mall inserter', null, null], { noButtons: true }), r = await c.p.binBlueprint('mall inserter');
  assert.deepEqual([r, c.s.bag[0], c.s.screen, c.s.clicks], [{ ok: false, reason: 'the bin was not found in its window: clicked nothing' }, 'mall inserter', 'none', 1]);
});

test('clearCursor: says what it dropped; an item of value stays in the hand with the reason', async () => {
  const a = game({ hand: 'blueprint', full: true }), r = await a.p.clearCursor();
  assert.deepEqual([r.ok, (r as { note?: string }).note, a.s.ground], [true, 'the bag was full: the blueprint was dropped on the ground', ['blueprint']]);
  const b = game({ hand: 'laser-turret', count: 7, full: true }), q = await b.p.clearCursor();
  assert.equal(q.ok, false);
  assert.match((q as { reason: string }).reason, /^cursor not cleared: your hand holds 7 laser-turret and your bag is full/);
  assert.deepEqual([b.s.ground, b.s.keys.includes('Z'), b.s.hand], [[], false, 'laser-turret']);
  const c = game({ hand: 'blueprint' });
  assert.deepEqual([await c.p.clearCursor(), c.s.keys], [{ ok: true }, ['Q']]);
});
