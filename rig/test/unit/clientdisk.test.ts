// Client folder cleaning and cache templates: selection logic and file helpers on temp folders (hermetic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOG_TAIL_BYTES, archiveLogs, cleanClients, durableNames, listFolders, pickStale, promoteToTemplate, pruneLogs, pruneTemplates, removeFolder, seedFromTemplate, templateKey } from '../../src/clientdisk.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clientdisk-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (): { root: string; logs: string } => { const d = path.join(tmp, 'c' + n++); fs.mkdirSync(path.join(d, 'clients'), { recursive: true }); return { root: path.join(d, 'clients'), logs: path.join(d, 'logs') }; };
const folder = (root: string, name: string, ageMs: number, files: Record<string, string | Buffer> = {}): string => {
  const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true });
  for (const [f, c] of Object.entries({ 'client.json': '{}', ...files })) fs.writeFileSync(path.join(dir, f), c);
  const t = new Date(Date.now() - ageMs);
  for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), t, t);
  fs.utimesSync(dir, t, t);
  return dir;
};
const H = 3600_000;

test('pickStale: stopped, not durable, idle at least the threshold (exactly at it counts)', () => {
  const fs_ = [
    { name: 'old', running: false, idleMs: 5 * H }, { name: 'edge', running: false, idleMs: 2 * H }, { name: 'just-under', running: false, idleMs: 2 * H - 1 },
    { name: 'busy', running: true, idleMs: 9 * H }, { name: 'mira', running: false, idleMs: 99 * H }, { name: 'custom', running: false, idleMs: 99 * H },
  ];
  assert.deepEqual(pickStale(fs_, ['mira', 'custom'], 2 * H), ['old', 'edge']);
});

test('durableNames: the play handles plus the names in the config file', () => {
  const f = path.join(tmp, 'durable.json');
  assert.ok(durableNames(f).includes('mira') && durableNames(f).includes('kit') && !durableNames(f).includes('x1'));
  fs.writeFileSync(f, JSON.stringify({ names: ['x1', 7] }));
  assert.ok(durableNames(f).includes('x1') && !durableNames(f).includes('7'));
  fs.writeFileSync(f, 'not json');
  assert.ok(durableNames(f).includes('mira'));
});

test('listFolders: only real folders, idle from the newest of client.json and logs, running from the callback', () => {
  const { root } = fresh();
  folder(root, 'a1', 10 * H, { 'factorio-current.log': 'x' });
  fs.utimesSync(path.join(root, 'a1/factorio-current.log'), new Date(Date.now() - 3 * H), new Date(Date.now() - 3 * H));
  fs.writeFileSync(path.join(root, 'stray.txt'), 'file');
  fs.symlinkSync(os.tmpdir(), path.join(root, 'link'));
  const rows = listFolders(root, (nm) => nm === 'a1');
  assert.deepEqual(rows.map((r) => r.name), ['a1']);
  assert.equal(rows[0].running, true);
  assert.ok(Math.abs(rows[0].idleMs - 3 * H) < 5000, String(rows[0].idleMs));
});

test('removeFolder: refuses a running client, a symlink, a bad name; never touches what a symlink points to', () => {
  const { root, logs } = fresh();
  const outside = path.join(tmp, 'outside-' + n++); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep.txt'), 'precious');
  fs.symlinkSync(outside, path.join(root, 'evil'));
  folder(root, 'live', 9 * H);
  assert.equal(removeFolder('evil', { root, logs, running: () => false }), false);
  assert.equal(removeFolder('../x', { root, logs, running: () => false }), false);
  assert.equal(removeFolder('live', { root, logs, running: () => true }), false);
  assert.ok(fs.existsSync(path.join(root, 'live')) && fs.existsSync(path.join(outside, 'keep.txt')));
  // a symlink inside a removable folder is removed as a link, its target stays
  const dir = folder(root, 'gone', 9 * H); fs.symlinkSync(outside, path.join(dir, 'inner'));
  assert.equal(removeFolder('gone', { root, logs, running: () => false }), true);
  assert.ok(!fs.existsSync(dir) && fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8') === 'precious');
});

test('archiveLogs keeps only the tail of each log; pruneLogs drops by age and then by size', () => {
  const { root, logs } = fresh();
  const big = Buffer.alloc(LOG_TAIL_BYTES + 5000, 'a'); big.write('END', big.length - 3);
  const dir = folder(root, 'e11', H, { 'factorio-current.log': big, 'bridge.log': 'small' });
  const out = archiveLogs(dir, logs, 'e11')!;
  assert.equal(fs.statSync(path.join(out, 'factorio-current.log')).size, LOG_TAIL_BYTES);
  assert.ok(fs.readFileSync(path.join(out, 'factorio-current.log'), 'utf8').endsWith('END'));
  assert.equal(fs.readFileSync(path.join(out, 'bridge.log'), 'utf8'), 'small');
  assert.ok(!fs.existsSync(path.join(out, 'client.out')));
  assert.equal(archiveLogs(path.join(root, 'nothing'), logs, 'nothing'), undefined);

  const mk = (name: string, ageMs: number, bytes: number) => { const d = path.join(logs, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'x'), Buffer.alloc(bytes)); const t = new Date(Date.now() - ageMs); fs.utimesSync(d, t, t); };
  fs.rmSync(logs, { recursive: true });
  mk('ancient', 10 * H, 10); mk('edge', 5 * H, 10); mk('new1', 1 * H, 60); mk('new2', 2 * H, 60);
  assert.deepEqual(pruneLogs(logs, Date.now(), 5 * H, 1000).sort(), ['ancient', 'edge']); // age: exactly at the limit goes
  assert.deepEqual(pruneLogs(logs, Date.now(), 99 * H, 100), ['new2']); // size: the oldest goes first
  assert.deepEqual(fs.readdirSync(logs), ['new1']);
});

test('cleanClients: removes stale ephemeral folders, keeps running, durable and fresh ones; dry run removes nothing', () => {
  const { root, logs } = fresh();
  folder(root, 'e11', 5 * H, { 'bridge.log': 'b' }); folder(root, 'mira', 50 * H); folder(root, 'busy', 50 * H); folder(root, 'fresh', 10 * 60_000);
  const o = { root, logs, durable: ['mira'], minIdleMs: 2 * H, running: (nm: string) => nm === 'busy' };
  const dry = cleanClients({ ...o, dryRun: true });
  assert.deepEqual(dry.removed.map((r) => r.name), ['e11']); assert.ok(fs.existsSync(path.join(root, 'e11')));
  const real = cleanClients(o);
  assert.deepEqual(real.removed.map((r) => r.name), ['e11']);
  assert.deepEqual(fs.readdirSync(root).sort(), ['busy', 'fresh', 'mira']);
  assert.equal(fs.readdirSync(logs).length, 1); // e11's logs survive in a small folder
  assert.deepEqual(real.kept.sort(), ['busy', 'fresh', 'mira']);
});

test('templateKey differs by graphics lines and by game binary', () => {
  const bin = path.join(tmp, 'bin'); fs.writeFileSync(bin, 'v1');
  const k = templateKey(['a=1'], bin);
  assert.equal(k, templateKey(['a=1'], bin));
  assert.notEqual(k, templateKey(['a=2'], bin));
  fs.writeFileSync(bin, 'version two'); assert.notEqual(k, templateKey(['a=1'], bin));
  assert.match(templateKey(['a=1'], path.join(tmp, 'missing')), /^[0-9a-f]{12}$/);
});

test('cache template: the first client promotes its cache, the next gets a clone that shares disk; a client with its own cache is left alone', { skip: process.platform !== 'darwin' }, () => {
  const { root } = fresh();
  const tpl = path.join(tmp, 'tpl' + n++);
  const a = folder(root, 'a', H, { 'atlas-cache.dat': 'ATLAS', 'crop-cache.dat': 'CROP' });
  assert.deepEqual(seedFromTemplate(path.join(root, 'b'), tpl), []); // no template yet
  assert.equal(promoteToTemplate(a, tpl), true);
  assert.equal(promoteToTemplate(a, tpl), false); // exists
  const b = folder(root, 'b', H);
  assert.deepEqual(seedFromTemplate(b, tpl), ['atlas-cache.dat', 'crop-cache.dat']);
  assert.equal(fs.readFileSync(path.join(b, 'atlas-cache.dat'), 'utf8'), 'ATLAS');
  fs.writeFileSync(path.join(b, 'atlas-cache.dat'), 'CHANGED'); // a client rewriting its copy does not touch the template
  assert.equal(fs.readFileSync(path.join(tpl, 'atlas-cache.dat'), 'utf8'), 'ATLAS');
  assert.deepEqual(seedFromTemplate(a, tpl), []); // already has one
  assert.equal(fs.readFileSync(path.join(a, 'atlas-cache.dat'), 'utf8'), 'ATLAS');
});

test('pruneTemplates removes the ones not in use', () => {
  const root = path.join(tmp, 'tpls' + n++); for (const k of ['k1', 'k2', 'k3']) fs.mkdirSync(path.join(root, k), { recursive: true });
  assert.deepEqual(pruneTemplates(root, ['k2'], true).sort(), ['k1', 'k3']); assert.equal(fs.readdirSync(root).length, 3);
  assert.deepEqual(pruneTemplates(root, ['k2']).sort(), ['k1', 'k3']); assert.deepEqual(fs.readdirSync(root), ['k2']);
});
