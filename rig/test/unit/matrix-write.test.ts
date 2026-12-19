// The matrix write survives concurrent writers (two swarm commands at once), and a failed write leaves no temp file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseMatrix, writeMatrix, type Matrix } from '../../src/matrix.ts';

const MATRIX: Matrix = { project: 'p', updated: '', states: [], stages: [{ id: 's', title: 'S', goal: 'g' }], tracks: [{ id: 't', title: 'T' }], cells: [{ track: 't', stage: 's', items: [{ id: 'a', title: 'A', state: 'todo' }] }] };

test('eight processes writing the matrix at once all succeed and leave a valid file and no temp files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-'));
  const file = path.join(dir, 'm.json');
  try {
    writeMatrix(MATRIX, file);
    const src = path.resolve(import.meta.dirname, '../../src/matrix.ts');
    const code = `import { readMatrix, writeMatrix } from ${JSON.stringify(src)}; for (let i = 0; i < 40; i++) writeMatrix(readMatrix(${JSON.stringify(file)}), ${JSON.stringify(file)});`;
    const run = promisify(execFile);
    await Promise.all(Array.from({ length: 8 }, () => run(process.execPath, ['--input-type=module', '-e', code], { timeout: 60_000 })));
    assert.doesNotThrow(() => parseMatrix(fs.readFileSync(file, 'utf8')));
    assert.deepEqual(fs.readdirSync(dir), ['m.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a write into a missing directory throws after one retry and leaves nothing behind', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-'));
  try {
    assert.throws(() => writeMatrix(MATRIX, path.join(dir, 'nope', 'm.json')));
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
