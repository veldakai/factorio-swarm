// Once laser turrets are researched, a lost gun turret is written off where lasers cover it and else comes back as a laser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { lossTracker, QUIET_MS } from '../../src/losses.ts';
import { sortOut } from '../../src/losses-nests.ts';
import { rebuildTool } from '../../src/rebuild.ts';

const researched = (): Memory => {
  const m = new Memory();
  m.remember('technologies', 'me', { researched: ['laser-turret'] }, { tick: 0, wall: 0 });
  return m;
};

async function setup(o: { memory?: Memory; lasers?: { x: number; y: number; power: boolean }[]; inserter?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasers-')), clock = { t: 1_000_000 };
  const board = new Board(dir, { now: () => clock.t });
  const memory = o.memory ?? researched();
  if (o.lasers) await board.laserLooks('mira', o.lasers.map((l) => ({ ...l, tick: 900 })));
  const lost: Lost[] = [{ name: 'gun-turret', x: 10, y: 10, kind: 'ammo-turret', tick: 500 }, ...(o.inserter ? [{ name: 'inserter', x: 11.5, y: 10.5, kind: 'inserter', tick: 500, direction: 12 }] : [])];
  const read = async (): Promise<LossRead> => ({ tick: 1000, position: { x: 0, y: 0 }, lost, hot: [], places: [] });
  const unghosted: { x: number; y: number }[] = [];
  const supplied: { turrets: number }[] = [];
  const tracker = lossTracker({ board, agent: 'mira', memory, read, now: () => clock.t,
    unghost: async (s) => { unghosted.push(...s); return true; }, supply: async (n) => { supplied.push(n); return undefined; } });
  await tracker.scan();
  clock.t += QUIET_MS + 1;
  return { board, memory, clock, tracker, unghosted, supplied, list: () => board.losses('mira', (b) => b.list), end: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** A call of rebuild_losses with fake hands: what it asked build_plan to build and whose ghosts it took away. */
async function rebuild(s: Awaited<ReturnType<typeof setup>>, o: { bag?: Record<string, number>; poles?: { name: string; x: number; y: number }[] } = {}) {
  const built: { name: string; x: number; y: number }[] = [], dropped: { x: number; y: number }[] = [], order: string[] = [];
  const h = { self: async () => ({ crafting: [], tick: 1000, position: { x: 0, y: 0 } }), craft: async () => ({ ok: true }),
    nearby: async (_r: number, q: { types: string[] }) => (q.types[0] === 'electric-pole' ? (o.poles ?? []).map((p) => ({ name: p.name, position: p })) : []),
    looks: { memory: s.memory, combat: async () => ({ tick: 10_000, position: { x: 0, y: 0 }, enemies: [], alerts: [] }), changed: () => {},
      inventory: async () => ({ ok: true, value: Object.entries(o.bag ?? {}).map(([name, count]) => ({ name, count })) }) } };
  const build = async (_h: unknown, a: { entities: typeof built }) => { order.push('build'); built.push(...a.entities); return { ok: true, placed: a.entities.map((_, index) => ({ index })), already: [], rotated: [], missing: {}, failed: [] }; };
  const tool = rebuildTool(s.board, 'mira', build as never, 10_000, async (_h, spots) => { order.push('ghost'); dropped.push(...spots); return true; });
  const result = await tool.run(h as never, { x: 10, y: 10, radius: 5 }) as Record<string, unknown> & { ok: boolean };
  return { result, built, dropped, order };
}

const COVER = [{ x: 20, y: 10, power: true }, { x: 10, y: 28, power: true }];
const POLE = [{ name: 'small-electric-pole', x: 11.5, y: 10.5 }];

test('1: a place two powered lasers cover within 18 tiles is written off and its ghost taken away', async () => {
  const s = await setup({ lasers: COVER });
  assert.match((await s.list())[0]!.closed!, /written off/);
  assert.equal(await s.tracker.job(), undefined);
  assert.deepEqual(s.unghosted, [{ x: 10, y: 10 }]);
  s.end();
});

test('1: one laser, an unpowered one or one 18.5 tiles off does not cover', async () => {
  for (const lasers of [[COVER[0]!], [COVER[0]!, { x: 10, y: 28, power: false }], [COVER[0]!, { x: 10, y: 28.5, power: true }]]) {
    const s = await setup({ lasers });
    assert.ok(!(await s.list())[0]!.done);
    s.end();
  }
});

test('2: else a laser turret goes up there, its ghost first, and nothing is fetched for a gun turret', async () => {
  const s = await setup();
  const text = await s.tracker.job();
  assert.deepEqual(s.supplied, []);
  assert.doesNotMatch(text!, /gun turrets and magazines|Load 10 magazines into each/);
  const r = await rebuild(s, { bag: { 'laser-turret': 1 }, poles: POLE });
  assert.deepEqual(r.built, [{ name: 'laser-turret', x: 10, y: 10 }]);
  assert.deepEqual(r.order, ['ghost', 'build']);
  assert.equal(r.result.lasers_missing, undefined);
  assert.ok((await s.list())[0]!.done);
  s.end();
});

test('2: a pole within wire reach gets one small pole set beside the laser', async () => {
  const s = await setup();
  const r = await rebuild(s, { bag: { 'laser-turret': 1, 'small-electric-pole': 1 }, poles: [{ name: 'small-electric-pole', x: 18.5, y: 10.5 }] });
  assert.deepEqual(r.built.map((e) => e.name), ['laser-turret', 'small-electric-pole']);
  s.end();
});

test('3: without lasers or without power the gun turret comes back and the text names what is missing', async () => {
  for (const [o, why] of [[{ poles: POLE }, /lasers for 1 .*make laser turrets/], [{ bag: { 'laser-turret': 1 } }, /power for 1 .*run a pole line/]] as const) {
    const s = await setup();
    const r = await rebuild(s, o);
    assert.deepEqual(r.built.map((e) => e.name), ['gun-turret']);
    assert.match(String(r.result.lasers_missing), why);
    assert.match(String(r.result.lasers_missing), /load 10 magazines/);
    s.end();
  }
});

test('4: a turret an inserter feeds, or one of an assault, is no case for lasers', async () => {
  const fed = await setup({ inserter: true, lasers: COVER });
  assert.ok((await fed.list()).every((l) => !l.done));
  const r = await rebuild(fed, { bag: { 'laser-turret': 1, 'gun-turret': 1, inserter: 1 }, poles: POLE });
  assert.ok(r.built.some((e) => e.name === 'gun-turret') && !r.built.some((e) => e.name === 'laser-turret'));
  fed.end();
  const assault = await setup({ lasers: COVER });
  await assault.board.assaultTurret('mira', { x: 10, y: 10 });
  await assault.board.losses('mira', (b) => { b.list[0]!.done = false; delete b.list[0]!.closed; });
  const a = await rebuild(assault, { bag: { 'laser-turret': 1, 'gun-turret': 1 }, poles: POLE });
  assert.equal(a.result.written_off, undefined);
  assert.ok(!a.built.some((e) => e.name === 'laser-turret'));
  assault.end();
});

test('5: job and next-step texts name laser turrets once researched, and only then', async () => {
  for (const [memory, laser] of [[researched(), true], [new Memory(), false]] as const) {
    const s = await setup({ memory });
    const text = (await s.tracker.job())!;
    assert.equal(/Take laser turrets/.test(text), laser);
    assert.equal(/Take gun turrets and magazines/.test(text), !laser);
    const next = await s.board.losses('mira', (b) => sortOut(b, 'mira', [{ ...b.list[0]!, leave: { why: 'lost', x: 10, y: 10, what: 'w' } } as never], [], undefined, false, laser).left!);
    assert.match(next, laser ? /put a laser turret with power/ : /put a loaded gun turret/);
    s.end();
  }
});

test('6: without the research nothing changes, and a teammate\'s reservation still stands', async () => {
  const s = await setup({ memory: new Memory(), lasers: COVER });
  assert.ok(!(await s.list())[0]!.done);
  const r = await rebuild(s, { bag: { 'laser-turret': 1, 'gun-turret': 1 }, poles: POLE });
  assert.deepEqual(r.built.map((e) => e.name), ['gun-turret']);
  s.end();
  const held = await setup();
  await held.board.losses('kit', (b) => { Object.assign(b.list[0]!, { by: 'kit', since: b.now, byAt: b.now }); });
  const h = await rebuild(held, { bag: { 'laser-turret': 1 }, poles: POLE });
  assert.deepEqual([h.result.ok, h.built.length, h.dropped.length], [false, 0, 0]);
  held.end();
});
