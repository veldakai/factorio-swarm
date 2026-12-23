// A reservation of losses lasts only as long as somebody is really at it (losses.ts, board.ts, rebuild.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, HUMAN_PREFIX } from '../../src/board.ts';
import { claimGroup, rebuildText, standsStill, type Loss } from '../../src/losses.ts';
import { rebuildTool } from '../../src/rebuild.ts';

const AT = { x: 1.5, y: 1.5, radius: 3 };
const loss = (x: number, extra: Partial<Loss> = {}): Loss => ({ name: 'small-electric-pole', kind: 'electric-pole', x, y: 1.5, tick: 1, at: 0, ...extra });

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holds-')), clock = { t: 1_000_000 };
  const board = new Board(dir, { now: () => clock.t });
  await board.losses('lead', (b) => { b.list.push(loss(0.5), loss(2.5)); });
  return {
    board, clock,
    list: () => board.losses('lead', (b) => b.list.map((l) => ({ ...l }))),
    holders: async () => (await board.losses('lead', (b) => b.list.map((l) => l.by))),
    stand: (agent: string, x: number) => board.standing(agent, { x, y: 1.5, alive: true }),
    end: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const hands = { nearby: async () => [], self: async () => ({ crafting: [] }), craft: async () => ({ ok: true }), looks: { combat: async () => ({ tick: 0, enemies: [], alerts: [] }), inventory: async () => ({ ok: true, value: [{ name: 'small-electric-pole', count: 9 }] }), changed: () => {} } } as never;
const nothing = { ok: false, reason: 'called off', placed: [], already: [], rotated: [], missing: {}, failed: [] };
const allBuilt = { ok: true, placed: [{ index: 0 }, { index: 1 }], already: [], rotated: [], missing: {}, failed: [] };
/** A build_plan that hangs until let go; counts the calls. */
function hanging() {
  let go = (_: unknown) => {}, calls = 0, began = () => {};
  const started = new Promise<void>((r) => { began = r; });
  const build = (() => { calls++; began(); return new Promise((r) => { go = r; }); }) as never;
  return { build, started, go: (v: unknown) => go(v), calls: () => calls };
}
const run = (board: Board, agent: string, build: unknown, signal?: AbortSignal, beat?: number) =>
  rebuildTool(board, agent, build as never, beat).run(hands, AT, signal ? { signal } as never : undefined) as Promise<{ ok: boolean; reason?: string }>;

test('a call that ends without building, or throws, leaves no reservation', async () => {
  for (const build of [async () => nothing, async () => { throw new Error('dead'); }]) {
    const s = await setup();
    await run(s.board, 'mira', build).catch(() => {});
    assert.deepEqual(await s.holders(), [undefined, undefined]);
    s.end();
  }
});

test('the case: mira is called off with nothing built and walks away; kit takes it at once', async () => {
  const s = await setup(), h = hanging(), stop = new AbortController();
  const mira = run(s.board, 'mira', h.build, stop.signal);
  await h.started;
  assert.deepEqual(await s.holders(), ['mira', 'mira']);
  stop.abort(); // an attack: build_plan has not come back yet
  await s.stand('mira', 300);
  assert.deepEqual(await s.holders(), [undefined, undefined]);
  assert.equal((await run(s.board, 'kit', async () => allBuilt)).ok, true);
  h.go(nothing);
  await mira;
  s.end();
});

test('a reservation ends when its holder has been there and is more than 60 tiles away', async () => {
  const s = await setup();
  await s.board.losses('mira', (b) => claimGroup({ ...b, now: b.now + 60_000 }, 'mira', { x: 200, y: 0 }));
  await s.board.losses('lead', (b) => { for (const l of b.list) l.byAt = s.clock.t; });
  await s.stand('mira', 200); // on the way there: still hers
  assert.deepEqual(await s.holders(), ['mira', 'mira']);
  await s.stand('mira', 30);
  await s.holders();
  await s.stand('mira', 62); // still within reach of the nearer pole
  assert.deepEqual(await s.holders(), ['mira', 'mira']);
  await s.stand('mira', 70);
  assert.deepEqual(await s.holders(), [undefined, undefined]);
  s.end();
});

test('a reservation nobody works on ends after 60 s, a running call keeps its own', async () => {
  const s = await setup();
  await s.board.losses('mira', (b) => { for (const l of b.list) l.by = 'mira'; });
  await s.holders();
  s.clock.t += 59_999;
  assert.deepEqual(await s.holders(), ['mira', 'mira']);
  s.clock.t += 1;
  assert.deepEqual(await s.holders(), [undefined, undefined]);
  const h = hanging(), call = run(s.board, 'mira', h.build, undefined, 5);
  await h.started;
  for (let i = 0; i < 3; i++) { s.clock.t += 40_000; await new Promise((r) => setTimeout(r, 40)); }
  assert.deepEqual(await s.holders(), ['mira', 'mira']);
  h.go(nothing);
  await call;
  s.end();
});

test('two agents on one place: one builds, the other is told who holds it, how long and what to do', async () => {
  const s = await setup(), h = hanging();
  const mira = run(s.board, 'mira', h.build);
  await h.started;
  s.clock.t += 12_000;
  const kit = await run(s.board, 'kit', h.build);
  assert.equal(h.calls(), 1);
  assert.match(kit.reason!, /mira has reserved 2 for 12 s.*call again.*order/);
  h.go(allBuilt);
  await mira;
  s.end();
});

test("an agent with a human's order for the place takes it over at once; one without an order does not", async () => {
  const s = await setup(), h = hanging();
  const mira = run(s.board, 'mira', h.build);
  await h.started;
  await s.board.addPlan(HUMAN_PREFIX + 'ana', 'NOW juno: mend the line at 200, 200');
  assert.equal((await run(s.board, 'juno', async () => allBuilt)).ok, false);
  await s.board.addPlan(HUMAN_PREFIX + 'ana', 'NOW kit: mend the line at 1, 1');
  assert.equal((await run(s.board, 'kit', async () => allBuilt)).ok, true);
  h.go(nothing);
  await mira;
  s.end();
});

test('the parts of a production line are offered before turrets, with what stands still for them', async () => {
  const s = await setup(), m = new Memory();
  m.remember('around', 'a', { entities: [{ name: 'assembling-machine-2', position: { x: 6.5, y: 6.5 }, recipe: 'automation-science-pack' }] }, { tick: 1, wall: 0 });
  const g = await s.board.losses('kit', (b) => {
    b.list = [{ name: 'gun-turret', kind: 'ammo-turret', x: 100.5, y: 0.5, tick: 1, at: b.now }, loss(40.5, { near: true }), { name: 'stone-wall', kind: 'wall', x: 60.5, y: 0.5, tick: 1, at: 0 }];
    return claimGroup({ ...b, now: b.now + 60_000 }, 'kit', { x: 100, y: 0 });
  });
  assert.equal(g![0]!.name, 'small-electric-pole');
  const near = [loss(2.5, { near: true })];
  assert.match(rebuildText(near, standsStill(near, m)), /assembling-machine-2 \(automation-science-pack\) at 6\.5, 6\.5 probably stands still/);
  assert.equal(standsStill(near, new Memory()), undefined);
  s.end();
});
