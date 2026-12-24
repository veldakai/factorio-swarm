// Unit: a fight asked for far away walks there round the nests (safe-route.ts) before its own approach, on time of its own.
import './skip-waits.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled } from '../../src/cancel.ts';
import type { Combat, Enemy } from '../../src/combat.ts';
import { APPROACH_MS, APPROACH_TILES, fight, keepsOff, STEP_BACK_TILES, stepBack, WAY_LOOK_MS, type FightHands, type FightOptions } from '../../src/routines/fight.ts';
import { noteWorms } from '../../src/refuge.ts';
import { KEEP_TILES, planRoute } from '../../src/safe-route.ts';
import type { Pos } from '../../src/senses.ts';

// The waits are on the virtual clock of skip-waits.ts; the cases run side by side on it.
const cases: [string, () => void | Promise<void>][] = [];
const test = (name: string, run: () => void | Promise<void>) => { cases.push([name, run]); };

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

type World = {
  nest?: Pos; step?: number; tickMs?: number; worms?: (Pos & { name: string })[]; say?: string; ended?: 'ok' | 'stuck'; /** The journey answers this at once. */ refused?: string;
  health?: (at: Pos, t: number) => number; enemies?: (at: Pos, t: number) => Enemy[]; gun?: (at: Pos) => Partial<Combat>; opts?: Partial<FightOptions>; load?: () => void;
};
/** A body that moves `step` tiles per read, along the route round `nest` on a journey (a walkTo with no detours and no round) and
 *  straight in the hops to the place and back, until it is there, let go, or the time given is over. Other steps are made at once. */
function world(target: Pos, o: World = {}) {
  const step = o.step ?? 5;
  const w = { at: { x: 0, y: 0 }, t: 0, walks: [] as { journey: boolean; from: Pos; to: Pos; end?: Pos }[], path: [] as Pos[], shooting: false, shotAt: [] as Pos[] };
  let points: Pos[] = [], until = Infinity, release: (() => void) | undefined, arrive: (() => void) | undefined;
  const bridge = {} as never;
  if (o.worms) noteWorms(bridge, o.worms);
  const go = (tiles: number) => {
    for (let left = tiles; left > 0 && points.length;) {
      const d = dist(w.at, points[0]!);
      if (d <= left) { w.at = points.shift()!; left -= d; } else {
        w.at = { x: w.at.x + ((points[0]!.x - w.at.x) * left) / d, y: w.at.y + ((points[0]!.y - w.at.y) * left) / d };
        left = 0;
      }
      w.path.push(w.at);
    }
  };
  const hands: FightHands = {
    bridge, name: 'x',
    key: async (_c, down) => { w.shooting = down; if (down) w.shotAt.push(w.at); },
    tap: async () => {}, closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {},
    releaseAll: async () => { release?.(); release = undefined; },
    ...(o.load ? { loadGun: async () => o.load!() } : {}),
    walkTo: async (to, tolerance = 1, ms = 0, detours, round) => {
      const walk = { journey: detours === undefined && round === undefined, from: { ...w.at }, to } as (typeof w.walks)[number];
      w.walks.push(walk);
      if (walk.journey && o.refused) return { ok: false, reason: o.refused };
      const route = walk.journey ? planRoute(w.at, to, o.nest ? [o.nest] : []) : undefined;
      points = route?.kind === 'round' ? [...route.points] : [to];
      if (!walk.journey && tolerance <= 1) { go(9 * ms / 1000); w.t += ms; points = []; walk.end = { ...w.at }; return { ok: true }; }
      until = w.t + ms;
      if (walk.journey && o.ended) points = [];
      const arrived = walk.journey && o.ended ? o.ended === 'ok' : await new Promise<boolean>((r) => { release = () => r(false); arrive = () => r(true); });
      if (walk.journey && o.ended) w.at = { x: to.x - 10, y: to.y };
      points = [];
      walk.end = { ...w.at };
      const note = walk.journey ? o.say : undefined, saying = (reason: string) => (note ? `${reason}; ${note}` : reason);
      if (o.ended === 'stuck' && walk.journey) return { ok: false, reason: saying('stuck') };
      // Cut short: what the real Player answers (walk-round.test.ts, an interrupted long walk).
      return arrived ? { ok: true, position: w.at, ...(note ? { note } : {}) }
        : { ok: false, reason: saying(new Cancelled('takeover').message), interrupted: 'takeover', position: w.at, distance: dist(w.at, to) };
    },
    view: async () => ({ position: w.at, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (p) => ({ x: p.x, y: p.y }),
    moveMouse: async () => {},
  };
  const read = async (): Promise<Combat> => {
    if (points.length) {
      w.t += o.tickMs ?? 500;
      go(step);
      if (!points.length || w.t >= until) arrive?.();
    }
    return {
      tick: 0, position: w.at, health: o.health?.(w.at, w.t) ?? 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100,
      loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [], turrets: [], enemies: o.enemies?.(w.at, w.t) ?? [], ...o.gun?.(w.at),
    };
  };
  const nests = async () => (o.nest ? [o.nest] : []);
  const screen = async () => ({ box: { x1: w.at.x, y1: w.at.y, x2: w.at.x, y2: w.at.y }, nests: [], turrets: [], acid: [] });
  const run = (maxSeconds = 10, leash?: number) => fight(hands, { target, maxSeconds, leash, read, nests, screen, now: () => w.t, sleep: async (ms) => { w.t += ms; }, ...o.opts });
  return { w, run };
}
const foe = (at: Pos, nearest: Pos, count = 1, name = 'small-biter', kind = 'unit'): Enemy => ({ name, kind, count, nearest, distance: dist(at, nearest) });
const STANDS = /; you stand at (-?\d+), (-?\d+), a walk_to from here goes round known nests by itself/;
/** After the far walk was left at `from`: never farther than the step back goes, nor into the 45 tiles of the nest or nearer to it. */
function steppedBack(f: ReturnType<typeof world>, reason: string, nest?: Pos) {
  const left = f.w.walks[0]!.end!, after = f.w.path.slice(f.w.path.findIndex((p) => dist(p, left) < 0.01));
  assert.ok(after.length > 1 && after.every((p) => dist(p, left) <= STEP_BACK_TILES + 0.5), `went ${Math.max(...after.map((p) => dist(p, left)))} tiles`);
  if (nest) assert.ok(after.every((p) => dist(p, nest) >= Math.min(KEEP_TILES, dist(left, nest)) - 1), 'towards the nest');
  assert.equal(f.w.walks.filter((w) => w.journey).length, 1, 'no second far walk');
  const said = reason.match(STANDS);
  assert.ok(said, reason);
  assert.deepEqual([Number(said[1]), Number(said[2])], [Math.round(f.w.at.x), Math.round(f.w.at.y)]);
}

test('far: round the nest to about 40 tiles before the place, then the present approach', async () => {
  const target = { x: 160, y: 0 }, nest = { x: 70, y: 0 };
  const f = world(target, { nest });
  const r = await f.run();
  assert.equal(r.ok, true, r.reason);
  const [first, second] = f.w.walks;
  assert.equal(first!.journey, true);
  const off = dist(first!.end!, target);
  assert.ok(off <= APPROACH_TILES && off > APPROACH_TILES - 6, `left the far walk ${off} tiles off`);
  assert.ok(f.w.path.every((p) => dist(p, nest) >= KEEP_TILES - 5), 'never near the nest');
  assert.equal(second!.journey, false);
  assert.ok(dist(f.w.at, target) <= 15);
  assert.match(r.reason, STANDS);
});

test('60 tiles off or nearer, and in self-defence: only the present approach', async () => {
  for (const [x, leash] of [[60, undefined], [100, 20]] as const) {
    const f = world({ x, y: 0 });
    await f.run(10, leash);
    assert.ok(f.w.walks.length > 0 && f.w.walks.every((w) => !w.journey));
  }
});

test('a fight begun near that steps back past 60 tiles stays a near fight: no far walk, nothing said of one', async () => {
  for (const seconds of [6, 30]) { // the time over far off, and time enough to go there again
    const f = world({ x: 55, y: 0 }, { nest: { x: 30, y: 0 }, health: () => 90, enemies: (at, t) => (t < 8000 ? [foe(at, { x: at.x + 6, y: at.y })] : []) });
    const r = await f.run(seconds);
    assert.ok(f.w.path.some((p) => dist(p, { x: 55, y: 0 }) > 60), 'it was past 60 tiles');
    assert.ok(f.w.walks.every((w) => !w.journey));
    assert.doesNotMatch(r.reason, /call fight again|you stand at/);
  }
});

test('the far walk is not the fight time: max_seconds shorter than the walk still arrives', async () => {
  const f = world({ x: 160, y: 0 }, { tickMs: 2000 });
  const r = await f.run(20);
  assert.ok(f.w.t > 40_000);
  assert.match(r.reason, /^no enemy on screen any more/);
  assert.ok(dist(f.w.at, { x: 160, y: 0 }) <= 15);
});

test('a walk longer than its allowance ends saying how far the place still is', async () => {
  const f = world({ x: 160, y: 0 }, { tickMs: APPROACH_MS / 10 });
  const r = await f.run(10);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^the place at 160, 0 is still 110 tiles away: call fight again to go on$/);
  assert.equal(f.w.walks.length, 1);
});

test('hurt on the far walk: it is left, one step back of 40 tiles at most, not towards the nest, and the end says where', async () => {
  const nest = { x: 90, y: 0 };
  let hurt = false;
  const f = world({ x: 220, y: 0 }, { nest, health: (at) => ((hurt ||= at.x > 140) ? 110 : 250) });
  const r = await f.run(60);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^turned back on the way, hurt/);
  assert.ok(f.w.walks[0]!.end!.x < 160, 'left at once');
  assert.ok(dist(f.w.at, f.w.walks[0]!.end!) > 20, 'it did step back');
  steppedBack(f, r.reason, nest);
});

test('attacked during the step back: it shoots, falls back from the crowd, still within the 40 tiles', async () => {
  const nest = { x: 90, y: 0 };
  let since: number | undefined, met: Pos | undefined;
  const f = world({ x: 220, y: 0 }, { nest, health: (at, t) => { if (at.x > 140) since ??= t; return since === undefined ? 250 : 110; },
    enemies: (at, t) => (since !== undefined && t > since + 1000 ? [foe(at, (met = { x: at.x + 6, y: at.y }), 20)] : []) });
  const r = await f.run(20);
  assert.ok(met && r.fell_back, r.reason);
  assert.ok(f.w.shotAt.length > 0, 'it shot');
  assert.equal(f.w.shooting, false);
  steppedBack(f, r.reason, nest);
});

test('a crowd on the far walk: the walk is left and it steps away from the crowd', async () => {
  const crowd = { x: 90, y: 0 };
  const f = world({ x: 200, y: 0 }, { enemies: (at) => (dist(at, crowd) <= 30 ? [foe(at, crowd, 30)] : []) });
  const r = await f.run(20);
  assert.ok(f.w.walks[0]!.end!.x <= 60, `left at ${f.w.walks[0]!.end!.x}`);
  assert.equal(r.fell_back?.toward, 'away');
  assert.ok(f.w.path.every((p) => dist(p, crowd) >= 30));
  steppedBack(f, r.reason);
});

test('a crowd that follows: after 40 tiles it stands and shoots', async () => {
  const f = world({ x: 200, y: 0 }, { enemies: (at) => (at.x > 50 || f.w.walks.length > 1 ? [foe(at, { x: at.x + 7, y: at.y }, 30)] : []) });
  const r = await f.run(30);
  assert.match(r.reason, /^the time is over; you stand/);
  assert.ok(dist(f.w.at, f.w.walks[0]!.end!) > 25);
  assert.ok(f.w.shotAt.length > 0);
  steppedBack(f, r.reason);
});

test('turrets that cannot hold the crowd: far behind them is within the 40 tiles too', async () => {
  const f = world({ x: 200, y: 0 }, { enemies: (at) => (at.x > 50 || f.w.walks.length > 1 ? [foe(at, { x: at.x + 28, y: at.y }, 90)] : []), opts: { known: [{ x: 40, y: 0, tick: 0 }] } });
  const r = await f.run(20);
  assert.ok(r.fell_back, r.reason);
  steppedBack(f, r.reason);
});

test('turrets nearer to a nest than the body, by the place it defends: the crowd is met behind them', async () => {
  const target = { x: 200, y: 0 }, nest = { x: 240, y: 0 }, crowd = { x: 222, y: 0 };
  const guns = [{ x: 205, y: -1, loaded: true }, { x: 205, y: 1, loaded: true }];
  const f = world(target, { nest, enemies: (at) => (dist(at, crowd) <= 50 ? [foe(at, crowd, 40)] : []), gun: (at) => ({ turrets: guns.filter((t) => dist(t, at) <= 40) }) });
  const r = await f.run(20);
  assert.equal(r.fell_back?.toward, 'turrets', r.reason);
  assert.equal(r.fell_back.reached, true);
  assert.ok(f.w.path.every((p) => dist(p, nest) >= 35), 'not past the turrets');
});

test('the 40 tiles of a step back are measured to the turrets, not to the standing place behind them', async () => {
  for (const [off, toward] of [[38, 'turrets'], [40, 'turrets'], [41, 'away']] as const) {
    const turrets = [{ x: 55 - off, y: 0, loaded: true }];
    const f = world({ x: 200, y: 0 }, { gun: () => ({ turrets }), enemies: (at) => (at.x >= 55 || f.w.walks.length > 1 ? [foe(at, { x: 83, y: 0 }, 30)] : []) });
    const r = await f.run(20);
    assert.deepEqual(f.w.walks[0]!.end, { x: 55, y: 0 });
    assert.equal(r.fell_back?.toward, toward, `${off} tiles off`);
    if (toward === 'turrets') assert.deepEqual([r.fell_back.at, r.fell_back.reached], [{ x: 55 - off - 8, y: 0 }, true]);
  }
});

// Turrets 40 tiles from the place, within 45 of a nest, beside the last of the way: the body is 55 tiles off that nest.
const GUARD = { x: 165, y: 20, loaded: true }, BY_NEST = { x: 165, y: 55 };
test('hurt near the far place: back to turrets that guard it, also when they are nearer to a nest', async () => {
  const f = world({ x: 200, y: 0 }, { nest: BY_NEST, health: (at) => (at.x >= 165 ? 110 : 250), gun: () => ({ turrets: [GUARD] }) });
  const r = await f.run(20);
  assert.deepEqual(r.turned_back, { x: GUARD.x, y: GUARD.y }, r.reason);
});

test('stepped back from the far place and still hunted: on to turrets that guard it, also when they are nearer to a nest', async () => {
  let since: number | undefined;
  const turret = { ...GUARD, x: 160, y: 15 }; // seen only once it has stepped back
  const f = world({ x: 200, y: 0 }, { nest: BY_NEST, health: (at, t) => { if (at.x >= 165) since ??= t; return since === undefined ? 250 : 110; },
    gun: () => ({ turrets: since !== undefined && f.w.t > since + 8000 ? [turret] : [] }),
    enemies: (at, t) => (since !== undefined && t > since + 6000 ? [foe(at, { x: at.x - 12, y: at.y })] : []) });
  const r = await f.run(40);
  assert.equal(r.fell_back, undefined);
  assert.deepEqual(r.turned_back, { x: turret.x, y: turret.y }, r.reason);
});

test('given up at the far place: the steps back of a hurt body keep off a nest beside it and within 40 tiles', async () => {
  const target = { x: 120, y: 0 }, nest = { x: 120, y: -50 };
  let there: Pos | undefined;
  const f = world(target, { nest, enemies: (at) => (dist(at, target) <= 15 || there ? [foe(at, { x: at.x, y: at.y + 6 })] : []), health: (at) => { if (dist(at, target) <= 15) there ??= at; return there ? 60 : 250; } });
  const r = await f.run(20);
  const after = f.w.path.slice(f.w.path.indexOf(there!));
  assert.ok(after.length > 1 && dist(f.w.at, there!) > 5, r.reason);
  assert.ok(after.every((p) => dist(p, there!) <= STEP_BACK_TILES + 0.5 && dist(p, nest) >= KEEP_TILES - 1));
  assert.ok(f.w.at.x < there!.x, 'to the side it came from');
  assert.match(r.reason, STANDS);
});

test('in reach of a worm that shows on the far walk: the walk is left and the reach too', async () => {
  const worm = { x: 80, y: 20 };
  const f = world({ x: 200, y: 0 }, { enemies: (at) => (dist(at, worm) < 30 ? [foe(at, worm, 1, 'medium-worm-turret', 'turret')] : []) });
  const r = await f.run(20);
  assert.equal(r.worm?.x, worm.x, r.reason);
  assert.ok(dist(f.w.walks[0]!.end!, worm) >= 20, 'left as it entered the reach');
  assert.equal(f.w.walks[1]!.journey, false);
  assert.ok(dist(f.w.walks[1]!.to, worm) > dist(f.w.walks[1]!.from, worm));
});

test('attacked while it leaves the reach of a worm: it falls back from the crowd too', async () => {
  const worm = { x: 80, y: 20 };
  const f = world({ x: 200, y: 0 }, { enemies: (at) => [
    ...(dist(at, worm) < 30 ? [foe(at, worm, 1, 'medium-worm-turret', 'turret')] : []),
    ...(f.w.walks.length > 1 ? [foe(at, { x: at.x + 6, y: at.y }, 30)] : []),
  ] });
  const r = await f.run(20);
  assert.ok(r.worm && r.fell_back, r.reason);
  assert.ok(f.w.shotAt.length > 0);
  assert.ok(dist(f.w.at, worm) > dist(f.w.walks[0]!.end!, worm), 'out of the reach');
  steppedBack(f, r.reason);
});

test('attacked on the last 40 tiles: the hop is left and the biter shot from there', async () => {
  let biter: Pos | undefined;
  const f = world({ x: 160, y: 0 }, { enemies: (at) => (at.x >= 125 && f.w.t < 20_000 ? [foe(at, (biter ??= { x: at.x + 10, y: 0 }))] : []) });
  const r = await f.run(20);
  const hop = f.w.walks.find((w) => !w.journey)!;
  assert.ok(biter && hop.end!.x < 135, `left at ${hop.end!.x}`);
  assert.deepEqual(f.w.shotAt[0], hop.end);
  assert.equal(r.ok, true, r.reason);
});

test('acid on the far walk: the walk is left and the acid too', async () => {
  let puddle: Pos | undefined;
  const f = world({ x: 200, y: 0 }, {
    enemies: (at) => (at.x >= 50 && at.x < 70 ? [foe(at, { x: at.x + 30, y: 25 }, 1, 'small-spitter')] : []),
    opts: { screen: async () => ({ box: { x1: 0, y1: 0, x2: 1, y2: 1 }, nests: [], turrets: [], acid: [(puddle ??= f.w.at)] }) },
  });
  const r = await f.run(20);
  assert.equal(r.acid, true);
  assert.deepEqual(f.w.walks[0]!.end, puddle);
  assert.equal(f.w.walks[1]!.journey, false);
});

test('an empty gun on the far walk: it ends there, or loads from the bag and goes on', async () => {
  const none = world({ x: 200, y: 0 }, { gun: (at) => (at.x >= 50 ? { loadedSlot: null, magazines: 0 } : {}) });
  const r = await none.run();
  assert.match(r.reason, /^out of ammunition/);
  assert.equal(none.w.at.x, 50);
  let loaded = 0;
  const bag = world({ x: 200, y: 0 }, { step: 10, gun: (at) => (at.x >= 50 && !loaded ? { loadedSlot: null, magazines: 0, spare: 20 } : {}), load: () => { loaded++; } });
  assert.equal((await bag.run()).ok, true);
  assert.equal(loaded, 1);
  assert.equal(bag.w.walks[0]!.end!.x, 50);
});

test('a stop during the far walk ends it there', async () => {
  const stop = new AbortController();
  const f = world({ x: 200, y: 0 }, { enemies: (at) => { if (at.x >= 50) stop.abort(); return []; }, opts: { signal: stop.signal } });
  const r = await f.run();
  assert.equal(r.ok, false);
  assert.equal(f.w.walks.length, 1);
  assert.ok(f.w.at.x <= 55);
});

test('a crowd at home at a nest that the walk goes round does not end it', async () => {
  const nest = { x: 100, y: 0 };
  const f = world({ x: 220, y: 0 }, { nest, step: 8, enemies: (at) => (dist(at, nest) < 62 ? [foe(at, { x: nest.x + (at.x - nest.x) / 6, y: nest.y + (at.y - nest.y) / 6 }, 40)] : []) });
  const r = await f.run();
  assert.equal(r.fell_back, undefined);
  assert.equal(r.ok, true, r.reason);
});

test('stepBack: to where it came from, else to the side of a nest, a worm or an enemy there, else nowhere', () => {
  const at = { x: 0, y: 0 }, came = { x: -40, y: 0 }, none = { enemies: [], nests: [], worms: [] };
  assert.deepEqual(stepBack(at, 40, { ...none, came }), came);
  assert.deepEqual(stepBack(at, 40, { ...none, came: { x: -80, y: 0 } }), came);
  const nest = { x: -70, y: 0 }, worm = { x: -20, y: 0, name: 'small-worm-turret' }, enemy = { x: -20, y: 0 };
  const off = stepBack(at, 40, { ...none, came, nests: [nest] })!;
  assert.ok(dist(off, nest) >= KEEP_TILES - 0.5 && dist(off, at) <= 40.1);
  const inside = stepBack(at, 40, { ...none, came, nests: [{ x: -30, y: 0 }] })!;
  assert.ok(dist(inside, { x: -30, y: 0 }) >= 30, 'out of a circle it stands in');
  assert.ok(dist(stepBack(at, 40, { ...none, came, worms: [worm], enemies: [] }) ?? at, worm) >= 20);
  assert.ok(dist(stepBack(at, 40, { ...none, came, enemies: [enemy] })!, enemy) > 20);
  assert.equal(stepBack(at, 40, { ...none, came, enemies: [enemy, { x: 20, y: 0 }, { x: 0, y: 20 }, { x: 0, y: -20 }] }), undefined);
  assert.equal(keepsOff(at, { x: -25, y: 0 }, [nest]), true);
  assert.equal(keepsOff(at, { x: -26, y: 0 }, [nest]), false);
});

test('worms with a way round, but none with the nests as well: refused, not walked straight through', async () => {
  const worms = [{ x: 100, y: 0, name: 'small-worm-turret' }];
  const nests = Array.from({ length: 31 }, (_, i) => ({ x: 100, y: (i - 15) * 30 })).filter((n) => n.y !== 0);
  const target = { x: 200, y: 0 };
  assert.equal(planRoute({ x: 0, y: 0 }, target, worms).kind, 'round');
  const f = world(target, { worms, opts: { nests: async () => nests } });
  const r = await f.run();
  assert.equal(r.ok, false);
  assert.match(r.reason, /^not walking there: the way passes in reach of a small-worm at 100, 0$/);
  assert.equal(f.w.walks.length, 0);
  const only = world(target, { opts: { nests: async () => nests } });
  assert.match((await only.run()).reason, /^not walking there: no way round the nest at 100, -?\d+ keeps 45 tiles off the nests$/);
  assert.equal(only.w.walks.length, 0);
});

test('no way round a spawner keeps the 60 tiles of a spawner: the refusal names that distance', async () => {
  const nests = Array.from({ length: 31 }, (_, i) => ({ x: 100, y: (i - 15) * 30, worm: false }));
  const f = world({ x: 200, y: 0 }, { opts: { nests: async () => nests } });
  assert.match((await f.run()).reason, /^not walking there: no way round the nest at 100, -?\d+ keeps 60 tiles off the nests$/);
  assert.equal(f.w.walks.length, 0);
});

test('a journey refused for a nest only the team knows ends the fight at once with the whole reason', async () => {
  const refused = 'no way round the nest at 100,0 was found, and the walk does not pass it: walk_to a place farther to the side first; if you must go there all the same, call walk_to for that place again';
  const f = world({ x: 200, y: 0 }, { refused });
  const r = await f.run();
  assert.deepEqual([r.ok, r.reason], [false, `not walking there: ${refused}`]);
  assert.equal(f.w.walks.length, 1);
});

test('nests that cannot be read: it walks, and the result says so', async () => {
  const f = world({ x: 160, y: 0 }, { step: 10, opts: { nests: async () => { throw new Error('gone'); } } });
  const r = await f.run();
  assert.equal(r.ok, true);
  assert.match(r.reason, /; nests could not be read \(gone\): the way may pass them/);
});

test('far with no way round the worms: refused as for a short walk', async () => {
  const worms = Array.from({ length: 31 }, (_, i) => ({ x: 100, y: (i - 15) * 30, name: 'small-worm-turret' }));
  const target = { x: 200, y: 0 };
  assert.equal(planRoute({ x: 0, y: 0 }, target, worms).kind, 'blocked');
  const f = world(target, { worms });
  const r = await f.run();
  assert.equal(r.ok, false);
  assert.match(r.reason, /^not walking there: the way passes in reach of a small-worm at 100, 0/);
  assert.equal(f.w.walks.length, 0);
});

test('far with a way round the worm on the line: walked, not refused', async () => {
  const f = world({ x: 200, y: 0 }, { worms: [{ x: 100, y: 0, name: 'small-worm-turret' }] });
  await f.run();
  assert.equal(f.w.walks[0]?.journey, true);
});

test('the result repeats what the far walk said about nests, also when it was cut short', async () => {
  for (const say of ['the way passes a nest at 70,-3', 'found no way round, walked the plain way: the way passes a nest at -200,210', 'the way passes a nest at 70,0: no time to go round', 'the way passes a nest at 70,0 (52 tiles off)']) {
    const cut = world({ x: 160, y: 0 }, { say });
    const r = await cut.run();
    assert.equal(cut.w.walks[0]!.end!.x < 160, true);
    assert.equal(r.reason.replace(STANDS, ''), `no enemy on screen any more; ${say}`);
  }
  const say = 'there was no other way: it passes within 45 tiles of a nest or worm, keeping 25';
  for (const ended of ['ok', 'stuck'] as const) assert.equal((await world({ x: 160, y: 0 }, { say, ended }).run()).reason.replace(STANDS, ''), `no enemy on screen any more; ${say}`);
});

test('a nest seen beside the way of a far fight is neither walked to nor cuts the walk', async () => {
  const at = { x: 100, y: 50 }, target = { x: 200, y: 0 };
  const seenFrom = (p: Pos) => dist(p, at) < 80;
  const f = world(target, { enemies: (p) => (seenFrom(p) ? [
    { name: 'biter-spawner', kind: 'unit-spawner', count: 1, nearest: at, distance: dist(p, at) },
    { name: 'small-biter', kind: 'unit', count: 2, nearest: at, distance: dist(p, at) },
  ].filter((e) => dist(p, at) > 25) : []) });
  const r = await f.run();
  assert.deepEqual(f.w.walks.map((w) => w.journey), f.w.walks.map((_, i) => i === 0));
  assert.ok(dist(f.w.at, target) <= 15);
  assert.ok(f.w.path.every((p) => dist(p, at) >= 45));
  assert.equal(r.ok, true, r.reason);
});

test('needless: asked before a far walk and every WAY_LOOK_MS of it; a text ends the fight ok where it is', async () => {
  const target = { x: 400, y: 0 };
  const none = world(target, { opts: { needless: async () => 'the map shows no enemy' } }), r = await none.run();
  assert.deepEqual([r.ok, r.reason.startsWith('the map shows no enemy'), none.w.at, none.w.walks.length], [true, true, { x: 0, y: 0 }, 0]);
  const asked: number[] = [];
  const f = world(target, { opts: { needless: async () => { asked.push(f.w.t); return asked.length > 2 ? 'the turrets hold it' : undefined; } } });
  const s = await f.run();
  assert.equal(s.ok, true);
  assert.match(s.reason, /^the turrets hold it; you stand at/);
  assert.equal(asked.length, 3);
  for (const i of [1, 2]) assert.ok(asked[i]! - asked[i - 1]! >= WAY_LOOK_MS && asked[i]! - asked[i - 1]! <= WAY_LOOK_MS + 2000, asked.join());
  assert.ok(dist(f.w.at, target) > 60 && f.w.at.x > 50, 'left on the way');
});

test('mayLook: the far walk goes on without a stop while it is false, and the place is looked at as soon as it is true', async () => {
  const target = { x: 400, y: 0 }, asked: number[] = [];
  const f = world(target, { opts: { mayLook: () => f.w.t >= 23_000, needless: async () => { asked.push(f.w.t); return 'no enemy there'; } } });
  const from = f.w.t, s = await f.run();
  assert.deepEqual([s.ok, asked.length, f.w.walks.length], [true, 1, 1]);
  assert.ok(asked[0]! >= 23_000 && asked[0]! <= 25_000, `${asked} from ${from}`);
});

test('needless: not asked for a place within 60 tiles, nor with an enemy on the screen', async () => {
  let asked = 0;
  const needless = async () => { asked++; return 'no'; };
  await world({ x: 60, y: 0 }, { opts: { needless } }).run();
  assert.equal(asked, 0);
  const f = world({ x: 300, y: 0 }, { opts: { needless }, enemies: (at, t) => (t < 5000 ? [foe(at, { x: at.x + 8, y: at.y })] : []) });
  await f.run(3);
  assert.equal(asked, 0);
});

describe('far fight', { concurrency: 8 }, () => {
  for (const [name, run] of cases) it(name, run);
});
