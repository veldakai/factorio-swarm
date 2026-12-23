// clear_nest against fake hands: refusals, the too-big rule, and that a failing sense leaves no key held.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inCleanup, Cancelled } from '../../src/cancel.ts';
import { ACID_CLEAR, clearNest, isLarge, needs, lacking, linkedBase, tooBig, wormRange, MIN_AMMO, MIN_TURRETS, WORM_SAFE, REFUGE_REACH, CROWD_AMMO, CROWD_TURRETS, bring, type Nest, type NestHands, type Screen, MAX_NOTCHES } from '../../src/routines/clear-nest.ts';
import type { Combat } from '../../src/combat.ts';
import { Player } from '../../src/player.ts';

const combat = (o: Partial<Combat> = {}): Combat => ({
  tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1,
  spare: 0, armour: null, enemies: [], turrets: [], alerts: [], ...o,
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

test('too big: more than 5 spawners, more than 5 worms or 8 together, or a worm bigger than small', () => {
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
  assert.match(tooBig(nest(1, true, 'medium-worm-turret'))!, /medium-worm/);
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
    now: () => (t += 100), sleep: async () => {}, ...o,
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
  const r = await w.run({ chat: async () => { if (!when(w)) return false; at ??= w.me.x; return true; } });
  return { w, r, at: at! };
};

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
  const r = await w.run({ read: async () => combat({ position: { ...w.me }, magazines: 300 }), note: (l) => notes.push(l) });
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
  await w.run({ read: async () => combat({ position: { ...w.me }, magazines: 300 }), note: (l) => notes.push(l), now: () => (t += 500), maxSeconds: 90 });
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
  assert.deepEqual([w.legs[0]!.long, w.legs[0]!.ms], [true, 6000]);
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
  // the long walk, one more leg, four turned ones: no second long walk for a body that did not move
  assert.deepEqual(w.legs.map((l) => l.ms), [6000, 4000, 2500, 2500, 2500, 2500]);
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

/** A walk of 53 tiles for each 6 s slice towards a nest 400 tiles out. */
function longRoad(o: Partial<Parameters<typeof clearNest>[1]> = {}, sense: (x: number) => Partial<Combat> = () => ({})) {
  const w = world([spawner(400)]);
  const walks: { x: number; y: number; ms?: number }[] = [];
  let t = 0;
  w.h.walkTo = async (to, _t, ms) => {
    walks.push({ ...to, ms });
    const d = Math.hypot(to.x - w.me.x, to.y - w.me.y) || 1, k = Math.min(1, ((ms ?? 0) / 1000) * 8.9 / d);
    w.me.x += (to.x - w.me.x) * k; w.me.y += (to.y - w.me.y) * k;
    t += ms ?? 0;
    return k < 1 ? { ok: false, reason: 'timeout' } : { ok: true };
  };
  const notes: string[] = [];
  const run = (more: Partial<Parameters<typeof clearNest>[1]> = {}) => w.run({ target: { x: 400, y: 0 }, maxSeconds: 300, now: () => (t += 100), note: (l) => notes.push(l), read: async () => combat({ position: { ...w.me }, magazines: 500, ...sense(w.me.x) }), ...o, ...more });
  return { ...w, walks, notes, run };
}

test('the long walk goes in slices of 6 s and arrives', async () => {
  const w = longRoad();
  await w.run();
  assert.deepEqual(w.walks.slice(0, 6).map((s) => s.ms), [6000, 6000, 6000, 6000, 6000, 6000]);
});

test('biters that appear in the middle of the long walk are met within one slice', async () => {
  const at: number[] = [];
  const w = longRoad({ note: (l) => { if (l.startsWith('crowd')) at.push(w.me.x); } }, (x) => (x >= 100 ? { enemies: [{ name: 'small-biter', kind: 'unit', count: 20, nearest: { x: x + 30, y: 0 }, distance: 30 }] as never } : {}));
  await w.run();
  assert.ok(at[0]! >= 100 && at[0]! < 100 + 54, String(at));
});

test('a chat line in the middle of the long walk ends the call', async () => {
  let x = () => 0;
  const w = longRoad({ chat: async () => x() >= 100 });
  x = () => w.me.x;
  const r = await w.run();
  assert.equal(r.interrupted, 'chat');
  assert.ok(Math.max(...w.walks.map((s) => s.x)) > 100 && w.walks.filter((s) => s.ms === 6000).length === 2, JSON.stringify(w.walks));
});

test('a death in the middle of the long walk reports the remains within one slice', async () => {
  const w = longRoad({}, (x) => (x >= 100 ? { health: null } : {}));
  const r = await w.run();
  assert.match(r.reason, /you died/);
  assert.ok(r.remains!.x > 40 && r.remains!.x < 100, JSON.stringify(r.remains));
  assert.equal(w.walks.length, 2);
});

test('the way keeps off another known nest, and there is no walk when no way does', async () => {
  const other = spawner(150, 10);
  const round = longRoad({ around: async () => [other], way: async () => ({ ok: true, points: [{ x: 90, y: -60 }, { x: 210, y: -60 }, { x: 329, y: 0 }] }) });
  await round.run();
  assert.ok(round.walks.some((s) => s.y < -30), JSON.stringify(round.walks));
  assert.ok(round.walks.every((s) => Math.hypot(s.x - 150, s.y - 10) >= 45), JSON.stringify(round.walks));
  for (const way of [{ ok: false as const, closed: false, ring: [], foes: true }, { ok: true as const, points: [], keeps: 25 }]) {
    const none = longRoad({ around: async () => [other], way: async () => way });
    const r = await none.run();
    assert.match(r.reason, /no way to the nest keeps 45 tiles from the other nests \(one at 150,10\)/);
    assert.deepEqual(none.walks, []);
  }
});

test('a walled-in body 300 tiles out is told it is stuck after about 20 s of walking', async () => {
  const w = walls((from) => ({ ...from, reason: 'walled in' }), 300);
  const r = await w.run();
  assert.match(r.reason, /stuck at 0,0/);
  assert.equal(w.legs.reduce((n, l) => n + l.ms!, 0), 20_000);
});

test('a slice that does not come back is cut off', async () => {
  const w = longRoad();
  let t = 0, released = 0, calls = 0;
  w.h.walkTo = async () => { if (calls++ === 0) await new Promise((r) => setTimeout(r, 1500)); return { ok: true }; };
  w.h.releaseAll = async () => { released++; };
  // 35 s are kept for packing up: 0.1 s is left for this slice.
  await w.run({ maxSeconds: 36, now: () => (t += 1) });
  assert.ok(released > 0);
});
