// rail_bridge: the grid, the spacing of the clicks and the refusals of a line, and the routine against a fake game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled } from '../../src/cancel.ts';
import { CLICK_MAX, clickPair, groundRefusal, highEnd, lineOf, lineState, needed, westPair, type Line, type RailPiece } from '../../src/rail-line.ts';
import { railBridge, type RailHands, type RailSenses } from '../../src/routines/rail-bridge.ts';

const LINE: Line = { y: 61, west: -166, east: -100 };
const ramp = (x: number, direction: number): RailPiece => ({ name: 'rail-ramp', x, y: 61, direction, layer: 'ramp' });
const piece = (x: number): RailPiece => ({ name: 'elevated-straight-rail', x, y: 61, direction: 4, layer: 'elevated' });

test('a line takes two ramp centres on the grid, either way round', () => {
  assert.deepEqual(lineOf({ x: -100, y: 61 }, { x: -166, y: 61 }), { ok: true, line: LINE });
  const why = (a: [number, number], b: [number, number]) => { const r = lineOf({ x: a[0], y: a[1] }, { x: b[0], y: b[1] }); return r.ok ? '' : r.reason; };
  assert.match(why([0, 1], [0, 101]), /north-south/);
  assert.match(why([0, 1], [100, 21]), /curves/);
  assert.match(why([0, 2], [100, 2]), /odd y/);
  assert.match(why([1, 1], [100, 1]), /even x/);
  assert.match(why([0, 1], [14, 1]), /overlap/);
  assert.equal(why([0, 1], [16, 1]), '');
  assert.match(why([NaN, 1], [16, 1]), /numbers/);
});

test('the click pairs stay within reach of one another and end on the west ramp', () => {
  const l = { y: 1, west: 0, east: 402 };
  let tip = highEnd(l, 'east');
  for (let n = 0; tip > highEnd(l, 'west'); n++) {
    assert.ok(n < 40);
    const { from, to } = clickPair(l, tip);
    assert.equal(from.x, tip + 0.5);
    assert.equal(from.y, -2);
    assert.ok(to.x < from.x && from.x - to.x <= CLICK_MAX);
    tip = to.x + 0.5;
  }
  assert.equal(tip, highEnd(l, 'west'));
});

test('a ground end with oil under it is refused; oil under the high end is not', () => {
  assert.equal(groundRefusal(LINE, 'east', [{ x: -105, y: 61 }]), undefined);
  assert.match(groundRefusal(LINE, 'east', [{ x: -93, y: 61 }])!, /east ramp's ground end at x -92 is on oil/);
  assert.match(groundRefusal(LINE, 'west', [{ x: -174, y: 59 }])!, /west ramp's ground end/);
  assert.equal(groundRefusal(LINE, 'west', [{ x: -170, y: 59 }, { x: -174, y: 63 }]), undefined);
});

test('one line is both ramps and no gap between them', () => {
  const all = [ramp(-100, 12), ramp(-166, 4), ...Array.from({ length: 25 }, (_, i) => piece(-109 - 2 * i))];
  assert.deepEqual(lineState(LINE, all), { eastRamp: true, westRamp: true, tip: -158, connected: true });
  const gap = lineState(LINE, all.filter((p) => p.x !== -129));
  assert.equal(gap.tip, -128);
  assert.equal(gap.connected, false);
  assert.deepEqual(needed(LINE, gap), { rail: 15, 'rail-ramp': 0, 'rail-support': 2 });
  assert.deepEqual(needed(LINE, lineState(LINE, [])), { rail: 25, 'rail-ramp': 2, 'rail-support': 3 });
});

test('a pair that builds nothing is answered by one from the west ramp, and the east finishes the line', async () => {
  assert.deepEqual(westPair(LINE, -108), [{ x: -158.5, y: 58 }, { x: -147.5, y: 58 }]);
  assert.deepEqual(westPair(LINE, -152), [{ x: -158.5, y: 58 }, { x: -151.5, y: 58 }]); // not past the tip
  const g = game();
  const click = g.hands.click;
  let n = 0;
  g.hands.click = async (p) => { if (++n <= 2) g.did.push(`dud ${p.x}`); else await click(p); };
  const r = await railBridge(g.hands, LINE, {}, g.senses);
  assert.equal(r.ok, true);
  assert.deepEqual(g.did.slice(2, 6), ['dud -107.5', 'dud -128.5', 'click -158.5', 'click -147.5']);
});

/** A fake game: a ramp place puts it there; every second click builds up to where it was. */
function game(o: { rails?: RailPiece[]; oil?: { x: number; y: number }[]; deep?: { x: number; y: number }[]; have?: number; dud?: boolean; throwAt?: number } = {}) {
  const rails = [...(o.rails ?? [])], did: string[] = [];
  let clicks = 0, reads = 0, cursor = false, at = { x: -93, y: 66 };
  const hands = {
    name: 'a1', bridge: {},
    view: async () => ({ position: at, zoom: 1, render_mode: 'game', density: 1 }),
    self: async () => ({ position: at, scale: 1 }),
    toScreen: (p: unknown) => p, onScreen: () => true, guiRects: async () => [],
    walkTo: async (p: typeof at) => { at = p; return { ok: true }; },
    place: async (_: string, p: typeof at, opts: { direction: string }) => { did.push(`ramp ${p.x}`); rails.push(ramp(p.x, opts.direction === 'east' ? 4 : 12)); return { ok: true }; },
    pickItem: async () => { cursor = true; return { ok: true }; },
    clearCursor: async () => { cursor = false; return { ok: true }; },
    closeGui: async () => ({ ok: true }),
    moveMouse: async () => {}, wheel: async () => {},
    click: async (p: typeof at) => {
      did.push(`click ${p.x}`);
      if (++clicks % 2 || o.dud) return;
      let tip = -108;
      while (rails.some((r) => r.x === tip - 1)) tip -= 2;
      for (; tip - 2 >= p.x - 0.5; tip -= 2) rails.push(piece(tip - 1));
    },
    until: async (read: () => Promise<unknown>, pred: (v: unknown) => boolean) => { const value = await read(); return { held: pred(value), value }; },
  } as unknown as RailHands;
  const senses: RailSenses = {
    rails: async () => { if (++reads === o.throwAt) throw new Error('no character'); return { rails: [...rails], uncharted: false }; },
    site: async () => ({ oil: o.oil ?? [], deep: o.deep ?? [], have: { rail: o.have ?? 100, 'rail-ramp': 2, 'rail-support': 10 } }),
    canPlace: async () => [{ ok: true }],
    pause: async () => {},
  };
  return { hands, senses, did, held: () => cursor };
}

test('the routine places both ramps, then clicks westward until the line is one', async () => {
  const g = game();
  const r = await railBridge(g.hands, LINE, {}, g.senses);
  assert.equal(r.ok, true);
  assert.deepEqual(g.did.slice(0, 4), ['ramp -100', 'ramp -166', 'click -107.5', 'click -128.5']);
  assert.equal(g.did.at(-1), 'click -158.5');
  assert.equal(g.held(), false);
});

test('dry_run and the refusals touch nothing', async () => {
  for (const [o, why] of [[{ oil: [{ x: -93, y: 61 }] }, /east ramp's ground end/], [{ deep: [{ x: -130, y: 61 }] }, /deep oil/], [{ have: 24 }, /lacks 1 rail$/]] as const) {
    const g = game(o as never);
    const r = await railBridge(g.hands, LINE, {}, g.senses);
    assert.match(r.ok ? '' : r.reason, why);
    assert.deepEqual(g.did, []);
  }
  const g = game({ have: 24 });
  const r = await railBridge(g.hands, LINE, { dryRun: true }, g.senses);
  assert.equal(r.ok, true);
  assert.equal((r as { bag_lacks?: string }).bag_lacks, '1 rail');
  assert.deepEqual(g.did, []);
});

test('a click that builds nothing stops the run with the hand empty, and a sense that throws is a reason', async () => {
  const g = game({ dud: true });
  const r = await railBridge(g.hands, LINE, {}, g.senses);
  assert.match(r.ok ? '' : r.reason, /built nothing past x -108/);
  // one pair from the east, one from the west ramp, one from the east again
  assert.deepEqual(g.did.filter((d) => d.startsWith('click')), ['click -107.5', 'click -128.5', 'click -158.5', 'click -147.5', 'click -107.5', 'click -128.5']);
  assert.equal(g.held(), false);
  const t = game({ throwAt: 4 });
  const thrown = await railBridge(t.hands, LINE, {}, t.senses);
  assert.equal(thrown.ok ? '' : thrown.reason, 'no character');
  assert.equal(t.held(), false);
});

const HELD = 'rail is still in your hand: clear it before any click';

test('a cleanup that cannot empty the hand says so in the reason, and still restores the zoom', async () => {
  for (const how of ['refused', 'throws'] as const) {
    const g = game({ dud: true });
    const wheel: number[] = [];
    let clicked = 0;
    const click = g.hands.click, clear = g.hands.clearCursor;
    g.hands.onScreen = () => wheel.length > 0; // one zoom-out is needed
    g.hands.wheel = async (n) => { wheel.push(n); };
    g.hands.click = async (p) => { clicked++; await click(p); };
    g.hands.clearCursor = async () => {
      if (clicked < 6) return clear();
      if (how === 'throws') throw new Error('bridge gone');
      return { ok: false, reason: 'cursor not cleared' };
    };
    const r = await railBridge(g.hands, LINE, {}, g.senses);
    assert.match(r.ok ? '' : r.reason, /built nothing past x -108.*; rail is still in your hand: clear it before any click$/);
    assert.deepEqual(wheel, [-1, 1]);
  }
});

test('a finished line whose hand stays full is not reported as ok', async () => {
  const g = game();
  let clicked = 0;
  const click = g.hands.click, clear = g.hands.clearCursor;
  g.hands.click = async (p) => { clicked++; await click(p); };
  g.hands.clearCursor = async () => (clicked < 6 ? clear() : { ok: false, reason: 'cursor not cleared' });
  const r = await railBridge(g.hands, LINE, {}, g.senses);
  assert.equal(r.ok ? '' : r.reason, HELD);
  assert.equal(r.connected, true);
});

test('a pick that fails with the inventory open closes it and empties the hand', async () => {
  const g = game();
  let open = false;
  g.hands.pickItem = async () => { open = true; return { ok: false, reason: 'no such slot' }; };
  g.hands.closeGui = async () => { open = false; return { ok: true }; };
  const r = await railBridge(g.hands, LINE, {}, g.senses);
  assert.equal(r.ok ? '' : r.reason, 'no rail in the hand: no such slot');
  assert.equal(open, false);
  assert.equal(g.held(), false);
});

test('a stop mid-run says stopped once and leaves the hand empty', async () => {
  const g = game();
  g.hands.click = async () => { throw new Cancelled('chat'); };
  const r = await railBridge(g.hands, LINE, {}, g.senses);
  assert.equal(r.ok ? '' : r.reason, 'stopped: a chat line is waiting');
  assert.equal(g.held(), false);
});
