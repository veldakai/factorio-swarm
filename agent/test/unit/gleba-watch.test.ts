// The Gleba watch (gleba-watch.ts) and the pentapod warning (pentapod-way.ts), with fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hovered } from '../../../rig/src/senses.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { AGAIN_MS, egglessText, glebaWatch, GROWN, jamText, takesSpoilage, WATCH_MS } from '../../src/gleba-watch.ts';
import { pentapodWay } from '../../src/pentapod-way.ts';
import { walkTo, validateInput, type Hands } from '../../src/tools.ts';

const CHEST = { x: 193.5, y: 314.5 };
const chest = (n: number): Hovered => ({ name: 'requester-chest', type: 'logistic-container', position: CHEST, contents: n ? [{ name: 'spoilage', count: n } as never] : [] });
const inserter = (drop: string, items?: string[], p = { x: 193.5, y: 315.5 }): Hovered => ({ name: 'fast-inserter', type: 'inserter', position: p, ...(items ? { filter: { items } } : {}),
  ends: { pickup: { name: 'requester-chest', position: CHEST }, drop: { name: drop, position: { x: p.x, y: p.y + 1 } } } });
const breeder = (over: Partial<Hovered> = {}): Hovered => ({ name: 'biochamber', type: 'assembling-machine', position: { x: 200.5, y: 300.5 }, recipe: 'pentapod-egg', status: 'item_ingredient_shortage', ...over });

function world(o: { things?: Hovered[]; known?: Hovered[]; free?: boolean; bag?: { name: string; count: number }[]; stored?: number; surface?: string; unseen?: boolean } = {}) {
  const w = { things: o.things ?? [], known: o.known ?? [], said: [] as string[], clock: 1e9, looks: 0, unseen: !!o.unseen };
  const watch = glebaWatch({
    agent: 'kit', game: 'g', dir: fs.mkdtempSync(path.join(os.tmpdir(), 'gleba-')), now: () => w.clock, surface: () => o.surface ?? 'gleba', tick: async () => 1,
    board: { claimFuel: async (_a, k) => k, message: async (_f: string, _t: string, text: string) => { w.said.push(text); return {} as never; } },
    free: async () => o.free ?? true,
    chests: async () => w.things.filter((h) => h.name.endsWith('chest')).map((h) => ({ name: h.name, ...h.position, tick: 1, items: Object.fromEntries((h.contents ?? []).map((c) => [c.name, c.count])) })),
    known: () => w.known,
    look: async (at) => { w.looks++; return w.unseen ? undefined : w.things.find((h) => h.position.x === at.x && h.position.y === at.y) ?? null; },
    bag: async () => o.bag ?? [], stored: async () => o.stored,
  });
  const look = async (after = WATCH_MS + 1) => { w.clock += after; await watch.watch(); return watch.take(); };
  const set = (h: Hovered) => { w.things = [...w.things.filter((x) => x.position.x !== h.position.x || x.position.y !== h.position.y), h]; };
  return { w, watch, look, set };
}

test('a feed chest with spoilage and no way out is one job, told again only when it holds more', async () => {
  const { look, set, w } = world({ things: [chest(474), inserter('biochamber', ['bioflux'])] });
  assert.equal(await look(), jamText(CHEST, 474, undefined, false));
  assert.deepEqual(w.said, [jamText(CHEST, 474, undefined, false)]);
  assert.equal(await look(AGAIN_MS), undefined, 'the same count');
  set(chest(582));
  assert.match((await look(AGAIN_MS))!, /holds 582 spoilage and nothing takes it out/);
  set(chest(600));
  assert.equal(await look(), undefined, 'grown, but told a moment ago');
});

test('a chest with a way out is a job only when it fills by GROWN between two looks', async () => {
  const { look, set } = world({ things: [chest(20), inserter('biochamber', ['bioflux']), inserter('heating-tower', ['spoilage'], { x: 194.5, y: 314.5 })] });
  assert.equal(await look(), undefined);
  set(chest(20 + GROWN - 1));
  assert.equal(await look(), undefined);
  set(chest(20 + GROWN - 1 + GROWN));
  assert.match((await look())!, /and fills \(29 at the last look\)/);
});

test('a chest that feeds no machine, or an empty one, is no job', async () => {
  assert.equal(await world({ things: [chest(500)] }).look(), undefined);
  assert.equal(await world({ things: [chest(500), inserter('heating-tower')] }).look(), undefined);
  assert.equal(await world({ things: [chest(0), inserter('biochamber')] }).look(), undefined);
});

test('which inserter takes spoilage out', () => {
  assert.equal(takesSpoilage(inserter('heating-tower')), true);
  assert.equal(takesSpoilage(inserter('heating-tower', ['spoilage'])), true);
  assert.equal(takesSpoilage(inserter('heating-tower', ['pentapod-egg'])), false);
  assert.equal(takesSpoilage(inserter('biochamber')), false);
});

test('not on another planet, not with the screen taken, no verdict from what was not seen', async () => {
  for (const o of [{ surface: 'nauvis' }, { free: false }, { unseen: true }]) {
    const x = world({ things: [chest(500), inserter('biochamber')], known: [breeder()], ...o });
    assert.equal(await x.look(), undefined);
    assert.deepEqual(x.w.said, []);
  }
});

test('no egg anywhere is told once, and again only after an egg was back', async () => {
  const b = breeder(), { look, set, w } = world({ things: [b], known: [b] });
  assert.equal(await look(), egglessText(b.position));
  assert.equal(await look(), undefined);
  set(breeder({ status: 'working' }));
  assert.equal(await look(), undefined);
  set(breeder());
  assert.equal(await look(), egglessText(b.position));
  assert.equal(w.said.length, 2);
});

test('an egg in the bag, the store, a breeder or a chest is an egg', async () => {
  const b = breeder(), held = breeder({ contents: [{ name: 'pentapod-egg', count: 1 } as never] });
  const inChest: Hovered = { name: 'passive-provider-chest', type: 'logistic-container', position: { x: 1.5, y: 1.5 }, contents: [{ name: 'pentapod-egg', count: 3 } as never] };
  for (const o of [{ things: [b], bag: [{ name: 'pentapod-egg', count: 1 }] }, { things: [b], stored: 2 }, { things: [held] }, { things: [b, inChest] }]) {
    assert.equal(await world({ known: [b], ...o }).look(), undefined);
  }
});

const fight = (over: Partial<Combat> = {}) => ({ surface: 'gleba', armour: null, magazines: 0, spare: 0, position: { x: 0, y: 0 }, enemies: [], ...over }) as unknown as Combat;
const stomper = { name: 'small-stomper-pentapod', kind: 'unit', count: 2, nearest: { x: 50, y: 10 }, distance: 51 };

test('a way past pentapods warns by what is missing', () => {
  const from = { x: 0, y: 0 }, to = { x: 100, y: 0 }, way = (c: Combat, nests: { x: number; y: number }[] = []) => pentapodWay(c, nests, from, to);
  assert.match(way(fight({ enemies: [stomper] }))!, /2 small-stomper-pentapod at 50, 10 and you carry no armour and no ammunition$/);
  assert.match(way(fight({ armour: 'heavy-armor' }), [{ x: 50, y: 5 }])!, /pentapod raft at 50, 5 and you carry no ammunition$/);
  assert.equal(way(fight({ enemies: [stomper], armour: 'heavy-armor', spare: 10 })), undefined);
  assert.equal(way(fight({ enemies: [stomper], surface: 'nauvis' })), undefined);
  assert.equal(way(fight({ enemies: [{ ...stomper, nearest: { x: 50, y: 31 } }] })), undefined);
  assert.equal(way(fight({}), [{ x: -10, y: 0 }]), undefined, 'leading off from it');
});

test('walk_to warns first and goes when the call accepts it', async () => {
  const walked: unknown[] = [];
  const h = { looks: { combat: async () => fight({ enemies: [stomper] }) }, self: async () => ({ position: { x: 0, y: 0 }, body_surface: 'gleba' }), walkTo: async (t: unknown) => { walked.push(t); return { ok: true, position: t }; } } as unknown as Hands;
  assert.equal(validateInput(walkTo.input_schema, { x: 100, y: 0 }), null);
  const r = await walkTo.run(h, { x: 100, y: 0 }) as { ok: boolean; reason?: string };
  assert.equal(r.ok, false);
  assert.match(r.reason!, /accept_danger true/);
  assert.equal(walked.length, 0);
  assert.equal((await walkTo.run(h, { x: 100, y: 0, accept_danger: true }) as { ok: boolean }).ok, true);
  assert.equal(walked.length, 1);
});
