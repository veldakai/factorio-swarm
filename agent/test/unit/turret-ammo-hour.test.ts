// One simulated hour of the ammunition duty: three agents, an attack in the west every 5 minutes, a row in the north beside a nest with a
// big worm, loaded turrets along the ways and a chest a machine fills. A second one: four agents in the corners of a wide land. A model of the game, not the game. It uses only what the duty always had, so that the file runs on
// an older version of it as well, for a comparison.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { Stocks, stockOf, type Stock } from '../../src/stocks.ts';
import { wormRange } from '../../../rig/src/routines/clear-nest.ts';
import { FAR_TILES, PIERCING as P, PLAIN as F, turretAmmoDuty, type TurretAmmoOptions } from '../../src/turret-ammo.ts';

type Pos = { x: number; y: number };
const MIN = 60_000, START = 1_800_000_000_000, PACE = 20; // tiles per second, as agents walked in a recorded session
const CHEST = { x: 40.5, y: 101.5 }, WEST = { x: -250, y: 90 }, NORTH = { x: 10, y: -78 };
const d = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const block = (n: number, wide: number, at: Pos): Pos[] => Array.from({ length: n }, (_, i) => ({ x: at.x + (i % wide) * 4, y: at.y + Math.floor(i / wide) * 4 }));

async function hour() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ammo-hour-')), file = path.join(dir, 'board.json');
  const west = block(35, 7, { x: -262, y: 82 }), north = block(20, 10, { x: -10, y: -78 }), quiet = block(60, 10, { x: 0, y: 160 });
  const worm = { x: 67, y: -76, worm: true, name: 'big-worm-turret' }, nests = [worm, { x: 74, y: -80, worm: false, name: 'biter-spawner' }];
  const turrets = [...west, ...north, ...quiet].map((p) => ({ ...p, kind: F as string }));
  const st = { ms: START, chest: 250, filled: START, wave: -1, near: 0, reached: 0 };
  const board = new Board(dir, { now: () => st.ms }), names = ['a', 'b', 'c'];
  const attacked = () => st.wave >= 0 && st.ms - (START + st.wave * 5 * MIN) < MIN;
  const foes = () => [...nests, ...(attacked() ? [{ x: -262, y: 60 }] : [])];
  const change = (f: (s: any) => void) => { const s = JSON.parse(fs.readFileSync(file, 'utf8')); f(s); fs.writeFileSync(file, JSON.stringify(s)); };
  /** Time goes on: the machine fills the chest, and a wave comes every 5 minutes and is fought for one. */
  const pass = (ms: number) => {
    st.ms += ms;
    while (st.ms - st.filled >= 4000) { st.filled += 4000; st.chest++; }
    const wave = Math.floor((st.ms - START) / (5 * MIN));
    if (wave > st.wave) { st.wave = wave; change((s) => { s.raids[0].times = [...s.raids[0].times, st.ms].slice(-5); s.raids[0].n++; s.attacks = [{ ...WEST, by: names[wave % 3], at: st.ms, hitLast: st.ms }]; }); }
    else if (attacked()) change((s) => { for (const a of s.attacks) a.hitLast = st.ms; });
  };
  const tick = async () => 1_000_000 + Math.round((st.ms - START) * 0.06);
  const posts = [...[30, 0, -40, -80, -120, -160, -200, -230].map((x) => ({ x, y: 100 })), ...[70, 40, 10, -20, -50].map((y) => ({ x: 15, y }))];
  await board.turretLooks('a', [...turrets.map((t) => ({ x: t.x, y: t.y, ammo: 10, kind: F, tick: 900_000 })), ...posts.map((p) => ({ ...p, ammo: 10, kind: P, tick: 900_000 }))]);
  change((s) => { s.raids = [{ ...WEST, n: 20, times: [START - 30 * MIN, START - 20 * MIN] }, { ...NORTH, n: 20, times: [START - 60 * MIN, START - 25 * MIN] }]; });
  const agents = names.map((agent, i) => {
    const me = { pos: { x: i * 30, y: 110 } as Pos, bag: {} as Record<string, number> }, memory = new Memory();
    const stocks = new Stocks({ agent, memory, tick, now: () => st.ms, board });
    if (!i) memory.remember('at', 'chest', { name: 'iron-chest', type: 'container', position: CHEST, contents: [{ name: P, count: st.chest }] }, { tick: 1_000_000 - 100, wall: 0 });
    const go = (p: Pos, r: number) => { const k = d(p, me.pos), g = k > r ? (k - r) / k : 0;
      for (let j = 0; j <= 100; j++) if (d(worm, { x: me.pos.x + ((p.x - me.pos.x) * g * j) / 100, y: me.pos.y + ((p.y - me.pos.y) * g * j) / 100 }) <= wormRange(worm) + 4) { st.reached++; break; }
      me.pos = { x: me.pos.x + (p.x - me.pos.x) * g, y: me.pos.y + (p.y - me.pos.y) * g }; pass((k * g * 1000) / PACE); };
    const duty = turretAmmoDuty({
      agent, memory, board, stocks, tick, medium: () => true, nests: () => nests, ingredients: () => [], trouble: () => false, now: () => st.ms,
      hands: {
        self: async () => ({ position: me.pos, opened: 'none', cursor: null, inventory: Object.entries(me.bag).map(([name, count]) => ({ name, count })) }),
        walkTo: async (p: Pos, r: number) => { go(p, r); return { ok: true }; },
        combat: async () => ({ tick: await tick(), health: 250, maxHealth: 250, position: me.pos, gun: 'submachine-gun', magazines: 20, spare: 0, enemies: [], alerts: attacked() ? [{ type: 'entity_under_attack', name: 'gun-turret', ...WEST, tick: await tick() }] : [] }),
        enemyAt: async (p: Pos, tiles: number) => foes().some((f) => d(f, me.pos) <= Math.ceil(tiles + d(p, me.pos))),
        crowd: async () => ({ count: 0 }), turrets: async () => [],
        load: async (p: Pos, item: string, n: number) => {
          const t = turrets.find((q) => d(q, p) < 0.5)!;
          if (foes().some((f) => d(f, t) <= 40)) st.near++;
          if (t.kind !== item) me.bag[t.kind] = (me.bag[t.kind] ?? 0) + 10;
          t.kind = item; me.bag[item]! -= n; pass(2000);
          return { ok: true, moved: n, turrets: [{ x: t.x, y: t.y, moved: n, holds: n }] };
        },
      } as unknown as TurretAmmoOptions['hands'],
      fetch: async (s: Stock, item, howMany) => {
        go(CHEST, 5); pass(2000);
        const n = item === P ? howMany(st.chest) : 0;
        st.chest -= n; me.bag[item] = (me.bag[item] ?? 0) + n;
        await stocks.sync([stockOf(s.name, s, [{ name: P, count: st.chest }], await tick())]);
        return { taken: n };
      },
    });
    return { agent, me, duty, home: { x: i * 30, y: 110 }, at: START + 20_000 + i * 25_000 };
  });
  let at20 = 0, longest = 0;
  const done = (list: Pos[]) => turrets.filter((t) => t.kind === P && list.some((p) => p.x === t.x && p.y === t.y)).length;
  for (;;) {
    const next = agents.reduce((a, b) => (b.at < a.at ? b : a));
    if (next.at >= START + 60 * MIN) break;
    pass(Math.max(0, next.at - st.ms));
    // the one who is called fights in that minute
    if (!(attacked() && names[st.wave % 3] === next.agent)) { const from = st.ms; next.me.pos = next.home; await next.duty(); longest = Math.max(longest, st.ms - from); }
    if (st.ms <= START + 20 * MIN) at20 = done(west);
    next.at = Math.max(next.at, st.ms) + 75_000; // a task's start
  }
  return { west_at_20_min: at20, west: done(west), north: done(north), quiet: done(quiet), longest_s: Math.round(longest / 1000), near_an_enemy: st.near, in_reach_of_the_worm: st.reached };
}

test('an hour with an attack in the west every 5 minutes: the turrets there have their rounds within 20 minutes', async (t) => {
  const r = await hour();
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.west_at_20_min >= 30, JSON.stringify(r));
  assert.equal(r.west, 35);
  assert.equal(r.north, 20, JSON.stringify(r)); // from the side away from the worm
  assert.equal(r.near_an_enemy, 0);
  assert.equal(r.in_reach_of_the_worm, 0);
  assert.ok(r.longest_s <= 75, JSON.stringify(r));
});

test('an hour with four agents in the corners of a wide land, attacks at each in turn: each serves its own corner, nobody walks across alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ammo-corners-')), file = path.join(dir, 'board.json'), st = { ms: START, open: 0 };
  const board = new Board(dir, { now: () => st.ms }), tick = async () => 1_000_000 + Math.round((st.ms - START) * 0.06);
  const corners = [{ x: -130, y: -130 }, { x: 130, y: -130 }, { x: -130, y: 130 }, { x: 130, y: 130 }];
  for (const a of corners) for (const b of corners) assert.ok(d(a, b) <= FAR_TILES - 23, 'all are near enough to be gone to');
  const turrets = corners.flatMap((c) => block(25, 5, c)).map((p) => ({ ...p, kind: F as string }));
  await board.turretLooks('a', turrets.map((t) => ({ x: t.x, y: t.y, ammo: 10, kind: F, tick: 900_000 })));
  const agents = corners.map((home, i) => {
    const agent = 'abcd'[i]!, memory = new Memory(), me = { pos: home as Pos, bag: { [P]: 400 } as Record<string, number> };
    const duty = turretAmmoDuty({
      agent, memory, board, stocks: new Stocks({ agent, memory, tick, now: () => st.ms, board }), tick, medium: () => true, nests: () => [], ingredients: () => [], trouble: () => false, now: () => st.ms, fetch: async () => undefined,
      hands: {
        self: async () => ({ position: me.pos, opened: 'none', cursor: null, inventory: Object.entries(me.bag).map(([name, count]) => ({ name, count })) }),
        walkTo: async (p: Pos, r: number) => {
          const from = me.pos, k = d(p, from), g = k > r ? (k - r) / k : 0;
          for (let j = 0; j <= 50; j++) if (Math.min(...turrets.map((t) => d(t, { x: from.x + ((p.x - from.x) * g * j) / 50, y: from.y + ((p.y - from.y) * g * j) / 50 }))) > 80) { st.open++; break; }
          me.pos = { x: from.x + (p.x - from.x) * g, y: from.y + (p.y - from.y) * g }; st.ms += (k * g * 1000) / PACE;
          return { ok: true };
        },
        combat: async () => ({ tick: await tick(), health: 250, maxHealth: 250, position: me.pos, gun: 'submachine-gun', magazines: 20, spare: 0, enemies: [], turrets: [], alerts: [] }),
        enemyAt: async () => false, crowd: async () => ({ count: 0 }), turrets: async () => [],
        load: async (p: Pos, item: string, n: number) => { turrets.find((q) => d(q, p) < 0.5)!.kind = item; me.bag[item]! -= n; st.ms += 2000; return { ok: true, moved: n, turrets: [{ x: p.x, y: p.y, moved: n, holds: n }] }; },
      } as unknown as TurretAmmoOptions['hands'],
    });
    return { me, duty, home };
  });
  for (let m = 0; m < 60; m++) {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    s.raids = [...(s.raids ?? []), { ...corners[m % 4]!, n: 1, times: [st.ms] }].slice(-20);
    fs.writeFileSync(file, JSON.stringify(s));
    await agents[m % 4 === 3 ? 0 : (m % 4) + 1]!.duty(); // the hottest place is another one's corner
    st.ms = Math.max(st.ms, START + (m + 1) * MIN);
  }
  assert.equal(st.open, 0);
  for (const a of agents) assert.ok(d(a.me.pos, a.home) <= 40, JSON.stringify(a.me.pos));
  assert.equal(turrets.filter((t) => t.kind === P).length, 100);
});
