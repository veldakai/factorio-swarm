// Unit: a lone player against a small simulated crowd (small biters with position and health that run at him), and the numbers
// the fight decides by.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled, givenUp, rest, runningSignal } from '../../src/cancel.ts';
import type { Combat } from '../../src/combat.ts';
import { capacity, weigh, closeCount, crowdLimit, fallBackText, giveUpBelow, noteSeen, pickRefuge, retreatBelow, strength } from '../../src/refuge.ts';
import { fight, type FightHands, type FightOptions } from '../../src/routines/fight.ts';
import type { Pos } from '../../src/senses.ts';

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const TICK = 0.05, PLAYER_SPEED = 9, BITER_SPEED = 12;
// data/base/prototypes/item.lua, 2.1.25: range, shots a second (cooldown) and the speed left while shooting (1 - movement_slow_down_factor).
const GUNS = { 'submachine-gun': { range: 18, rate: 10, speed: 0.3 }, pistol: { range: 15, rate: 4, speed: 0.8 } };
type Biter = Pos & { health: number };

/** The crowd comes from the east, `away` tiles off. Turrets stand where given; the player starts at 0, 0, on a 40 x 22 tile screen. */
function world(n: number, turrets: Pos[], away = 14, o: { gone?: Pos[]; empty?: () => Pos[]; gun?: keyof typeof GUNS } = {}) {
  const gun = o.gun ?? 'submachine-gun', { range, rate, speed } = GUNS[gun];
  let t = 0, shooting = false, health = 250, shot = 0;
  const at: Pos = { x: 0, y: 0 };
  const crowd = (): Biter[] => Array.from({ length: n }, (_, i) => ({ x: away + (i % 8) * 1.5, y: ((i * 7) % 13) - 6, health: 15 }));
  let biters = crowd();
  // gone: remembered but no longer standing. empty: standing, out of ammunition from the moment it says so.
  const standing = () => turrets.filter((p) => !o.gone?.includes(p)), dry = () => o.empty?.() ?? [];
  const guns = standing().map((p) => ({ ...p, shot: 0 }));
  const hit = (from: Pos, range: number) => {
    const b = biters.filter((x) => x.health > 0 && dist(x, from) <= range).sort((a, c) => dist(a, from) - dist(c, from))[0];
    if (b) b.health -= 5;
  };
  const step = (to?: Pos) => {
    if (health <= 0) { t += TICK; return; }
    if (to) {
      const d = dist(at, to), s = Math.min(d, PLAYER_SPEED * (shooting ? speed : 1) * TICK);
      if (d > 0) { at.x += (to.x - at.x) / d * s; at.y += (to.y - at.y) / d * s; }
    }
    let biting = 0;
    for (const b of biters) {
      if (b.health <= 0) continue;
      const d = dist(b, at);
      if (d > 0.81) { /* a hair over, or rounding keeps them just out of reach */ const s = Math.min(d - 0.8, BITER_SPEED * TICK); b.x += (at.x - b.x) / d * s; b.y += (at.y - b.y) / d * s; }
      if (dist(b, at) <= 0.81 && biting++ < 8) health -= 12 * TICK; // no more fit around a body
    }
    if (shooting) for (shot += rate * TICK; shot >= 1; shot--) hit(at, range);
    for (const g of guns.filter((x) => !dry().some((e) => e.x === x.x && e.y === x.y))) for (g.shot += 10 * TICK; g.shot >= 1; g.shot--) hit(g, 18);
    t += TICK;
  };
  const read = async (): Promise<Combat> => {
    const alive = biters.filter((b) => b.health > 0).sort((a, c) => dist(a, at) - dist(c, at));
    return {
      tick: Math.round(t * 60), position: { ...at }, health: health > 0 ? health : null, maxHealth: 250, gun, ammo: 'firearm-magazine',
      magazines: 100, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [], turrets: standing().filter((p) => Math.abs(p.x - at.x) <= 20 && Math.abs(p.y - at.y) <= 11).map((p) => ({ ...p, loaded: !dry().includes(p) })),
      enemies: alive[0] ? [{ name: 'small-biter', kind: 'unit', count: alive.length, near: alive.filter((b) => dist(b, at) <= 20).length, nearest: { x: alive[0].x, y: alive[0].y }, distance: dist(alive[0], at) }] : [],
    };
  };
  const hands: FightHands = {
    bridge: {} as never, name: 'x',
    key: async (_c, down) => { shooting = down; }, tap: async () => {},
    walkTo: async (to, tolerance = 0.5, ms = 1500) => {
      for (let left = ms / 1000; left > 0 && dist(at, to) > tolerance; left -= TICK) step(to);
      return { ok: dist(at, to) <= tolerance };
    },
    closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {}, releaseAll: async () => { shooting = false; },
    view: async () => ({ position: { ...at }, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (w: Pos, v: { position: Pos }) => ({ x: 640 + (w.x - v.position.x) * 32, y: 352 + (w.y - v.position.y) * 32 }), moveMouse: async () => {},
  } as FightHands;
  const sleep = async (ms: number) => { for (let left = ms / 1000; left > 1e-9; left -= TICK) step(); };
  const remember = () => noteSeen(hands.bridge, { tick: 0, turrets: turrets.map((p) => ({ ...p, loaded: true })), friends: [] });
  /** The player is back at the start and a new crowd comes. */
  const wave = () => { at.x = 0; at.y = 0; biters = crowd(); };
  return { at, hands, read, remember, wave, run: () => fight(hands, { target: { x: away, y: 0 }, maxSeconds: 60, read, sleep, now: () => t * 1000 }) };
}
const BEHIND = [{ x: -18, y: -2 }, { x: -18, y: 0 }, { x: -18, y: 2 }];

for (const n of [30, 60]) {
  test(`${n} small biters and 3 loaded turrets 18 tiles back: the lone player gets behind them alive`, async () => {
    const w = world(n, BEHIND);
    const r = await w.run();
    assert.ok(r.health !== null && r.health > 0, `died: ${r.reason}, ${r.enemies_left} left`);
    assert.equal(r.fell_back?.toward, 'turrets');
    assert.equal(r.fell_back?.turrets, 3);
    assert.equal(r.fell_back?.reached, true);
    assert.equal(r.enemies_left, 0);
    assert.ok(w.at.x < -18, `stands behind them: ${w.at.x}`);
  });
}

test('a few biters are shot where they are, without falling back', async () => {
  const r = await world(10, BEHIND).run();
  assert.equal(r.fell_back, undefined);
  assert.equal(r.ok, true);
});

test('the limits by gun, and exactly at the limit the player stands', () => {
  assert.equal(crowdLimit('submachine-gun'), 15);
  assert.equal(crowdLimit('pistol'), 8);
  assert.equal(crowdLimit(null), 8);
  const e = (count: number, name = 'small-biter') => ({ enemies: [{ name, kind: 'unit', count, nearest: { x: 5, y: 0 }, distance: 5 }] });
  assert.equal(strength(e(15)) > crowdLimit('submachine-gun'), false);
  assert.equal(strength(e(16)) > crowdLimit('submachine-gun'), true);
  assert.equal(strength(e(2, 'medium-biter')), 14); // two are still fought in the open
  assert.equal(closeCount({ enemies: [{ ...e(40).enemies[0]!, near: 4 }] }), 4);
});

test('weighing: kinds and numbers within 40 tiles of the way against gun, armour, health and who stands beside', () => {
  const me = { gun: 'submachine-gun', armour: null, health: 250, maxHealth: 250, position: { x: 0, y: 0 }, friends: [] };
  const seen = (name: string, count: number, x: number, y = 0) => ({ position: me.position, enemies: [{ name, kind: 'unit', count, nearest: { x, y }, distance: Math.hypot(x, y) }] });
  const too = (name: string, count: number) => weigh(seen(name, count, 30), { x: 30, y: 0 }).worth > capacity(me);
  assert.deepEqual([too('small-biter', 5), too('medium-biter', 2), too('medium-biter', 3), too('small-biter', 20), too('small-spitter', 35)], [false, false, true, true, true]);
  assert.equal(weigh(seen('small-biter', 20, 100, 40), { x: 100, y: 0 }).count, 20); // exactly 40 off the way
  assert.equal(weigh(seen('small-biter', 20, 100, 41), { x: 100, y: 0 }).count, 0);
  assert.equal(capacity({ ...me, armour: 'heavy-armor' }), 22.5);
  assert.equal(capacity({ ...me, health: 125 }), 7.5);
  assert.equal(capacity({ ...me, friends: [{ name: 'ada', x: 3, y: 0 }] }), 30);
});

test('a crowd at the place and no turret known: it does not go in and says what is missing', async () => {
  let t = 0;
  const walked: Pos[] = [], at = { x: 0, y: 0 };
  const hands = { ...world(1, []).hands, walkTo: async (to: Pos) => { walked.push(to); Object.assign(at, to); return { ok: true }; } };
  const read = async (): Promise<Combat> => ({ tick: 0, position: { ...at }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [], turrets: [],
    enemies: [{ name: 'medium-biter', kind: 'unit', count: 20, nearest: { x: 36, y: 0 }, distance: 36 - at.x }] });
  const r = await fight(hands, { target: { x: 36, y: 0 }, maxSeconds: 60, read, now: () => t, sleep: async (ms) => { t += ms; } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /did not go in/);
  assert.equal(r.fell_back?.need, 10);
  assert.ok(walked.every((p) => p.x <= 0), JSON.stringify(walked));
});

/** A crowd that shows for 2 s, then only what `then` gives. Three loaded turrets 18 tiles back are known. */
function behind(then: (ms: number) => { count: number; distance: number } | undefined, turrets = BEHIND.map((p) => ({ ...p, loaded: true }))) {
  const w = world(1, BEHIND);
  w.remember();
  let t = 0;
  const read = async (): Promise<Combat> => {
    const foe = t < 2000 ? { count: 30, distance: 30 } : then(t);
    return { tick: 0, position: { ...w.at }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, alerts: [],
      turrets: turrets.filter((p) => Math.abs(p.x - w.at.x) <= 20 && Math.abs(p.y - w.at.y) <= 11),
      enemies: foe ? [{ name: 'small-biter', kind: 'unit', count: foe.count, nearest: { x: foe.distance, y: 0 }, distance: Math.hypot(foe.distance - w.at.x, w.at.y) }] : [] };
  };
  const run = (o: Partial<FightOptions>, hands: Partial<FightHands> = {}) => fight({ ...w.hands, ...hands }, { target: { x: 14, y: 0 }, maxSeconds: 150, read, now: () => t, sleep: async (ms) => { t += ms; }, ...o });
  return { at: w.at, run, time: () => t };
}

test('behind turrets, one idle enemy out of their reach does not hold the fight: it ends after about 10 s', async () => {
  const w = behind(() => ({ count: 1, distance: 15 }));
  const r = await w.run({});
  assert.equal(r.fell_back?.reached, true);
  assert.match(r.reason, /stays far off/);
  assert.ok(w.time() >= 10_000 && w.time() < 45_000, `ended at ${w.time()}`);
});

test('behind turrets it fills those under 5 magazines, the nearest first, without walking to them', async () => {
  const turrets = [{ x: -18, y: -2, loaded: true }, { x: -18, y: 0, loaded: true }, { x: -18, y: 2, loaded: false }];
  const w = behind((ms) => (ms < 12_000 ? { count: 1, distance: -5 } : undefined), turrets);
  const filled: { y: number; count: number | undefined; from: Pos }[] = [];
  let over: Pos | undefined;
  const r = await w.run({ hovered: async () => ({ name: 'gun-turret', ammo: [{ count: over!.y === -2 ? 8 : 4 }] }) }, {
    hover: async (p: Pos) => { over = p; },
    insertInto: async (e, _item, count) => { filled.push({ y: e.position.y, count, from: { ...w.at } }); turrets.find((t) => t.y === e.position.y)!.loaded = true; return { ok: true, moved: count }; },
  });
  assert.equal(r.magazines_given, filled.reduce((n, f) => n + f.count!, 0));
  const first = filled.slice(0, 2);
  assert.deepEqual(first.map((f) => [f.y, f.count]).sort((a, b) => a[0]! - b[0]!), [[0, 6], [2, 10]]);
  assert.ok(!filled.some((f) => f.y === -2), 'a full one is left');
  const off = (f: { y: number; from: Pos }) => dist(f.from, { x: -18, y: f.y });
  assert.ok(off(first[0]!) <= off(first[1]!), 'nearest first');
  assert.ok(filled.every((f) => f.from.x < -18), `from behind them: ${JSON.stringify(filled)}`);
});

test('the health to step back at grows with the enemies close by', () => {
  assert.equal(giveUpBelow(3), 0.25);
  assert.equal(giveUpBelow(5), 0.35);
  assert.equal(giveUpBelow(60), 0.75);
  assert.equal(retreatBelow(1), 0.4);
});

test('where to go: seen loaded turrets (not empty ones, not past the enemy), else a teammate, else away', () => {
  const owner = {}, c = { tick: 100, position: { x: 0, y: 0 } }, enemy = { x: 10, y: 0 };
  let m = noteSeen(owner, { tick: 100, turrets: [{ x: 20, y: 0, loaded: true }, { x: -30, y: 0, loaded: true }], friends: [{ name: 'ada', x: 0, y: 20 }] });
  assert.deepEqual(pickRefuge(c, enemy, m), { kind: 'turrets', to: { x: -38, y: 0 }, turrets: [{ x: -30, y: 0 }] });
  m = noteSeen(owner, { tick: 100, turrets: [{ x: -30, y: 0, loaded: false }] });
  assert.equal(pickRefuge(c, enemy, m).kind, 'teammate');
  assert.deepEqual(pickRefuge(c, enemy, undefined), { kind: 'away', to: { x: -15, y: 0 }, turrets: [] });
  const text = fallBackText({ enemies: 60, limit: 15, gun: 'submachine-gun', toward: 'away', at: { x: -15, y: 0 }, turrets: 0, reached: false });
  assert.equal(text, '60 enemies seen there, too many to meet in the open with your submachine-gun (about 15 small biters), and no loaded gun turret is known within 80 tiles: you stayed out of their reach and did not go in. Missing: gun turrets with 10 magazines each between you and them, or a second agent with magazines. Do not walk into them: build the turrets well back from them, or call the team in chat.');
});

test('no turret and no teammate: it runs, and the key is released', async () => {
  const w = world(60, []);
  const r = await w.run();
  assert.equal(r.fell_back?.toward, 'away');
  assert.ok(w.at.x < -5);
});

for (let n = 1; n <= 5; n++) {
  test(`${n} small biters are fought where the player stands`, async () => {
    const w = world(n, BEHIND);
    const r = await w.run();
    assert.equal(r.fell_back, undefined);
    assert.equal(r.ok, true);
    assert.equal(r.enemies_left, 0);
    assert.ok(dist(w.at, { x: 0, y: 0 }) < 5, `stays about where it stood (closing to 13 tiles): ${w.at.x}, ${w.at.y}`);
  });
}

test('a remembered turret group that is gone is dropped on arrival for the next one', async () => {
  const near = [{ x: -16, y: 0 }], far = [{ x: -40, y: -1 }, { x: -40, y: 1 }, { x: -40, y: 3 }];
  const w = world(40, [...near, ...far], 14, { gone: near });
  w.remember();
  const r = await w.run();
  assert.equal(r.fell_back?.at.x! < -40, true, JSON.stringify(r.fell_back));
  assert.equal(r.fell_back?.turrets, 3);
});

test('turrets that run dry while it stands behind them are left', async () => {
  let dry = false;
  const near = [{ x: -16, y: -1 }, { x: -16, y: 1 }], far = [{ x: -40, y: -1 }, { x: -40, y: 1 }, { x: -40, y: 3 }];
  const w = world(60, [...near, ...far], 14, { empty: () => ((dry ||= w.at.x < -23) ? near : []) });
  w.remember();
  const r = await w.run();
  assert.equal(r.fell_back?.turrets, 3, JSON.stringify(r.fell_back));
  assert.ok(r.fell_back!.at.x < -40);
});

test('a way that is blocked is given up once: the fight ends in its time, running', async () => {
  const w = world(30, BEHIND);
  let walks = 0;
  w.hands.walkTo = async () => { walks++; await new Promise((r) => setImmediate(r)); return { ok: false }; };
  let t = 0;
  const r = await fight(w.hands, { target: { x: 14, y: 0 }, maxSeconds: 30, read: w.read, sleep: async () => {}, now: () => (t += 100) });
  assert.equal(r.fell_back?.toward, 'away');
  assert.equal(r.reason, 'the time is over');
  assert.ok(walks < 400);
});

test('a turret beyond the enemy is no refuge, and a memory of another game is not trusted', () => {
  const m = noteSeen({}, { tick: 500, turrets: [{ x: 7, y: 0, loaded: true }] });
  assert.equal(pickRefuge({ tick: 500, position: { x: 0, y: 0 } }, { x: 3, y: 0 }, m).kind, 'away');
  assert.equal(pickRefuge({ tick: 500, position: { x: 0, y: 0 } }, { x: -3, y: 0 }, m).kind, 'turrets');
  assert.equal(pickRefuge({ tick: 100, position: { x: 0, y: 0 } }, { x: -3, y: 0 }, m).kind, 'away');
});

test('a turret whose place is in sight without it is forgotten; one off the screen is kept', () => {
  const owner = {}, turrets = [{ x: 5, y: 0, loaded: true }, { x: 50, y: 0, loaded: true }];
  noteSeen(owner, { tick: 1, turrets });
  const m = noteSeen(owner, { tick: 2, turrets: [] }, (p) => Math.abs(p.x) < 20);
  assert.deepEqual([...m.turrets.keys()], ['50,0']);
});

test('a destroyed turret is not walked to again in the next fight', async () => {
  const near = [{ x: -16, y: 0 }], far = [{ x: -40, y: -1 }, { x: -40, y: 1 }, { x: -40, y: 3 }];
  const w = world(40, [...near, ...far], 14, { gone: near });
  w.remember();
  await w.run();
  const m = noteSeen(w.hands.bridge, { tick: 0, turrets: [] });
  assert.equal(m.turrets.has('-16,0'), false, [...m.turrets.keys()].join(' '));
  w.wave();
  const r = await w.run();
  assert.equal(r.fell_back?.turrets, 3, JSON.stringify(r.fell_back));
  assert.ok(r.fell_back!.at.x < -40);
});

test('30 biters and loaded turrets in front of the player: it stands behind them', async () => {
  const w = world(30, [{ x: 10, y: -2 }, { x: 10, y: 0 }, { x: 10, y: 2 }], 14);
  w.remember();
  const r = await w.run();
  assert.equal(r.fell_back?.toward, 'turrets', JSON.stringify(r.fell_back));
  assert.equal(r.fell_back?.reached, true);
  assert.equal(r.enemies_left, 0);
  assert.ok(r.health! > 0);
});

for (const why of ['died', 'chat'] as const) {
  test(`a long walk while falling back does not stop the checks: ${why}`, async () => {
    const w = world(30, BEHIND), stop = new AbortController();
    let walking = false, over = false, reads = 0;
    w.hands.walkTo = async () => { walking = true; await rest(15000, runningSignal()); over = true; return { ok: false }; };
    const read = async () => {
      const c = await w.read();
      if (!walking || ++reads < 2) return c;
      if (why === 'chat') { stop.abort(new Cancelled('chat')); return c; }
      return { ...c, health: null };
    };
    const t0 = Date.now();
    const r = await fight(w.hands, { target: { x: 14, y: 0 }, maxSeconds: 30, read, signal: stop.signal, sleep: async () => {} });
    assert.equal(r.reason, why === 'chat' ? 'stopped: a chat line is waiting' : 'you died');
    assert.ok(over && Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
  });
}

for (const why of ['died', 'chat'] as const) {
  test(`a walk back that ends long after its stop leaves no key down: ${why}`, async () => {
    const w = world(30, BEHIND), stop = new AbortController(), pressed = new Set<string>();
    let walking = false, ended = false, reads = 0, shooting = false, shootingAtStop: boolean | undefined;
    w.hands.key = async (_c, down) => { shooting = down; };
    w.hands.releaseAll = async () => { if (!givenUp()) { pressed.clear(); shooting = false; } };
    // Like Player.walkTo: its own release is refused once the call was given up.
    w.hands.walkTo = async () => {
      walking = true; pressed.add('move-left');
      const signal = runningSignal()!;
      await new Promise((r) => signal.addEventListener('abort', r, { once: true }));
      await new Promise((r) => setTimeout(r, 2500)); // longer than the settle time after the stop
      await w.hands.releaseAll(); ended = true;
      return { ok: false };
    };
    const read = async () => {
      let c = await w.read();
      if (!walking) return c;
      c = { ...c, enemies: c.enemies.map((e) => ({ ...e, distance: 1 })) }; // the crowd is at its heels on the way
      if (++reads < 3) return c;
      shootingAtStop ??= shooting;
      if (why === 'chat') { stop.abort(new Cancelled('chat')); return c; }
      return { ...c, health: null };
    };
    await fight(w.hands, { target: { x: 14, y: 0 }, maxSeconds: 30, read, signal: stop.signal, sleep: async () => {} });
    assert.equal(shootingAtStop, true, 'still shooting on the way');
    assert.deepEqual([...pressed], []);
    assert.equal(shooting, false);
    await rest(700);
    assert.ok(ended);
    assert.deepEqual([...pressed], []);
  });
}
