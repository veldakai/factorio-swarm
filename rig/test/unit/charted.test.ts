// Unit: no query tells about land the player has not charted, or things hidden by fog: the generated Lua and what callers say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canPlace, layBelt, NOT_CHARTED, shoreSpots, type BeltHands } from '../../src/build.ts';
import { nearby, obstacles } from '../../src/senses.ts';
import { Looks } from '../../src/looks.ts';
import { Player } from '../../src/player.ts';

const P = (x: number, y: number) => ({ x, y });
const capture = (reply: string) => {
  const sent: string[] = [];
  return { sent, bridge: { raw: async (r: { code: string }) => { sent.push(r.code); return { ok: true, result: reply }; } } as any };
};
const SHOWN = /e\.force == P\.force or e\.force\.name == 'neutral' or P\.force\.is_chunk_visible/;

test('the obstacle and nearby queries take an entity only when the map shows it', async () => {
  const c = capture('{}');
  await obstacles(c.bridge, 'a1', P(0, 0), 10);
  await nearby(c.bridge, 'a1', 10);
  const [obs, near] = c.sent;
  assert.match(obs, SHOWN);
  assert.match(obs, /cm\.layers\.player and shown\(e\)/);
  assert.match(obs, /if charted\(t\.position\.x, t\.position\.y\) then water/);
  assert.match(near, SHOWN);
  assert.match(near, /if shown\(e\)/);
  assert.match(near, /if not charted\(p\.x, p\.y\) then return false end/);
});

test('can_place: an uncharted footprint is not asked about, blockers are only those shown', async () => {
  const c = capture('[[false,false,true],[false,"tree-01"],[true,false]]');
  const at = { name: 'transport-belt', position: P(0.5, 0.5), direction: 'east' as const };
  assert.deepEqual(await canPlace(c.bridge, 'a1', [at, at, at]), [{ ok: false, uncharted: true }, { ok: false, blockedBy: 'tree-01' }, { ok: true }]);
  const lua = c.sent[0];
  assert.ok(lua.indexOf('if not known(c)') < lua.indexOf('can_place_entity'), 'the chunk is checked before the game is asked');
  assert.match(lua, /and shown\(e\) then hit/);
  assert.match(lua, SHOWN);
});

test('the shore query keeps its charted check', async () => {
  const c = capture('{"spots":{},"water":0}');
  await shoreSpots(c.bridge, 'a1', { left_top: P(0, 0), right_bottom: P(4, 4) }, P(0, 0));
  assert.match(c.sent[0], /local function charted/);
  assert.match(c.sent[0], /local s = P\.surface/);
});

test('lay_belt to uncharted land says to walk there or open the map first, and does nothing', async () => {
  const acted: string[] = [];
  const hands = {
    name: 'a1',
    bridge: { raw: async (r: { code: string }) => {
      const list = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]).list as { position: { x: number } }[];
      return { ok: true, result: JSON.stringify(list.map((c) => (c.position.x > 3 ? [false, false, true] : [true, false]))) };
    } },
    self: async () => ({ reach: { build: 10, reach: 10, resource: 2.7 }, inventory: [{ name: 'transport-belt', count: 50 }], cursor: null }),
    releaseAll: async () => {}, clearCursor: async () => ({ ok: true }),
    walkTo: async () => { acted.push('walk'); return { ok: true }; },
    nearby: async () => [],
  } as unknown as BeltHands;
  const r = await layBelt(hands, P(0, 0), P(8, 0));
  assert.ok(!r.ok && r.reason === `3,0 is ${NOT_CHARTED}`, JSON.stringify(r));
  assert.match(NOT_CHARTED, /walk there or open the map first/);
  assert.deepEqual(acted, []);
});

test('richness: the map is open and on the patch before the tile is picked', async () => {
  const log: string[] = [];
  const hands = {
    name: 'a1',
    bridge: { raw: async (r: { code: string }) => { if (!r.code.includes('A.resource')) return { ok: true, result: '"100"' }; log.push('pick tile'); return { ok: true, result: '{}' }; } },
    openMap: async () => { log.push('open map'); return { ok: true }; },
    closeMap: async () => { log.push('close map'); },
    view: async () => ({ render_mode: 'chart_zoomed_in', zoom: 1, position: P(10, 10) }),
  };
  const looks = new Looks(hands as any);
  (looks as any).panTo = async () => { log.push('pan'); return { ok: true }; };
  const r = await looks.richness({ resource: 'iron-ore', centroid: P(10, 10) }, { refresh: true });
  assert.ok(!r.ok && r.reason === 'no such ore charted near there');
  assert.deepEqual(log, ['open map', 'pan', 'pick tile', 'close map']);
});

test('place: a spot that canPlace calls uncharted is reported as not charted', async () => {
  const bridge = { raw: async (r: { code: string }) => ({ ok: true, result: JSON.stringify(r.code.includes('place_result') ? { name: 'wooden-chest', rot: false } : [[false, false, true]]) }) };
  const p = new Player(bridge as any, 'a1');
  const ok = async () => ({ ok: true }) as any;
  Object.assign(p, {
    self: async () => ({ position: P(0, 0), reach: { build: 10, reach: 10, resource: 2.7 }, cursor: null }),
    standForClick: ok, pickItem: ok, closeGui: ok, clearCursor: ok, click: ok,
    hover: async () => ({ ok: true, screen: { x: 0, y: 0 } }), aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }), nearby: async () => [], held: async () => 1,
    until: async () => ({ held: false, value: 1 }),
  });
  assert.deepEqual(await p.place('wooden-chest', P(0.5, 0.5)), { ok: false, reason: `not placed (blocked or out of reach): ${NOT_CHARTED}` });
});
