// swarm server create from a save: argument refusals and the copy, on fake files in a temporary root (no game).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { parseArgs } from '../../src/proc.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fsw-create-'));
process.env.FSWARM_SERVERS_ROOT = path.join(tmp, 'servers');
process.env.FSWARM_LOCKS_ROOT = path.join(tmp, 'locks');
const { saveSource, serverCreate } = await import('../../src/server-create.ts');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const saves = path.join(tmp, 'servers/game/saves');
fs.mkdirSync(saves, { recursive: true });
const put = (file: string, text: string, age: number) => {
  fs.writeFileSync(path.join(saves, file), text);
  const at = new Date(Date.now() - age);
  fs.utimesSync(path.join(saves, file), at, at);
};
put('game.zip', 'start', 60_000);
put('_autosave1.zip', 'newest', 10_000);
put('_autosave2.tmp.zip', 'half written', 0);
const args = (...v: string[]) => parseArgs(v);

test('server create refuses a missing save, two sources and map options with a save', () => {
  assert.throws(() => saveSource(args('--save', path.join(tmp, 'none.zip'))), /no save file/);
  assert.throws(() => saveSource(args('--save', tmp)), /no save file/);
  assert.throws(() => saveSource(args('--from-play', 'nobody')), /no save in/);
  assert.throws(() => saveSource(args('--save', 'x', '--from-play', 'game')), /not both/);
  assert.throws(() => saveSource(args('--from-play', 'game', '--seed', '1')), /--seed shapes a new map/);
  assert.equal(saveSource(args('--seed', '1')), undefined);
});

test('--from-play copies the newest whole save into the new server and leaves the original alone', async () => {
  const source = path.join(saves, '_autosave1.zip'), before = fs.statSync(source).mtimeMs;
  const made = await serverCreate('lab', args('--from-play', 'game'));
  assert.equal(made.save, source);
  const copy = path.join(tmp, 'servers/lab/saves/lab.zip');
  assert.equal(fs.readFileSync(copy, 'utf8'), 'newest');
  fs.writeFileSync(copy, 'the lab saved');
  assert.equal(fs.readFileSync(source, 'utf8'), 'newest');
  assert.equal(fs.statSync(source).mtimeMs, before);
  await assert.rejects(serverCreate('lab', args('--save', source)), /server lab already exists/);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'the lab saved');
  await assert.rejects(serverCreate('game2', args('--save', path.join(tmp, 'none.zip'))), /no save file/);
  assert.equal(fs.existsSync(path.join(tmp, 'servers/game2')), false);
});
