// Unit: the gather routine against a fake player and fake looks (no game).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { gather, forgetNoTrees, GATHER, KINDS, NO_TREES_TICKS, secondsPerItem, type GatherHands } from '../../src/routines/gather.ts';
import { Cancelled } from '../../src/cancel.ts';

type P = { x: number; y: number };
const RECT = { left_top: { x: -13, y: -8 }, right_bottom: { x: 13, y: 8 } };

/** A world of ore tiles (or trees). mine() gives each tile `yield_` items per call and removes tiles that run out. */
function world(o: { tick?: () => number; tiles?: P[]; item?: string; name?: string; type?: string; perTile?: number; mine?: (n: number, t: any) => any; patches?: any[]; mapPatches?: any[]; stepMs?: number; opened?: string; closesGui?: boolean; full?: boolean; selfThrows?: (n: number) => Error | null } = {}) {
  const item = o.item ?? 'iron-ore', name = o.name ?? item;
  const tiles = (o.tiles ?? [{ x: 3, y: 0 }, { x: 4, y: 0 }, { x: 5, y: 1 }]).map((p) => ({ ...p, left: o.perTile ?? 1000 }));
  const st = { opened: o.opened ?? 'none', selfCalls: 0, full: o.full ?? false, pos: { x: 0, y: 0 }, inv: 0, ms: 0, minesCalled: 0, held: false, released: 0, mapCalls: 0, walks: [] as P[], changed: [] as string[], wantSeen: [] as number[] };
  const hands = {
    self: async () => { const e = o.selfThrows?.(++st.selfCalls); if (e) throw e; return { name: 'a1', position: st.pos, opened: st.opened, ...(o.tick ? { tick: o.tick() } : {}) }; },
    call: async (req: { code: string }) => ({ ok: true, result: JSON.stringify(req.code.includes('mineable_properties') ? { surface: 'nauvis', kinds: [{ name, time: 0.5, gives: [item], here: true }] } : { ok: !st.full }) }),
    walkTo: async (p: P) => { st.walks.push(p); st.pos = p; return { ok: true, position: p }; },
    releaseAll: async () => { st.held = false; st.released++; },
    nearby: async () => tiles.filter((t) => t.left > 0).map((t) => ({ name, type: o.type ?? 'resource', position: { x: t.x, y: t.y }, box: RECT, direction: 0, minable: true, dist: Math.hypot(t.x - st.pos.x, t.y - st.pos.y) })),
    mine: async (target: any, _timeout: number, want: number) => {
      st.minesCalled++;
      st.wantSeen.push(want);
      st.ms += o.stepMs ?? 1000;
      if (o.mine) { const r = o.mine(st.minesCalled, target); if (r) return r; }
      const t = tiles.find((q) => q.x === target.position.x && q.y === target.position.y)!;
      const n = Math.min(want, t.left);
      t.left -= n; st.inv += n;
      return { ok: true, gained: { [item]: n } };
    },
    looks: {
      around: async () => { if (o.closesGui) st.opened = 'none'; return { ok: true, value: { rect: RECT, entities: [], resources: o.patches ?? [] }, tick: 1, ageTicks: 0, remembered: false }; },
      map: async () => { st.mapCalls++; return { ok: true, value: { rect: RECT, position: st.pos, zoom: 0.3, render_mode: 'chart', patches: o.mapPatches ?? [] }, tick: 1, ageTicks: 0, remembered: false }; },
      inventory: async () => ({ ok: true, value: [{ name: item, count: st.inv }], tick: 1, ageTicks: 0, remembered: false }),
      changed: (k: string) => { st.changed.push(k); },
    },
  };
  return { hands: hands as unknown as GatherHands, st };
}

test('gathers exactly what was asked, asking mine only for what is still missing', async () => {
  const w = world({ perTile: 7 });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 15, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.gathered, 15);
  assert.equal(r.routine, GATHER.name);
  assert.equal(r.version, GATHER.version);
  assert.equal(r.tiles, 3); // 7 + 7 + 1
  assert.deepEqual(w.st.wantSeen, [15, 8, 1]);
  assert.equal(w.st.released, 1);
});

test('gathering voids the facts of what it changes (inventory, entities, richness, map) and not the looks of machines', async () => {
  const w = world({ perTile: 7 });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok);
  assert.deepEqual([...new Set(w.st.changed)].sort(), ['around', 'inventory', 'map', 'richness']);
  const f = world({ mine: () => ({ ok: false, reason: 'not selectable', selected: null }) });
  await gather(f.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => f.st.ms });
  assert.ok(!f.st.changed.includes('at'), 'also when it fails');
});

test('count boundary: one short keeps going, exactly enough stops', async () => {
  const w = world({ perTile: 1 });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 3, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok);
  assert.equal(w.st.minesCalled, 3);
  const two = world({ perTile: 1 });
  const s = await gather(two.hands, { resource: 'iron-ore', count: 4, maxSeconds: 60, now: () => two.st.ms });
  assert.ok(!s.ok); // only 3 tiles of 1 exist and nothing is charted elsewhere
  assert.equal(s.gathered, 3);
});

test('a tile that cannot be selected is skipped and the next one is mined', async () => {
  const w = world({ mine: (n) => (n === 1 ? { ok: false, reason: 'not selectable', selected: null } : undefined) });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.tiles, 1);
  assert.equal(w.st.minesCalled, 2);
});

test('partial gains of a timed-out hold count and the tile is tried again', async () => {
  const w = world({ mine: (n) => { return n === 1 ? (w.st.inv += 2, { ok: false, reason: 'timeout', gained: { 'iron-ore': 2 } }) : undefined; } });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.gathered, 5);
});

const stopped = (why: 'chat' | 'timeout' = 'chat') => { const c = new AbortController(); c.abort(new Cancelled(why)); return c.signal; };

test('stopped in the second hold: it returns ok, partial, interrupted chat, nothing held, and starts no other hold', async () => {
  const ctl = new AbortController();
  const w = world({ perTile: 10, stepMs: 10000, mine: (n) => { if (n === 2) ctl.abort(new Cancelled('chat')); return undefined; } });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 60, maxSeconds: 180, now: () => w.st.ms, signal: ctl.signal });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((r as any).interrupted, 'chat');
  assert.equal(r.gathered, 20); // two holds of 10 items
  assert.equal((r as any).missing, 40);
  assert.match((r as any).next, /chat line/);
  assert.equal(w.st.minesCalled, 2);
  assert.equal(w.st.held, false);
  assert.ok(w.st.released >= 1);
});

test('stopped for another reason: next names it and how to go on', async () => {
  const w = world();
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms, signal: stopped('timeout') });
  assert.equal((r as any).interrupted, 'timeout');
  assert.match((r as any).next, /time for this call ran out.*call gather again for the missing 5/);
});

test('a hand that throws Cancelled (the gate of the real Player) ends the call the same way, not as an error', async () => {
  const ctl = new AbortController();
  const w = world({ perTile: 10, mine: (n) => { if (n === 2) { ctl.abort(new Cancelled('chat')); throw new Cancelled('chat'); } return undefined; } });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 60, maxSeconds: 180, now: () => w.st.ms, signal: ctl.signal });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.gathered, 10);
  assert.equal((r as any).interrupted, 'chat');
});

test('a signal that is never aborted changes nothing', async () => {
  const w = world();
  const r = await gather(w.hands, { resource: 'iron-ore', count: 3, maxSeconds: 60, now: () => w.st.ms, signal: new AbortController().signal });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.gathered, 3);
  assert.equal((r as any).interrupted, undefined);
});

test('stopped at the very start, it still returns ok with nothing gathered and the full amount missing', async () => {
  const w = world();
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms, signal: stopped() });
  assert.ok(r.ok);
  assert.equal(r.gathered, 0);
  assert.equal((r as any).missing, 5);
  assert.equal(w.st.minesCalled, 0);
});

test('timeout: stops with what it has, nothing held', async () => {
  const w = world({ stepMs: 4000, perTile: 1 });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 10, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r)); // part of the amount in time: progress, not a failure
  assert.equal(r.gathered, 3); // three calls of 4 s: the third starts at 8 s, the fourth at 12 s is refused
  assert.equal((r as any).missing, 2);
  assert.match((r as any).next, /call gather again for the missing 2/);
  assert.equal(w.st.released, 1);
});

test('the cap follows the amount: a large count gets a longer cap than a small one, never past maxSeconds', async () => {
  // each mine call takes 4 s and gives one item. 5 items: cap 5*2+15 = 25 s; 20 items: 20*2+15 = 55 s.
  const small = world({ stepMs: 4000, perTile: 1, tiles: Array.from({ length: 40 }, (_, i) => ({ x: 3 + i * 0.1, y: 0 })) });
  const a = await gather(small.hands, { resource: 'iron-ore', count: 40, maxSeconds: 180, now: () => small.st.ms });
  assert.ok(a.ok, JSON.stringify(a)); // 40 items: cap 95 s, 24 calls of 4 s fit before it
  assert.equal(a.gathered, 24);
  const few = world({ stepMs: 30000, perTile: 1 });
  const b = await gather(few.hands, { resource: 'iron-ore', count: 5, maxSeconds: 180, now: () => few.st.ms });
  assert.equal(b.gathered, 1); // cap 25 s: one call of 30 s, then the clock is past it
  const capped = world({ stepMs: 4000, perTile: 1, tiles: Array.from({ length: 40 }, (_, i) => ({ x: 3 + i * 0.1, y: 0 })) });
  const c = await gather(capped.hands, { resource: 'iron-ore', count: 10, maxSeconds: 20, now: () => capped.st.ms });
  assert.equal(c.gathered, 5); // maxSeconds 20 is the upper limit: calls start at 0..16 s
});

test('time spent walking to the patch lengthens the cap', async () => {
  // Ore shows only after the first walk, which takes 100 s. Cap for 5 ore: 5*2+15 = 25 s plus the 100 s walked.
  const patch = { resource: 'iron-ore', tiles: 50, centroid: { x: 90, y: 0 }, box: { left_top: { x: 80, y: -5 }, right_bottom: { x: 100, y: 5 } } };
  const w = world({ stepMs: 4000, perTile: 1, tiles: Array.from({ length: 30 }, (_, i) => ({ x: 3 + i * 0.1, y: 0 })), mapPatches: [patch] });
  const nearby = w.hands.nearby, walk = w.hands.walkTo;
  w.hands.nearby = (async (...a: any[]) => (w.st.walks.length ? (nearby as any)(...a) : [])) as any;
  w.hands.walkTo = (async (p: any, ...a: any[]) => { w.st.ms += 100000; const r = await (walk as any)(p, ...a); w.st.pos = { x: 0, y: 0 }; return r; }) as any;
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 180, now: () => w.st.ms });
  assert.ok(r.ok && r.gathered === 5, JSON.stringify(r)); // without the walking allowance the 100 s walk would have ended it
});

test('a cap hit with nothing mined is a failure with a reason', async () => {
  const w = world({ stepMs: 30000, mine: () => ({ ok: false, reason: 'timeout', gained: {} }) });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 20, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.equal(r.gathered, 0);
  assert.match(r.reason, /nothing was mined/);
});

test('releases everything and returns a failure when a primitive throws', async () => {
  const w = world({ mine: () => { throw new Error('bridge gone'); } });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'error: bridge gone');
  assert.equal(w.st.released, 1);
});

test('mining that keeps failing ends with the last reason', async () => {
  const tiles = Array.from({ length: 30 }, (_, i) => ({ x: i, y: 0 }));
  const w = world({ tiles, mine: () => ({ ok: false, reason: 'out of reach' }) });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 600, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.match(r.reason, /keeps failing: out of reach/);
  assert.equal(w.st.minesCalled, 12);
});

test('no character stops at once', async () => {
  const w = world({ mine: () => ({ ok: false, reason: 'no character' }) });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'no character');
  assert.equal(w.st.minesCalled, 1);
});

test('nothing on screen and nothing charted: fails with a reason after looking at the map', async () => {
  const w = world({ tiles: [] });
  const r = await gather(w.hands, { resource: 'coal', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'no coal charted near here');
  assert.equal(r.gathered, 0);
  assert.ok(w.st.mapCalls >= 1);
});

test('nothing on screen but a charted patch: walks toward the nearest edge of the nearest patch', async () => {
  const far = { resource: 'iron-ore', tiles: 50, centroid: { x: 300, y: 0 }, box: { left_top: { x: 290, y: -5 }, right_bottom: { x: 310, y: 5 } } };
  const near = { resource: 'iron-ore', tiles: 50, centroid: { x: 0, y: 100 }, box: { left_top: { x: -5, y: 90 }, right_bottom: { x: 5, y: 110 } } };
  const other = { resource: 'copper-ore', tiles: 50, centroid: { x: 0, y: 30 }, box: { left_top: { x: -5, y: 25 }, right_bottom: { x: 5, y: 35 } } };
  const w = world({ tiles: [], mapPatches: [far, near, other] });
  await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms });
  const [leg] = w.st.walks; // first leg of at most 60 tiles toward (0, 90), the near edge of the near patch
  assert.ok(Math.abs(leg.x) < 1e-6 && Math.abs(leg.y - 60) < 1e-6, JSON.stringify(leg));
});

test('trees: filters by tree type and counts wood', async () => {
  const w = world({ item: 'wood', name: 'tree-01', type: 'tree', perTile: 4 });
  const r = await gather(w.hands, { resource: 'wood', count: 8, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok);
  assert.equal(r.gathered, 8);
});

test('wood with no tree on screen: the map is opened and the nearest group of trees is walked to', async () => {
  forgetNoTrees();
  const w = world({ tiles: [], item: 'wood', name: 'tree', type: 'tree' });
  const tree = { x: 80, y: 30 };
  const near = w.hands.nearby;
  (w.hands as any).nearby = async (...a: any[]) => (Math.hypot(w.st.pos.x - tree.x, w.st.pos.y - tree.y) < 8 ? [{ name: 'tree', type: 'tree', position: { x: w.st.pos.x + 1, y: w.st.pos.y }, minable: true, dist: 1 }] : (near as any)(...a));
  (w.hands as any).mine = async (_t: any, _ms: number, want: number) => { w.st.inv += Math.min(4, want); return { ok: true, gained: { wood: Math.min(4, want) } }; };
  (w.hands as any).call = async (r: any) => ({ ok: true, result: /is_chunk_charted/.test(r.code) ? JSON.stringify([{ n: 20, ...tree }, { n: 30, x: -190, y: 0 }]) : JSON.stringify({ ok: true, surface: 'nauvis', kinds: [{ name: 'tree', time: 0.55, gives: ['wood'], here: true }] }) });
  const r = await gather(w.hands, { resource: 'wood', count: 8, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(w.st.mapCalls, 1);
  assert.ok(w.st.walks.length <= 3, JSON.stringify(w.st.walks));
});

test('wood with no tree anywhere: says "no trees in view" after one ring of search, also when it ends by timeout', async () => {
  const w = world({ tiles: [], item: 'wood', name: 'tree', type: 'tree' });
  const r = await gather(w.hands, { resource: 'wood', count: 10, maxSeconds: 600, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.match(r.reason, /^no trees in view/);
  assert.equal(r.gathered, 0);
  assert.ok(w.st.walks.length >= 4 && w.st.walks.length < 40, String(w.st.walks.length));
  assert.equal(w.st.released, 1);
  const t = world({ tiles: [], item: 'wood', name: 'tree', type: 'tree' });
  const s = await gather(t.hands, { resource: 'wood', count: 10, maxSeconds: 3, now: (() => { let n = 0; return () => n++ * 1000; })() });
  assert.ok(!s.ok);
  assert.match(s.reason, /^no trees in view/);
  const ore = world({ tiles: [] });
  const o = await gather(ore.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => ore.st.ms });
  assert.ok(!o.ok && !/no trees/.test(o.reason));
});

test('bad arguments come back as a failure, not a crash, and touch nothing', async () => {
  const w = world();
  for (const o of [{ resource: 'gold', count: 5, maxSeconds: 5 }, { resource: 'coal', count: 0, maxSeconds: 5 }, { resource: 'coal', count: 2.5, maxSeconds: 5 }, { resource: 'coal', count: 5, maxSeconds: 0 }]) {
    const r = await gather(w.hands, o as any);
    assert.ok(!r.ok);
  }
  assert.equal(w.st.minesCalled, 0);
  assert.equal(w.st.released, 0);
});

const run = (w: ReturnType<typeof world>, over: Partial<Parameters<typeof gather>[1]> = {}) =>
  gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms, ...over });

test('a sense that throws because the character is gone ends as "no character" with what was gathered, keys released', async () => {
  const w = world({ perTile: 2, selfThrows: (n) => (n >= 8 ? new Error('senses: lua: No manual crafter.') : null) });
  const r = await run(w, { count: 50, maxSeconds: 200 });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'no character');
  assert.ok(r.gathered >= 1, JSON.stringify(r));
  assert.equal(w.st.released, 1);
});

test('any other error becomes a failed result with the message, keys released', async () => {
  const w = world({ mine: () => { throw new Error('bridge mine: timeout'); } });
  const r = await run(w);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'error: bridge mine: timeout');
  assert.equal(w.st.released, 1);
});

test('a failing release is reported, not thrown', async () => {
  const w = world();
  (w.hands as any).releaseAll = async () => { throw new Error('bridge gone'); };
  const r = await run(w);
  assert.ok(!r.ok);
  assert.match(r.reason, /could not release the keys: bridge gone/);
});

test('inventory full at the start: nothing is mined', async () => {
  const w = world({ full: true });
  const r = await run(w);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'inventory full');
  assert.equal(w.st.minesCalled, 0);
});

test('inventory full in the middle: a mine that gains nothing is explained by the full inventory', async () => {
  const w = world({ mine: (n) => (n === 2 ? (w.st.full = true, { ok: false, reason: 'timeout', gained: {} }) : undefined), perTile: 1 });
  const r = await run(w, { count: 10 });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'inventory full');
  assert.equal(r.gathered, 1);
});

test('patch exhausted: everything mined, nothing more charted', async () => {
  const w = world({ perTile: 1 });
  const r = await run(w, { count: 10 });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'patch exhausted');
  assert.equal(r.gathered, 3);
});

test('a building on the ore: the tile is skipped and the reason names the building', async () => {
  const w = world({ mine: () => ({ ok: false, reason: 'not selectable', selected: { name: 'wooden-chest', type: 'container' } }),
    patches: [{ resource: 'iron-ore', tiles: 3, centroid: { x: 4, y: 0 }, box: { left_top: { x: 2, y: -1 }, right_bottom: { x: 6, y: 2 } } }] });
  const r = await run(w);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'tile blocked by wooden-chest');
  assert.equal(r.gathered, 0);
});

test('another player standing on the tile is named as such', async () => {
  const w = world({ mine: () => ({ ok: false, reason: 'not selectable', selected: { name: 'character', type: 'character' } }),
    patches: [{ resource: 'iron-ore', tiles: 3, centroid: { x: 4, y: 0 }, box: { left_top: { x: 2, y: -1 }, right_bottom: { x: 6, y: 2 } } }] });
  const r = await run(w);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'another player is standing on the tile');
});

test('a window open at the start is closed by the first look; one that stays open fails', async () => {
  const closes = world({ opened: 'controller', closesGui: true });
  assert.ok((await run(closes)).ok);
  const stuck = world({ opened: 'controller' });
  const r = await run(stuck);
  assert.ok(!r.ok);
  assert.equal(r.reason, 'a window is open and would not close');
  assert.equal(stuck.st.minesCalled, 0);
});

test('a count that cannot be mined by hand in the time is refused up front with the largest that fits', async () => {
  const w = world();
  const r = await gather(w.hands, { resource: 'iron-ore', count: 100, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.match(r.reason, /at most 30 fit/);
  assert.equal(w.st.minesCalled, 0);
  assert.equal(w.st.released, 0); // nothing was done, nothing to release
  assert.equal(w.st.selfCalls, 0);
  // the boundary: exactly what fits is accepted, one more is not
  assert.equal(secondsPerItem('iron-ore'), 2);
  const ok = await gather(world({ perTile: 1000 }).hands, { resource: 'iron-ore', count: 30, maxSeconds: 60 });
  assert.ok(ok.ok, JSON.stringify(ok));
  const over = await gather(world().hands, { resource: 'iron-ore', count: 31, maxSeconds: 60 });
  assert.ok(!over.ok && /at most 30 fit/.test(over.reason));
  const wood = await gather(world({ item: 'wood', name: 'tree', type: 'tree' }).hands, { resource: 'wood', count: 500, maxSeconds: 60 });
  assert.ok(!wood.ok && /at most 240 fit/.test(wood.reason), JSON.stringify(wood));
});

test('wood after "no trees in view": the next call within 120 s and 30 tiles fails at once, later or farther it searches again', async () => {
  forgetNoTrees();
  let tick = 1000;
  const empty = () => world({ tiles: [], item: 'wood', name: 'tree', type: 'tree', tick: () => tick });
  const first = empty();
  const a = await gather(first.hands, { resource: 'wood', count: 10, maxSeconds: 60, now: () => first.st.ms });
  assert.match((a as { reason: string }).reason, /^no trees in view/);
  assert.ok(first.st.walks.length >= 4);
  tick += 3600; // 60 s later, same place
  const second = empty();
  second.st.pos = { ...first.st.pos };
  const b = await gather(second.hands, { resource: 'wood', count: 10, maxSeconds: 60, now: () => second.st.ms });
  assert.ok(!b.ok);
  assert.match(b.reason, /^no trees in view/);
  assert.equal(second.st.walks.length, 0); // it did not search again
  assert.equal(second.st.minesCalled, 0);
  tick += NO_TREES_TICKS - 3600; // exactly 120 s after the failure: searches again
  const third = empty();
  third.st.pos = { ...first.st.pos };
  const c = await gather(third.hands, { resource: 'wood', count: 10, maxSeconds: 60, now: () => third.st.ms });
  assert.ok(!c.ok);
  assert.ok(third.st.walks.length >= 4);
  tick += 60; // another place, 40 tiles away: searches too
  const far = empty();
  far.st.pos = { x: first.st.pos.x + 40, y: first.st.pos.y };
  await gather(far.hands, { resource: 'wood', count: 10, maxSeconds: 60, now: () => far.st.ms });
  assert.ok(far.st.walks.length >= 4);
  forgetNoTrees();
});

test('iron ore is not held back by a no-trees failure', async () => {
  forgetNoTrees();
  const t = world({ tiles: [], item: 'wood', name: 'tree', type: 'tree', tick: () => 5 });
  await gather(t.hands, { resource: 'wood', count: 10, maxSeconds: 60, now: () => t.st.ms });
  const ore = world({ tick: () => 6 });
  const r = await gather(ore.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => ore.st.ms });
  assert.ok(r.ok);
  forgetNoTrees();
});

test('the time per item follows the mining time in the data: a slower resource lowers what fits', async () => {
  const slow = { resources: { 'iron-ore': { time: 2 } } };
  assert.equal(secondsPerItem('iron-ore', { resources: { 'iron-ore': { time: 1 } } }), 2);
  assert.equal(secondsPerItem('iron-ore', slow), 4);
  assert.equal(secondsPerItem('wood'), 0.25);
  const r = await gather(world().hands, { resource: 'iron-ore', count: 16, maxSeconds: 60, data: slow });
  assert.ok(!r.ok && /at most 15 fit/.test(r.reason), JSON.stringify(r));
  const fine = await gather(world({ perTile: 1000 }).hands, { resource: 'iron-ore', count: 15, maxSeconds: 60, data: slow });
  assert.ok(fine.ok, JSON.stringify(fine));
});

const beside = (nest: P) => (to: P) => (Math.hypot(to.x - nest.x, to.y - nest.y) <= 60 ? 'a spawner is near' : undefined);

test('the middle of a patch beside a nest is not walked to: no walk goes within 60 tiles of the spawner', async () => {
  const patch = { resource: 'iron-ore', box: { left_top: { x: 0, y: -1 }, right_bottom: { x: 60, y: 1 } }, centroid: { x: 30, y: 0 } };
  const w = world({ tiles: [{ x: 2, y: 0 }, { x: 3, y: 0 }], perTile: 1, patches: [patch] });
  w.st.pos = { x: -10, y: 0 };
  const r = await gather(w.hands, { resource: 'iron-ore', count: 10, maxSeconds: 60, now: () => w.st.ms, avoid: beside({ x: 70, y: 0 }) });
  assert.equal(r.gathered, 2);
  assert.ok(w.st.walks.length > 0);
  for (const p of w.st.walks) assert.ok(Math.hypot(p.x - 70, p.y) > 60, JSON.stringify(w.st.walks));
});

test('nests on every side: the refusal names the next step', async () => {
  const w = world({ tiles: [{ x: 3, y: 0 }] });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 5, maxSeconds: 60, now: () => w.st.ms, avoid: () => 'a spawner is near' });
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /no iron-ore to gather safely near here: .*walk_to iron-ore farther from the nests and call gather again, or take_from a chest/);
});

test('no trees in view: the refusal names the next step', async () => {
  forgetNoTrees();
  const w = world({ tiles: [], item: 'wood', name: 'tree-01', type: 'tree' });
  const r = await gather(w.hands, { resource: 'wood', count: 4, maxSeconds: 60, now: () => w.st.ms });
  assert.match((r as { reason: string }).reason, /^no trees in view.*walk_to a place 100 tiles or more away and call gather again, or take_from a chest/);
  forgetNoTrees();
});

/** Vulcanus as KINDS reads it: rocks and ash trees, no tree that gives wood. mine() takes one thing away and gives what its kind gives. */
const ROCK = { name: 'big-volcanic-rock', time: 2, gives: ['stone', 'iron-ore', 'tungsten-ore'], here: true };
const HUGE = { ...ROCK, name: 'huge-volcanic-rock', time: 3 };
const ASH = { name: 'ashland-lichen-tree', time: 0.5, gives: ['carbon'], here: true };
/** A rock of another planet, in the prototypes all the same. */
const FAR_ROCK = { name: 'huge-rock', time: 9, gives: ['stone', 'coal'], here: false };
const WOOD = { name: 'tree-01', time: 0.55, gives: ['wood'], here: false };
function vulcanus(o: { things?: (P & { name: string })[]; map?: P[]; mine?: (n: number) => any; crafted?: boolean }) {
  const st = { pos: { x: 0, y: 0 }, inv: { 'iron-ore': 7 } as Record<string, number>, mined: [] as string[], walks: [] as P[], wants: [] as number[], asked: [] as any[], ms: 0, luas: [] as string[] };
  let things = [...(o.things ?? [])];
  const seen = <T>(value: T) => ({ ok: true, value, tick: 1, ageTicks: 0, remembered: false });
  const hands = {
    self: async () => ({ name: 'mira', position: st.pos, opened: 'none' }),
    call: async (req: { code: string }) => {
      st.luas.push(req.code);
      const kinds = !req.code.includes('mineable_properties') ? [] : req.code.includes('"word":"rock"') ? [ROCK, HUGE, FAR_ROCK] : req.code.includes('"gives":"carbon"') ? [ASH] : [WOOD];
      return { ok: true, result: JSON.stringify(req.code.includes('mineable_properties') ? { surface: 'vulcanus', kinds } : req.code.includes('is_chunk_charted') ? (o.map ?? []).filter((p) => things.some((t) => t.x === p.x && t.y === p.y)).map((p) => ({ n: 1, ...p })) : { ok: true }) };
    },
    walkTo: async (p: P) => { st.walks.push(p); st.pos = p; st.ms += 1000; return { ok: true, position: p }; },
    releaseAll: async () => {},
    nearby: async (_r: number, q: { names: string[] }) => { st.asked.push(q); return things.filter((t) => q.names.includes(t.name)).map((t) => ({ name: t.name, type: 'x', position: { x: t.x, y: t.y }, minable: true, dist: Math.hypot(t.x - st.pos.x, t.y - st.pos.y) })).sort((a, b) => a.dist - b.dist); },
    mine: async (t: { name: string; position: P }, _ms: number, want: number) => {
      st.wants.push(want); st.ms += 4000;
      const other = o.mine?.(st.wants.length); if (other) return other;
      things = things.filter((q) => q.x !== t.position.x || q.y !== t.position.y);
      st.mined.push(t.name);
      const gave: Record<string, number> = t.name === ASH.name ? { carbon: 2 } : { stone: 5, 'iron-ore': 6, 'tungsten-ore': 3 };
      for (const [n, c] of Object.entries(gave)) st.inv[n] = (st.inv[n] ?? 0) + c;
      return { ok: true, gained: { ...gave, ...(o.crafted ? { 'iron-gear-wheel': 1 } : {}) } };
    },
    looks: {
      around: async () => seen({ rect: { left_top: { x: st.pos.x - 13, y: st.pos.y - 8 }, right_bottom: { x: st.pos.x + 13, y: st.pos.y + 8 } }, entities: [], resources: [] }),
      map: async () => seen({ patches: [] }),
      inventory: async () => seen(Object.entries(st.inv).map(([name, count]) => ({ name, count }))),
      changed: () => {},
    },
  };
  return { hands: hands as unknown as GatherHands, st };
}

test('calcite: an ore patch like iron ore, found on the map', async () => {
  assert.equal(secondsPerItem('calcite'), 2);
  const near = world({ item: 'calcite' });
  const r = await gather(near.hands, { resource: 'calcite', count: 60, maxSeconds: 180, now: () => near.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.gathered, 'gained' in r], [60, false]);
  const far = world({ item: 'calcite', tiles: [], mapPatches: [{ resource: 'calcite', box: { left_top: { x: 50, y: 0 }, right_bottom: { x: 60, y: 8 } }, centroid: { x: 55, y: 4 } }] });
  await gather(far.hands, { resource: 'calcite', count: 5, maxSeconds: 60, now: () => far.st.ms });
  assert.deepEqual(far.st.walks[0], { x: 50, y: 0 });
});

test('a patch whose near corner has no ore: from two tiles beside the corner the way goes on to its middle, not to the corner again', async () => {
  const w = world({ item: 'calcite', tiles: [], mapPatches: [{ resource: 'calcite', box: { left_top: { x: 2, y: -1 }, right_bottom: { x: 40, y: 50 } }, centroid: { x: 25, y: 25 } }] });
  w.st.pos = { x: 0.7, y: -2 }; // 1.6 tiles from the corner, as in the lab
  await gather(w.hands, { resource: 'calcite', count: 5, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(Math.hypot(w.st.walks[0].x - 25, w.st.walks[0].y - 25) < 0.01, JSON.stringify(w.st.walks[0]));
});

test('rock: count is the number of rocks, big and huge, and the result names the items they gave', async () => {
  const w = vulcanus({ things: [{ x: 3, y: 0, name: ROCK.name }, { x: 5, y: 1, name: HUGE.name }, { x: 7, y: 0, name: ROCK.name }, { x: 2, y: 2, name: 'vulcanus-chimney' }], crafted: true });
  const r = await gather(w.hands, { resource: 'rock', count: 2, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.gathered, r.gained], [2, { stone: 10, 'iron-ore': 12, 'tungsten-ore': 6 }]); // not the 7 ore from before, not the gears crafted meanwhile
  assert.deepEqual(w.st.mined, [ROCK.name, HUGE.name]);
  assert.deepEqual(w.st.wants, [Infinity, Infinity], 'held until the rock is gone');
});

test('rock: the rocks of another planet do not count, neither what they give for the room in the bag nor their name on the screen', async () => {
  const w = vulcanus({ things: [{ x: 3, y: 0, name: ROCK.name }] });
  const r = await gather(w.hands, { resource: 'rock', count: 1, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  const room = w.st.luas.filter((l) => l.includes('get_main_inventory'));
  assert.ok(room.length > 0 && room.every((l) => l.includes('tungsten-ore') && !l.includes('coal')), JSON.stringify(room));
  assert.ok(w.st.asked.every((q) => !q.names.includes(FAR_ROCK.name)), JSON.stringify(w.st.asked));
});

test('rock: the time follows the mining times of the game: exactly what fits is accepted, one more is refused', async () => {
  const w = vulcanus({});
  const r = await gather(w.hands, { resource: 'rock', count: 16, maxSeconds: 60, now: () => w.st.ms }); // big: 2 s / 0.5 = 4 s
  assert.match((r as { reason: string }).reason, /16 rock cannot be gathered in 60 s by hand \(about 4 s each before walking\): at most 15 fit/);
  assert.deepEqual(w.st.walks, []);
  const fits = vulcanus({ things: Array.from({ length: 15 }, (_, i) => ({ x: i - 7, y: 1, name: ROCK.name })) });
  assert.equal((await gather(fits.hands, { resource: 'rock', count: 15, maxSeconds: 60, now: () => fits.st.ms })).gathered, 15);
});

test('rock: none on screen, the next ones are on the map; with none left it says so and keeps what it has', async () => {
  forgetNoTrees();
  const places = [{ x: 40, y: 0 }, { x: 60, y: 10 }];
  const w = vulcanus({ things: places.map((p) => ({ ...p, name: ROCK.name })), map: places });
  const r = await gather(w.hands, { resource: 'rock', count: 3, maxSeconds: 180, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.match(r.reason, /^no more rocks on the map near here/);
  assert.deepEqual([r.gathered, r.gained], [2, { stone: 10, 'iron-ore': 12, 'tungsten-ore': 6 }]);
  const none = vulcanus({});
  const n = await gather(none.hands, { resource: 'rock', count: 3, maxSeconds: 180, now: () => none.st.ms });
  assert.match((n as { reason: string }).reason, /^no rocks in view: .*walk_to a place 100 tiles or more away/);
  forgetNoTrees();
});

test('rock: a hold that fails counts no rock, though something was crafted meanwhile', async () => {
  const w = vulcanus({ things: [{ x: 3, y: 0, name: ROCK.name }, { x: 5, y: 0, name: ROCK.name }], mine: (n) => (n === 1 ? { ok: false, reason: 'timeout', gained: { 'iron-gear-wheel': 1 } } : undefined) });
  const r = await gather(w.hands, { resource: 'rock', count: 1, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.gathered, w.st.mined.length, w.st.wants.length], [1, 1, 2]);
});

test('ash-tree: count is the number of trees, the carbon is named', async () => {
  const w = vulcanus({ things: [1, 2, 3, 4].map((x) => ({ x, y: 1, name: ASH.name })) });
  const r = await gather(w.hands, { resource: 'ash-tree', count: 3, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual([r.gathered, r.gained], [3, { carbon: 6 }]);
});

test('wood on Vulcanus: answered at once, with ash-tree as the way to carbon; nothing is mined or walked', async () => {
  const w = vulcanus({ things: [{ x: 3, y: 0, name: ASH.name }] });
  const r = await gather(w.hands, { resource: 'wood', count: 20, maxSeconds: 60, now: () => w.st.ms });
  assert.ok(!r.ok);
  assert.match(r.reason, /^no wood on vulcanus: .*gather ash-tree gives carbon/);
  assert.deepEqual([w.st.walks, w.st.mined, w.st.asked, w.st.luas.length], [[], [], [], 1]);
});

test('the read of the kinds: by the item given, here only where the map generation places it, never one that leaves a fire', { skip: spawnSync('lua', ['-v']).status !== 0 }, () => {
  const names = (args: string, placed: string) => execFileSync('lua', ['-'], { encoding: 'utf8', timeout: 10_000, input: `
    local function e(name, item, left, control) return {name = name, mineable_properties = {minable = true, mining_time = 1, products = {{name = item}}}, remains_when_mined = left, autoplace_specification = {control = control}} end
    local A = {player = 'mira', ${args}}
    game = {get_player = function() return {surface = {name = 'x', planet = {name = 'vulcanus'}, map_gen_settings = {autoplace_controls = {}, autoplace_settings = {entity = {settings = {${placed}}}}}}} end}
    prototypes = {get_entity_filtered = function() return {['ash'] = e('ash', 'carbon', {{type = 'corpse'}}), ['ash-flaming'] = e('ash-flaming', 'carbon', {{type = 'fire'}}), ['tree-01'] = e('tree-01', 'wood', nil, 'trees'),
      ['big-rock-hot'] = e('big-rock-hot', 'stone', {}), ['rocket-ruin'] = e('rocket-ruin', 'stone', {})} end}
    helpers = {table_to_json = function(t) local o = {} for _, k in ipairs(t.kinds) do o[#o + 1] = k.name .. '=' .. tostring(k.here) end return table.concat(o, ' ') end}
    print((function() ${KINDS} end)())` }).trim();
  assert.equal(names("gives = 'carbon'", "['ash'] = {}, ['ash-flaming'] = {}"), 'ash=true');
  assert.equal(names("gives = 'wood'", "['ash'] = {}"), 'tree-01=false');
  assert.equal(names("word = 'rock'", "['big-rock-hot'] = {}"), 'big-rock-hot=true');
});

test('a source that could not be mined is named: what was left out elsewhere is not given as the reason', async () => {
  const w = world({ tiles: [{ x: 3, y: 0 }, { x: 9, y: 0 }], mine: () => ({ ok: false, reason: 'out of reach' }) });
  const r = await gather(w.hands, { resource: 'iron-ore', count: 1, maxSeconds: 60, now: () => w.st.ms, avoid: (to) => (to.x > 8 ? 'it lies in the area' : undefined) });
  assert.ok(!r.ok);
  assert.match(r.reason, /^no iron-ore mined: iron-ore at 3, 0 could not be mined: out of reach/);
});
