// A full loss list keeps the machines, and rebuild_losses never calls a place with ghosts done.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { MAX_KEPT, THIN_TILES, trimLosses, type Loss } from '../../src/losses.ts';
import { rebuildTool } from '../../src/rebuild.ts';

const loss = (name: string, x: number, at: number, more: Partial<Loss> = {}): Loss => ({ name, kind: name === 'steam-engine' ? 'generator' : name, x, y: 0.5, tick: at, at, ...more });
const belts = (n: number, from: number, at: number) => Array.from({ length: n }, (_, i) => loss('transport-belt', from + i + 0.5, at + i));

test('a later attack of belts does not push out the older power plant; each square of belts keeps one', () => {
  const plant = [loss('steam-engine', 0.5, 1), loss('boiler', 3.5, 2)], old = belts(20, 100, 10), late = belts(MAX_KEPT, 1000, 100);
  const out = trimLosses([...plant, ...old, ...late]);
  assert.equal(out.length, MAX_KEPT);
  assert.ok(plant.every((l) => out.includes(l)));
  for (let x = 100; x < 120; x += THIN_TILES) assert.ok(out.some((l) => l.x >= x && l.x < x + THIN_TILES), `square at ${x}`);
});

test('done goes first, then written off, then thinned belts, other things, the vital last; at the limit nothing goes', () => {
  const engine = loss('steam-engine', 0.5, 1), wall = loss('wall', 20.5, 2), a = loss('pipe', 10.5, 3), b = loss('pipe', 11.5, 4);
  const lone = loss('wall', 40.5, 5, { lone: true }), done = loss('boiler', 50.5, 6, { done: true });
  const all = [engine, wall, a, b, lone, done];
  assert.equal(trimLosses(all, 6), all);
  assert.deepEqual(trimLosses(all, 5), [engine, wall, a, b, lone]);
  assert.deepEqual(trimLosses(all, 4), [engine, wall, a, b]);
  assert.deepEqual(trimLosses(all, 3), [engine, wall, b]);
  assert.deepEqual(trimLosses(all, 2), [engine, b]);
  assert.deepEqual(trimLosses(all, 1), [engine]);
});

test('no open loss but ghosts in the circle: counted, sent to build_ghosts, not done', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'full-'));
  const tool = rebuildTool(new Board(dir), 'kit');
  const ghost = (name: string, x: number) => ({ name: 'entity-ghost', ghost: name, position: { x, y: 1.5 } });
  let ghosts: unknown = [ghost('steam-engine', 4.5), ghost('transport-belt', 8.5), ghost('transport-belt', 2.5)];
  const h = { nearby: async () => { if (!ghosts) throw new Error('no'); return ghosts; }, looks: { combat: async () => ({ tick: 1, enemies: [], alerts: [] }) } };
  const call = async () => await tool.run(h as never, { x: 1.5, y: 1.5, radius: 10 }) as { ok: boolean; reason: string };
  const r = await call();
  assert.equal(r.ok, false);
  assert.match(r.reason, /^NOT done.*3 ghosts still stand \(1 steam-engine, 2 transport-belt\).*build_ghosts with x 2\.5, y 1\.5/);
  ghosts = undefined;
  assert.match((await call()).reason, /could not be looked at: NOT done/);
  ghosts = [];
  assert.equal((await call()).reason, 'no open loss there');
  fs.rmSync(dir, { recursive: true, force: true });
});
