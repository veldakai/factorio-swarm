// Unit: the read of what feeds a network, on a faked bridge answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { feedKind, powerFeeds } from '../../src/power-feed.ts';

const m = { name: 'inserter', position: { x: 1.5, y: 2.5 } };

test('each entity gets its own answer; empty Lua tables and missing entities are read as such', async () => {
  const bridge = { raw: async () => ({ ok: true, result: JSON.stringify([{ network: true, producers: { 'steam-engine': 5, accumulator: 0 } }, { network: true, producers: {} }, { network: false }, false]) }) } as any;
  const r = await powerFeeds(bridge, 'a1', [m, m, m, m]);
  assert.deepEqual(r, [{ network: true, producers: { 'steam-engine': 5 } }, { network: true, producers: {} }, { network: false, producers: {} }, null]);
  assert.deepEqual(r.map(feedKind), ['steam', 'unknown', 'unknown', 'unknown']);
});

test('the game is asked every time: a changed answer changes the verdict at once', async () => {
  let made: Record<string, number> = { 'solar-panel': 1 }, reads = 0;
  const bridge = { raw: async () => { reads++; return { ok: true, result: JSON.stringify([{ network: true, producers: made }]) }; } } as any;
  assert.equal(feedKind((await powerFeeds(bridge, 'a1', [m]))[0]), 'other');
  made = { 'steam-turbine': 1 };
  assert.equal(feedKind((await powerFeeds(bridge, 'a1', [m]))[0]), 'steam');
  assert.equal(reads, 2);
});
