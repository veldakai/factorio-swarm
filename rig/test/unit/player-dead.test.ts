// Unit: a dead player's input fails at once with one clear sentence, and a primitive that finds no character says so the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player, deadReason } from '../../src/player.ts';

type Req = Record<string, any>;
/** A bridge whose game is dead (or alive): answers the life read and the self read; everything else is recorded. */
function fake(state: { dead: boolean; respawn: number }) {
  const sent: Req[] = [];
  let lifeReads = 0;
  const bridge = {
    raw: async (r: Req) => {
      sent.push(r);
      if (r.op !== 'lua') return { ok: true, window: { w: 1, h: 1, pixel_w: 1 } };
      if (/ticks_to_respawn/.test(r.code)) { lifeReads++; return { ok: true, result: JSON.stringify(state.dead ? { alive: false, tick: 10, position: { x: 1, y: 2 }, respawn: state.respawn, corpses: [] } : { alive: true, tick: 10, position: { x: 1, y: 2 }, body: 7, corpses: [] }) }; }
      return { ok: true, result: JSON.stringify({ name: 't', tick: 10, position: { x: 1, y: 2 }, opened: 'none', health: state.dead ? '\0' : 250, reach: state.dead ? '\0' : { build: 10, reach: 10, resource: 2.7 }, inventory: [], crafting: [] }) };
    }, close() {},
  };
  const p = new Player(bridge as any, 't');
  p.timeoutMs = 200;
  return { p, sent, reads: () => lifeReads };
}
const inputs = (sent: Req[]) => sent.filter((r) => r.op !== 'lua');

test('a key press while dead fails with the dead sentence and sends nothing to the game', async () => {
  const { p, sent } = fake({ dead: true, respawn: 301 });
  await assert.rejects(p.key('move-up', true), /^Error: you are dead: respawning in 6 s$/);
  assert.equal(inputs(sent).length, 0);
});

test('a primitive that finds no character while dead says it is dead, not "no character"', async () => {
  const { p } = fake({ dead: true, respawn: 120 });
  const r = await p.mine({ name: 'iron-ore', position: { x: 0, y: 0 } });
  assert.deepEqual(r, { ok: false, reason: 'you are dead: respawning in 2 s' });
});

test('no character and not dead (just joined) stays "no character"', async () => {
  const { p, sent } = fake({ dead: false, respawn: 0 });
  const orig = (p as any).bridge.raw;
  (p as any).bridge.raw = async (r: Req) => (r.op === 'lua' && !/ticks_to_respawn/.test(r.code) ? { ok: true, result: JSON.stringify({ name: 't', tick: 1, position: { x: 0, y: 0 }, opened: 'none', health: '\0', reach: '\0', inventory: [], crafting: [] }) } : orig(r));
  const r = await p.mine({ name: 'iron-ore', position: { x: 0, y: 0 } });
  assert.deepEqual(r, { ok: false, reason: 'no character' });
  assert.ok(sent.length > 0);
});

test('alive: the check is one read a second at most, reads (lua, ping) are never blocked, and a dead read of the life lets neutral input through', async () => {
  const { p, sent, reads } = fake({ dead: false, respawn: 0 });
  await p.key('move-up', true); await p.key('move-up', false); await p.tap('e');
  assert.equal(reads(), 1);
  assert.equal(inputs(sent).length, 3);
  const dead = fake({ dead: true, respawn: 60 });
  await dead.p.self(); // a read passes while dead
  await dead.p.releaseAll(); // nothing held: sends nothing, throws nothing
  assert.equal(deadReason({ respawnTicks: null }), 'you are dead: waiting to respawn');
});

test('a failing life read lets the input go on (the check never blocks play by itself)', async () => {
  const { p, sent } = fake({ dead: false, respawn: 0 });
  const orig = (p as any).bridge.raw;
  (p as any).bridge.raw = async (r: Req) => (r.op === 'lua' && /ticks_to_respawn/.test(r.code) ? { ok: false, error: 'lua: boom' } : orig(r));
  await p.key('A', true);
  assert.equal(inputs(sent).length, 1);
});

test('a life read that never answers lets the input through after about 2 s, and the next call asks again', async () => {
  const { p, sent } = fake({ dead: false, respawn: 0 });
  const orig = (p as any).bridge.raw;
  let asked = 0;
  (p as any).bridge.raw = async (r: Req) => (r.op === 'lua' && /ticks_to_respawn/.test(r.code) ? (asked++, new Promise(() => {})) : orig(r));
  p.timeoutMs = 60_000;
  const t0 = Date.now();
  await p.key('A', true);
  const ms = Date.now() - t0;
  assert.ok(ms >= 1800 && ms < 3500, String(ms));
  assert.equal(inputs(sent).length, 1);
  await p.key('A', false);
  assert.equal(asked, 2);
});
