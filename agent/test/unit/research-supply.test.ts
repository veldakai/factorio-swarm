// What start_research knows of the packs on the planet with the labs: a teammate's chests there, seen from another planet,
// and the robot network (with its landing pad) for who stands there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { labSupply } from '../../src/run.ts';
import { startResearch } from '../../src/tools.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { judgePacks } from '../../../rig/src/research.ts';

const UTIL = 'utility-science-pack', EM = 'electromagnetic-science-pack';

const hands = () => ({ looks: { p: { bridge: {}, name: 'otto' } }, openMap: async () => ({ ok: true }), closeMap: async () => {} });
const asking = (x: number, y: number) => ({ name: 'requester-chest', position: { x, y }, mode: 'requester', requests: [{ name: UTIL, count: 50 }] });
/** readRobots over these chests; it cuts the list to maxChests like the game read does. */
const robots = (chests: ReturnType<typeof asking>[]) => async (_b: unknown, _p: string, maxChests = 40) => ({
  ports: [], omitted: { ports: 0, chests: 0 },
  networks: [{ id: 1, construction: { free: 0, all: 0 }, logistic: { free: 0, all: 0 }, items: [{ name: EM, count: 1018 }] }],
  chests: chests.slice(0, maxChests),
});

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
  const s = await labSupply({ packs: [EM], hands: hands(), agent: 'otto', memory: new Memory(), tick: 900, away: false }, robots([asking(5, 6)]));
  assert.deepEqual([s.stock[EM], s.askers], [1018, [{ name: 'requester-chest', x: 5, y: 6, asks: [UTIL] }]]);
});

test('a lab chest that feeds a chain counts, however far the labs looked at are; a nearer chest that feeds nothing is not named first', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supply-'));
  try {
    const otto = new Board(dir);
    await otto.chests('otto', () => [{ name: 'requester-chest', x: 22.5, y: 105.5, items: { [UTIL]: 202 }, tick: 500, feeds: true }]);
    await otto.researchRecord((r) => { r.labs = { '150,105': { tick: 800, items: { [UTIL]: 1 } } }; });
    const s = await labSupply({ packs: [EM], hands: hands(), agent: 'otto', memory: new Memory(), tick: 900, away: false, team: otto }, robots([asking(140, 100), asking(22.5, 105.5)]));
    assert.deepEqual(s.askers.map((c) => [c.x, c.y]), [[22.5, 105.5], [140, 100]]);
    const away = await labSupply({ packs: [EM], hands: { looks: {} }, agent: 'mira', memory: new Memory(), tick: 900, away: true, team: otto });
    assert.deepEqual(away.askers, [{ name: 'requester-chest', x: 22.5, y: 105.5, asks: [UTIL] }]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no lab looked at lately: stocked packs are said to be unproven, even when a chest asks', () => {
  const s = { away: false, stock: { [UTIL]: 1700 }, inLabs: [], labsSeen: false, askers: [{ name: 'requester-chest', x: 5, y: 6, asks: [UTIL] }] };
  const other = new Set(['automation-science-pack']);
  assert.match(judgePacks(other, [UTIL], s).stalled[UTIL]!, /no lab was looked at lately/);
  assert.equal(judgePacks(other, [UTIL], { ...s, stock: {} }).stalled[UTIL], undefined);
  assert.equal(judgePacks(new Set([UTIL]), [UTIL], s).stalled[UTIL], undefined);
});

test('the start_research description tells of stocked packs and of the notes', () => {
  assert.match(startResearch.description, /stocked by the labs counts too.*"notes".*chest_request/);
});

test('what counts, at the boundaries', () => {
  const s = { away: false, stock: {} as Record<string, number>, inLabs: [], labsSeen: false, askers: [] };
  const has = (n: number, away: boolean) => judgePacks(new Set(), [EM], { ...s, away, stock: { [EM]: n } }).packs.has(EM);
  assert.deepEqual([has(49, false), has(50, false), has(599, true), has(600, true)], [false, true, false, true]);
  assert.match(judgePacks(new Set(), [EM], { ...s, away: true, stock: { [EM]: 599 } }).short[EM]!, /only 599 .*under 10 minutes/);
});
