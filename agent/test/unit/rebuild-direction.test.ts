// The boilers of a live game (2026-12-25): the loss list knew they faced south and rebuild_losses built them facing north. A known facing goes
// into the plan for everything that has one, a ghost goes before the note, and what neither knows is taken from the row and said.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { planOf, type Loss } from '../../src/losses.ts';
import { asGhosts, rebuildTool } from '../../src/rebuild.ts';
import type { StoodPlace } from '../../../rig/src/as-it-stood.ts';

const loss = (name: string, kind: string, x: number, more: Partial<Loss> = {}): Loss => ({ name, kind, x, y: 125, tick: 1, at: 0, ...more });

test('a noted facing is in the plan of everything that has one; recipes stay beside it', () => {
  const list = [loss('boiler', 'boiler', 0, { direction: 8 }), loss('steam-engine', 'generator', 5, { direction: 4 }), loss('pump', 'pump', 10, { direction: 12 }), loss('offshore-pump', 'offshore-pump', 15, { direction: 4 }),
    loss('chemical-plant', 'assembling-machine', 20, { direction: 12, recipe: 'sulfur' }), loss('gun-turret', 'ammo-turret', 25, { direction: 8 }), loss('assembling-machine-1', 'assembling-machine', 30, { direction: 0, recipe: 'pipe' })];
  assert.deepEqual(planOf(list).entries.map((e) => [e.name, e.direction, e.recipe]), [['boiler', 'south', undefined], ['steam-engine', 'east', undefined], ['pump', 'west', undefined], ['offshore-pump', 'east', undefined],
    ['chemical-plant', 'west', 'sulfur'], ['gun-turret', 'south', undefined], ['assembling-machine-1', undefined, 'pipe']]);
});

test('a boiler or chemical plant nobody knows the facing of is not built facing north: it stays open and is named', () => {
  const blind = [loss('boiler', 'boiler', 0), ...['chemical-plant', 'foundry', 'cryogenic-plant'].map((n, i) => loss(n, 'assembling-machine', 5 + 5 * i, { recipe: 'sulfur' })), loss('storage-tank', 'storage-tank', 30), loss('gate', 'gate', 35)];
  assert.deepEqual(planOf(blind), { entries: [], of: [], unknown: blind });
  // an assembling machine has a front with a recipe that takes a fluid: the read of the place says so
  const machines = [loss('assembling-machine-2', 'assembling-machine', 0, { recipe: 'electric-engine-unit' }), loss('assembling-machine-2', 'assembling-machine', 9, { recipe: 'pipe' })];
  const { picked } = asGhosts(machines, [{ row: [], front: true }, { row: [] }]), p = planOf(picked);
  assert.deepEqual([p.unknown.map((l) => l.recipe), p.entries.map((e) => e.recipe)], [['electric-engine-unit'], ['pipe']]);
});

test('a ghost goes before the note, exactly also between two directions; the row is asked only when neither knows', () => {
  const row = [{ x: 3, y: 125, direction: 8, status: 'working' }], beside = [{ x: 27, y: 125, direction: 4, status: 'working' }];
  const seen: StoodPlace[] = [{ ghost: { direction: 8 }, row: [] }, { row }, { row }, { ghost: { direction: 2 }, row: [] }, { ghost: { direction: 4, recipe: 'plastic-bar' }, row: [] }, { row: beside, wide: 1 }];
  const { picked, guessed } = asGhosts([loss('boiler', 'boiler', 0, { direction: 0 }), loss('boiler', 'boiler', 6), loss('boiler', 'boiler', 9, { direction: 4 }), loss('flamethrower-turret', 'fluid-turret', 12), loss('chemical-plant', 'assembling-machine', 20, { recipe: 'sulfur' }), loss('inserter', 'inserter', 26)], seen);
  assert.deepEqual(planOf(picked).unknown.map((l) => l.name), ['inserter']); // the one beside it may go the other way
  assert.deepEqual(planOf(picked).entries.map((e) => [e.direction, e.recipe]), [['south', undefined], ['south', undefined], ['east', undefined], ['north-east', undefined], ['east', 'plastic-bar']]);
  assert.deepEqual(guessed, ['boiler at 6, 125 faces south like the one at 3, 125']);
});

test('rebuild_losses builds from the ghost, and its answer names a boiler that gets no water and a filter that is lost', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebuild-direction-')), board = new Board(dir, { now: () => 1_000_000 });
  await board.losses('mira', (b) => { b.list.push(loss('boiler', 'boiler', 0, { direction: 0 }), loss('fast-inserter', 'inserter', 6, { direction: 4 })); });
  const entries: unknown[] = [];
  let built = false;
  const did: string[] = [];
  const box = { left_top: { x: -1.3, y: 124.2 }, right_bottom: { x: 1.3, y: 125.8 } };
  const answer = (code: string): unknown => {
    if (code.includes('A.places')) did.push('read');
    if (code.includes('A.places')) return built ? [{ stands: { direction: 8 }, row: {} }, { stands: { direction: 4 }, row: {} }] : [{ ghost: { direction: 8 }, row: {} }, { ghost: { direction: 4, set: ['filter iron-plate'] }, row: {} }];
    if (code.includes("'offshore-pump'}")) return { boilers: [{ name: 'boiler', x: 0, y: 125, direction: 8, box, status: 'no_input_fluid', fuel: 1, water: 0, steam: 0, ports: [], out: [{ x: 0, y: 126.5, dx: 0, dy: 1, to: 'steam-engine' }], run: 1 }], engines: {}, pumps: {}, runs: [{ id: 1, pieces: 1, pumps: 0, water: false, ends: {} }] };
    return {};
  };
  const h = { name: 'kit', view: async () => ({ render_mode: 'chart' }), bridge: { raw: async (r: { code: string }) => ({ ok: true, result: JSON.stringify(answer(r.code)) }) }, self: async () => ({ crafting: [] }), craft: async () => ({ ok: true }), nearby: async () => [],
    looks: { combat: async () => ({ tick: 0, enemies: [], alerts: [] }), inventory: async () => ({ ok: true, value: [{ name: 'boiler', count: 1 }, { name: 'fast-inserter', count: 1 }] }), changed: () => {}, map: async (a: unknown) => { did.push('map'); return { ok: true, value: { rect: a } }; } } };
  const build = (async (_: unknown, o: { entities: unknown[] }) => { entries.push(...o.entities); built = true; return { ok: true, placed: o.entities.map((_e, index) => ({ index })), already: [], rotated: [], missing: {}, failed: [] }; }) as never;
  const stop = new AbortController(); stop.abort(); // no wait for the steam
  const r = await rebuildTool(board, 'kit', build).run(h as never, { x: 3, y: 125, radius: 9 }, { signal: stop.signal } as never) as Record<string, any>;
  assert.deepEqual(entries.map((e: any) => e.direction), ['south', 'east']);
  assert.deepEqual(did.slice(0, 2), ['map', 'read']); // the ghosts are read off the map that was opened there
  assert.match(r.not_running?.[0] ?? '', /^the boiler at 0, 125 has no water: there is no offshore pump/);
  assert.deepEqual(r.not_as_before, ['fast-inserter at 6, 125: filter iron-plate']);
  assert.match(r.next, /call fix_power with name boiler, x 0, y 125/);
  fs.rmSync(dir, { recursive: true, force: true });
});
