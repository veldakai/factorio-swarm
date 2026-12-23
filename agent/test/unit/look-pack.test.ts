// Packed screen looks in memory.json: nothing a reader uses may be lost, old files load, and older code still loads new ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { PLAIN_LOOKS } from '../../src/look-pack.ts';
import { readResume, ResumeKeeper } from '../../src/resume.ts';

const box = (x: number, y: number, h: number, orientation?: number) => ({ left_top: { x: x - h, y: y - h }, right_bottom: { x: x + h, y: y + h }, ...(orientation === undefined ? {} : { orientation }) });
/** The look number i from (i, 0): shared things, one turned box, one whose dist was not from the view centre, one without a box. */
function look(i: number) {
  return {
    rect: { left_top: { x: i - 20, y: -11 }, right_bottom: { x: i + 20, y: 11 } },
    entities: [
      { name: 'lab', type: 'lab', position: { x: 30.5, y: 0.5 }, box: box(30.5, 0.5, 1.19921875), minable: true, dist: Math.max(0, 30.5 - 1.19921875 - i) },
      { name: 'cargo-pod', type: 'cargo-pod', position: { x: i, y: 0 }, box: box(i, 0, 0.5, 0.25), direction: 4, dist: 0 },
      { name: 'character', type: 'character', position: { x: i + 3, y: 0 }, box: box(i + 3, 0, 0.19921875), dist: 7.25 },
      { name: 'ghost', type: 'entity-ghost', position: { x: 1, y: 1 }, ghost: 'pipe' },
    ],
    resources: [{ resource: 'coal', centroid: { x: i, y: 4 } }],
  };
}

function filled(): Memory {
  const m = new Memory();
  for (let i = 0; i < PLAIN_LOOKS + 5; i++) m.remember('around', `${i},0@1`, look(i), { tick: 100 + i, wall: i });
  m.invalidate('around', '1,0@1');
  m.remember('at', '2,2', { name: 'lab', position: { x: 2, y: 2 } }, { tick: 90, wall: 0 });
  return m;
}

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'look-pack-'));
const save = (m: Memory, file: string) => new ResumeKeeper({ file, identity: 'g', memory: m, tick: async () => 1000, warn: assert.fail }).flush(true);
const load = (file: string) => { const m = new Memory(); assert.ok(readResume(file, 'g', 1000, m, assert.fail)); return m; };

test('a saved and loaded memory is the same, also after a second save', async (t) => {
  const d = dir(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const file = path.join(d, 'memory.json'), m = filled();
  await save(m, file);
  const back = load(file);
  assert.deepEqual(back.snapshot(), m.snapshot());
  assert.deepEqual(back.keys('around'), m.keys('around'));
  back.remember('around', 'new@1', look(40), { tick: 500, wall: 0 });
  await save(back, file);
  assert.deepEqual(load(file).snapshot(), back.snapshot());
});

test('a file from before (all looks under facts) loads', async (t) => {
  const d = dir(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const file = path.join(d, 'memory.json'), m = filled();
  fs.writeFileSync(file, JSON.stringify({ version: 1, identity: 'g', tick: 1000, savedAt: Date.now(), facts: m.snapshot() }));
  assert.deepEqual(load(file).snapshot(), m.snapshot());
});

test('older code, which reads facts only, gets the newest looks as they were', async (t) => {
  const d = dir(); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const file = path.join(d, 'memory.json'), m = filled();
  await save(m, file);
  const old = new Memory();
  old.restore(JSON.parse(fs.readFileSync(file, 'utf8')).facts);
  assert.equal(old.keys('around').length, PLAIN_LOOKS);
  for (const k of old.keys('around')) assert.deepEqual(old.snapshot().around![k], m.snapshot().around![k]);
  assert.ok(old.keys('around').includes(`${PLAIN_LOOKS + 4},0@1`));
});
