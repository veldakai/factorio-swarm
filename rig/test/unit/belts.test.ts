// Unit: belt route planning, and layBelt against a fake player (no game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunks, layBelt, lRoute, DIR_NUM, type BeltHands } from '../../src/build.ts';
import { Cancelled } from '../../src/cancel.ts';

const P = (x: number, y: number) => ({ x, y });

test('lRoute: x first turns the corner once and every tile faces the next', () => {
  const r = lRoute(P(0.4, 0.6), P(3.2, 2.9), true);
  assert.deepEqual(r.map((t) => [t.tile.x, t.tile.y, t.direction]), [[0, 0, 'east'], [1, 0, 'east'], [2, 0, 'east'], [3, 0, 'south'], [3, 1, 'south'], [3, 2, 'south']]);
});

test('lRoute: y first, going west and north, and the end direction override', () => {
  const r = lRoute(P(5, 5), P(3, 2), false, 'west');
  assert.deepEqual(r.map((t) => [t.tile.x, t.tile.y, t.direction]), [[5, 5, 'north'], [5, 4, 'north'], [5, 3, 'north'], [5, 2, 'west'], [4, 2, 'west'], [3, 2, 'west']]);
});

test('lRoute: a straight run has no corner; two adjacent tiles; the last tile keeps the way the run goes', () => {
  assert.deepEqual(lRoute(P(0, 0), P(1, 0), true).map((t) => t.direction), ['east', 'east']);
  assert.deepEqual(lRoute(P(0, 3), P(0, 0), true).map((t) => t.direction), ['north', 'north', 'north', 'north']);
});

test('chunks: every tile of a piece is within reach of its middle, nothing lost or reordered', () => {
  const route = lRoute(P(0, 0), P(40, 0), true);
  const cs = chunks(route, 7);
  assert.deepEqual(cs.flat(), route);
  for (const c of cs) {
    const mx = (c[0].tile.x + c[c.length - 1].tile.x) / 2 + 0.5;
    for (const t of c) assert.ok(Math.hypot(t.tile.x + 0.5 - mx, 0) <= 7 + 1e-9);
  }
  assert.ok(cs.length >= 3 && cs.length <= 4, String(cs.length));
  assert.equal(chunks(lRoute(P(0, 0), P(14, 0), true), 7).length, 1); // 15 tiles: the ends are exactly 7 from the middle (boundary: still one piece)
  assert.equal(chunks(lRoute(P(0, 0), P(15, 0), true), 7).length, 2); // 16 tiles: 7.5
});

// ---- the run against a fake player ----
type Req = Record<string, any>;
function world(o: { walkFailsAt?: number; belts?: number; blockAt?: string; failSeq?: boolean; drops?: number; carried?: number; jumpAt?: number; aimFails?: boolean; aimFailsOnce?: boolean; hidden?: (p: { x: number; y: number }) => boolean } = {}) {
  const st = { sent: [] as Req[], down: false, releases: 0, clears: 0, belts: new Map<string, number>(), placed: 0, rotated: 0, walks: 0, pos: P(0, 0), cam: 0, views: 0, presses: 0, drags: 0, log: [] as string[], skipped: 0, at: null as null | { x: number; y: number } };
  const screen = (p: any, v: any) => ({ x: 640 + (p.x - v.position.x) * 16, y: 360 + (p.y - v.position.y) * 16 });
  const names = new Map<string, string>(); // tiles that hold something else than a yellow belt
  const dragSeq = (steps: Req[]) => steps.some((s) => s.op === 'mouse_button' && s.down);
  const hands = {
    bridge: { raw: async (r: Req) => {
      const code: string = r.code;
      if (code.includes('can_place_entity')) {
        const list = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]).list as { position: any }[];
        return { ok: true, result: JSON.stringify(list.map((c) => (o.blockAt === Math.floor(c.position.x) + ',' + Math.floor(c.position.y) ? [false, 'wooden-chest'] : [true, false]))) };
      }
      throw new Error('unexpected ' + code.slice(0, 60));
    } },
    name: 'a1',
    self: async () => ({ reach: { build: 10, reach: 10, resource: 2.7 }, inventory: [{ name: 'transport-belt', count: o.belts ?? 50 }], cursor: null }),
    // the camera follows the body: it moves `carried` tiles between two reads (a belt under the feet), or jumps once
    view: async () => { st.views++; st.cam += o.carried ?? 0; if (st.views === o.jumpAt) st.cam += 3; return { position: P(st.cam, 0), zoom: 1, render_mode: 'game', density: 2 }; },
    toScreen: screen,
    toWorld: (p: any, v: any) => ({ x: (p.x - 640) / 16 + v.position.x, y: (p.y - 360) / 16 + v.position.y }),
    onScreen: () => true,
    aim: async (at: any) => { st.log.push('aim'); return o.aimFails || (o.aimFailsOnce && st.log.filter((x) => x === 'aim').length === 1) ? { ok: false, reason: 'still walking: nothing clicked' } : { ok: true, screen: screen(at, { position: P(st.cam, 0) }) }; },
    hover: async (p: any) => (o.hidden?.(p) ? { ok: false, reason: 'off screen' } : { ok: true, screen: P(640, 360), selected: null }),
    walkTo: async (p: any) => { st.walks++; if (o.walkFailsAt && st.walks >= o.walkFailsAt) return { ok: false, reason: 'stuck' }; st.pos = p; return { ok: true, position: p }; },
    pickItem: async () => ({ ok: true, count: 50 }),
    closeGui: async () => ({ ok: true }),
    clearCursor: async () => { st.clears++; return { ok: true }; },
    tap: async () => {},
    seq: async (steps: Req[]) => {
      st.sent.push(...steps);
      // the game builds a belt on every tile the cursor is moved to while the button is down
      for (const s of steps) {
        if (s.op === 'mouse_button') { st.down = s.down; st.log.push(s.down ? 'down' : 'up'); if (s.down) { st.presses++; if (o.failSeq) throw new Error('bridge seq: boom'); } }
        if (s.op === 'mouse_move') { st.log.push('move'); st.at = { x: Math.floor((s.x - 640) / 16 + st.cam), y: Math.floor((s.y - 360) / 16) }; }
        if ((s.op === 'mouse_move' || (s.op === 'mouse_button' && s.down)) && st.down && st.at) {
          const k = st.at.x + ',' + st.at.y;
          if (!st.belts.has(k)) { if (st.skipped < (o.drops ?? 0)) st.skipped++; else st.belts.set(k, 0); } // wrong direction (north) until turned
        }
      }
      return {};
    },
    nearby: async (radius: number, q: { center: { x: number; y: number }; names: string[] }) => [...st.belts].map(([k, d]) => { const [x, y] = k.split(',').map(Number); return { name: names.get(k) ?? 'transport-belt', position: P(x + 0.5, y + 0.5), direction: d, box: null, type: 'transport-belt', minable: true, dist: 0 }; })
      .filter((e) => q.names.includes(e.name) && Math.hypot(e.position.x - q.center.x, e.position.y - q.center.y) <= radius + 0.5),
    place: async (_n: string, pos: any, opts: any) => { st.placed++; st.belts.set(Math.floor(pos.x) + ',' + Math.floor(pos.y), DIR_NUM[opts.direction as keyof typeof DIR_NUM]); return { ok: true, entity: {} }; },
    rotateEntity: async (e: any, dir: any) => { st.rotated++; st.belts.set(Math.floor(e.position.x) + ',' + Math.floor(e.position.y), DIR_NUM[dir as keyof typeof DIR_NUM]); return { ok: true, entity: e }; },
    releaseAll: async () => { st.releases++; st.down = false; },
    until: async (read: () => Promise<any>, pred: (v: any) => boolean) => { const v = await read(); return { held: pred(v), value: v }; },
  };
  return { hands: hands as unknown as BeltHands, st, names };
}

test('layBelt: drag, then turn the belts that came out facing wrong; every tile verified', async () => {
  const w = world();
  const r = await layBelt(w.hands, P(0, 0), P(5, 3));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.tiles, 9);
  assert.equal(w.st.belts.size, 9);
  for (const t of r.ok ? r.path : []) assert.equal(w.st.belts.get(t.tile.x + ',' + t.tile.y), DIR_NUM[t.direction]);
  assert.ok(w.st.rotated >= 1, 'belts facing north were turned');
});

test('layBelt: a tile the drag skipped is placed by hand', async () => {
  const w = world({ drops: 2 });
  const r = await layBelt(w.hands, P(0, 0), P(4, 0));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.ok && r.corrected >= 1, true);
  assert.equal(w.st.belts.size, 5);
});

test('layBelt: not enough belts fails before any button goes down (boundary: exactly enough works)', async () => {
  const short = world({ belts: 5 });
  const r = await layBelt(short.hands, P(0, 0), P(5, 0)); // 6 tiles
  assert.ok(!r.ok && /missing transport-belt: have 5, need 6/.test(r.reason), JSON.stringify(r));
  assert.equal(short.st.sent.length, 0);
  const exact = world({ belts: 6 });
  assert.ok((await layBelt(exact.hands, P(0, 0), P(5, 0))).ok);
});

test('layBelt: both routes blocked names the tile and what blocks it', async () => {
  const w = world({ blockAt: '3,0' });
  const r = await layBelt(w.hands, P(0, 0), P(3, 0)); // a straight run: both routes cross the chest
  assert.ok(!r.ok && /blocked at 3,0 by wooden-chest/.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.sent.length, 0);
});

test('layBelt: the drag fails with the button down: the button is released and the result says why', async () => {
  const w = world({ failSeq: true });
  const r = await layBelt(w.hands, P(0, 0), P(4, 0));
  assert.ok(!r.ok && /boom/.test(r.reason), JSON.stringify(r));
  assert.ok(w.st.releases >= 1 && !w.st.down);
  assert.ok(w.st.clears >= 1);
});

/** A world with a standing underground entrance on tile x,y facing `direction`. */
function withUnder(x: number, y: number, direction: number) {
  const w = world(), raw = w.hands.bridge.raw.bind(w.hands.bridge);
  (w.hands.bridge as any).raw = async (r: Req) => (r.code.includes("type = {'transport-belt', 'underground-belt'}, position")
    ? { ok: true, result: JSON.stringify([{ x: x + 0.5, y: y + 0.5, direction, end: 'input' }]) } : raw(r as any));
  return w;
}

test('layBelt: the corner is taken the way that does not run into the side of an underground; with only that way it is laid and said', async () => {
  const other: any = await layBelt(withUnder(3, 4, DIR_NUM.east).hands, P(0, 0), P(3, 3));
  assert.ok(other.ok, JSON.stringify(other));
  assert.equal(other.side_feeds, undefined);
  assert.equal(other.path.at(-1).direction, 'east', 'y first');
  const only: any = await layBelt(withUnder(4, 0, DIR_NUM.north).hands, P(0, 0), P(3, 0));
  assert.ok(only.ok, JSON.stringify(only));
  assert.match(only.side_feeds[0], /the belt at 3\.5, 0\.5 runs into the side of the underground at 4\.5, 0\.5/);
});

test('layBelt: same tile and unknown end direction are refused', async () => {
  const w = world();
  assert.ok(!(await layBelt(w.hands, P(1.2, 1.7), P(1.9, 1.1))).ok);
  const r = await layBelt(w.hands, P(0, 0), P(2, 0), { endDirection: 'up' as any });
  assert.ok(!r.ok && /unknown direction/.test(r.reason));
});

test('layBelt: a failure in a later stretch returns what stands (read back), not the plan', async () => {
  const w = world({ walkFailsAt: 3 }); // the first stretch is reached, the next cannot be
  const r: any = await layBelt(w.hands, P(0, 0), P(40, 0));
  assert.ok(!r.ok && /could not walk/.test(r.reason), JSON.stringify(r));
  assert.ok(r.built.length > 0 && r.built.length < 41, JSON.stringify(r));
  assert.equal(r.built.length, w.st.belts.size, 'built is exactly what the world holds');
  assert.equal(r.placed, w.st.belts.size);
  assert.ok(r.built.every((t: any) => t.direction === 'east'));
});

test('layBelt: refuses to cut a belt line that runs on beside the run, but may turn the last belt of a line', async () => {
  const w = world();
  for (const x of [3, 2, 1, 0, -1]) w.st.belts.set(x + ',2', DIR_NUM.west); // a line running west across x 1
  const r = await layBelt(w.hands, P(1, 4), P(1, 0));
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.reason, /at 1.5,2.5 a belt runs west .*would cut that line.*undergrounds/);
  assert.equal(w.st.belts.get('1,2'), DIR_NUM.west, 'untouched');
  const e = world();
  for (const x of [3, 2, 1]) e.st.belts.set(x + ',2', DIR_NUM.west); // the line ends at x 1: carrying it on north is fine
  assert.ok((await layBelt(e.hands, P(1, 2), P(1, 0))).ok);
});

test('layBelt: a line crossing at the corner of a 20 by 20 route is seen and not cut', async () => {
  const w = world({ belts: 100 });
  for (const y of [-1, 0, 1]) w.st.belts.set('20,' + y, DIR_NUM.north); // crosses the x-first corner (20,0)
  for (const x of [-1, 0, 1]) w.st.belts.set(x + ',20', DIR_NUM.west); // and the y-first corner (0,20)
  const r = await layBelt(w.hands, P(0, 0), P(20, 20));
  assert.ok(!r.ok && /would cut that line/.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.sent.length, 0);
});

test('layBelt: a splitter that faces another way, or a belt that comes head-on, is no line to cut', async () => {
  for (const [next, faces] of [['splitter', 'north'], ['splitter', 'east'], ['transport-belt', 'east']] as const) {
    const w = world();
    w.st.belts.set('1,2', DIR_NUM.west); // the last belt of its line
    w.st.belts.set('0,2', DIR_NUM[faces]);
    w.names.set('0,2', next);
    const r = await layBelt(w.hands, P(1, 4), P(1, 0));
    assert.ok(r.ok, next + ' ' + faces + ': ' + JSON.stringify(r));
  }
});

test('layBelt: a line that goes on into an underground, a splitter or a faster belt is not cut', async () => {
  for (const next of ['underground-belt', 'splitter', 'fast-transport-belt']) {
    const w = world();
    for (const x of [1, 0]) w.st.belts.set(x + ',2', DIR_NUM.west); // the run crosses at x 1; the line goes on at x 0
    w.names.set('0,2', next);
    const r = await layBelt(w.hands, P(1, 4), P(1, 0));
    assert.ok(!r.ok && /would cut that line/.test(r.reason), next + ': ' + JSON.stringify(r));
    assert.equal(w.st.sent.length, 0);
  }
});

test('layBelt: a body that stands: the view is read through aim before the button goes down, the drag is one sequence', async () => {
  const w = world();
  assert.ok((await layBelt(w.hands, P(0, 0), P(5, 0))).ok);
  assert.ok(w.st.log.indexOf('aim') < w.st.log.indexOf('down'), w.st.log.join(' '));
  assert.equal(w.st.presses, 1);
  assert.equal(w.st.sent.length > 10, true);
});

test('layBelt: a carried body: every mouse move follows a fresh view read, and every tile lies where planned', async () => {
  const w = world({ carried: 0.15 });
  const r: any = await layBelt(w.hands, P(0, 0), P(6, 0));
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([...w.st.belts.keys()].sort(), [0, 1, 2, 3, 4, 5, 6].map((x) => x + ',0'));
  assert.ok(w.st.views > 12, 'one read per move: ' + w.st.views);
  assert.ok(!w.st.down);
});

test('layBelt: a cursor that slid off ends the drag and starts again at the next tile; no tile beside the plan', async () => {
  const w = world({ carried: 0.03, jumpAt: 9 });
  const r: any = await layBelt(w.hands, P(0, 0), P(8, 0));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(w.st.presses, 2);
  assert.deepEqual([...w.st.belts.keys()].filter((k) => !/^[0-8],0$/.test(k)), []);
  assert.equal(w.st.belts.size, 9);
});

test('layBelt: aim refuses (still walking, another belt under the cursor): no button goes down, the tiles are placed one by one', async () => {
  const w = world({ aimFails: true });
  const r: any = await layBelt(w.hands, P(0, 0), P(3, 0));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(w.st.presses, 0);
  assert.equal(w.st.placed, 4);
});

test('layBelt: a stretch whose end is off screen is halved', async () => {
  let w: ReturnType<typeof world>;
  w = world({ hidden: (p) => Math.abs(p.y - (w.st.pos.y)) > 4 }); // only 4 tiles above and below the body show
  const r: any = await layBelt(w.hands, P(0, 0), P(0, 13));
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(w.st.presses >= 2);
  assert.equal(w.st.belts.size, 14);
});

test('layBelt: a stretch whose drag could not start is walked to again, from the other side, and dragged', async () => {
  const w = world({ aimFailsOnce: true });
  const r: any = await layBelt(w.hands, P(0, 0), P(3, 0));
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(w.st.walks, 2);
  assert.equal(w.st.presses, 1);
  assert.equal(w.st.placed, 0);
  assert.equal(r.placed, 4);
});

test('layBelt: cancelled during a carried drag with the button down: the button is up and the result says interrupted', async () => {
  const w = world({ carried: 0.15 }), seq = w.hands.seq.bind(w.hands);
  let cancelled = false;
  (w.hands as any).seq = async (steps: Req[]) => {
    if (w.st.down && !cancelled && steps.some((s) => s.op === 'mouse_move')) { cancelled = true; throw new Cancelled('chat'); }
    return seq(steps as any);
  };
  const r: any = await layBelt(w.hands, P(0, 0), P(6, 0));
  assert.ok(cancelled, 'the cancel came while the button was held');
  assert.ok(!r.ok, JSON.stringify(r));
  assert.equal(r.interrupted, 'chat');
  assert.ok(!w.st.down);
  assert.equal(w.st.presses, 1, 'no second drag after the cancel');
});

test('layBelt: an end that stays off screen says where to call again from', async () => {
  const w = world({ hidden: () => true });
  const r: any = await layBelt(w.hands, P(0, 0), P(5, 0));
  assert.ok(!r.ok, JSON.stringify(r));
  assert.equal(r.reason, 'end of the stretch: off screen. Next: call lay_belt again from where it stopped, from 0.5,0.5 to 5.5,0.5; what stands is kept');
});
