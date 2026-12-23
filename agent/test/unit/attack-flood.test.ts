// Many attacks at once: a look costs little, and a place written off is said once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, SAID_MS, ATTACK_TTL_MS, type AttackPlace } from '../../src/board.ts';

const HIT = 'entity_under_attack' as const, DEAD = 'entity_destroyed' as const;
const AGENTS = ['juno', 'mira', 'pax'];
const me = { x: -300, y: -300, alive: true, armed: true, enemies: 20 };
const centre = (i: number) => ({ x: (i % 5) * 60, y: Math.floor(i / 5) * 60 });
const NAMES = ['transport-belt', 'electric-mining-drill', 'stone-furnace', 'gun-turret'];
const standing = (i: number) => Array.from({ length: 200 }, (_, k) => ({ name: NAMES[k % 4]!, x: centre(i).x + (k % 20) - 10, y: centre(i).y + Math.floor(k / 20) - 5 }));

async function withBoard(state: object, f: (b: Board, clock: { t: number }, dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flood-'));
  const clock = { t: 1_000_000 };
  fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ seq: 0, tasks: [], claims: [], messages: [], agents: [], requests: [], ...state }));
  try { await f(new Board(dir, { now: () => clock.t }), clock, dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('20 attacks, 300 losses, 200 stands each, 100 alerts: a look stays cheap', async () => {
  const losses = Array.from({ length: 300 }, (_, i) => ({ name: NAMES[i % 4]!, x: centre(i % 20).x + (i % 9), y: centre(i % 20).y + 8, at: 999_000, tick: 1 }));
  const turrets = Array.from({ length: 200 }, (_, i) => ({ x: centre(i % 20).x - 8, y: centre(i % 20).y + (i % 10), ammo: 10, tick: 1, at: 999_000 }));
  await withBoard({ losses, turrets }, async (b) => {
    const alerts = (tick: number) => Array.from({ length: 100 }, (_, i): AttackPlace & { type: typeof HIT | typeof DEAD } => (
      { x: centre(i % 20).x + (i % 7), y: centre(i % 20).y, name: 'gun-turret', tick, type: i % 4 ? HIT : DEAD, stands: standing(i % 20) }));
    await b.attackLook('juno', alerts(1), me);
    const from = process.cpuUsage();
    for (let look = 2; look <= 4; look++) assert.equal((await b.attackLook('juno', alerts(look), me)).verdicts.length, 100);
    const used = process.cpuUsage(from), ms = (used.user + used.system) / 1000 / 3;
    assert.ok(ms < 500, `${Math.round(ms)} ms of CPU per look`); // about 60 alone; generous for a loaded machine
  });
});

test('a place written off is said once in 10 minutes, though its kept neighbour clears the entry each time', async () => {
  await withBoard({}, async (b, clock, dir) => {
    const bare = { x: 0, y: 0 }, kept = { x: 41, y: 0 };
    const belts = [{ name: 'transport-belt', x: 2, y: 2 }];
    const drill = [{ name: 'electric-mining-drill', x: 20, y: 0 }]; // 20 tiles from both
    const said = () => (JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).messages as { text: string }[]).filter((m) => m.text.startsWith('Nothing of ours works')).length;
    const wave = async (tick: number) => {
      for (const agent of AGENTS) await b.attackLook(agent, [
        { ...bare, name: 'transport-belt', tick, type: HIT, stands: belts },
        { ...kept, name: 'electric-mining-drill', tick, type: HIT, stands: drill },
      ], me);
    };
    // the neighbour is not under attack yet: the bare place is said
    await b.attackLook('juno', [{ ...bare, name: 'transport-belt', tick: 1, type: HIT, stands: belts }], me);
    assert.equal(said(), 1);
    for (let i = 2; i <= 20; i++) { await wave(i); clock.t += 1000; }
    assert.equal(said(), 1);
    clock.t += ATTACK_TTL_MS;
    await b.attackLook('juno', [{ ...bare, name: 'transport-belt', tick: 100, type: HIT, stands: belts }], me);
    assert.equal(said(), 1);
  });
  assert.equal(SAID_MS, 10 * 60_000);
});

test('a kept place beside a bare one: the bare one is not said at all', async () => {
  await withBoard({}, async (b, _clock, dir) => {
    await b.attackLook('juno', [
      { x: 41, y: 0, name: 'electric-mining-drill', tick: 1, type: HIT, stands: [{ name: 'electric-mining-drill', x: 41, y: 0 }] },
      { x: 0, y: 0, name: 'transport-belt', tick: 1, type: HIT, stands: [{ name: 'transport-belt', x: 1, y: 1 }] },
      { x: 24, y: 0, name: 'electric-mining-drill', tick: 1, type: HIT },
    ], me);
    assert.equal((JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).messages as unknown[]).length, 0);
  });
});
