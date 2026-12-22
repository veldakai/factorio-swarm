// Live: a killed character. The primitive layer reports dead with the countdown, waits, is ready again after the respawn with nothing
// held and an empty bag; the corpse is emptied by the gestures of a player (walk there, mine it) and the server's bag shows the items back;
// the death watch (agent/src/death.ts) finds the death, waits, writes the fact and says one line. The kill is the operator's fixture (RCON).
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, close } from './fixture.ts';
import { makeDeathWatch, deathLine, DEATH_KIND, type DeathFact } from '../../../agent/src/death.ts';
import { Memory } from '../../src/memory.ts';

const ctx = await connect();
const { p, truth } = ctx;
after(async () => { await p.releaseAll().catch(() => {}); p.close(); ctx.rcon.close(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bagTruth = (): Promise<Record<string, number>> => truth(`local c = {} for _, s in pairs(P.get_main_inventory().get_contents()) do c[s.name] = (c[s.name] or 0) + s.count end return c`);

/** Clears old corpses, stands the character at a free spot with a known bag, then kills it. Returns the place of death. */
async function setUpAndKill(): Promise<{ x: number; y: number }> {
  const at = await truth(`
    for _, e in ipairs(P.surface.find_entities_filtered{name = 'character-corpse'}) do e.destroy() end
    P.opened = nil P.clear_cursor() P.get_main_inventory().clear()
    local at = P.surface.find_non_colliding_position('character', {20, 20}, 40, 1)
    P.teleport(at)
    P.get_main_inventory().insert{name = 'iron-plate', count = 50} P.get_main_inventory().insert{name = 'coal', count = 20}
    return at`);
  await sleep(1500);
  await truth('P.character.die() return true');
  await sleep(400);
  return at;
}
async function untilAlive(timeoutMs = 30_000): Promise<number> {
  const t0 = Date.now();
  while (!(await p.life()).alive) { if (Date.now() - t0 > timeoutMs) throw new Error('no respawn'); await sleep(300); }
  return Date.now() - t0;
}

test('dead: the primitives say so with the countdown, the corpse shows, the respawn comes, ready settles with an empty bag', { timeout: 120_000 }, async () => {
  const at = await setUpAndKill();
  const l = await p.life(true);
  assert.equal(l.alive, false);
  assert.ok(l.respawnTicks! > 0 && l.respawnTicks! <= 600, `countdown ${l.respawnTicks}`);
  assert.ok(close(l.corpses[0]!.position, at, 1.5), 'the corpse lies where the player died');
  await assert.rejects(p.tap('e'), /^Error: you are dead: respawning in \d+ s$/);
  const r = await p.mine({ name: 'iron-ore', position: { x: 0, y: 0 } });
  assert.match((r as any).reason, /^you are dead: respawning in \d+ s$/);
  await untilAlive();
  const up = await p.ready(30_000);
  assert.ok(up.ok, up.ok ? '' : up.reason);
  const me = await p.self();
  assert.equal(me.opened, 'none');
  assert.equal(me.cursor, null);
  assert.deepEqual(await bagTruth(), {});
});

test('the corpse is emptied by walking there and mining it: the server shows the items back in the bag', { timeout: 120_000 }, async () => {
  const at = await setUpAndKill();
  await untilAlive();
  assert.ok((await p.ready(30_000)).ok);
  const w = await p.walkTo(at, 2);
  assert.ok(w.ok, JSON.stringify(w));
  const [corpse] = await p.nearby(6, { names: ['character-corpse'], limit: 3 });
  assert.ok(corpse, 'the corpse is in view');
  const m = await p.mine({ name: 'character-corpse', position: corpse!.position }, 20_000);
  assert.ok(m.ok, JSON.stringify(m));
  assert.deepEqual((m as any).gained, { coal: 20, 'iron-plate': 50 });
  await sleep(800);
  assert.deepEqual(await bagTruth(), { coal: 20, 'iron-plate': 50 });
  assert.equal(await truth(`return #P.surface.find_entities_filtered{name = 'character-corpse'}`), 0);
});

test('the death watch with the real player: finds the death, waits, settles, remembers, says one line', { timeout: 120_000 }, async () => {
  const memory = new Memory();
  const said: string[] = [];
  const watch = makeDeathWatch({ agent: 'dr1', hands: { life: (d) => p.life(d), ready: (ms) => p.ready(ms) }, memory, clock: { tick: async () => (await p.self()).tick }, say: async (t) => { said.push(t); await p.chat(t); } });
  assert.equal(await watch.probe(), undefined);
  const at = await setUpAndKill();
  const d = (await watch.probe())!;
  assert.ok(d, 'the death is seen');
  assert.ok(close(d.at, at, 1.5));
  assert.equal(d.cause, 'cause unknown', 'no look of enemies: nothing is searched near the corpse');
  assert.deepEqual(d.enemies, {});
  const t0 = Date.now();
  const r = await watch.recover(d);
  assert.ok(r.ok, r.reason);
  assert.ok(Date.now() - t0 < 25_000);
  assert.equal(said.length, 1);
  const f = memory.recall<DeathFact>(DEATH_KIND, 'me', { tick: 0, wall: 0 })!.value;
  assert.ok(f.corpse && close(f.corpse, at, 1.5));
  assert.match(deathLine(f, (await p.self()).tick), /character-corpse/);
  assert.equal(await watch.probe(), undefined);
  assert.equal((await p.self()).opened, 'none');
});
