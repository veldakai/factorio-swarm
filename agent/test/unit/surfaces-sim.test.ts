// Half an hour with four agents on one board: raids on Nauvis and on Vulcanus at the same coordinates, one agent on Vulcanus (and five
// minutes aboard a platform). Counted: calls, jobs and shared places that belong to a surface the agent is not on. With the surfaces left
// out (as before) the same half hour gives many, so the count does measure it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Alert, Combat } from '../../../rig/src/combat.ts';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { teamChests } from '../../src/chests.ts';
import { attackWatch, standingOf } from '../../src/fight-tool.ts';
import { lossTracker } from '../../src/losses.ts';
import { Whereabouts } from '../../src/whereabouts.ts';
import { rngOf } from './sim.ts';

type Pos = { x: number; y: number };
type Raid = Pos & { surface: string; from: number; until: number; falls: number };
const SECONDS = 1800, NAMES = ['juno', 'kit', 'mira', 'nova'], WALK = 8;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

async function halfHour(seed: string, apart: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfaces-sim-')), clock = { t: 1_000_000_000, tick: 1_000_000 }, r = rngOf(seed);
  // a place on Nauvis has even numbers, one on Vulcanus odd ones: a text tells which it means
  const spot = (surface: string): Pos => { const odd = surface === 'nauvis' ? 0 : 1, n = () => 2 * Math.round((r() - 0.5) * 150) + odd; return { x: n(), y: n() }; };
  const raids: Raid[] = [];
  for (const surface of ['nauvis', 'vulcanus']) for (let t = 30; t < SECONDS - 120; t += 60 + Math.floor(r() * 90)) raids.push({ ...spot(surface), surface, from: t, until: t + 20 + Math.floor(r() * 60), falls: t + 5 + Math.floor(r() * 10) });
  const alerts: (Alert & { surface: string; kind: string; last: number })[] = [];
  const count = { wrong: 0, wrongJobs: 0, wrongPlaces: 0, home: 0, vulcanus: 0, aboard: 0, jobs: 0 };
  const agents = NAMES.map((n, i) => {
    const board = new Board(dir, { now: () => clock.t }), memory = new Memory(), pos = { x: i * 40 - 60, y: 0 }, me = { surface: 'nauvis', task: undefined as Raid | undefined };
    const where = new Whereabouts({ agent: n, board, memory });
    const combat = (): Combat => {
      const mine = alerts.filter((a) => a.surface === me.surface).map((a): Alert => ({ type: a.type, name: a.name, x: a.x, y: a.y, tick: a.tick }));
      const foes = raids.filter((a) => a.surface === me.surface && clock.t >= 0 && a.from <= T.now && T.now < a.until && dist(a, pos) <= 30);
      return { tick: clock.tick, position: { ...pos }, ...(apart ? { place: { surface: me.surface } } : {}), health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 100, loadedSlot: 1, selectedSlot: 1, spare: 50, armour: null, turrets: [], friends: [],
        enemies: foes.map((a) => ({ name: 'small-biter', kind: 'unit', count: 5, nearest: { x: a.x, y: a.y }, distance: dist(a, pos) })), alerts: mine };
    };
    const read = async (): Promise<LossRead> => ({ tick: clock.tick, position: { ...pos }, hot: [], places: [],
      lost: alerts.filter((a) => a.surface === me.surface && a.type === 'entity_destroyed').map((a): Lost => ({ name: a.name, kind: a.kind, x: a.x, y: a.y, tick: a.tick })) });
    const tracker = () => lossTracker({ board, agent: n, memory, read, now: () => clock.t });
    const a = { n, i, board, memory, pos, me, where, combat, watch: attackWatch(async () => combat(), memory, () => clock.t, { board, agent: n }), losses: tracker(),
      async go(surface: string, platform?: string) { me.surface = surface; me.task = undefined; if (apart) { where.now({ surface, ...(platform ? { platform } : {}) }); await where.settled; a.losses = tracker(); } } };
    return a;
  });
  const T = { now: 0 };
  const odd = (x: number) => Math.abs(Math.round(x)) % 2 === 1, elsewhere = (x: number, surface: string) => (surface === 'nauvis' ? odd(x) : surface === 'vulcanus' ? !odd(x) : true);
  try {
    for (; T.now < SECONDS; T.now++, clock.t += 1000, clock.tick += 60) {
      if (T.now === 10) await agents[3]!.go('platform-1', 'Lab');
      if (T.now === 310) await agents[3]!.go('vulcanus');
      for (const a of raids) {
        if (T.now >= a.from && T.now < a.until && (T.now - a.from) % 3 === 0) {
          const had = alerts.find((x) => x.type === 'entity_under_attack' && x.x === a.x && x.y === a.y);
          if (had) had.last = T.now; else alerts.push({ type: 'entity_under_attack', name: 'boiler', kind: 'boiler', x: a.x, y: a.y, tick: clock.tick, surface: a.surface, last: T.now });
        }
        if (T.now === a.falls) alerts.push({ type: 'entity_destroyed', name: 'boiler', kind: 'boiler', x: a.x, y: a.y, tick: clock.tick, surface: a.surface, last: T.now });
      }
      for (let i = alerts.length - 1; i >= 0; i--) if (T.now - alerts[i]!.last > (alerts[i]!.type === 'entity_destroyed' ? 28 : 9)) alerts.splice(i, 1);
      for (const a of agents) {
        const c = a.combat(), on = a.me.surface;
        if (T.now % 3 === 0) await a.board.standing(a.n, standingOf(c, !!a.me.task && c.enemies.length > 0));
        if (T.now % 3 === a.i % 3) {
          const line = await a.watch.line(), m = line && /at (-?\d+), (-?\d+)/.exec(line);
          if (m && elsewhere(Number(m[1]), on)) count.wrong++; // also one that only tells
          else if (m && !/ is over:/.test(line) && a.watch.place?.()) {
            count[on === 'nauvis' ? 'home' : 'vulcanus']++;
            a.me.task = raids.find((x) => x.surface === on && x.from <= T.now && dist(x, { x: Number(m[1]), y: Number(m[2]) }) < 1 && T.now < x.until);
          }
        }
        if (T.now % 30 === a.i) {
          if (a.where.aboard) { assert.equal(a.me.surface, 'platform-1'); count.aboard++; }
          a.memory.remember('at', `${Math.round(a.pos.x)},${T.now}`, { name: 'iron-chest', position: { x: 2 * T.now + (on === 'nauvis' ? 0 : 1), y: 0 }, contents: [{ name: 'coal', count: 5 }] }, { tick: clock.tick, wall: 0 });
          const chests = await teamChests(a.board, a.n, a.memory, clock.tick);
          count.wrongPlaces += chests.filter((x) => elsewhere(x.x, on === 'platform-1' ? 'vulcanus' : on)).length;
          await a.losses.scan();
          const job = on === 'platform-1' ? undefined : await a.losses.job();
          if (job) { count.jobs++; count.wrongJobs += (await a.board.losses(a.n, (b) => b.list.filter((l) => l.by === a.n && elsewhere(l.x, on)))).length; }
        }
        const t = a.me.task && T.now < a.me.task.until ? (a.me.task as Pos) : undefined, d = t ? dist(a.pos, t) : 0;
        if (t && d > 8) { a.pos.x += (t.x - a.pos.x) * Math.min(1, WALK / d); a.pos.y += (t.y - a.pos.y) * Math.min(1, WALK / d); }
      }
    }
    return count;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('four agents, one on Vulcanus: no call, no rebuilding job and no chest of another surface in half an hour', { timeout: 120_000 }, async (t) => {
  for (const seed of ['one', 'two']) {
    const c = await halfHour(seed, true);
    t.diagnostic(`${seed}: ${JSON.stringify(c)}`);
    assert.deepEqual([c.wrong, c.wrongJobs, c.wrongPlaces], [0, 0, 0], JSON.stringify(c));
    assert.ok(c.home > 5 && c.vulcanus > 5 && c.jobs > 5 && c.aboard > 5, JSON.stringify(c));
  }
  const before = await halfHour('one', false);
  t.diagnostic(`as before: ${JSON.stringify(before)}`);
  assert.ok(before.wrong + before.wrongJobs + before.wrongPlaces > 0, JSON.stringify(before));
});
