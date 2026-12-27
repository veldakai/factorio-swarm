// What start_research knows of the packs on the planet with the labs: a teammate's chests there, seen from another planet,
// and the robot network (with its landing pad) for who stands there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { labSupply } from '../../src/run.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { judgePacks } from '../../../rig/src/research.ts';

const UTIL = 'utility-science-pack', EM = 'electromagnetic-science-pack';

test('from Vulcanus: 1,700 packs a teammate saw in a store on Nauvis count', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supply-'));
  try {
    const otto = new Board(dir), mira = new Board(dir);
    await otto.chests('otto', () => [{ name: 'storage-chest', x: 1, y: 2, items: { [UTIL]: 1700 }, tick: 500 }]);
    mira.surface = 'vulcanus';
    const s = await labSupply({ packs: [UTIL], hands: { looks: {} }, agent: 'mira', memory: new Memory(), tick: 900, away: true, team: mira });
    assert.equal(s.stock[UTIL], 1700);
    const j = judgePacks(new Set(), [UTIL], s);
    assert.ok(j.packs.has(UTIL));
    assert.match(j.notes[UTIL]!, /saw 1700 utility-science-pack/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('on Nauvis: packs in the robot network (the landing pad) count, and the chests that feed the labs are named', async () => {
  const view = {
    ports: [], omitted: { ports: 0, chests: 0 },
    networks: [{ id: 1, construction: { free: 0, all: 0 }, logistic: { free: 0, all: 0 }, items: [{ name: EM, count: 1018 }] }],
    chests: [{ name: 'requester-chest', position: { x: 5, y: 6 }, mode: 'requester', requests: [{ name: UTIL, count: 50 }] }],
  };
  const hands = { looks: { p: { bridge: {}, name: 'otto' } }, openMap: async () => ({ ok: true }), closeMap: async () => {} };
  const s = await labSupply({ packs: [EM], hands, agent: 'otto', memory: new Memory(), tick: 900, away: false }, async () => view);
  assert.deepEqual([s.stock[EM], s.askers], [1018, [{ name: 'requester-chest', x: 5, y: 6, asks: [UTIL] }]]);
});

test('what counts, at the boundaries', () => {
  const s = { away: false, stock: {} as Record<string, number>, inLabs: [], labsSeen: false, askers: [] };
  const has = (n: number, away: boolean) => judgePacks(new Set(), [EM], { ...s, away, stock: { [EM]: n } }).packs.has(EM);
  assert.deepEqual([has(49, false), has(50, false), has(599, true), has(600, true)], [false, true, false, true]);
  assert.match(judgePacks(new Set(), [EM], { ...s, away: true, stock: { [EM]: 599 } }).short[EM]!, /only 599 .*under 10 minutes/);
});
