// clear_nest against fake hands: refusals, the too-big rule, and that a failing sense leaves no key held.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inCleanup, Cancelled, runningSignal, stoppable, SETTLE_MS } from '../../src/cancel.ts';
import { capacity, noteKinds, seenKinds } from '../../src/refuge.ts';
import { notePlace } from '../../src/place.ts';
import { ACID_CLEAR, clearNest, FILLED_MS, firepower, RECOUNT_AT, isLarge, needs, lacking, linkedBase, tooBig, wormRange, MIN_AMMO, MIN_TURRETS, WORM_SAFE, REFUGE_REACH, CROWD_AMMO, CROWD_TURRETS, bring, tooStrong, noteSight, sightAge, type Nest, type NestHands, type Screen, MAX_NOTCHES } from '../../src/routines/clear-nest.ts';
import type { Combat } from '../../src/combat.ts';
import { Player } from '../../src/player.ts';
import { BLOCK, findSafeWay } from '../../src/wayfind.ts';

const combat = (o: Partial<Combat> = {}): Combat => ({
  tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1,
  spare: 0, armour: 'light-armor', enemies: [], turrets: [], alerts: [], ...o,
});
const screen: Screen = { box: { x1: -40, y1: -33, x2: 40, y2: 33 }, nests: [], turrets: [], acid: [] };
const nest = (n: number, worm = false, name?: string): Nest[] => Array.from({ length: n }, (_, i) => ({ x: 100 + i, y: 0, worm, ...(name ? { name } : {}) }));

function hands(turrets = 6, log: string[] = []): NestHands {
  const ok = async () => ({ ok: true });
  return {
    bridge: undefined as never, name: 'a', key: async (k, down) => { log.push(`${k} ${down ? 'down' : 'up'}`); }, tap: async () => {}, walkTo: ok, closeMap: ok, closeGui: ok,
    releaseAll: async () => {}, self: async () => ({ inventory: [{ name: 'gun-turret', count: turrets }] }), place: ok, insertInto: ok, pickUpEntity: ok,
    clearCursor: ok, view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 1 }), toScreen: (p) => p,
    moveMouse: async (p) => { log.push(`mouse ${p.x},${p.y}`); }, wheel: async (n) => { log.push(`wheel ${n}`); },
  };
}

test('too big: more than 5 spawners, more than 5 worms or 8 together, or a worm over medium', () => {
  assert.equal(tooBig([...nest(5), ...nest(3, true)]), undefined);
  assert.match(tooBig([...nest(6), ...nest(3, true)])!, /6 spawners/);
  assert.equal(tooBig([...nest(2), ...nest(4, true)]), undefined);
  assert.equal(tooBig([...nest(3), ...nest(5, true)]), undefined);
  assert.match(tooBig([...nest(2), ...nest(7, true)])!, /7 worms.*20 gun-turret and 1100/);
  assert.match(tooBig([...nest(5), ...nest(4, true)])!, /8 together/);
  // the wider size: 4 spawners, 6 small worms, 10 together
  assert.equal(tooBig([...nest(4), ...nest(6, true)]), undefined);
  assert.match(tooBig([...nest(5), ...nest(5, true)])!, /too big/);
  assert.match(tooBig([...nest(7), ...nest(3, true)])!, /too big/);
  for (const again of [false, true]) assert.deepEqual(needs([...nest(4), ...nest(6, true)], again), { turrets: 20, magazines: 1100, gun: 'submachine-gun' });
  assert.deepEqual(needs([...nest(5), ...nest(3, true)]), { turrets: 12, magazines: 400, gun: 'submachine-gun' });
  assert.match(tooBig(nest(1, true, 'big-worm-turret'))!, /big-worm/);
  assert.equal(tooBig(nest(3, true, 'small-worm-turret')), undefined);
});

test('lacking names the gun, the turrets and the magazines, and nothing at exactly enough', () => {
  assert.deepEqual(lacking(combat({ magazines: MIN_AMMO }), MIN_TURRETS), []);
  const l = lacking(combat({ magazines: MIN_AMMO - 1 }), MIN_TURRETS - 1);
  assert.equal(l.length, 2);
  assert.match(l.join(' '), /1 more gun-turret.*1 more firearm-magazine/);
  assert.match(lacking(combat({ gun: null, loadedSlot: null }), 6)[0], /no gun/);
});

test('a nest over 2 spawners or 3 worms is large and asks for turrets and magazines by what is in it', () => {
  assert.equal(isLarge([...nest(2), ...nest(3, true)]), false);
  assert.equal(isLarge(nest(3)), true);
  assert.equal(isLarge(nest(4, true)), true);
  assert.deepEqual(needs([...nest(2), ...nest(3, true)]), { turrets: MIN_TURRETS, magazines: MIN_AMMO });
  const five = [...nest(5), ...nest(3, true)];
  assert.deepEqual(needs(five), { turrets: 12, magazines: 400, gun: 'submachine-gun' });
  assert.deepEqual(needs(nest(3)), { turrets: 8, magazines: 300 });
  assert.deepEqual(needs([...nest(2), ...nest(4, true)]), { turrets: 12, magazines: 400, gun: 'submachine-gun' });
  assert.equal(isLarge(nest(2)), false);
  assert.deepEqual(lacking(combat({ magazines: 400 }), 12, five), []);
  assert.match(lacking(combat({ magazines: 399 }), 11, five).join(' '), /1 more gun-turret.*1 more firearm-magazine/);
});

test('without the parts nothing is touched', async () => {
  const log: string[] = [];
  const r = await clearNest(hands(1, log), { target: { x: 100, y: 0 }, maxSeconds: 60, charted: nest(2), read: async () => combat(), screen: async () => screen });
  assert.equal(r.cleared, false);
  assert.match(r.reason, /you lack: 3 more gun-turret/);
  assert.equal(r.spawners_left, 2);
  assert.deepEqual(log, []);
});

test('a sense that throws mid-run releases the shoot key and zooms back', async () => {
  const log: string[] = [];
  let reads = 0, t = 0;
  const r = await clearNest(hands(6, log), {
    target: { x: 100, y: 0 }, maxSeconds: 60, charted: nest(1), screen: async () => (log.includes('wheel -1') ? screen : { ...screen, box: { x1: -20, y1: -10, x2: 20, y2: 10 } }),
    read: async () => { if (log.includes('Space down')) throw new Error('bridge gone'); if (++reads > 200) throw new Error('loop'); return combat(); },
    now: () => (t += 500), sleep: async () => {},
  });
  assert.equal(r.cleared, false);
  assert.match(r.reason, /bridge gone/);
  assert.deepEqual(log.filter((l) => l.startsWith('Space')), ['Space down', 'Space up']);
  assert.equal(log[log.indexOf('Space down') - 1], 'mouse 1,0', 'the mouse is beside the body before the first shot: near a far worm the gun would not fire');
  const notches = log.filter((l) => l.startsWith('wheel')).map((l) => Number(l.slice(6)));
  assert.equal(notches.reduce((a, b) => a + b, 0), 0);
});

test('turrets are put down without a step, from outside worm range and clear of acid, also when walks overshoot', async () => {
  const worms: Nest[] = [{ x: 100, y: 0, worm: true, name: 'small-worm-turret' }, { x: 100, y: 7, worm: true, name: 'small-worm-turret' }];
  const acid = [{ x: 74, y: 0 }, { x: 74, y: 1 }]; // where the body would stand first
  const me = { x: 50, y: 0 }, turrets: { x: number; y: number }[] = [], creep: { item: string; at: { x: number; y: number }; me: { x: number; y: number }; walk?: boolean }[] = [];
  let t = 0, bag = 6;
  const h: NestHands = {
    ...hands(),
    walkTo: async (to) => { const d = Math.hypot(to.x - me.x, to.y - me.y) || 1; const k = (d + 1.5) / d; me.x += (to.x - me.x) * k; me.y += (to.y - me.y) * k; return { ok: true }; },
    tap: async (key: string, ms?: number) => { const s = (ms ?? 40) * 8.9 / 1000; if (key === 'move-left') me.x -= s; if (key === 'move-right') me.x += s; if (key === 'move-up') me.y -= s; if (key === 'move-down') me.y += s; },
    self: async () => ({ inventory: [{ name: 'gun-turret', count: bag }] }),
    place: async (item, at, o) => { creep.push({ item, at, me: { ...me }, walk: o?.walk }); bag--; turrets.push(at); return { ok: true }; },
  };
  const box = () => ({ x1: me.x - 40, y1: me.y - 40, x2: me.x + 40, y2: me.y + 40 });
  await clearNest(h, {
    target: { x: 100, y: 0 }, maxSeconds: 60, charted: worms, read: async () => combat({ position: { ...me }, magazines: 120 }),
    screen: async () => ({ box: box(), nests: worms.filter((w) => Math.abs(w.x - me.x) < 40), turrets, acid }), now: () => (t += 100), sleep: async () => {},
  });
  const near = creep.filter((c) => c.walk === false);
  assert.ok(near.length > 0, 'it put creep turrets down');
  for (const c of near) {
    for (const w of worms) assert.ok(Math.hypot(w.x - c.me.x, w.y - c.me.y) >= WORM_SAFE, JSON.stringify(c));
    for (const a of acid) assert.ok(Math.hypot(a.x - c.me.x, a.y - c.me.y) >= ACID_CLEAR - 1, JSON.stringify(c));
    assert.ok(Math.hypot(c.at.x - c.me.x, c.at.y - c.me.y) <= 8.5);
  }
});

const medium = (n: number) => nest(n, true, 'medium-worm-turret');
const small = (n: number) => nest(n, true, 'small-worm-turret');

test('with medium worms: 5 spawners, 4 small and 2 medium, 11 together, at the boundary', () => {
  assert.equal(tooBig([...nest(5), ...small(4), ...medium(2)]), undefined);
  assert.match(tooBig([...nest(6), ...medium(1)])!, /6 spawners/);
  assert.match(tooBig([...nest(1), ...medium(3)])!, /3 medium/);
  assert.match(tooBig([...nest(1), ...small(5), ...medium(1)])!, /5 small/);
  assert.match(tooBig([...nest(5), ...small(4), ...medium(2), ...nest(1)])!, /too big/);
  // one seen as medium, the others not yet: they are not counted as small ones until seen
  assert.equal(tooBig([...nest(5), ...nest(5, true), ...medium(1)], true), undefined);
  assert.match(tooBig([...nest(5), ...nest(6, true), ...medium(1)], true)!, /too big/);
  // sizes not yet seen: over the small sizes but within the medium one, it is gone to
  assert.equal(tooBig([...nest(5), ...nest(6, true)], true), undefined);
  assert.match(tooBig([...nest(5), ...small(5)], true)!, /8 together/);
  // what is left when both medium worms are dead is still taken, with the same parts
  assert.equal(tooBig([...nest(5), ...small(4)], true), undefined);
  assert.equal(needs([...nest(5), ...small(4)]).piercing, 400);
  // a big worm is refused whatever else is there
  assert.match(tooBig([...nest(1), ...medium(1), ...nest(1, true, 'big-worm-turret')])!, /big-worm-turret, which outranges/);
});

test('a medium worm asks for piercing rounds and heavy armour, also before its size is seen', () => {
  const want = { turrets: 20, magazines: 900, piercing: 400, gun: 'submachine-gun', armour: 'heavy-armor' };
  assert.deepEqual(needs([...nest(5), ...small(3), ...medium(1)]), want);
  assert.deepEqual(needs([...nest(5), ...nest(4, true)]), want);
  const nests = [...nest(2), ...medium(1)];
  assert.deepEqual(lacking(combat({ magazines: 900, armour: 'heavy-armor' }), 20, nests, false, 20, false, 400), []);
  assert.deepEqual(lacking(combat({ magazines: 900, armour: 'modular-armor' }), 20, nests, false, 20, false, 400), []);
  const l = lacking(combat({ magazines: 900, armour: 'light-armor' }), 20, nests, false, 20, false, 399).join('; ');
  assert.match(l, /1 more piercing-rounds-magazine.*heavy-armor worn/);
});

test('a medium worm seen only on arrival, and not armed for it: it breaks off and builds nothing', async () => {
  const w = world([worm(100, 0, 'medium-worm-turret'), spawner(110)]);
  const r = await w.run();
  assert.match(r.reason, /medium-worm-turret there and you lack: .*piercing-rounds-magazine/);
  assert.equal(w.placed.length, 0);
});

const worm = (x: number, y = 0, name?: string): Nest => ({ x, y, worm: true, ...(name ? { name } : {}) });
const spawner = (x: number, y = 0): Nest => ({ x, y, worm: false, name: 'biter-spawner' });

/** A body that walks where told, and a screen that shows (with names) what is within 40 tiles across and 33 up and down. */
function world(real: Nest[], charted: Nest[] = real.map(({ name, ...n }) => n)) {
  const me = { x: 0, y: 0 }, log: string[] = [], placed: { x: number; y: number }[] = [], walks: { x: number; shooting: boolean }[] = [];
  let down = false, t = 0, closest = Infinity;
  const h: NestHands = {
    ...hands(6, log),
    key: async (k, d) => { down = d; log.push(`${k} ${d ? 'down' : 'up'}`); },
    walkTo: async (to) => { me.x = to.x; me.y = to.y; walks.push({ x: to.x, shooting: down }); for (const n of real) closest = Math.min(closest, Math.hypot(n.x - me.x, n.y - me.y)); return { ok: true }; },
    place: async (_i, at) => { placed.push(at); return { ok: true }; },
  };
  const screen = async (): Promise<Screen> => ({
    box: { x1: me.x - 40, y1: me.y - 33, x2: me.x + 40, y2: me.y + 33 },
    nests: real.filter((n) => Math.abs(n.x - me.x) <= 40 && Math.abs(n.y - me.y) <= 33), turrets: placed, acid: [],
  });
  const run = (o: Partial<Parameters<typeof clearNest>[1]> = {}) => clearNest(h, {
    target: { x: 100, y: 0 }, maxSeconds: 60, charted, screen, read: async () => combat({ position: { ...me }, magazines: 120 }),
    now: () => (t += 100), sleep: async () => {}, research: async () => [], ...o,
  });
  return { h, me, log, placed, walks, run, screen, closest: () => closest };
}

test('no leg, step or retreat of clear_nest takes the long way round', async () => {
  const calls: { detours?: number; round?: boolean }[] = [];
  const w = world([worm(100, 0, 'medium-worm-turret'), spawner(110)]);
  const walk = w.h.walkTo;
  w.h.walkTo = async (to, tolerance, ms, detours, round) => { calls.push({ detours, round }); return walk(to, tolerance, ms, detours, round); };
  await w.run();
  const short = calls.filter((c) => c.round === false), long = calls.filter((c) => c.round !== false);
  assert.ok(short.length > 0, JSON.stringify(calls));
  // only the long walk (which passes neither) may go round: once on the way in
  assert.ok(long.length <= 1 && long.every((c) => c.detours === undefined), JSON.stringify(calls));
});

test('a medium worm is seen on the way in: nothing is built, its range is not entered, and it walks home shooting', async () => {
  const w = world([worm(100, 0, 'medium-worm-turret'), spawner(110)]);
  const r = await w.run();
  assert.match(r.reason, /medium-worm-turret/);
  assert.deepEqual(w.placed, []);
  assert.ok(w.closest() > 30, String(w.closest()));
  assert.deepEqual([w.me.x, w.walks.at(-1)!.shooting], [0, true]);
  assert.equal(w.log.filter((l) => l.startsWith('Space')).at(-1), 'Space up');
});

test('the whole linked base is counted when the aim is at its edge, up to exactly the link distance', async () => {
  const big = [spawner(100), spawner(140), spawner(180)];
  assert.equal(linkedBase(big, { x: 61, y: 0 }).length, 3);
  assert.equal(linkedBase([spawner(100), spawner(140.1)], { x: 61, y: 0 }).length, 1);
  const chain = [100, 140, 180, 220, 260, 300].map((x) => spawner(x));
  const r = await world(chain).run({ target: { x: 61, y: 0 } });
  assert.match(r.reason, /6 spawners/);
});

test('a worm seen outside the base is kept clear of by its own range', () => {
  assert.deepEqual(['small', 'medium', 'big', 'behemoth'].map((s) => wormRange(worm(0, 0, `${s}-worm-turret`))), [25, 30, 38, 48]);
});

test('success walks home with the shoot key down', async () => {
  const real = [spawner(100)];
  const w = world(real);
  const screen = async () => { if (w.placed.length) real.length = 0; return w.screen(); };
  const r = await w.run({ screen });
  assert.equal(r.cleared, true, r.reason);
  assert.deepEqual([w.me.x, w.walks.at(-1)!.shooting], [0, true]);
});

test('after a stop the shoot key still comes up and the screen zooms back', async () => {
  const w = world([spawner(100)]);
  const stop = new AbortController();
  let stopped = false;
  const gate = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => async (...a: A) => { if (stopped && !inCleanup()) throw new Cancelled('chat'); return fn(...a); };
  w.h.wheel = gate(w.h.wheel);
  w.h.key = gate(w.h.key) as NestHands['key'];
  const walk = w.h.walkTo;
  w.h.walkTo = async (...a) => { stopped = true; stop.abort(new Cancelled('chat')); return walk(...a); };
  const screen = async () => ({ ...(await w.screen()), box: { x1: -20, y1: w.log.some((l) => l === 'wheel -1') ? -33 : -10, x2: 20, y2: w.log.some((l) => l === 'wheel -1') ? 33 : 10 } });
  await w.run({ signal: stop.signal, screen });
  assert.ok(w.log.includes('wheel 1'), w.log.join());
  assert.equal(w.log.filter((l) => l.startsWith('Space')).at(-1), 'Space up');
});

test('place with walk false takes no step: a spot too far is out of reach', async () => {
  const p = new Player({ raw: async () => ({ ok: true, result: JSON.stringify({ name: 'gun-turret', rot: false }) }) } as never, 'a');
  let walked = 0;
  Object.assign(p, {
    self: async () => ({ position: { x: 0, y: 0 }, reach: { build: 10, reach: 10, resource: 2.7 }, cursor: null, scale: 1 }),
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 1 }), guiRects: async () => [],
    walkTo: async () => { walked++; return { ok: true }; }, window: { w: 1280, h: 720, pxPerPt: 1 },
  });
  const r = await p.place('gun-turret', { x: 8.6, y: 0 }, { walk: false });
  assert.deepEqual([r.ok, (r as { reason?: string }).reason, walked], [false, 'out of reach', 0]);
});

/** A screen zoomed in at first, showing `per` tiles more up and down with every notch out. */
const zooming = (w: ReturnType<typeof world>, per: number) => async () => {
  const s = await w.screen(), out = -w.log.filter((l) => l.startsWith('wheel')).reduce((n, l) => n + Number(l.slice(6)), 0);
  const y = Math.min(33, 7.5 + out * per);
  return { ...s, box: { ...s.box, y1: w.me.y - y, y2: w.me.y + y } };
};

test('it zooms out past nine notches when that is what it takes, and back the same number', async () => {
  const w = world([worm(100, 0, 'medium-worm-turret')]);
  w.h.wheel = async (n) => { w.log.push(`wheel ${n}`); };
  const r = await w.run({ screen: zooming(w, 1.7) }); // 15 notches to 33 tiles
  assert.match(r.reason, /medium-worm-turret/);
  assert.equal(w.log.filter((l) => l === 'wheel -1').length, 15);
  assert.equal(w.log.at(-1), 'wheel 15');
});

test('a screen that cannot show 33 tiles up and down is not good enough to go', async () => {
  const w = world([spawner(100)]);
  const r = await w.run({ screen: async () => ({ ...(await w.screen()), box: { x1: -40, y1: -32.4, x2: 40, y2: 32.4 } }) });
  assert.equal(r.cleared, false);
  assert.match(r.reason, /not started: the screen shows only 32 tiles/);
  assert.deepEqual([w.walks, w.placed, w.log.filter((l) => l.startsWith('Space'))], [[], [], []]);
  assert.equal(w.log.at(-1), `wheel ${MAX_NOTCHES}`);
});

test('biters that arrive at home after the body are shot before the key comes up', async () => {
  const real = [spawner(100)];
  const w = world(real);
  let atHome = 0;
  const r = await w.run({
    screen: async () => { if (w.placed.length) real.length = 0; return w.screen(); },
    read: async () => {
      const home = !real.length && w.me.x === 0;
      const biter = home && atHome++ < 6 ? [{ kind: 'unit', distance: 20 }] : [];
      return combat({ position: { ...w.me }, magazines: 120, enemies: biter as never });
    },
  });
  assert.equal(r.cleared, true, r.reason);
  assert.ok(atHome > 6, `looked ${atHome} times at home`);
  assert.equal(w.log.filter((l) => l.startsWith('Space')).at(-1), 'Space up');
});

/** A chat line arrives as soon as `when` holds. */
const chatWhen = async (when: (w: ReturnType<typeof world>) => boolean) => {
  const w = world([worm(100, 0, 'small-worm-turret'), spawner(110)]);
  let at: number | undefined;
  const r = await w.run({ maxSeconds: 90, chat: async () => { if (!when(w)) return false; at ??= w.me.x; return true; } });
  return { w, r, at: at! };
};

test('sitting in a car it presses no movement key to get to its stand, which would drive', async () => {
  for (const driving of [undefined, true] as const) {
    const w = world([worm(100, 0, 'small-worm-turret')]), taps: string[] = [];
    // Walks end 1.5 tiles too far: the last steps are taps of the movement keys.
    w.h.walkTo = async (to) => { const d = Math.hypot(to.x - w.me.x, to.y - w.me.y) || 1, k = (d + 1.5) / d; w.me.x += (to.x - w.me.x) * k; w.me.y += (to.y - w.me.y) * k; return { ok: true }; };
    w.h.tap = async (k) => { taps.push(k); };
    w.h.view = async () => ({ position: { x: 0, y: 0 }, zoom: 1, render_mode: 'game', density: 1, ...(driving ? { driving } : {}) });
    await w.run();
    assert.equal(taps.some((k) => k.startsWith('move-')), !driving, `driving ${driving}: ${taps}`);
  }
});

test('a chat line in the fight: it steps back behind its turrets and out of worm reach, shooting, and says what stands where', async () => {
  const { w, r } = await chatWhen((w) => w.placed.length >= 4 && w.me.x > 60);
  assert.equal(r.interrupted, 'chat');
  const rear = Math.min(...w.placed.map((t) => t.x));
  assert.ok(w.me.x < rear && 100 - w.me.x > wormRange(worm(0, 0, 'small-worm-turret')), `at ${w.me.x}, rear turret ${rear}`);
  assert.ok(w.me.x > 0, 'not all the way home while turrets stand');
  assert.equal(w.walks.at(-1)!.shooting, true);
  assert.equal(w.log.filter((l) => l.startsWith('Space')).at(-1), 'Space up');
  assert.ok(r.reason.includes(`${w.placed.length} of your turrets still stand at ${Math.round(w.placed[0].x)}, `), r.reason);
  assert.equal(r.left_standing.length, w.placed.length);
});

test('a chat line before any turret stands: it walks home shooting', async () => {
  const { w, r, at } = await chatWhen((w) => w.me.x > 30);
  assert.ok(at > 30);
  assert.deepEqual([w.me.x, w.walks.at(-1)!.shooting, w.placed.length], [0, true, 0]);
  assert.match(r.reason, /a chat line is waiting; you walked back.*none of your turrets/);
});

/** A body 26 tiles from a medium worm, inside its reach of 30; what goes wrong is given by the case. */
function inReach() {
  const real = [worm(100, 0, 'medium-worm-turret')];
  const w = world(real);
  w.me.x = 74;
  const out = () => Math.hypot(100 - w.me.x, w.me.y);
  return { ...w, out };
}

test('every way out walks out of the reach of the living worm: an error, an abort, time over, a start refused', async () => {
  const failing = inReach();
  let reads = 0;
  const a = await failing.run({ read: async () => { if (++reads === 3) throw new Error('bridge gone'); return combat({ position: { ...failing.me }, magazines: 120 }); } });
  assert.match(a.reason, /bridge gone/);
  assert.ok(failing.out() > 31, `error: ${failing.out()}`);

  const aborted = inReach(), stop = new AbortController();
  let looks = 0;
  await aborted.run({ signal: stop.signal, read: async () => { if (++looks === 2) stop.abort(new Cancelled('timeout')); return combat({ position: { ...aborted.me }, magazines: 120 }); } });
  assert.ok(aborted.out() > 31, `abort: ${aborted.out()}`);

  const late = inReach();
  await late.run({ maxSeconds: 0 });
  assert.ok(late.out() > 31, `time: ${late.out()}`);

  const unarmed = inReach();
  const r = await unarmed.run();
  assert.match(r.reason, /you lack/);
  assert.ok(unarmed.out() > 31, `refused: ${unarmed.out()}`);
});

test('a chat line does not end the run while a wave is on the agent; it is told when the wave is gone', async () => {
  const w = world([spawner(100)]);
  let reads = 0;
  const r = await w.run({
    chat: async () => true,
    read: async () => combat({ position: { ...w.me }, magazines: 120, enemies: (++reads < 30 ? [{ kind: 'unit', distance: 15, count: 3, nearest: { x: w.me.x + 15, y: 0 } }] : []) as never }),
  });
  assert.equal(r.interrupted, 'chat');
  assert.ok(reads >= 30, `ended after ${reads} looks`);
});

test('with a medium worm alive a second call asks for the full kit, counting turrets that still stand', () => {
  const nests = [...nest(5), ...small(3), ...medium(1)];
  assert.deepEqual(needs(nests, true), needs(nests));
  assert.deepEqual(needs(nests, true), { turrets: 20, magazines: 900, piercing: 400, gun: 'submachine-gun', armour: 'heavy-armor' });
  const armed = combat({ magazines: 900, armour: 'heavy-armor' });
  assert.deepEqual(lacking(armed, 20, nests, true, 12, false, 400), []);
  assert.match(lacking(armed, 19, nests, true, 11, false, 400).join(), /1 more gun-turret/);
});

test('a stop with the inventory open: the window is closed before the wheel zooms back', async () => {
  const w = world([spawner(100)]);
  const stop = new AbortController();
  let open = false;
  w.h.insertInto = async () => { open = true; stop.abort(new Cancelled('timeout')); return { ok: false }; };
  w.h.closeGui = async () => { open = false; return { ok: true }; };
  w.h.wheel = async (n) => { w.log.push(`wheel ${n}${open ? ' into the window' : ''}`); };
  await w.run({ signal: stop.signal, screen: zooming(w, 1.7) });
  assert.equal(stop.signal.aborted, true, 'it came to loading');
  assert.equal(w.log.at(-1), 'wheel 15');
});

/** A large nest, ten turrets and 300 magazines; `standing` says which of the turrets put down are still on screen. */
function large(standing: (placed: { x: number; y: number }[]) => { x: number; y: number }[] = (p) => p) {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 10 - w.placed.length }] });
  const run = (o: Partial<Parameters<typeof clearNest>[1]> = {}) => w.run({
    screen: async () => ({ ...(await w.screen()), turrets: standing(w.placed) }),
    read: async () => combat({ position: { ...w.me }, magazines: 300 }), maxSeconds: 200, ...o,
  });
  return { ...w, run };
}

test('a large nest: the first group stands far out, and later turrets go forward in short steps behind each other', async () => {
  const w = large();
  await w.run();
  const group = w.placed.slice(0, 6), rest = w.placed.slice(6);
  assert.ok(group.every((p) => 100 - p.x > 40), JSON.stringify(group));
  assert.ok(rest.length > 0, 'it crept forward');
  let front = Math.max(...group.map((p) => p.x));
  for (const p of rest) { assert.ok(p.x - front <= 10, `${p.x} is too far ahead of ${front}`); front = Math.max(front, p.x); }
});

test('a large nest is given up when half the turrets brought are lost', async () => {
  const w = large((p) => (p.length >= 6 ? p.slice(5) : p));
  const r = await w.run();
  assert.equal(r.cleared, false);
  assert.match(r.reason, /broke off: \d+ of your 10 turrets are lost/);
  assert.ok(r.turrets_lost >= 5);
  assert.deepEqual([w.me.x, w.log.filter((l) => l.startsWith('Space')).at(-1)], [0, 'Space up']);
});

test('when the time is over the result says that the same call goes on', async () => {
  let t = 0;
  const r = await large().run({ now: () => (t += 1000), maxSeconds: 90 });
  assert.match(r.reason, /time is over; call clear_nest again to go on/);
});

test('going on with a nest already begun asks for what the spawners left take, and 253 magazines are enough', () => {
  const three = nest(3);
  assert.deepEqual(needs(three, true), { turrets: 6, magazines: 120 });
  assert.deepEqual(needs([...nest(5), ...nest(3, true)], true), { turrets: 10, magazines: 260 });
  assert.match(lacking(combat({ magazines: 253 }), 9, three).join(), /47 more firearm-magazine/);
  assert.deepEqual(lacking(combat({ magazines: 253 }), 9, three, true), []);
  assert.deepEqual(lacking(combat({ magazines: 120 }), 6, three, true), []);
  assert.equal(lacking(combat({ magazines: 119 }), 6, three, true).length, 1);
});

test('going on: turrets left out there count, and are fetched', async () => {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  const left = [{ x: 60, y: 0 }];
  w.placed.push(...left);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 5 }] });
  const fetched: number[] = [];
  w.h.pickUpEntity = async (e) => { fetched.push(e.position.x); const i = w.placed.indexOf(e.position); if (i >= 0) w.placed.splice(i, 1); return { ok: true }; };
  let t = 0;
  const r = await w.run({ again: { left }, maxSeconds: 90, now: () => (t += 1000) });
  assert.doesNotMatch(r.reason, /not started/);
  assert.ok(fetched.includes(60), r.reason);
});

test('ground that takes no turret: other sides are tried, then it comes back and says so, without baiting', async () => {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 10 }] });
  const tried: { x: number; y: number }[] = [], notes: string[] = [];
  w.h.place = async (_i, at) => { tried.push(at); return { ok: false, reason: 'cannot build there' }; };
  const r = await w.run({ read: async () => combat({ position: { ...w.me }, magazines: 300 }), note: (l) => notes.push(l), maxSeconds: 200 });
  assert.equal(r.cleared, false);
  assert.match(r.reason, /ground takes no turret on any of three sides/);
  assert.ok(tried.some((p) => p.y > 30) && tried.some((p) => p.y < -30), JSON.stringify(tried));
  assert.ok(!notes.some((l) => /^bait|group stands/.test(l)));
  assert.deepEqual([w.me.x, w.log.filter((l) => l.startsWith('Space')).at(-1)], [0, 'Space up']);
});

test('ground that takes turrets from another side: it goes on there', async () => {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 10 - w.placed.length }] });
  w.h.place = async (_i, at) => { if (at.y < 30) return { ok: false }; w.placed.push(at); return { ok: true }; };
  const notes: string[] = [];
  let t = 0;
  await w.run({ read: async () => combat({ position: { ...w.me }, magazines: 300 }), note: (l) => notes.push(l), now: () => (t += 500), maxSeconds: 200 });
  assert.ok(notes.some((l) => l.startsWith('group stands')), notes.slice(0, 20).join('\n'));
});

test('going on: turrets fetched since are not counted again, neither as brought nor as lost', async () => {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  const left = Array.from({ length: 6 }, (_, i) => ({ x: 20, y: i * 3 })); // in view at once, none standing
  w.h.place = async () => ({ ok: false, reason: 'cannot build there' });
  const r = await w.run({ again: { left } });
  assert.doesNotMatch(r.reason, /are lost/);
  assert.deepEqual([r.turrets_lost, r.left_standing], [0, []]);
});

test('turrets left out do not stand a first group: a large nest needs some in the bag, or it does not set out', async () => {
  const three = nest(3);
  assert.deepEqual(lacking(combat({ magazines: 120 }), 6, three, true, 4), []);
  assert.match(lacking(combat({ magazines: 120 }), 6, three, true, 3).join(), /1 more gun-turret in the bag/);
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  w.h.self = async () => ({ inventory: [] });
  const notes: string[] = [];
  const r = await w.run({ again: { left: Array.from({ length: 6 }, (_, i) => ({ x: 200, y: i * 3 })) }, note: (l) => notes.push(l) });
  assert.match(r.reason, /not started.*in the bag/);
  assert.deepEqual([w.walks, notes], [[], []]);
});

/** A large nest with a base group behind the body and biters on screen; they die once the body is back at the base. */
function crowded(first: number, baseGroup = true) {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 14 - w.placed.length }] });
  let drawn = 0, left = first;
  const base = baseGroup ? [{ x: -6, y: -2, loaded: true }, { x: -6, y: 0, loaded: true }, { x: -6, y: 2, loaded: true }] : [];
  const notes: string[] = [];
  const read = async () => {
    const d = 45 - w.me.x;
    if (d < 32) drawn = 1;
    if (drawn && w.me.x < 0) { drawn = 0; left = 10; }
    const enemies = left && d < 80 ? [{ name: 'small-biter', kind: 'unit', count: left, nearest: { x: 45, y: 0 }, distance: Math.max(1, Math.abs(d)) }] : [];
    return combat({ position: { ...w.me }, magazines: 500, enemies: enemies as never, turrets: base.filter((t) => Math.abs(t.x - w.me.x) < 40) });
  };
  let t = 0;
  const run = () => w.run({ read, note: (l) => notes.push(l), now: () => (t += 300), maxSeconds: 200 });
  return { ...w, run, notes, base };
}

test('more biters than measured: drawn back to the turrets behind before anything is built ahead', async () => {
  const w = crowded(90);
  await w.run();
  const lured = w.notes.findIndex((l) => l.startsWith('lure 1: 90 seen, back to 14 turrets'));
  assert.ok(lured >= 0, w.notes.slice(0, 5).join('\n'));
  assert.ok(!w.notes.slice(0, lured).some((l) => /^stage|^crowd/.test(l)));
  assert.ok(w.placed.slice(0, 11).every((p) => p.x < 0), 'the group at home is made up to 14 before drawing');
});

test('exactly the measured number is not drawn off; with no cover it is met behind a group put down there', async () => {
  const w = crowded(45, false);
  await w.run();
  assert.ok(!w.notes.some((l) => l.startsWith('lure')), w.notes.slice(0, 5).join('\n'));
  const met = w.notes.find((l) => l.startsWith('crowd 45'));
  assert.equal(met?.split(' me=')[0], 'crowd 45: group of 8 here');
});

test('after death the answer says where the remains lie and what they hold', async () => {
  const w = world([spawner(100)]);
  const r = await w.run({ read: async () => combat({ position: { ...w.me }, health: w.me.x > 30 ? null : 250, magazines: 120 }) });
  assert.match(r.reason, /you died.*your remains lie at \d+, 0 with the 6 gun-turret and 120 magazines/);
  assert.equal(r.remains?.turrets, 6);
});

test('ground that takes no turret in a crowd: a few tries, two moves towards home shooting, then a clear end', async () => {
  const w = crowded(45, false);
  let tries = 0;
  w.h.place = async () => { tries++; return { ok: false, reason: 'cannot build there' }; };
  const r = await w.run();
  assert.match(r.reason, /ground takes no turret here or at 2 places/);
  assert.equal(tries, 12, 'four refusals at each of three places');
  assert.equal(w.notes.filter((l) => l.startsWith('no room here')).length, 2);
  assert.ok(w.log.includes('Space down'));
});

/** A crowd that shows when the body is 30 tiles out, with turrets `back` tiles behind it there: where the first turret is then put down. */
async function lured(back: number, loaded?: boolean) {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 14 - w.placed.length }] });
  const own = [0, 1, 2].map((i) => ({ x: 30 - back + i, y: 0 })); // the farthest is `back` tiles away
  const notes: string[] = [];
  let t = 0;
  await w.run({
    ...(loaded === true ? {} : { own }), note: (l) => notes.push(l), now: () => (t += 300), maxSeconds: 200,
    read: async () => combat({
      position: { ...w.me }, magazines: 500, turrets: loaded === undefined ? [] : own.map((o) => ({ ...o, loaded })),
      enemies: (w.me.x >= 30 ? [{ name: 'small-biter', kind: 'unit', count: 90, nearest: { x: 75, y: 0 }, distance: 45 }] : []) as never,
    }),
  });
  assert.ok(notes.some((l) => l.startsWith('lure 1')), notes.slice(0, 8).join('\n'));
  return w.placed[0]!;
}
/** The first turret went down where the body stood (30), not back at the turrets. */
const builtThere = (first: { x: number }) => first.x > 25;

test('turrets count as cover up to the reach and no farther: beyond it a group is built where it stands', async () => {
  assert.equal(builtThere(await lured(REFUGE_REACH)), false);
  assert.equal(builtThere(await lured(REFUGE_REACH + 1)), true);
});

test('turrets seen without ammunition are no cover', async () => {
  assert.equal(builtThere(await lured(20, true)), false);
  assert.equal(builtThere(await lured(20, false)), true);
});

test('no turret is put down when only the gun magazines are left', async () => {
  const w = world([spawner(100)]);
  const r = await w.run({ read: async () => combat({ position: { ...w.me }, magazines: w.me.x > 30 ? 10 : 120 }) });
  assert.deepEqual(w.placed, []);
  assert.match(r.reason, /out of spare magazines/);
});

test('the approach keeps to the time limit', async () => {
  const w = world([spawner(100)]);
  let t = 0;
  const r = await w.run({ now: () => (t += 10_000), maxSeconds: 60 });
  assert.match(r.reason, /time is over/);
  assert.deepEqual(w.placed, []);
});

test('a crowd in sight raises what is lacking to the crowd parts', () => {
  const three = nest(3);
  assert.deepEqual(bring(three, false, true), { turrets: CROWD_TURRETS, magazines: CROWD_AMMO });
  assert.deepEqual(lacking(combat({ magazines: CROWD_AMMO }), CROWD_TURRETS, three, false, CROWD_TURRETS, true), []);
  assert.match(lacking(combat({ magazines: CROWD_AMMO - 1 }), CROWD_TURRETS - 1, three, false, CROWD_TURRETS - 1, true).join(), /1 more gun-turret.*1 more firearm-magazine.*for this crowd/);
});

test('out of time with biters near: behind standing loaded turrets, or newly set ones, before the walk home', async () => {
  for (const standing of [false, true]) {
    const w = world([spawner(100)]);
    const own = standing ? [30, 31, 32].map((x) => ({ x, y: 0, loaded: true })) : [];
    let t = 0, late = 0, looks = 0;
    const r = await w.run({
      now: () => (t += 100) + late,
      read: async () => {
        if (w.me.x > 40) late = 30_000;
        const enemies = late && looks++ < 40 ? [{ name: 'small-biter', kind: 'unit', count: 3, nearest: { x: w.me.x + 15, y: 0 }, distance: 15 }] : [];
        return combat({ position: { ...w.me }, magazines: 120, enemies: enemies as never, turrets: own });
      },
    });
    assert.match(r.reason, /time is over/);
    assert.equal(w.placed.length > 0, !standing);
    const rear = Math.min(...(standing ? own : w.placed).map((p) => p.x));
    const behind = w.walks.findIndex((s) => s.x > 3 && s.x < rear && s.shooting);
    assert.ok(behind >= 0 && behind < w.walks.findIndex((s, i) => i > 0 && s.x === 0), JSON.stringify([rear, w.walks]));
    assert.deepEqual([w.me.x, w.log.filter((l) => l.startsWith('Space')).at(-1)], [0, 'Space up']);
  }
});

/** A crowd of `count` seen from 10 tiles out; from there on only `left()` magazines are carried. */
async function short(count: number, left: (placed: number) => number) {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 14 - w.placed.length }] });
  const notes: string[] = [];
  let t = 0, seen = false;
  const r = await w.run({
    note: (l) => notes.push(l), now: () => (t += 300), maxSeconds: 200,
    read: async () => {
      seen ||= w.me.x >= 10;
      const enemies = seen ? [{ name: 'small-biter', kind: 'unit', count, nearest: { x: w.me.x + 35, y: 0 }, distance: 35 }] : [];
      return combat({ position: { ...w.me }, magazines: seen ? left(w.placed.length) : 500, enemies: enemies as never });
    },
  });
  return { r, notes, placed: w.placed };
}

test('a group stops growing when the spare magazines run out', async () => {
  const { placed } = await short(20, (placed) => (placed ? 10 : 120));
  assert.equal(placed.length, 1);
});

test('a crowd met with only the gun magazines left: no group, and it says why', async () => {
  const { r, notes, placed } = await short(20, () => 10);
  assert.match(r.reason, /out of spare magazines/);
  assert.ok(!notes.some((l) => l.startsWith('crowd')), notes.join('\n'));
  assert.equal(placed.length, 0);
});

test('a crowd to draw off with only the gun magazines left: no turret is set for it', async () => {
  const { placed, notes } = await short(90, () => 10);
  assert.equal(placed.length, 0);
  assert.ok(!notes.some((l) => l.startsWith('lure')), notes.join('\n'));
});

test('drawing biters never goes farther from the post than the turrets are cover', async () => {
  const base = [-6, -6, -6].map((x, i) => ({ x, y: 2 * i - 2, loaded: true }));
  let drawn = 0, t = 0;
  const notes: string[] = [];
  const far = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  far.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 14 - far.placed.length }] });
  await far.run({
    note: (l) => { notes.push(l); if (l.startsWith('lure 1')) drawn ||= far.walks.length; }, now: () => (t += 300), maxSeconds: 200,
    read: async () => combat({
      position: { ...far.me }, magazines: 500, turrets: base,
      enemies: [{ name: 'small-biter', kind: 'unit', count: 90, nearest: { x: far.me.x + 55, y: 0 }, distance: 55 }] as never,
    }),
  });
  const xs = far.walks.slice(0, drawn).map((s) => s.x), post = Math.min(...xs);
  assert.ok(drawn > 0 && Math.max(...xs) - post > 30, JSON.stringify(xs));
  assert.ok(Math.max(...xs) - post <= REFUGE_REACH, JSON.stringify(xs));
});

/** A world where walking is up to the test: `reach` says where a walk ends. */
function walls(reach: (from: { x: number; y: number }, to: { x: number; y: number }, long: boolean) => { x: number; y: number; reason?: string }, target = 300) {
  const w = world([spawner(target)]);
  const legs: { x: number; y: number; ms?: number; long: boolean }[] = [];
  w.h.walkTo = async (to, tolerance, ms) => {
    legs.push({ ...to, ms, long: tolerance === 2 });
    const at = reach({ ...w.me }, to, tolerance === 2);
    w.me.x = at.x; w.me.y = at.y;
    return at.reason ? { ok: false, reason: at.reason } : { ok: true };
  };
  let t = 0;
  return { ...w, legs, run: () => w.run({ target: { x: target, y: 0 }, now: () => (t += 100), maxSeconds: 400 }) };
}

test('far from the nest one long walk goes to a place short of it, then legs', async () => {
  const w = walls((_f, to) => to);
  const r = await w.run();
  assert.equal(w.legs[0]!.x, 300 - 31 - 40);
  assert.equal(w.legs[0]!.long, true);
  assert.ok(w.legs[1]!.x - w.legs[0]!.x <= 10);
  assert.ok(w.placed.length > 0, r.reason);
});

test('a normal nest takes no long walk', async () => {
  const w = walls((_f, to) => to, 100);
  await w.run();
  assert.deepEqual(w.legs.slice(0, 3).map((l) => [l.x, l.ms]), [[10, 8000], [20, 8000], [30, 8000]]);
});

test('walled in at home: it breaks off with where it is stuck and what stands there, and no turret is tried', async () => {
  const w = walls((from) => ({ ...from, reason: 'walled in, no path: the ring round you is boiler at -1,0' }));
  const r = await w.run();
  assert.match(r.reason, /did not get to the nest: stuck at 0,0, no way towards the nest \(walled in.*boiler/);
  assert.doesNotMatch(r.reason, /ground takes/);
  assert.deepEqual(w.placed, []);
  // the long walk and four turned legs: no second long walk for a body that did not move
  assert.deepEqual([w.legs[0]!.long, ...w.legs.slice(1).map((l) => l.ms)], [true, 2500, 2500, 2500, 2500]);
});

test('a lake between: the long walk goes round it', async () => {
  // Straight legs stop at the shore (x = 40); only the long walk gets across.
  const w = walls((from, to, long) => (!long && from.x <= 40 && to.x > 40 ? { x: 40, y: from.y, reason: 'no path' } : to), 90);
  const r = await w.run();
  assert.doesNotMatch(r.reason, /did not get/);
  assert.ok(w.placed.length > 0, r.reason);
});

test('a leg that ends on a building is turned past it', async () => {
  const w = walls((from, to) => (Math.abs(to.y) < 1 && to.x > 25 && to.x < 35 ? { ...from, reason: 'no path near the target (stone-furnace)' } : to), 100);
  const r = await w.run();
  assert.ok(w.legs.some((l) => Math.abs(l.y) > 1 && l.ms === 2500));
  assert.doesNotMatch(r.reason, /did not get/);
  assert.ok(w.placed.length > 0, r.reason);
});

test('a place that cannot be reached is not judged as ground, and out of reach is told apart', async () => {
  const away = walls((from, to, long) => (from.x > 60 ? { ...from, reason: 'no path' } : { x: Math.min(to.x, 61), y: to.y }), 100);
  // 8 tiles short of the stage place is near enough to judge, so the reason comes from the placing.
  away.h.place = async () => ({ ok: false, reason: 'cannot stand anywhere to click 70, 0: water' });
  assert.match((await away.run()).reason, /out of reach from 61,.*cannot stand/);
  const far = walls((from, to) => (to.x === 69 || from.x >= 66 ? { x: 40, y: 0, reason: 'stuck' } : to), 100);
  const r = await far.run();
  assert.doesNotMatch(r.reason, /ground takes/);
});

type P = { x: number; y: number };
const span = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
/** Time that runs only while everybody waits: what is awaited is done first, then the clock goes to the next timer. */
function clock() {
  let t = 0;
  const timers: { at: number; go: () => void }[] = [];
  const run = async <T>(work: Promise<T>): Promise<T> => {
    let done = false;
    void work.then(() => { done = true; }, () => { done = true; });
    while (!done) {
      await new Promise((r) => setImmediate(r));
      const next = timers.sort((a, b) => a.at - b.at).shift();
      if (next) { t = Math.max(t, next.at); next.go(); }
    }
    return work;
  };
  return { now: () => t, sleep: (ms: number) => new Promise<void>((go) => { timers.push({ at: t + ms, go }); }), run };
}
type Land = {
  /** What the map shows as blocked, and what blocks the body besides. */
  solid?: (x: number, y: number) => boolean; hidden?: (x: number, y: number) => boolean;
  nest: P; others?: Nest[]; attack?: (w: { me: P; dead: boolean }) => P[] | undefined;
  undying?: boolean; diesAt?: number; options?: Partial<Parameters<typeof clearNest>[1]>;
};
/**
 * A land walked at a player's speed: a walk goes straight until something blocks it and is stuck there after 6 s, as walkTo without its
 * long way. Ways are searched by the real findSafeWay. Biters run at the body and die by its gun. The nest dies once a turret covers it.
 */
function country(l: Land) {
  const c = clock(), me: P = { x: 0.5, y: 0.5 }, notes: string[] = [], placed: P[] = [], track: (P & { t: number })[] = [], biters: (P & { hp: number })[] = [];
  const nest: Nest = { ...l.nest, worm: false, name: 'biter-spawner' };
  let shooting = false, dead = false, lookedAt = 0, blind = 0, searches = 0, attacked: number | undefined, sent = false;
  const blocked = (x: number, y: number) => !!l.solid?.(Math.floor(x), Math.floor(y)) || !!l.hidden?.(Math.floor(x), Math.floor(y));
  const h: NestHands = {
    ...hands(6),
    key: async (_k, d) => { shooting = d; }, releaseAll: async () => { shooting = false; },
    self: async () => ({ inventory: [{ name: 'gun-turret', count: 6 - placed.length }] }),
    place: async (_i, at) => { placed.push(at); return { ok: true, entity: { position: at } as never }; },
    pickUpEntity: async (e) => { const i = placed.findIndex((p) => span(p, e.position) < 1); if (i >= 0) placed.splice(i, 1); return { ok: i >= 0 }; },
    tap: async (k: string, ms?: number) => { const s = (ms ?? 40) * 8.9 / 1000; if (k === 'move-left') me.x -= s; if (k === 'move-right') me.x += s; if (k === 'move-up') me.y -= s; if (k === 'move-down') me.y += s; },
    walkTo: async (to, tolerance = 0.5, ms = 60_000) => {
      const from = c.now(), signal = runningSignal();
      let still = 0;
      lookedAt = Math.max(lookedAt, from);
      for (;;) {
        if (signal?.aborted) return { ok: false, reason: 'stopped', interrupted: 'takeover' };
        const d = span(me, to);
        if (d <= tolerance) return { ok: true };
        if (c.now() - from > ms) return { ok: false, reason: 'timeout' };
        const k = Math.min(1, 0.89 / d), next = { x: me.x + (to.x - me.x) * k, y: me.y + (to.y - me.y) * k };
        if (blocked(next.x, next.y)) { if ((still += 100) > 6000) return { ok: false, reason: 'stuck near water' }; }
        else { me.x = next.x; me.y = next.y; }
        track.push({ ...me, t: c.now() });
        blind = Math.max(blind, c.now() - lookedAt);
        await c.sleep(100);
      }
    },
  };
  const live = async () => {
    for (;;) {
      await c.sleep(100);
      if (!dead && !l.undying && c.now() >= (l.diesAt ?? 0) && placed.some((p) => span(p, nest) < 19)) dead = true;
      if (!sent) { const more = l.attack?.({ me, dead }); if (more) { sent = true; biters.push(...more.map((p) => ({ ...p, hp: 15 }))); } }
      for (const b of biters) { const d = span(b, me) || 1, s = Math.min(1.2, Math.max(0, d - 1)); b.x += (me.x - b.x) / d * s; b.y += (me.y - b.y) / d * s; }
      const near = [...biters].sort((a, b) => span(a, me) - span(b, me))[0];
      if (near && span(near, me) <= 20) { attacked ??= c.now(); if (shooting && span(near, me) <= 18 && (near.hp -= 5) <= 0) biters.splice(biters.indexOf(near), 1); }
    }
  };
  const read = async () => {
    lookedAt = c.now();
    await c.sleep(20);
    const seen = biters.filter((b) => span(b, me) <= 60).sort((a, b) => span(a, me) - span(b, me));
    return combat({ position: { ...me }, magazines: 200, enemies: (seen.length ? [{ name: 'small-biter', kind: 'unit', count: seen.length, nearest: { ...seen[0]! }, distance: span(seen[0]!, me) }] : []) as never });
  };
  const all = () => [...(dead ? [] : [nest]), ...(l.others ?? [])];
  const run = () => {
    void live();
    return c.run(clearNest(h, {
      target: l.nest, maxSeconds: 420, charted: [{ ...l.nest, worm: false }], read, now: c.now, sleep: c.sleep, note: (s) => notes.push(`${(c.now() / 1000).toFixed(1)} ${s}`),
      screen: async () => ({ box: { x1: me.x - 40, y1: me.y - 33, x2: me.x + 40, y2: me.y + 33 }, nests: all().filter((n) => Math.abs(n.x - me.x) <= 40 && Math.abs(n.y - me.y) <= 33), turrets: placed, acid: [] }),
      research: async () => [],
      around: async () => (l.others ?? []).map((n) => ({ x: n.x, y: n.y, worm: n.worm })),
      way: async (from, to, foes) => {
        searches++;
        return findSafeWay(async (bx, by) => { let s = ''; for (let y = 0; y < BLOCK; y++) for (let x = 0; x < BLOCK; x++) s += l.solid?.(bx * BLOCK + x, by * BLOCK + y) ? '1' : '0'; return s; }, from, to, 2, foes);
      },
      ...l.options,
    }));
  };
  return { me, notes, track, run, now: c.now, blind: () => blind, searches: () => searches, left: () => biters.length, 
    /** From biters within 20 tiles to the body standing for half a second. */
    answered: () => {
      const moves = track.filter((p, i) => i && span(p, track[i - 1]!) > 0.01 && p.t >= attacked!).map((p) => p.t);
      return (moves.find((t, i) => (moves[i + 1] ?? Infinity) - t > 500) ?? attacked!) - attacked!;
    },
  };
}
const home = (w: { me: P }) => span(w.me, { x: 0.5, y: 0.5 }) <= 4;
const lake = (x: number, y: number) => y <= -108 && y >= -130 && Math.abs(x) <= 70;
const nearest = (w: { track: P[] }, p: P) => Math.min(...w.track.map((q) => span(p, q)));

test('a lake on the way to a nest 200 tiles north: round it, out and home, one search each way and never 2 s without a look', async () => {
  const w = country({ nest: { x: 0, y: -240 }, solid: lake });
  const r = await w.run();
  assert.equal(r.cleared, true, r.reason + w.notes.join('\n'));
  assert.ok(home(w), r.reason);
  assert.equal(w.searches(), 2);
  assert.ok(w.blind() <= 2000, String(w.blind()));
  assert.equal(r.reason, 'the nest is destroyed');
});

test('a detour that first leads 60 tiles away from the nest is walked to its end', async () => {
  const pocket = (x: number, y: number) => (Math.abs(x) >= 30 && Math.abs(x) <= 32 && y >= -40 && y <= 60) || (y >= -42 && y <= -40 && Math.abs(x) <= 32);
  const w = country({ nest: { x: 0, y: -200 }, solid: pocket });
  const r = await w.run();
  assert.ok(Math.max(...w.track.map((p) => p.y)) > 60, 'it went away first');
  assert.equal(r.cleared, true, r.reason + w.notes.join('\n'));
  assert.ok(home(w), r.reason);
});

test('a real dead end, open on the map: the way is given up within 30 s of the last new ground', async () => {
  const w = country({ nest: { x: 200, y: 0 }, hidden: (x) => x >= 60 && x <= 63 });
  const r = await w.run();
  assert.match(r.reason, /did not get to the nest: stuck at/);
  const far = w.track.find((p) => p.x > 58)!, back = w.track.findLast((p) => p.x > 50)!;
  assert.ok(back.t - far.t <= 30_000, `${(back.t - far.t) / 1000} s\n${w.notes.join('\n')}`);
  assert.ok(home(w), r.reason);
});

test('a nest on the straight line is kept off on the way out and home, also when the map read fails and only the screen shows it', async () => {
  const others = [spawner(110)];
  const w = country({ nest: { x: 230, y: 0 }, others });
  const r = await w.run();
  assert.equal(r.cleared, true, r.reason);
  assert.ok(home(w), r.reason);
  assert.ok(nearest(w, others[0]!) >= 42, String(nearest(w, others[0]!)));
  const blindMap = country({ nest: { x: 230, y: 0 }, others, options: { around: async () => { throw new Error('bridge busy'); } } });
  const s = await blindMap.run();
  assert.match(s.reason, /the map could not be read for nests on the way \(bridge busy\)/);
  assert.ok(nearest(blindMap, others[0]!) >= 25, String(nearest(blindMap, others[0]!)));
});

test('biters on the way out and on the way home: it stands and shoots within 2 s of their coming near, and comes home', async () => {
  for (const homeward of [false, true]) {
    const w = country({ nest: { x: 230, y: 0 }, attack: ({ me, dead }) => (dead === homeward && (homeward ? me.x < 120 : me.x > 80) ? [0, 1, 2, 3, 4].map((i) => ({ x: me.x + 40, y: me.y + i })) : undefined) });
    const r = await w.run();
    assert.equal(r.cleared, true, r.reason);
    assert.ok(w.notes.some((l) => /attacked by \d/.test(l)), w.notes.join('\n'));
    assert.ok(w.answered()! <= 2000, `${w.answered()} ms`);
    assert.equal(w.left(), 0);
    assert.ok(home(w), r.reason);
  }
});

test('a search that fails is said, and the straight way is walked only where no nest is on it', async () => {
  const way = async () => { throw new Error('bridge busy'); };
  const open = await country({ nest: { x: 200, y: 0 }, options: { way } }).run();
  assert.match(open.reason, /the way could not be searched \(bridge busy\): it walked straight/);
  const w = country({ nest: { x: 230, y: 0 }, others: [spawner(110)], options: { way } });
  const r = await w.run();
  assert.match(r.reason, /no way to the nest keeps 45 tiles.*could not be searched \(bridge busy\)/);
  assert.deepEqual(w.track, []);
});

test('no way that keeps 45 tiles from another nest: no walk at all', async () => {
  for (const way of [{ ok: false as const, closed: false, ring: [], foes: true }, { ok: true as const, points: [], keeps: 25 }]) {
    const w = country({ nest: { x: 400, y: 0 }, others: [spawner(150, 10)], options: { way: async () => way } });
    assert.match((await w.run()).reason, /no way to the nest keeps 45 tiles from the other nests \(a nest at 150,10/);
    assert.deepEqual(w.track, []);
  }
});

test('out of time at a nest that does not die 230 tiles out: the walk home comes on top of the time given', async () => {
  for (const [solid, maxSeconds] of [[undefined, 150], [(x: number, y: number) => x >= 100 && x <= 110 && Math.abs(y) <= 60, 200]] as const) {
    const w = country({ nest: { x: 230, y: 0 }, undying: true, options: { maxSeconds }, ...(solid ? { solid } : {}) });
    const r = await w.run();
    assert.match(r.reason, /time is over/);
    assert.ok(home(w), r.reason);
    assert.ok(w.now() <= (maxSeconds + 60) * 1000, `${w.now() / 1000} s of ${maxSeconds}\n${w.notes.join('\n')}`);
  }
});

test('a nest 401 tiles away that dies at 350 of 420 s is cleared, every turret fetched, and it gets home', async () => {
  const w = country({ nest: { x: 401, y: 0 }, diesAt: 350_000 });
  const r = await w.run();
  assert.equal(r.cleared, true, r.reason + w.notes.join('\n'));
  assert.deepEqual([r.left_standing, r.turrets_lost], [[], 0]);
  assert.ok(r.turrets_back > 0);
  assert.ok(home(w), r.reason);
});

test('three rounds of drawing biters add nothing to the way out', async () => {
  const w = world([spawner(100), spawner(108, 6), spawner(108, -6)]);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 14 - w.placed.length }] });
  const base = [-2, 0, 2].map((y) => ({ x: -6, y, loaded: true }));
  const notes: string[] = [];
  let out = false, rounds = 0, t = 0;
  await w.run({
    note: (l) => notes.push(l), now: () => (t += 100), maxSeconds: 400,
    read: async () => {
      if (w.me.x > 13) out = true;
      if (out && w.me.x < 0) { out = false; rounds++; }
      const d = 45 - w.me.x;
      const enemies = rounds < 3 && d < 80 ? [{ name: 'small-biter', kind: 'unit', count: 90, nearest: { x: 45, y: 0 }, distance: Math.max(1, Math.abs(d)) }] : [];
      return combat({ position: { ...w.me }, magazines: 500, enemies: enemies as never, turrets: base.filter((b) => Math.abs(b.x - w.me.x) < 40) });
    },
  });
  assert.equal(notes.filter((l) => l.startsWith('lure ') && l.includes('seen')).length, 3, notes.join('\n'));
  const way = Number(notes.find((l) => l.startsWith('way out'))?.split(' ')[2]);
  assert.ok(way > 0 && way <= 75, `way out ${way}\n${notes.join('\n')}`);
});

test('a chat line and a death in the middle of the long walk are noticed within 2 s', async () => {
  const chat = country({ nest: { x: 400, y: 0 }, options: { chat: async () => chat.me.x > 100 } });
  const r = await chat.run();
  assert.equal(r.interrupted, 'chat');
  assert.ok(Math.max(...chat.track.map((p) => p.x)) < 100 + 18);
  assert.ok(home(chat), r.reason);
  const w = country({ nest: { x: 400, y: 0 }, options: { read: async () => combat({ position: { ...w.me }, magazines: 200, health: w.me.x > 100 ? null : 250 }) } });
  const d = await w.run();
  assert.match(d.reason, /you died/);
  assert.ok(Math.max(...w.track.map((p) => p.x)) < 100 + 18);
});

test('a walled-in body 300 tiles out is told it is stuck', async () => {
  const w = walls((from) => ({ ...from, reason: 'walled in' }), 300);
  const r = await w.run();
  assert.match(r.reason, /stuck at 0,0/);
});

test('a walk that does not come back is cut off', async () => {
  const w = world([spawner(400)]);
  let t = 0, released = 0, calls = 0;
  w.h.walkTo = async () => { if (calls++ === 0) await new Promise((r) => setTimeout(r, 1500)); return { ok: true }; };
  w.h.releaseAll = async () => { released++; };
  await w.run({ target: { x: 400, y: 0 }, maxSeconds: 36, now: () => (t += 1) });
  assert.ok(released > 0);
});

test('turrets are loaded with piercing when the bag holds 5, else with what the gun holds; both count towards the need', async () => {
  for (const [piercing, want] of [[5, 'piercing-rounds-magazine'], [4, 'firearm-magazine']] as const) {
    const w = world([spawner(100)]);
    const loaded: string[] = [];
    w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 6 }, { name: 'piercing-rounds-magazine', count: piercing }] });
    w.h.insertInto = async (_e, item) => { loaded.push(item); return { ok: true }; };
    await w.run();
    assert.equal(loaded[0], want);
  }
  assert.deepEqual(lacking(combat({ magazines: MIN_AMMO - 30, spare: 30 }), MIN_TURRETS), []);
});

test('a place out of worm reach that cannot be walked to is tried twice, then another, and the answer names it', async () => {
  const w = inReach(), tries: string[] = [];
  const walk = w.h.walkTo;
  let first: { x: number; y: number } | undefined;
  w.h.walkTo = async (to, ...a) => {
    first ??= { ...to };
    tries.push(`${Math.round(to.x)},${Math.round(to.y)}`);
    return span(to, first) < 4 ? { ok: false, reason: 'stuck near water' } : walk(to, ...a);
  };
  const r = await w.run(); // refused at the start: the only walks are the step out
  assert.ok(w.out() > 31, String(w.out()));
  assert.equal(tries.filter((t) => t === tries[0]).length, 2, tries.join(' '));
  assert.equal(tries.length, 3, tries.join(' '));
  assert.ok(r.reason.includes(`could not walk to ${tries[0]} out of worm reach (stuck near water)`), r.reason);
});

test('a turret spot that cannot be walked to is left after two tries, for the whole call, and named', async () => {
  const w = world([spawner(100)]), stands: string[] = [];
  const walk = w.h.walkTo;
  let first: { x: number; y: number } | undefined;
  w.h.walkTo = async (to, tolerance, ms, detours, round) => {
    if (tolerance === 2 && ms === 8000) {
      first ??= { ...to };
      stands.push(`${to.x.toFixed(1)},${to.y.toFixed(1)}`);
      if (span(to, first) < 0.1) return { ok: false, reason: 'stuck near water' };
    }
    return walk(to, tolerance, ms, detours, round);
  };
  const r = await w.run();
  assert.equal(stands.filter((s) => s === stands[0]).length, 2, stands.join(' '));
  assert.ok(stands.some((s) => s !== stands[0]) && w.placed.length > 3, 'other spots were taken');
  assert.match(r.reason, /turret spots not reached: 82,0 \(stuck near water\)/);
});

test('a turret that does not take its magazines is named after two tries', async () => {
  const w = world([spawner(100)]);
  w.h.insertInto = async () => ({ ok: false, reason: 'nothing went in' });
  const r = await w.run();
  assert.match(r.reason, /the turret at \d+,-?\d+ could not be loaded \(nothing went in\)/);
});

test('turret spots that all take long to fail: the call still ends in time, out of worm reach', async () => {
  const c = clock(), w = world([worm(100, 0, 'medium-worm-turret')]);
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 20 - w.placed.length }, { name: 'piercing-rounds-magazine', count: 500 }] });
  const walk = w.h.walkTo;
  w.h.walkTo = async (to, tolerance, ms, detours, round) => {
    if (tolerance === 2 && ms === 8000) { w.me.x = 74.5; w.me.y = 0; await c.sleep(7000); return { ok: false, reason: 'stuck' }; } // inside its reach
    await c.sleep(300);
    return walk(to, tolerance, ms, detours, round);
  };
  let after = 0;
  const r = await c.run(w.run({
    maxSeconds: 100, now: c.now, sleep: c.sleep, around: async () => [],
    read: async () => { await c.sleep(20); after = Math.max(after, Math.hypot(100 - w.me.x, w.me.y) < 31 ? c.now() : 0); return combat({ position: { ...w.me }, magazines: 900, armour: 'heavy-armor' }); },
  }));
  assert.match(r.reason, /time is over/);
  assert.ok(after > 50_000, `it did stand in reach, until ${after}`);
  assert.ok(after < 75_000, `in reach until ${after}`); // 100 s less the 35 to pack up, and the walk under way
  assert.ok(c.now() < (100 + 45) * 1000, String(c.now()));
});

test('a stop ends a wait at once and the body is out of worm reach before the caller gives the call up', async () => {
  const w = inReach(), stop = new AbortController();
  let shooting = false, looks = 0;
  w.h.key = async (_k, d) => { shooting = d; };
  w.h.walkTo = async (to, tolerance = 0.5) => { // a player's speed, a third of it while shooting
    for (let d = span(w.me, to); d > tolerance; d = span(w.me, to)) {
      if (runningSignal()?.aborted && !inCleanup()) return { ok: false };
      const k = Math.min(1, (shooting ? 0.03 : 0.09) / d);
      w.me.x += (to.x - w.me.x) * k; w.me.y += (to.y - w.me.y) * k;
      await new Promise((r) => setTimeout(r, 10));
    }
    return { ok: true };
  };
  const at = { t: 0 };
  const s = await stoppable((signal) => w.run({
    signal, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, stop.signal.aborted ? ms : 60_000).unref()), // the wait under way is a long one
    screen: async () => { const x = await w.screen(); return { ...x, box: { ...x.box, y1: -20, y2: 20 } }; }, // it zooms out and waits after each notch
    read: async () => { if (++looks === 1) setTimeout(() => { at.t = Date.now(); stop.abort(new Cancelled('shutdown')); }, 100); return combat({ position: { ...w.me }, magazines: 900, armour: 'heavy-armor' }); },
    charted: [{ x: 100, y: 0, worm: false }],
  }), { hands: {}, limitMs: 20_000, signals: [stop.signal] });
  assert.equal(s.settled, true, 'it came to its end by itself');
  assert.ok(Date.now() - at.t < SETTLE_MS, `${Date.now() - at.t} ms`);
  assert.ok(w.out() > 31, String(w.out()));
});

/** A wave of small biters 20 tiles off once four turrets stand and the assault runs: `over` more than the body and the turrets by it stand. */
async function waved(over: number, health: (since: number) => number = () => 250, researched: string[] = []) {
  const power = firepower(researched);
  const w = world([spawner(100)]), notes: string[] = [];
  let since = 0, at: number | undefined;
  const r = await w.run({
    maxSeconds: 120, research: async () => researched,
    note: (l) => { notes.push(l); if (l.startsWith('wave')) at ??= since; },
    read: async () => {
      const c = combat({ position: { ...w.me }, magazines: 200, health: at === undefined ? 250 : health(since - at) });
      if (w.placed.length < 4 || ++since > 40) return c;
      const count = capacity(combat()) * power.body + 5 * power.turret * w.placed.filter((t) => span(t, w.me) <= 14).length + over;
      return { ...c, enemies: [{ name: 'small-biter', kind: 'unit', count, nearest: { x: w.me.x, y: w.me.y - 20 }, distance: 20 }] };
    },
  });
  return { r, w, wave: notes.findIndex((l) => l.startsWith('wave')), notes };
}

test('a wave in the assault: exactly what the body and the turrets by it stand is fought on the spot, one more behind the turrets', async () => {
  assert.equal((await waved(0)).wave, -1);
  const { r, w, wave, notes } = await waved(1);
  assert.ok(wave >= 0, notes.join('\n'));
  assert.match(notes[wave]!, /to [3-9] turrets/);
  const next = notes.slice(wave + 1).find((l) => !l.startsWith('load'))!;
  const at = Number(/me=(-?\d+)/.exec(next)![1]) + 100, front = Math.max(...w.placed.map((t) => t.x));
  assert.ok(at < front - 5, `it stood at ${at}, the foremost turret at ${front}`);
  assert.doesNotMatch(r.reason, /a wave/, 'it held: the assault went on');
});

test('a wave that the turrets do not hold: out of the fight, home, no turret fetched under teeth', async () => {
  const { r, w } = await waved(1, (since) => (since > 5 ? 90 : 250));
  assert.match(r.reason, /broke off: a wave of \d+ biters came, more than \d+ turrets there held/);
  assert.equal(r.turrets_back, 0);
  assert.equal(r.left_standing.length, w.placed.length);
  assert.deepEqual([w.me.x, w.log.filter((l) => l.startsWith('Space')).at(-1)], [0, 'Space up']);
});

/** Six turrets of the team beside the first group, seen loaded, that are gone 5 looks into the assault; 5 looks later a wave comes. */
test('turrets that are gone from the screen are not counted as cover for a wave', async () => {
  const w = world([spawner(100)]), notes: string[] = [], team = Array.from({ length: 6 }, (_, i) => ({ x: 62 + 3 * (i % 2), y: 3 * (i >> 1) - 3 }));
  let since = 0, standing = 0;
  await w.run({
    maxSeconds: 120,
    note: (l) => { notes.push(l); if (l.startsWith('wave')) standing ||= w.placed.length; },
    screen: async () => ({ ...(await w.screen()), turrets: [...w.placed, ...(since < 5 ? team : [])] }),
    read: async () => {
      if (w.placed.length >= 4) since++;
      const c = combat({ position: { ...w.me }, magazines: 200, turrets: [...w.placed, ...(since < 5 ? team : [])].map((t) => ({ ...t, loaded: true })) as never });
      return since < 10 || since > 40 ? c : { ...c, enemies: [{ name: 'small-biter', kind: 'unit', count: 200, nearest: { x: w.me.x, y: w.me.y - 20 }, distance: 20 }] };
    },
  });
  const to = /to (\d+) turrets/.exec(notes.find((l) => l.startsWith('wave')) ?? '');
  assert.ok(to, notes.join('\n'));
  assert.ok(+to[1]! > 0 && +to[1]! <= standing, `${to[0]}, ${standing} stand`);
});

test('a wave from the home side with the turrets in reach of a medium worm: the body waits out of its reach', async () => {
  for (const off of [25, 18.4]) {
    const w = world([worm(100, 0, 'medium-worm-turret'), spawner(110)]), notes: string[] = [], waits: number[] = [];
    const team = Array.from({ length: 8 }, (_, i) => ({ x: 100 - off + (i % 2 ? 1 : -1), y: 3 * (i >> 1) - 4.5 }));
    w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 20 - w.placed.length }, { name: 'piercing-rounds-magazine', count: 400 }] });
    let since = 0, waved = false;
    await w.run({
      maxSeconds: 200,
      note: (l) => { notes.push(l); if (l.startsWith('wave')) waved = true; },
      screen: async () => ({ ...(await w.screen()), turrets: [...w.placed, ...team] }),
      read: async () => {
        const c = combat({ position: { ...w.me }, magazines: 900, armour: 'heavy-armor', turrets: team.map((t) => ({ ...t, loaded: true })) as never });
        if (!notes.some((l) => l.startsWith('at stand')) || ++since > 30) return c;
        if (waved) waits.push(Math.hypot(100 - w.me.x, w.me.y));
        return { ...c, enemies: [{ name: 'small-biter', kind: 'unit', count: 300, nearest: { x: w.me.x - 20, y: w.me.y }, distance: 20 }] };
      },
    });
    assert.match(notes.find((l) => l.startsWith('wave')) ?? notes.join('\n'), /to ([89]|1\d) turrets/);
    assert.ok(waits.length > 0 && Math.min(...waits) > 31, `turrets at ${off}: ${waits.map(Math.round)}`);
    assert.ok(waits[0]! <= off + 18, `it waits by its turrets at ${off}, not where it was: ${waits[0]}`);
  }
});

test('a wave that is not held: the answer counts the cover still standing and the turrets that went down, not those wanted', async () => {
  for (const eaten of [0, 1]) {
    const w = world([spawner(100)]);
    let cover = 0, wanted = 0, put = 0, refused = 0;
    const place = w.h.place;
    w.h.place = async (...a) => { if (cover && put === 2) { refused++; return { ok: false, reason: 'cannot build there' }; } if (cover) put++; return place(...a); };
    const lost = () => refused >= 10; // the last of its tries
    const r = await w.run({
      maxSeconds: 120,
      note: (l) => { const m = /^wave .* to (\d+) turrets and (\d+)/.exec(l); if (m && !cover) { cover = +m[1]!; wanted = +m[2]!; } },
      screen: async () => ({ ...(await w.screen()), turrets: w.placed.slice(lost() ? eaten : 0) }),
      read: async () => {
        const c = combat({ position: { ...w.me }, magazines: 200, health: lost() ? 90 : 250 });
        return w.placed.length < 4 ? c : { ...c, enemies: [{ name: 'small-biter', kind: 'unit', count: 300, nearest: { x: w.me.x, y: w.me.y - 20 }, distance: 20 }] };
      },
    });
    assert.ok(cover > 0 && wanted > 2, `${cover} and ${wanted}`);
    assert.equal(Number(/more than (\d+) turrets there held/.exec(r.reason)?.[1]), cover - eaten + 2, r.reason);
  }
});

test('20 turrets out, and each comes up only at the second try: all come back', async () => {
  const real = [spawner(100)], w = world(real), tried = new Set<unknown>();
  const left = Array.from({ length: 20 }, (_, i) => ({ x: 50 + 3 * (i % 5), y: 3 * (i >> 2) - 6 + (i % 5) / 10 }));
  w.placed.push(...left);
  w.h.pickUpEntity = async (e) => {
    const i = w.placed.indexOf(e.position);
    if (i < 0 || !tried.has(e.position)) { tried.add(e.position); return { ok: false, reason: 'missed' }; }
    w.placed.splice(i, 1);
    return { ok: true };
  };
  const r = await w.run({ again: { left }, maxSeconds: 600, screen: async () => { if (w.placed.length > 20) real.length = 0; return w.screen(); } });
  assert.equal(r.cleared, true, r.reason);
  assert.deepEqual([r.left_standing, r.turrets_lost], [[], 0], r.reason);
  assert.ok(r.turrets_back >= 20, String(r.turrets_back));
});

const levels = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name}-${i + 1}`);
const UPGRADED = [...levels('physical-projectile-damage', 5), ...levels('weapon-shooting-speed', 4)];

test('firepower: the levels finished add up, turrets gain by both damage bonuses, the body less than its shots', () => {
  assert.deepEqual(firepower(['steel-axe']), { body: 1, turret: 1 });
  const f = firepower(UPGRADED); // bullets +80%, turrets +80%, speed +80%
  assert.ok(Math.abs(f.turret - 1.8 ** 3) < 1e-9 && Math.abs(f.body - 3.24 ** 0.7) < 1e-9, JSON.stringify(f));
});

test('damage upgrades raise what counts as a wave: exactly that much is fought on the spot, one more is not', async () => {
  assert.equal((await waved(0, undefined, UPGRADED)).wave, -1);
  assert.ok((await waved(1, undefined, UPGRADED)).wave >= 0);
});

test('the technology screen is looked at once, not with biters in sight, and a failed look stands in the answer', async () => {
  const w = world([spawner(100)]);
  w.h.bridge = {} as never;
  let looks = 0;
  const research = async () => { looks++; return UPGRADED; };
  const near = { name: 'small-biter', kind: 'unit', count: 1, nearest: { x: 0, y: 30 }, distance: 30 };
  await w.run({ research, read: async () => combat({ position: { ...w.me }, magazines: 120, enemies: w.me.x ? [] : [near] }) });
  assert.equal(looks, 0);
  w.me.x = w.me.y = 0;
  await w.run({ research });
  w.me.x = w.me.y = 0;
  await w.run({ research });
  assert.equal(looks, 1);
  const r = await world([spawner(100)]).run({ research: async () => { throw new Error('it did not open'); } });
  assert.match(r.reason, /the technology screen could not be read \(it did not open\): damage upgrades were not counted/);
});

/** Five medium biters come 20 tiles near for 6 looks of every 20 while the nest stands; it dies when `kills` looks were made with a turret in range. */
async function endless(health: number, kills = 150) {
  const real = [spawner(100)], w = world(real), notes: string[] = [];
  let looks = 0, covered = 0;
  const r = await w.run({
    maxSeconds: 300, note: (l) => notes.push(l),
    read: async () => {
      const c = combat({ position: { ...w.me }, magazines: 900, health: looks > 60 ? health : 250 });
      if (w.placed.some((t) => span(t, spawner(100)) <= 19) && ++covered >= kills) real.length = 0;
      if (w.placed.length < 3 || !real.length || ++looks % 20 >= 6) return c;
      return { ...c, enemies: [{ name: 'medium-biter', kind: 'unit', count: 5, nearest: { x: w.me.x, y: w.me.y - 20 }, distance: 20 }] };
    },
  });
  return { r, waves: notes.filter((l) => l.startsWith('wave')).length, notes };
}

test('endless waves of 5 medium biters: after two held it stays in the assault, and the nest is cleared', async () => {
  const { r, waves, notes } = await endless(250);
  assert.equal(r.cleared, true, r.reason + notes.join('\n'));
  assert.equal(waves, 2);
});

test('after two held waves it falls back again only below 60% health', async () => {
  assert.equal((await endless(150, Infinity)).waves, 2);
  assert.ok((await endless(149, Infinity)).waves > 2);
});

test('a wave with every turret gone, in reach of a medium worm: out of its reach in under 2 s, and only there turrets go down', async () => {
  const w = world([worm(100, 0, 'medium-worm-turret'), spawner(110)]), notes: string[] = [], placedAt: number[] = [];
  let t = 0, waveAt: number | undefined, inReach = 0, since = 0;
  const reach = () => span(w.me, { x: 100, y: 0 });
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 20 }, { name: 'piercing-rounds-magazine', count: 400 }] });
  const place = w.h.place;
  w.h.place = async (...a) => { if (waveAt !== undefined && since <= 40) placedAt.push(reach()); return place(...a); };
  await w.run({
    maxSeconds: 200, now: () => (t += 100),
    note: (l) => { notes.push(l); if (l.startsWith('wave')) waveAt ??= t; },
    screen: async () => ({ ...(await w.screen()), turrets: since ? [] : w.placed }),
    read: async () => {
      const c = combat({ position: { ...w.me }, magazines: 900, armour: 'heavy-armor' });
      if (!since && !(notes.some((l) => l.startsWith('at stand')) && reach() < 27) || ++since > 40) return c;
      if (waveAt !== undefined && reach() <= 30) inReach = t - waveAt;
      return { ...c, enemies: [{ name: 'small-biter', kind: 'unit', count: 300, nearest: { x: w.me.x + 20, y: w.me.y }, distance: 20 }] };
    },
  });
  assert.match(notes.find((l) => l.startsWith('wave')) ?? notes.join('\n'), /to 0 turrets and [1-9]/);
  assert.ok(inReach < 2000, `${inReach} ms`);
  assert.ok(placedAt.length > 0 && Math.min(...placedAt) > 30, placedAt.map(Math.round).join());
});

test('after a wave only the turrets not filled in the last minute take magazines', async () => {
  for (const wait of [2000, FILLED_MS + 30_000]) { // 2 s: the fourth is loaded by then
    const w = world([spawner(100)]), notes: string[] = [];
    let t = 0, stood: number | undefined, seen = 0;
    w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: w.placed.length >= 4 ? 0 : 6 }] }); // none left to add
    await w.run({
      maxSeconds: 200, now: () => (t += 100), note: (l) => notes.push(l),
      read: async () => {
        const c = combat({ position: { ...w.me }, magazines: 900 });
        if (w.placed.length >= 4) stood ??= t;
        if (stood === undefined || t < stood + wait || ++seen > 10) return c;
        return { ...c, enemies: [{ name: 'small-biter', kind: 'unit', count: 200, nearest: { x: w.me.x, y: w.me.y - 20 }, distance: 20 }] };
      },
    });
    const at = notes.findIndex((l) => l.startsWith('wave')), next = notes.findIndex((l, i) => i > at && l.startsWith('loop'));
    assert.ok(at >= 0 && next > at, notes.join('\n'));
    const fills = notes.slice(at, next).filter((l) => l.startsWith('load')).length;
    if (wait > FILLED_MS) assert.ok(fills > 0, notes.slice(at, next).join('\n')); else assert.equal(fills, 0, notes.slice(at, next).join('\n'));
  }
});

test('turrets seen gone stay forgotten when their place is off the screen again', async () => {
  const w = world([spawner(100)]), notes: string[] = [], team = Array.from({ length: 6 }, (_, i) => ({ x: 33 + (i % 2), y: 3 * (i >> 1) - 3 }));
  let since = 0, seen = 0, off = false;
  const there = () => (since < 3 ? team : []);
  await w.run({
    maxSeconds: 120, note: (l) => notes.push(l),
    screen: async () => ({ ...(await w.screen()), turrets: [...w.placed, ...there()] }),
    read: async () => {
      if (w.placed.length) since++;
      off ||= notes.some((l) => l.startsWith('at stand')) && w.me.x > 73;
      const c = combat({ position: { ...w.me }, magazines: 900, turrets: [...w.placed, ...there()].map((t) => ({ ...t, loaded: true })) as never });
      if (!off || ++seen > 10) return c;
      return { ...c, enemies: [{ name: 'small-biter', kind: 'unit', count: 200, nearest: { x: w.me.x + 20, y: w.me.y }, distance: 20 }] };
    },
  });
  const to = Number(/to (\d+) turrets/.exec(notes.find((l) => l.startsWith('wave')) ?? notes.join('\n'))?.[1]);
  assert.ok(to <= 4, `to ${to} turrets`);
});

/** A nest on the map as `charted`, and what really stands there: seen on the map from RECOUNT_AT, on the screen from 40 tiles. */
function grown(charted: Nest[], real: Nest[], o: Partial<Parameters<typeof clearNest>[1]> = {}) {
  const w = world(real, charted), counts: number[] = [];
  const nearest = () => Math.min(...real.map((n) => Math.hypot(n.x - w.me.x, n.y - w.me.y)));
  const target = { x: charted[0]!.x, y: 0 };
  const recount = async () => { counts.push(nearest()); return { nests: real.map(({ name, ...n }) => n), box: { x1: target.x - 120, y1: -120, x2: target.x + 120, y2: 120 }, whole: true }; };
  return { ...w, counts, run: () => w.run({ target, maxSeconds: 200, recount, way: async (_f, to) => ({ ok: true, points: [to] }) as never, around: async () => [], ...o }) };
}
const charted1: Nest[] = [{ x: 200, y: 0, worm: false }];
const real5 = [spawner(200), spawner(206), spawner(206, 8), spawner(212), spawner(212, 8), worm(196, 0, 'big-worm-turret'), worm(196, 6, 'big-worm-turret'), worm(196, -6, 'small-worm-turret'), worm(202, -6, 'small-worm-turret'), worm(202, 12, 'small-worm-turret'), worm(196, 12, 'small-worm-turret')];

test('a nest charted as 1 spawner that has grown to 5 and 6 worms is counted again before 65 tiles: home, nothing built, and it says what is there', async () => {
  const w = grown(charted1, real5);
  const r = await w.run();
  assert.equal(w.counts.length, 1);
  assert.ok(w.counts[0]! >= 65 && w.counts[0]! <= RECOUNT_AT, String(w.counts));
  assert.match(r.reason, /the nest has grown: 5 spawners and 6 worms stand there now, the map showed 1 and 0; you lack: 14 more gun-turret/);
  assert.deepEqual([r.spawners_left, r.worms_left, w.placed.length, w.me.x], [5, 6, 0, 0]);
  assert.ok(w.closest() >= 60, String(w.closest()));
});

test('with the parts for medium worms it goes nearer, sees the big worm on the screen and is home without having been in its reach', async () => {
  const w: ReturnType<typeof grown> = grown(charted1, real5, { read: async () => combat({ position: { ...w.me }, magazines: 1100, ammo: 'piercing-rounds-magazine', armour: 'heavy-armor' }), screen: async () => { // as wide as a 16:9 window
    const s = await w.screen();
    return { ...s, box: { ...s.box, x1: w.me.x - 58, x2: w.me.x + 58 }, nests: real5.filter((n) => Math.abs(n.x - w.me.x) <= 58) };
  } });
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 20 }] });
  const r = await w.run();
  assert.match(r.reason, /the nest has grown: 5 spawners and 6 worms \([^)]*2 big-worm-turret[^)]*\) stand there now.*too big: it has a big-worm-turret/);
  assert.ok(w.closest() > 38 && w.me.x === 0 && !w.placed.length, String(w.closest()));
});

test('a nest that has grown past the kit is left alone, one the kit is enough for is gone on with as a large one', async () => {
  const real = [spawner(200), spawner(206), spawner(212)];
  const few = grown(charted1, real);
  assert.match((await few.run()).reason, /the nest has grown: 3 spawners and 0 worms stand there now, the map showed 1 and 0; you lack: 2 more gun-turret .* 180 more firearm-magazine/);
  assert.deepEqual([few.placed.length, few.me.x], [0, 0]);
  const enough = grown(charted1, real);
  enough.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: 8 }] });
  await clearNest(enough.h, { target: { x: 200, y: 0 }, maxSeconds: 200, charted: charted1, screen: enough.screen, sleep: async () => {}, research: async () => [], around: async () => [],
    now: (() => { let t = 0; return () => (t += 100); })(), way: async (_f, to) => ({ ok: true, points: [to] }) as never,
    recount: async () => ({ nests: real, box: { x1: 80, y1: -120, x2: 320, y2: 120 }, whole: true }), read: async () => combat({ position: { ...enough.me }, magazines: 300 }) });
  assert.ok(enough.placed.length > 0 && Math.max(...enough.placed.slice(0, 5).map((p) => p.x)) <= 200 - 48, JSON.stringify(enough.placed.slice(0, 5)));
});

test('without armour a nest that has grown to 2 spawners is left alone, with the armour named', async () => {
  const w: ReturnType<typeof grown> = grown(charted1, [spawner(200), spawner(206)], { read: async () => combat({ position: { ...w.me }, magazines: 120, armour: null }), armourTip: 'light-armor can be made now from 40 iron-plate' });
  const r = await w.run();
  assert.match(r.reason, /you lack: armour worn \(you wear none, and it has 2 spawners\): light-armor can be made now from 40 iron-plate/);
  assert.equal(w.placed.length, 0);
  assert.deepEqual([lacking(combat({ armour: null }), 6, nest(1)), lacking(combat({ armour: null }), 6, nest(2)).length], [[], 1]);
});

test('while a part of the nest lies under fog it is counted again every 10 tiles, at most 5 times, and a refusal says "at least"', async () => {
  const deep = [spawner(200), spawner(206), ...real5.slice(2)];
  for (const [view, most, said] of [[90, 1, /the nest has grown: 5 spawners and 6 worms/], [80, 3, /the nest has grown: at least [2-5] spawners/]] as const) {
    const at: number[] = [];
    const w: ReturnType<typeof grown> = grown(charted1, deep, {
      read: async () => combat({ position: { ...w.me }, magazines: 500 }),
      recount: async () => { at.push(Math.round(200 - w.me.x)); const seen = deep.filter((n) => n.x - w.me.x <= view); return { nests: seen.map(({ name, ...n }) => n), box: { x1: 80, y1: -120, x2: 320, y2: 120 }, whole: seen.length === deep.length }; },
    });
    const r = await w.run();
    assert.match(r.reason, said, JSON.stringify(at));
    assert.ok(at.length <= most && w.closest() >= 50 && w.me.x === 0, JSON.stringify([at, w.closest()]));
  }
  const foggy: number[] = [], one = grown(charted1, [spawner(200)], { recount: async () => { foggy.push(Math.round(200 - one.me.x)); return { nests: charted1, box: { x1: 80, y1: -120, x2: 320, y2: 120 }, whole: false }; } });
  await one.run();
  assert.ok(foggy.length >= 3 && foggy.length <= 5 && foggy.every((d, i) => !i || foggy[i - 1]! - d >= 9), String(foggy));
});

test('a count that fails twice ends the way in before 65 tiles', async () => {
  let tries = 0;
  const w = grown(charted1, real5, { recount: async () => { tries++; throw new Error('the map did not open'); } });
  const r = await w.run();
  assert.equal(tries, 2);
  assert.match(r.reason, /could not be counted again from near \(the map did not open\)/);
  assert.ok(w.closest() >= 65 && w.me.x === 0, String(w.closest()));
});

test('turned back at a start nearer than 60 tiles it walks on to 60 tiles from the nest, unless own turrets stand there', async () => {
  for (const [turrets, end] of [[[], -11], [[-4, -2, 0].map((y) => ({ x: -4, y, loaded: true })), 0]] as const) {
    const w = world([spawner(50), spawner(54), spawner(58)], [{ x: 50, y: 0, worm: false }]);
    const r = await w.run({
      target: { x: 50, y: 0 }, around: async () => [], read: async () => combat({ position: { ...w.me }, magazines: 120, turrets: turrets as never }),
      screen: async () => { const s = await w.screen(); return { ...s, turrets: [...s.turrets, ...turrets] }; },
    });
    assert.match(r.reason, new RegExp(`the nest has grown: .*you walked back to ${end},0`));
    assert.equal(w.me.x, end);
  }
});

/** A wave of `count` medium biters that shows 44 tiles off when the body has come 60 tiles, runs at it and is gone `lasts` looks later. */
async function waveOnTheWay(count: number, turrets: number, lasts = 12, health = 250, second = false) {
  const w = world([spawner(200)]), notes: string[] = [], at: number[] = [];
  let since = 0, stood: number | undefined;
  w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: Math.max(0, turrets - w.placed.length) }] });
  const hand: string[] = [];
  w.h.pickUpEntity = async (e) => {
    const i = w.placed.findIndex((p) => span(p, e.position) < 1);
    if (i >= 0) w.placed.splice(i, 1);
    hand.push(`up${since > lasts ? '' : ' in the wave'}`);
    if (second && hand.length > 1 && hand.at(-2)!.startsWith('up')) { second = false; since = 0; hand.push('second wave'); } // when two are up
    return { ok: i >= 0 };
  };
  const place = w.h.place;
  w.h.place = async (i, p, o) => { hand.push('down'); at.push(w.me.x); return place(i, p, o); };
  const r = await w.run({
    target: { x: 200, y: 0 }, maxSeconds: 200, way: async (_f, to) => ({ ok: true, points: [to] }) as never, around: async () => [], note: (l) => notes.push(l),
    read: async () => {
      const c = combat({ position: { ...w.me }, magazines: 300 });
      if (w.me.x < 60 || ++since > lasts) return c;
      stood ??= w.me.x;
      const d = Math.max(4, 48 - 4 * since);
      return { ...c, health: since > 3 ? health : 250, enemies: [{ name: 'medium-biter', kind: 'unit', count, nearest: { x: w.me.x + d, y: 0 }, distance: d }] };
    },
  });
  return { r, w, notes, at, hand, stood: stood! };
}

test('a wave on the way in, before any turret stands: turrets go down where the body is, and it goes on only when the wave is dead', async () => {
  const { r, notes, at, stood } = await waveOnTheWay(6, 8); // 6 medium biters: fewer than a crowd, more than the body stands
  assert.match(notes.find((l) => l.startsWith('wave of'))!, /to 0 turrets and [1-8] from the bag/);
  assert.ok(at[0]! <= stood + 1, `first turret from ${at[0]}, the wave seen at ${stood}`);
  assert.doesNotMatch(r.reason, /a wave/);
});

test('a second wave while the turrets of the first are picked up: no more come up, others go down', async () => { // so died the body that was alone at its first turret
  const { hand } = await waveOnTheWay(12, 8, 12, 250, true);
  const after = hand.slice(hand.indexOf('second wave') + 1);
  assert.ok(hand.includes('second wave'), hand.join());
  assert.ok(after.indexOf('down') >= 0 && after.indexOf('down') <= 1, after.join());
  assert.ok(hand.filter((x) => x === 'up in the wave').length <= 1, hand.join());
});

test('a wave on the way in that is not held, or met without turrets: home, no step on', async () => {
  for (const [turrets, health] of [[8, 80], [4, 80]] as const) {
    const { r, w, stood } = await waveOnTheWay(30, turrets, 60, health);
    assert.match(r.reason, /broke off: a wave of 30 biters came/);
    assert.deepEqual([w.me.x, Math.max(...w.walks.map((s) => s.x)) <= stood + 1], [0, true], JSON.stringify([stood, w.walks.map((s) => Math.round(s.x))]));
  }
});

const foes = (name: string, distance: number, me: P, count = 3): Combat['enemies'] => [{ name, kind: 'unit', count, nearest: { x: me.x + distance, y: me.y }, distance }];

test('a big biter, a medium or a big spitter seen: no nest is started any more, and the reason names it and what helps; a medium biter is none', async () => {
  for (const name of ['big-biter', 'medium-spitter', 'big-spitter', 'behemoth-biter']) {
    const w = world([spawner(100)]);
    w.h.bridge = {} as never; // the client: what it saw outlives the call
    noteKinds(w.h.bridge, combat({ enemies: foes(name, 50, w.me) }));
    const r = await w.run();
    assert.match(r.reason, new RegExp(`^not started: too strong: ${name} seen .*piercing-rounds-magazine.*flamethrower turrets.*a tank is what clears it`));
    assert.deepEqual([w.placed.length, w.walks.length, r.cleared], [0, 0, false]);
  }
});

test('once medium biters were seen a nest is not started without 400 piercing rounds; the reason says where some are', async () => {
  const w = world([spawner(100)]);
  w.h.bridge = {} as never;
  noteKinds(w.h.bridge, combat({ enemies: foes('medium-biter', 50, w.me) }));
  const r = await w.run({ piercingFrom: 'you saw 800 in the iron-chest at 5, 6' });
  assert.match(r.reason, /^not started, you lack: .*400 more piercing-rounds-magazine \(you carry 0, need 400: medium biters or spitters were seen on this map\): you saw 800 in the iron-chest at 5, 6/);
  assert.match(r.reason, /Until you have them leave this nest: hold the side that faces it with loaded gun turrets/);
  assert.deepEqual([w.placed.length, w.walks.length], [0, 0]);
});

test('the age of a sight is that of the surface the body is on', () => {
  const client = {}, nests = [{ x: 10, y: 20 }];
  noteSight(client, nests, 1000);
  notePlace(client, { surface: 'gleba' });
  assert.equal(sightAge(client, nests, 2000), undefined);
  noteSight(client, nests, 1500);
  assert.equal(sightAge(client, nests, 2000), 500);
  notePlace(client, { surface: 'nauvis' });
  assert.equal(sightAge(client, nests, 2000), 1000);
});

test('the kinds seen are kept by surface, worms and spawners are none, and another game forgets them', () => {
  const me = { x: 0, y: 0 }, client = {};
  for (const name of ['small-biter', 'medium-biter', 'small-spitter']) noteKinds(client, combat({ surface: 'nauvis', enemies: foes(name, 5, me) }));
  noteKinds(client, combat({ surface: 'nauvis', enemies: [{ ...foes('big-worm-turret', 5, me)[0]!, kind: 'turret' }] }));
  assert.deepEqual(seenKinds(client, 'nauvis'), ['small-biter', 'medium-biter', 'small-spitter']);
  assert.equal(tooStrong(client, 'nauvis'), undefined);
  noteKinds(client, combat({ tick: 900, surface: 'nauvis', enemies: foes('big-biter', 5, me) }));
  noteKinds(client, combat({ tick: 901, surface: 'nauvis' }));
  assert.match(tooStrong(client, 'nauvis')!, /big-biter/);
  assert.equal(tooStrong(client, 'gleba'), undefined);
  noteKinds(client, combat({ tick: 5, surface: 'nauvis' }));
  assert.equal(tooStrong(client, 'nauvis'), undefined, 'another game: its clock is behind');
});

test('none seen before: at the first sight on the way in it turns back, nothing built, and the next call does not start', async () => {
  const w = world([spawner(150), spawner(156)], [{ x: 150, y: 0, worm: false }, { x: 156, y: 0, worm: false }]);
  w.h.bridge = {} as never;
  let far = 0;
  const go = () => w.run({ target: { x: 150, y: 0 }, maxSeconds: 200, way: async (_f, to) => ({ ok: true, points: [to] }) as never, around: async () => [], read: async () => {
    far = Math.max(far, w.me.x);
    return combat({ position: { ...w.me }, magazines: 120, enemies: 150 - w.me.x <= 85 ? foes('medium-spitter', 150 - w.me.x, w.me) : [] });
  } });
  const r = await go();
  assert.match(r.reason, /^broke off: too strong: medium-spitter/);
  assert.deepEqual([w.placed.length, home(w)], [0, true]);
  assert.ok(far <= 100, `it came to ${far}`);
  assert.match((await go()).reason, /^not started: too strong: medium-spitter/);
});

test('first seen in the assault: no further turret goes down, those that stand are fetched, and it goes home', async () => {
  const w = world([spawner(100)]);
  let seen = false, then = 0, fetched = 0;
  const pick = w.h.pickUpEntity;
  w.h.pickUpEntity = async (e) => { fetched++; return pick(e); };
  const r = await w.run({ maxSeconds: 200, read: async () => {
    if (w.placed.length >= 4 && !seen) { seen = true; then = w.placed.length; }
    return combat({ position: { ...w.me }, magazines: 200, enemies: seen && w.me.x > 40 ? foes('big-biter', 30, w.me, 1) : [] });
  } });
  assert.match(r.reason, /^broke off: too strong: big-biter/);
  assert.deepEqual([w.placed.length, home(w)], [then, true]);
  assert.ok(fetched >= 1, 'turrets were picked up');
});

test('baiting stops below 60% health, not at it, and when an enemy too strong is seen: back behind the turrets and home', async () => {
  const baits = async (health: number, enemy?: string) => {
    const w = large(), steps: string[] = [];
    let baiting = false;
    const r = await w.run({
      note: (l) => { if (l.startsWith('group stands')) baiting = true; if (l.startsWith('bait')) steps.push(l); },
      read: async () => combat({ position: { ...w.me }, magazines: 300, health: baiting ? health : 250, enemies: baiting && enemy ? foes(enemy, 40, w.me) : [] }),
    });
    return { r, w, steps };
  };
  const hurt = await baits(149);
  assert.match(hurt.r.reason, /^broke off: too hurt to draw more biters \(health 149 of 250\)/);
  assert.deepEqual([hurt.steps, hurt.w.placed.length, home(hurt.w)], [[], 6, true]);
  assert.ok((await baits(150)).steps.length > 1, 'at exactly 60% it goes on');
  const strong = await baits(250, 'big-spitter');
  assert.match(strong.r.reason, /^broke off: too strong: big-spitter/);
  assert.deepEqual([strong.steps, home(strong.w)], [[], true]);
});

test('biters too strong that run at the body at the first sight: turrets go down there, and it turns back when they are dead; the same on the walk home', async () => {
  for (const later of [false, true]) {
    const w = world([spawner(150)], [{ x: 150, y: 0, worm: false }]), notes: string[] = [];
    w.h.bridge = {} as never;
    w.h.self = async () => ({ inventory: [{ name: 'gun-turret', count: Math.max(0, 20 - w.placed.length) }] });
    let off = 60, sent = false, builtAt = 0;
    const place = w.h.place;
    w.h.place = async (i, at, o) => { builtAt ||= off; return place(i, at, o); };
    const r = await w.run({
      target: { x: 150, y: 0 }, maxSeconds: 300, way: async (_f, to) => ({ ok: true, points: [to] }) as never, around: async () => [], note: (l) => notes.push(l),
      read: async () => {
        if (150 - w.me.x > 90 && !sent) return combat({ position: { ...w.me }, magazines: 200 });
        sent = true;
        // they stand 50 tiles off, seen, until the body has turned back (later) or run at once
        if (!later || notes.some((l) => l.startsWith('way out'))) off = Math.max(6, off - 3);
        const alive = w.placed.length < 3 || off > 6;
        return combat({ position: { ...w.me }, magazines: 200, enemies: alive ? foes('big-biter', off, w.me, 6) : [] });
      },
    });
    assert.match(r.reason, /^broke off: too strong: big-biter/, String(later));
    assert.ok(w.placed.length >= 3 && builtAt > 20, `later ${later}: ${w.placed.length} turrets, the first with them ${builtAt} tiles off\n${notes.join('\n')}`);
    assert.ok(home(w));
  }
});
