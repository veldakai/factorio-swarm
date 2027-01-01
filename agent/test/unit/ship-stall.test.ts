// The stall rule: one message to the captain after STALL_MS of an unmet wait, again only when the unmet condition changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { goTool, shipStatusTool } from '../../src/go-tool.ts';
import { withBoard } from '../../src/board-tools.ts';
import { ToolRegistry } from '../../src/tools.ts';
import { useNests } from '../../src/losses-nests.ts';
import { observe, raise, STALL_MS, unmet, type Sighting, type ShipStall } from '../../src/ship-stall.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { ledgerLines } from '../../../rig/src/routines/ship-ledger.ts';

const ledger = (hub: Record<string, number>, aboard = 0) => ledgerLines({ size: 60, free: 50, hub, weapons: [], fluids: {}, thrusters: [], reactors: [], over: 'nauvis', atRisk: [], gates: [],
  requests: [{ name: 'low-density-structure', min: 200, from: 'nauvis' }, { name: 'iron-plate', min: 50, from: 'vulcanus' }] as never });
const look = (hub: Record<string, number> = {}, over: Partial<Sighting> = {}): Sighting => ({ ok: true, platform: 'Pelican', at: 'nauvis', started: true, stops: [{ planet: 'nauvis', requests: true }], ledger: ledger(hub), ...over });
const M = 60_000;

test('unmet conditions are read from the ledger, requests of this planet only', () => {
  assert.deepEqual(unmet({ planet: 'nauvis', requests: true }, look()).map((u) => u.text), ['all requests satisfied: low-density-structure 0 of 200']);
  assert.deepEqual(unmet({ planet: 'nauvis', item: 'copper-plate', count: 10, wait_seconds: 5 }, look({ 'copper-plate': 10 })), []);
  assert.deepEqual(unmet({ planet: 'nauvis', item: 'copper-plate', count: 10 }, look({ 'copper-plate': 9 })).map((u) => u.text), ['item count: copper-plate 9 of 10']);
  assert.deepEqual(unmet({ planet: 'nauvis', wait_seconds: 600 }, look()), []);
});

test('one message at the boundary, again only for another condition, gone when the ship left', () => {
  const s: Record<string, ShipStall> = {}, at = (now: number) => raise(s, () => 'mira', now);
  observe(s, look(), 0);
  assert.deepEqual(at(STALL_MS - 1), []);
  const [m] = at(STALL_MS);
  assert.equal(m.to, 'mira');
  assert.equal(m.text, 'Ship Pelican not seen to leave: over nauvis for 10 min, unmet at the last look (00:00 UTC): all requests satisfied: low-density-structure 0 of 200. Look with ship_status; if nobody can meet it, change the wait.');
  observe(s, look(), 12 * M);
  assert.deepEqual(at(40 * M), []);
  observe(s, look({}, { stops: [{ planet: 'nauvis', item: 'copper-plate', count: 10 }] }), 41 * M);
  assert.match(at(41 * M)[0].text, /item count: copper-plate 0 of 10/);
  observe(s, look({}, { at: undefined }), 42 * M);
  assert.deepEqual(s, {});
});

test('a failed call without a ledger keeps the record; a changed plan without one drops it', () => {
  const s: Record<string, ShipStall> = {};
  observe(s, look(), 0);
  observe(s, { ok: false, platform: 'Pelican' }, M);
  assert.equal(s.Pelican.since, 0);
  observe(s, { ok: true, platform: 'Pelican', at: 'nauvis' }, M);
  assert.deepEqual(s, {});
});

test('the captain is who set the stops, and hears it through a teammate\'s call', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = 0;
  const board = new Board(dir, { now: () => now });
  const hands = (agent: string) => { const memory = new Memory(); useNests(memory, board, agent); return { looks: { memory, changed: () => {} } } as never; };
  const go = (async () => ({ ...look(), next: 'n', line: 'l' })) as never;
  // A successful platform_go shows no ledger: it comes as seen_ledger.
  const acted = (async () => { const { ledger: seen_ledger, ...r } = look(); return { ...r, seen_ledger, line: 'l' }; }) as never;
  const shown = await goTool(undefined, acted).run(hands('mira'), { platform: '', stops: [{ planet: 'nauvis', until: 'requests_satisfied' }], start: true });
  assert.ok(!('seen_ledger' in shown) && !('ledger' in shown));
  await shipStatusTool(undefined, go).run(hands('juno'), { platform: '' });
  now = STALL_MS;
  await board.orderCall('mira', 'walk_to', {}, {});
  await board.orderCall('mira', 'walk_to', {}, {});
  const heard = (await board.list('mira')).messages;
  assert.equal(heard.length, 1);
  assert.equal(heard[0].from, 'ship-watch');
});

test('the longest time the stop names counts, at the boundary', () => {
  for (const named of [{ wait_seconds: 1200 }, { bound: 1200, wait_seconds: 30 }, { ends: 1200 }]) {
    const s: Record<string, ShipStall> = {};
    observe(s, look({}, { stops: [{ planet: 'nauvis', requests: true, ...named }] }), 0);
    assert.deepEqual(raise(s, () => 'mira', 20 * M - 1), []);
    assert.equal(raise(s, () => 'mira', 20 * M).length, 1);
  }
});

test('the step of an idle captain raises the stall, with no call', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = 0;
  const board = new Board(dir, { now: () => now });
  await board.shipSeen(look(), 'mira');
  now = STALL_MS;
  assert.match((await withBoard(new ToolRegistry(), board, 'mira').beforeStep())!, /Ship Pelican not seen to leave/);
});
