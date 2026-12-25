// Unit: how often the memory file is written, that the last change is saved at stop, and that the screen looks stay bounded.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { LookPacker, SPARE_ROWS } from '../../src/look-pack.ts';
import { MAX_LOOKS, readResume, ResumeKeeper, SAVE_EVERY_MS } from '../../src/resume.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-writes-'));
const drain = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const entity = (i: number) => ({ name: 'iron-chest', position: { x: i, y: 0 }, box: { left_top: { x: i - 0.5, y: -0.5 }, right_bottom: { x: i + 0.5, y: 0.5 } }, dist: 0 });
const look = (i: number) => ({ rect: { left_top: { x: i - 5, y: -5 }, right_bottom: { x: i + 5, y: 5 } }, entities: [entity(i)], resources: [] });
const keeperOf = (file: string, memory: Memory) => new ResumeKeeper({ file, identity: 'g', memory, tick: async () => 1000, warn: assert.fail });

test('a memory that changes every second is written once per 30 s, a quiet one not at all, and the last change at stop', async () => {
  const dir = tmp(), file = path.join(dir, 'memory.json');
  mock.timers.enable({ apis: ['setInterval'] });
  let writes = 0;
  const real = fs.renameSync;
  const spy = mock.method(fs, 'renameSync', (a: string, b: string) => { writes++; real(a, b); });
  try {
    const m = new Memory(), k = keeperOf(file, m);
    k.start();
    for (let s = 1; s <= 90; s++) { m.remember('at', 'a', s, { tick: s, wall: s }); mock.timers.tick(1000); await drain(); }
    assert.equal(SAVE_EVERY_MS, 30_000);
    assert.equal(writes, 3);
    for (let s = 0; s < 90; s++) { mock.timers.tick(1000); await drain(); }
    assert.equal(writes, 3);
    m.remember('at', 'b', 'just before the stop', { tick: 99, wall: 99 });
    await k.stop();
    assert.equal(writes, 4);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).facts.at.b.value, 'just before the stop');
  } finally { spy.mock.restore(); mock.timers.reset(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the newest MAX_LOOKS looks are kept; another surface is packed too and comes back whole', async () => {
  const dir = tmp(), file = path.join(dir, 'memory.json');
  try {
    const m = new Memory();
    m.moveTo('vulcanus');
    for (let i = 0; i < MAX_LOOKS + 5; i++) m.remember('around', `k${i}`, look(i), { tick: i + 1, wall: i });
    await keeperOf(file, m).stop();
    assert.equal(m.keys('around').length, MAX_LOOKS);
    assert.equal(m.keys('around').includes('k4'), false);
    assert.equal(m.keys('around').includes('k5'), true);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(Object.keys(raw.facts['@vulcanus around']).length, 10); // only the newest stay plain
    assert.equal(raw.surfaceLooks['@vulcanus around'].at.length, MAX_LOOKS);
    const back = new Memory();
    back.moveTo('vulcanus');
    assert.equal(readResume(file, 'g', 1000, back, assert.fail)!.facts, MAX_LOOKS);
    assert.deepEqual(back.recall('around', 'k7', { tick: 1000, wall: 0 })!.value, look(7));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an old file with another surface stored plain loads', () => {
  const dir = tmp(), file = path.join(dir, 'memory.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ version: 1, identity: 'g', tick: 1000, savedAt: Date.now(), facts: { '@vulcanus around': { a: { value: look(1), tick: 1, wall: 1, invalid: false } } } }));
    const m = new Memory();
    m.moveTo('vulcanus');
    assert.equal(readResume(file, 'g', 1000, m, assert.fail)!.facts, 1);
    assert.deepEqual(m.recall('around', 'a', { tick: 1000, wall: 0 })!.value, look(1));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rows of replaced looks do not pile up in the table', () => {
  const packer = new LookPacker();
  let rows = 0;
  for (let i = 0; i < 3 * SPARE_ROWS; i++) {
    const looks = Object.fromEntries(Array.from({ length: 11 }, (_, n) => [`k${n}`, { value: look(n === 0 ? i : 100_000 + n), tick: n === 0 ? 0 : i + 1, wall: 0, invalid: false }]));
    rows = JSON.parse(packer.pack(looks).json).rows.length;
    assert.ok(rows <= SPARE_ROWS + 3, `${rows} rows after ${i} saves`);
  }
});
