// A loss reservation is renewed while its holder comes nearer or prepares, is only the holder's to end, and old turrets are not starved.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { claimGroup, noteRefusals, prepared, AGED_MS, HOLD_MAX_MS, QUIET_MS, type Loss } from '../../src/losses.ts';
import { rebuildTool } from '../../src/rebuild.ts';
import { ToolRegistry, type Tool } from '../../src/tools.ts';

const pole = (x: number, extra: Partial<Loss> = {}): Loss => ({ name: 'small-electric-pole', kind: 'electric-pole', x, y: 1.5, tick: 1, at: 0, ...extra });
const turret = (x: number, extra: Partial<Loss> = {}): Loss => ({ name: 'gun-turret', kind: 'ammo-turret', x, y: 1, tick: 1, at: 0, ...extra });

async function setup(losses: Loss[] = [pole(0.5), pole(2.5)]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renew-')), clock = { t: 10_000_000 };
  const board = new Board(dir, { now: () => clock.t });
  await board.losses('lead', (b) => { b.list.push(...losses); });
  return {
    board, clock,
    holders: () => board.losses('lead', (b) => b.list.map((l) => l.by)),
    stand: (agent: string, x: number) => board.standing(agent, { x, y: 1.5, alive: true }),
    take: (agent: string, x: number) => board.losses(agent, (b) => claimGroup(b, agent, { x, y: 1.5 })),
    end: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('a holder coming nearer keeps the reservation, up to the bound; one who does not loses it', async () => {
  const s = await setup();
  await s.stand('mira', 500);
  await s.take('mira', 500);
  let x = 500;
  for (let t = 40_000; t < HOLD_MAX_MS; t += 40_000) {
    s.clock.t += 40_000;
    await s.stand('mira', (x -= 50));
    assert.deepEqual(await s.holders(), ['mira', 'mira'], `at ${t} ms`);
  }
  s.clock.t += 40_000;
  await s.stand('mira', (x -= 50));
  assert.deepEqual(await s.holders(), [undefined, undefined], 'the bound');
  await s.take('mira', x);
  await s.holders();
  s.clock.t += 60_000;
  await s.stand('mira', x + 1);
  assert.deepEqual(await s.holders(), [undefined, undefined], 'no nearer');
  s.end();
});

test('fetching and crafting keep the reservation, also far away', async () => {
  const s = await setup();
  await s.stand('mira', 30);
  await s.take('mira', 30);
  await s.holders();
  const reg = new ToolRegistry();
  for (const name of ['craft', 'wait']) reg.add({ name, description: '', input_schema: { type: 'object' }, effect: 'global', run: async () => ({ ok: true }) } as unknown as Tool);
  const tools = guardTools(reg, s.board, 'mira');
  for (const name of ['craft', 'wait', 'wait']) {
    s.clock.t += 50_000;
    await tools.get(name)!.run({} as never, {});
  }
  await s.stand('mira', 300);
  assert.deepEqual(await s.holders(), ['mira', 'mira']);
  s.clock.t += 60_000;
  assert.deepEqual(await s.holders(), [undefined, undefined]);
  s.end();
});

test('the refusals of a replaced call leave the new holder alone', async () => {
  for (const reason of ['no path', 'the game does not allow it there']) {
    const s = await setup();
    await s.take('kit', 0);
    await s.board.losses('mira', (b) => noteRefusals(b, 'mira', b.list.map((loss) => ({ loss: { ...loss }, reason }))));
    assert.deepEqual(await s.holders(), ['kit', 'kit'], reason);
    s.end();
  }
});

test('the end of a replaced call leaves the new holder alone', async () => {
  const s = await setup();
  let go = () => {}, began = () => {};
  const started = new Promise<void>((r) => { began = r; });
  const build = (async () => { began(); await new Promise<void>((r) => { go = r; }); return { ok: false, reason: 'no path', placed: [], already: [], rotated: [], missing: {}, failed: [{ index: 0, name: 'small-electric-pole', position: { x: 0.5, y: 1.5 }, reason: 'no path' }] }; }) as never;
  const h = { nearby: async () => [], self: async () => ({ crafting: [] }), craft: async () => ({ ok: true }), looks: { combat: async () => ({ tick: 0, enemies: [], alerts: [] }), inventory: async () => ({ ok: true, value: [{ name: 'small-electric-pole', count: 9 }] }), changed: () => {} } } as never;
  const call = rebuildTool(s.board, 'mira', build).run(h, { x: 1.5, y: 1.5, radius: 3 });
  await started;
  await s.board.losses('kit', (b) => { for (const l of b.list) { l.by = 'kit'; l.byAt = l.since = b.now; } });
  go();
  await call;
  assert.deepEqual(await s.holders(), ['kit', 'kit']);
  s.end();
});

test('a turret open for 3 minutes ranks with the lines and before nearer new ones', async () => {
  for (const [age, first] of [[AGED_MS - 1, 'small-electric-pole'], [AGED_MS, 'gun-turret']] as const) {
    const s = await setup([]);
    await s.board.losses('lead', (b) => { b.list.push(turret(200, { at: b.now - age }), pole(2.5, { near: true, at: b.now - QUIET_MS })); b.turrets.push({ x: 205, y: 1, ammo: 0, at: 0 } as never); });
    assert.equal((await s.take('kit', 0))![0]!.name, first, String(age));
    s.end();
  }
});

test('a defence line that lost more than half of its turrets ranks first', async () => {
  for (const [standing, first] of [[2, 'small-electric-pole'], [1, 'gun-turret']] as const) {
    const s = await setup([]);
    const g = await s.board.losses('kit', (b) => {
      b.list = [turret(100, { at: b.now - QUIET_MS }), turret(103, { at: b.now - QUIET_MS }), pole(2.5, { near: true, at: b.now - QUIET_MS })];
      const notes = [106, 109].slice(0, standing).map((x) => ({ x, y: 1, ammo: 5, at: 0 }));
      return claimGroup({ ...b, turrets: notes as never }, 'kit', { x: 0, y: 0 });
    });
    assert.equal(g![0]!.name, first, String(standing));
    s.end();
  }
});

test('three agents and random attacks: nothing is held by an idle agent, built twice, or given to two', async () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const names = ['mira', 'kit', 'juno'];
  let built = 0, jobs = 0;
  for (let game = 0; game < 4; game++) {
    const s = await setup([]);
    const agents = names.map((name) => ({ name, x: rnd(400), job: [] as string[], since: 0, progress: 0, away: false }));
    const done = new Set<string>();
    let spot = 0;
    for (let step = 0; step < 150; step++) {
      s.clock.t += 10_000;
      if (rnd(6) === 0) await s.board.losses('lead', (b) => { const x = 20 * spot++ + 0.5; b.list.push(pole(x % 400, { y: 1.5 + 20 * Math.floor(x / 400), at: b.now }), ); });
      for (const a of agents) {
        const list = await s.board.losses('lead', (b) => b.list.map((l) => ({ ...l })));
        const mine = list.filter((l) => a.job.includes(`${l.x},${l.y}`) && !l.done);
        if (!mine.length) a.job = [];
        if (rnd(12) === 0) a.away = !a.away; // called to an attack, or back
        if (a.away) { a.job = []; a.x += 30; await s.stand(a.name, a.x); continue; }
        if (!a.job.length) {
          await s.stand(a.name, a.x);
          const g = await s.take(a.name, a.x);
          if (!g) continue;
          jobs++;
          Object.assign(a, { job: g.map((l) => `${l.x},${l.y}`), since: s.clock.t, progress: s.clock.t });
          for (const o of agents) if (o !== a && !o.away && s.clock.t - o.progress < 60_000 && s.clock.t - o.since < HOLD_MAX_MS) assert.ok(!o.job.some((k) => a.job.includes(k)), `game ${game} step ${step}: ${a.name} sent to ${o.name}'s job`);
          continue;
        }
        const gap = mine[0]!.x - a.x;
        if (Math.abs(gap) > 5 && rnd(3) > 0) { a.x += Math.sign(gap) * Math.min(Math.abs(gap), 40); a.progress = s.clock.t; }
        else if (rnd(2)) { await s.board.losses(a.name, (b) => prepared(b.list, a.name, b.now)); a.progress = s.clock.t; }
        await s.stand(a.name, a.x);
        if (Math.abs(mine[0]!.x - a.x) <= 5 && rnd(2)) {
          await s.board.losses(a.name, (b) => { for (const l of b.list) if (l.by === a.name && !l.done) { const k = `${l.x},${l.y}`; assert.ok(!done.has(k), `${k} built twice`); done.add(k); built++; l.done = true; } });
          a.job = [];
        }
      }
      for (const l of await s.board.losses('lead', (b) => b.list.map((l) => ({ ...l })))) {
        if (!l.by || l.done) continue;
        const a = agents.find((x) => x.name === l.by)!;
        const near = Math.abs(a.x - l.x) <= 60;
        assert.ok(near || s.clock.t - a.progress < 60_000, `game ${game} step ${step}: ${l.by} holds ${l.x} idle and away`);
        assert.ok(s.clock.t - l.since! < HOLD_MAX_MS, 'held past the bound');
      }
    }
    s.end();
  }
  assert.ok(built > 20 && jobs > 20, `${built} built, ${jobs} jobs`);
});
