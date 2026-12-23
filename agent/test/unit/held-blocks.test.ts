// A loaded turret block holds its place: nobody is pulled off work from far away, and the usual rule returns when it does not hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, HELD_AMMO, HELD_CALL_TILES, HELD_ENDS_MS, HELD_FRESH_MS, HELD_PAUSE_MS, HELD_TURRETS, OVER_MS, type AlertKind } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { ToolRegistry, type Hands } from '../../src/tools.ts';
import { Memory } from '../../../rig/src/memory.ts';

const HIT = 'entity_under_attack';
const at = (x: number) => ({ x, y: 0, alive: true, armed: true });

/** A block at the lab at 0,0 (a core place): n turrets of ammo magazines; juno stands x tiles off. */
async function block(n: number, x: number, run: (b: Board, clock: { t: number }, hit: (name?: string, kind?: AlertKind) => ReturnType<Board['answerAttack']>, tick: () => number) => Promise<void>, ammo = HELD_AMMO) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-'));
  const clock = { t: 1_000_000 };
  try {
    const b = new Board(dir, { now: () => clock.t });
    const tick = () => Math.round((clock.t - 1_000_000) * 0.06);
    await b.turretLooks('kit', Array.from({ length: n }, (_, i) => ({ x: 2 * (i % 4), y: 3 + 2 * Math.floor(i / 4), ammo, tick: 0 })));
    await b.standing('juno', at(x));
    const hit = (name = 'lab', kind: AlertKind = HIT) => b.answerAttack('juno', { x: 0, y: 0, name, tick: tick() }, kind, at(x));
    await run(b, clock, hit, tick);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('rule 1: held needs HELD_TURRETS turrets, HELD_AMMO magazines in each, looked at within HELD_FRESH_MS', async () => {
  await block(HELD_TURRETS, 100, async (_b, clock, hit) => {
    clock.t += HELD_FRESH_MS;
    assert.equal((await hit()).nobody, 'held');
  });
  await block(HELD_TURRETS - 1, 100, async (_b, _c, hit) => assert.equal((await hit()).by, 'juno'));
  await block(HELD_TURRETS, 100, async (_b, _c, hit) => assert.equal((await hit()).by, 'juno'), HELD_AMMO - 1);
  await block(HELD_TURRETS, 100, async (_b, clock, hit) => { clock.t += HELD_FRESH_MS + 1; assert.equal((await hit()).by, 'juno'); });
});

test('rule 2: only an agent within HELD_CALL_TILES is called, however large the wave; else nobody, and nothing is interrupted', async () => {
  await block(12, HELD_CALL_TILES, async (_b, _c, hit) => { const v = await hit(); assert.deepEqual([v.by, v.call], ['juno', true]); });
  await block(12, HELD_CALL_TILES + 1, async (b, clock, hit, tick) => {
    await b.standing('mira', { ...at(3), alive: false });
    const v = await b.answerAttack('juno', { x: 0, y: 0, name: 'lab', tick: tick() }, HIT, { ...at(HELD_CALL_TILES + 1), enemies: 150 });
    assert.deepEqual([v.by, v.call, v.nobody, v.large], ['', false, 'held', undefined]);
    clock.t += 5000;
    assert.deepEqual((await b.attackCalls('juno', at(HELD_CALL_TILES + 1))), []);
    assert.equal((await hit()).call, false);
  });
});

test('rule 3: a turret destroyed ends the hold at once, and the core place gets its defender', () => block(12, 200, async (b, _c, hit, tick) => {
  assert.equal((await hit()).nobody, 'held');
  const v = await b.answerAttack('juno', { x: 2, y: 3, name: 'gun-turret', tick: tick() + 1 }, 'entity_destroyed', at(200));
  assert.deepEqual([v.by, v.call], ['juno', true]);
}));

test('rule 3: damage still coming HELD_ENDS_MS after the first ends the hold', () => block(12, 200, async (_b, clock, hit) => {
  await hit();
  for (let t = 5000; t < HELD_ENDS_MS; t += 5000) { clock.t += 5000; assert.equal((await hit()).nobody, 'held', `after ${t} ms`); }
  clock.t += 5000;
  const v = await hit();
  assert.deepEqual([v.by, v.call], ['juno', true]);
}));

test('rule 3: a machine hit away from the block is not held', () => block(12, 200, async (b, _c, _hit, tick) => {
  const v = await b.answerAttack('juno', { x: 0, y: -30, name: 'lab', tick: tick() }, HIT, at(100));
  assert.equal(v.by, 'juno');
}));

test('rule 4: after the attack one agent is offered the refill, busy and far as it may be', () => block(12, 200, async (b, clock, hit) => {
  await b.post('smelt');
  await b.claimTask((await b.allTasks('juno'))[0]!.id, 'juno');
  await hit();
  clock.t += OVER_MS;
  const calls = await b.attackCalls('juno', at(200));
  assert.deepEqual(calls.map((c) => [c.verdict.tidy, c.verdict.call]), [[true, false]]);
}));

test('pauses under HELD_PAUSE_MS do not start the HELD_ENDS_MS again; a pause that long does', () => block(12, 200, async (_b, clock, hit) => {
  const called: number[] = [];
  for (let t = 0; t < 400_000; t += 12_000) { if ((await hit()).by) called.push(t); clock.t += 12_000; }
  assert.equal(called[0], HELD_ENDS_MS); // the usual rule from then on: the core place gets its defender
  clock.t += HELD_PAUSE_MS - 12_000;
  assert.equal((await hit()).nobody, 'held');
}));

test('a destroyed turret leaves the count; a rebuilt one counts only when seen or filled with HELD_AMMO', () => block(12, 200, async (b, clock, hit, tick) => {
  const spots = Array.from({ length: 10 }, (_, i) => ({ x: 2 * (i % 4), y: 3 + 2 * Math.floor(i / 4) }));
  clock.t += 1000;
  for (const p of spots) await b.answerAttack('juno', { ...p, name: 'gun-turret', tick: tick() }, 'entity_destroyed', at(200));
  // an older look does not bring one back
  assert.equal((await b.turretLooks('mira', spots.map((p) => ({ ...p, ammo: HELD_AMMO, tick: 1 })))).length, 2);
  // whether the block holds the next wave (a strong place that is no full block is another rule, so the attack's record is read)
  const wave = async () => { clock.t += HELD_PAUSE_MS; await hit(); return !!JSON.parse(fs.readFileSync(path.join((b as unknown as { dir: string }).dir, 'board.json'), 'utf8')).attacks.at(-1).holding; };
  assert.equal(await wave(), false);
  await b.turretLooks('kit', spots.map((p) => ({ ...p, ammo: HELD_AMMO - 1, tick: tick(), filled: true })));
  assert.equal(await wave(), false);
  await b.turretLooks('kit', spots.map((p) => ({ ...p, ammo: HELD_AMMO, tick: tick() })));
  assert.equal(await wave(), true);
}));

test('insert_into with also notes every turret it filled on the board, in one write, and so does a look', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-'));
  try {
    const b = new Board(dir);
    const writes: number[] = [], real = b.turretLooks.bind(b);
    b.turretLooks = (agent, facts) => { if (facts.length) writes.push(facts.length); return real(agent, facts); };
    const memory = new Memory();
    const h = { looks: { memory }, self: async () => ({ tick: 500 }) } as unknown as Hands;
    const turrets = [0, 2, 4].map((x) => ({ x, y: 0, moved: HELD_AMMO }));
    const none = { type: 'object' as const, properties: {}, required: [], additionalProperties: false as const };
    const reg = new ToolRegistry().add(
      { name: 'insert_into', description: '', input_schema: none, async run() { return { ok: true, moved: 3 * HELD_AMMO, turrets }; } },
      { name: 'look_at', description: '', input_schema: none, async run() {
        memory.remember('at', 'gun-turret@8,0', { name: 'gun-turret', position: { x: 8, y: 0 }, ammo: [{ name: 'firearm-magazine', count: 7 }] }, { tick: 600, wall: 0 });
        return { ok: true };
      } });
    const tools = withBoard(reg, b, 'kit').tools;
    await tools.get('insert_into')!.run(h, { name: 'gun-turret', x: 0, y: 0, item: 'firearm-magazine', count: HELD_AMMO, also: ['2,0', '4,0'] });
    await tools.get('look_at')!.run(h, {});
    await tools.get('look_at')!.run(h, {}); // the same look again is nothing new
    assert.deepEqual(writes, [3, 1]);
    assert.deepEqual((await real('juno', [])).map((t) => [t.x, t.ammo]), [[0, HELD_AMMO], [2, HELD_AMMO], [4, HELD_AMMO], [8, 7]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rule 3: a destroyed turret noted empty and never loaded neither ends the hold nor breaks the base', () => block(12, 200, async (b, _c, hit, tick) => {
  await b.turretLooks('kit', [{ x: 20, y: 3, ammo: 0, tick: 0 }, { x: 24, y: 3, ammo: 0, tick: 0 }]);
  await hit();
  for (const x of [20, 24]) {
    const v = await b.answerAttack('juno', { x, y: 3, name: 'gun-turret', tick: tick() + 1 }, 'entity_destroyed', at(200));
    assert.deepEqual([v.by, v.call, v.nobody, v.large], ['', false, 'held', undefined]);
  }
}));

test('rule 3: a destroyed turret that was never noted ends the hold', () => block(12, 200, async (b, _c, hit, tick) => {
  await hit();
  const v = await b.answerAttack('juno', { x: 20, y: 3, name: 'gun-turret', tick: tick() + 1 }, 'entity_destroyed', at(200));
  assert.deepEqual([v.by, v.call], ['juno', true]);
}));

test('rule 3: a turret of the block that runs dry and is then destroyed ends the hold at once', () => block(12, 200, async (b, clock, hit, tick) => {
  await hit();
  clock.t += 1000;
  await b.turretLooks('kit', [{ x: 2, y: 3, ammo: 0, tick: tick() }]);
  await b.turretLooks('kit', [{ x: 2, y: 3, ammo: 0, tick: tick() + 1 }]); // seen dry twice: still a turret that had been loaded
  assert.equal((await hit()).nobody, 'held');
  const v = await b.answerAttack('juno', { x: 2, y: 3, name: 'gun-turret', tick: tick() + 2 }, 'entity_destroyed', at(200));
  assert.deepEqual([v.by, v.call], ['juno', true]);
}));
