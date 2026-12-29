// Unit: what lies in the bodies of dead players counts as stock: recorded at the death from the bag as last read, shared on the board, named
// where something is lacking, forgotten when emptied. The case is the owner's session of 2026-12-25, 00:21 (names invented).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Life } from '../../../rig/src/senses.ts';
import { lacking as tankLacks } from '../../../rig/src/routines/tank-nest.ts';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { AHEAD_TICKS, BagLog, bodiesHolding, DEATHS_TILES, contentsText, mergeBodies, NEST_TILES, ownBodies, rememberBody, teamBodies, type DeadBody } from '../../src/bodies.ts';
import { lackingIn, namesChests } from '../../src/chest-hint.ts';
import { DEATH_KIND, deathLine, makeDeathWatch, type DeathFact } from '../../src/death.ts';
import { kitPlaces } from '../../src/kit-places.ts';
import { TeamNests } from '../../src/losses-nests.ts';
import { ToolRegistry, type ToolResult } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const MIN = 3600, NOW = 500 * MIN, BODY = 'character-corpse';
const OLDER: DeadBody = { x: -323.4, y: 298.2, surface: 'nauvis', items: { 'cannon-shell': 50, coal: 20 }, tick: NOW - 26 * MIN, died: NOW - 26 * MIN, by: 'mira' };
const NEWER: DeadBody = { x: 15.5, y: 193.1, surface: 'nauvis', items: { 'gun-turret': 45, 'piercing-rounds-magazine': 1607 }, tick: NOW - 2 * MIN, died: NOW - 2 * MIN, by: 'mira' };
const AWAY: DeadBody = { x: 4, y: 5, surface: 'vulcanus', items: { 'cannon-shell': 200, 'gun-turret': 100 }, tick: NOW - 60 * MIN, died: NOW - 60 * MIN, by: 'mira' };
const EMPTIED: DeadBody = { x: 1, y: 1, surface: 'nauvis', items: {}, tick: NOW - MIN, gone: true, by: 'mira' };
const LACKS = { 'cannon-shell': 50, 'gun-turret': 40 };
const me = { position: { x: 0, y: 200 }, tick: NOW, inventory: [], crafting: [], render_mode: 'game', health: 250 };
const tool = (name: string, run: () => unknown) => new ToolRegistry().add({ name, description: '', input_schema: { type: 'object' } as never, effect: 'act', run: async () => run() as ToolResult } as never);
const tmp = (c: { after(f: () => void): void }): Board => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bodies-')); c.after(() => fs.rmSync(dir, { recursive: true, force: true })); return new Board(dir); };
/** tank_nest's own words for an empty bag. */
const lacking = tankLacks({ shells: 50, turrets: 40, magazines: 1000, packs: 20 } as never, { inventory: [], armour: 'heavy-armor', tank: { where: 'parked', fuel: 100 } });
const dry = { ok: true, dry_run: true, lacking, advice: `get what is lacking first: ${lacking.join('; ')}` };

test('the case: shells in the older own body, turrets in the newer one; the one on another planet is not needed, the emptied one not named', async () => {
  const f = fakeHands({ self: async () => me });
  for (const b of [OLDER, NEWER, AWAY, EMPTIED]) rememberBody(f.memory, b);
  const r = await namesChests(tool('tank_nest', () => dry)).get('tank_nest')!.run(f.hands, { dry_run: true }) as unknown as { in_bodies: string; in_chests?: string; advice: string };
  assert.equal(r.in_bodies, 'your body at 15.5, 193.1 on nauvis: 45 gun-turret and 1607 piercing-rounds-magazine (17 tiles from you, died 2 min ago); your body at -323.4, 298.2 on nauvis: 50 cannon-shell (338 tiles from you, died 26 min ago)');
  assert.equal(r.in_chests, undefined);
  assert.equal(r.advice, dry.advice);
});

test('a body on another planet is named when none here holds the rest, and where the agent is', () => {
  const o = { lacking: LACKS, from: me.position, here: 'nauvis', tick: NOW, agent: 'mira' };
  assert.equal(bodiesHolding([AWAY, NEWER], o).text, 'your body at 15.5, 193.1 on nauvis: 45 gun-turret (17 tiles from you, died 2 min ago); your body at 4, 5 on vulcanus: 200 cannon-shell and 100 gun-turret (you are on nauvis, died 60 min ago)');
  assert.equal(bodiesHolding([EMPTIED, { ...OLDER, gone: true }], o).text, '');
  assert.equal(bodiesHolding([1, 2, 3, 4].map((x) => ({ ...OLDER, x: x * 100, items: { 'cannon-shell': 1 } })), o).text.split('; ').length, 3, 'three at most');
});

test('a nest known near the body is told, at 50 tiles and not beyond', () => {
  const say = (x: number, worm = false) => bodiesHolding([{ ...OLDER, x: 0, y: 0 }], { lacking: { 'cannon-shell': 5 }, from: { x: 0, y: 9 }, here: 'nauvis', tick: NOW, nests: () => [{ x: 400, y: 0, worm: true }, { x, y: 0, worm }] }).text;
  assert.match(say(NEST_TILES), /; careful: a biter nest 50 tiles from it, fetch it only when the way and the place are open, else leave it\)$/);
  assert.match(say(22.4, true), /; careful: a worm 22 tiles from it, fetch it only when the way and the place are open, else leave it\)$/);
  assert.doesNotMatch(say(NEST_TILES + 0.1), /careful/);
});

test('a safe body with nearly all comes before a full one beside a nest, also when it is farther', () => {
  const near = { ...NEWER, x: 0, y: 210, items: { 'gun-turret': 40 } }, safe = { ...NEWER, x: 300, y: 200, items: { 'gun-turret': 39 } };
  const o = { lacking: { 'gun-turret': 40 }, from: me.position, here: 'nauvis', tick: NOW, agent: 'mira', nests: () => [{ x: 0, y: 230, worm: false }] };
  assert.equal(bodiesHolding([near, safe], o).text, 'your body at 300, 200 on nauvis: 39 gun-turret (300 tiles from you, died 2 min ago); your body at 0, 210 on nauvis: 40 gun-turret (10 tiles from you, died 2 min ago; careful: a biter nest 20 tiles from it, fetch it only when the way and the place are open, else leave it)');
  assert.match(bodiesHolding([near, { ...safe, surface: 'vulcanus' }], o).text, /^your body at 0, 210 on nauvis/, 'the own planet comes first all the same');
  const only = bodiesHolding([near, { ...safe, surface: 'vulcanus' }, safe], { ...o, safe: true });
  assert.deepEqual([only.text, only.enough], ['your body at 300, 200 on nauvis: 39 gun-turret (300 tiles from you, died 2 min ago)', false]);
});

test('two deaths near each other are a warning with no nest known, the emptied one counted, at 30 tiles and not beyond nor on another planet', () => {
  const say = (other: Partial<DeadBody>) => bodiesHolding([NEWER, { ...EMPTIED, x: NEWER.x, y: NEWER.y + 3, ...other }], { lacking: { 'gun-turret': 40 }, from: me.position, here: 'nauvis', tick: NOW, agent: 'mira' }).text;
  assert.equal(say({}), 'your body at 15.5, 193.1 on nauvis: 45 gun-turret (17 tiles from you, died 2 min ago; careful: 2 deaths near it, fetch it only when the way and the place are open, else leave it)');
  assert.match(say({ x: NEWER.x + DEATHS_TILES, y: NEWER.y }), /careful/);
  for (const far of [{ x: NEWER.x + DEATHS_TILES + 0.1, y: NEWER.y }, { surface: 'vulcanus' }]) assert.doesNotMatch(say(far), /careful/);
});

test('board_request names a body without a warning: enough of it once instead of asking, a part of it with the request; one with a warning never', async (c) => {
  const f = fakeHands({ self: async () => me });
  for (const b of [NEWER, OLDER, AWAY]) rememberBody(f.memory, b);
  const req = (board: Board) => { const t = withBoard(new ToolRegistry(), board, 'mira', async () => NOW).tools.get('board_request')!; return (text: string) => t.run(f.hands, { text }) as Promise<Record<string, unknown>>; };
  const ask = req(tmp(c));
  const no = await ask('need: 40 gun turrets at the wall');
  assert.equal(no.ok, false);
  assert.equal(no.reason, 'not sent: bodies of dead players hold it already (take_from character-corpse): your body at 15.5, 193.1 on nauvis: 45 gun-turret (17 tiles from you, died 2 min ago). If that is gone or too little, ask again.');
  assert.equal((await ask('need: 40 gun turrets at the wall')).ok, true, 'asked again it posts');
  const part = await ask('need: 60 gun turrets at the gate');
  assert.equal(part.ok, true);
  assert.equal(part.in_bodies, 'a part of it lies in bodies of dead players (take_from character-corpse): your body at 15.5, 193.1 on nauvis: 45 gun-turret (17 tiles from you, died 2 min ago)');
  assert.match(String((await req(tmp(c))('need: 20 coal at me')).reason), /: 20 coal \(338 tiles/, 'an item without a recipe too');
  rememberBody(f.memory, { ...EMPTIED, x: NEWER.x, y: NEWER.y + 3 });
  const kills = await req(tmp(c))('need: 40 gun turrets at the wall');
  assert.deepEqual([kills.ok, kills.in_bodies], [true, undefined]);
});

test('craft and clear_nest failures name bodies in the reason, after the chests', async () => {
  const f = fakeHands({ self: async () => me });
  rememberBody(f.memory, { ...OLDER, items: { 'plastic-bar': 400 } });
  rememberBody(f.memory, NEWER);
  f.memory.remember('at', 'c', { name: 'iron-chest', type: 'container', position: { x: 3, y: 4 }, contents: [{ name: 'plastic-bar', count: 9 }] }, { tick: NOW - MIN, wall: 0 });
  const craft = await namesChests(tool('craft', () => ({ ok: false, reason: 'missing for 25 cannon shell', missing: { 'plastic-bar': 50 } }))).get('craft')!.run(f.hands, {}) as { reason: string };
  assert.equal(craft.reason, 'missing for 25 cannon shell. In chests: iron-chest at 3, 4: 9 plastic-bar (seen 60 s ago). Fetch it with take_from. In bodies of dead players (take_from character-corpse): your body at -323.4, 298.2 on nauvis: 400 plastic-bar (338 tiles from you, died 26 min ago)');
  const nest = await namesChests(tool('clear_nest', () => ({ ok: false, reason: 'broke off: a medium-worm-turret there and you lack: 8 more gun-turret (you carry 0, need 8)' }))).get('clear_nest')!.run(f.hands, {}) as { reason: string };
  assert.match(nest.reason, /need 8\)\. In bodies of dead players \(take_from character-corpse\): your body at 15\.5, 193\.1 on nauvis: 45 gun-turret/);
});

test('what the nest tools say is lacking, as items', () => {
  assert.deepEqual(lackingIn({}, dry as never), { 'cannon-shell': 50, 'gun-turret': 40, 'piercing-rounds-magazine': 1000, 'repair-pack': 20 });
  assert.deepEqual(lackingIn({}, { ok: false, reason: 'lacking: a tank within 60 tiles or in your bag; 40 more gun-turret (you have 0, need 40)' }), { tank: 1, 'gun-turret': 40 });
  assert.deepEqual(lackingIn({}, { ok: true, lacking: ['8 more firearm-magazine or piercing-rounds-magazine (you carry 0, need 8)', '3 more magazines (x)'] }), { 'firearm-magazine': 8, 'piercing-rounds-magazine': 8 });
  assert.deepEqual(lackingIn({}, { ...dry, advice: 'do not: too big' } as never), {}, 'a nest not to be gone at needs no kit');
  assert.deepEqual(lackingIn({}, { ok: true, lacking: [] }), {});
});

test('a mate knows a body from the board, on every surface, with its nest there; emptied by the mate it is gone for its owner too', async (c) => {
  const board = tmp(c), juno = new Board(board.dir), f = fakeHands({ self: async () => me }), mira = new Memory();
  juno.surface = 'vulcanus';
  fs.writeFileSync(path.join(board.dir, 'nests.json'), JSON.stringify({ tick: 1, gone: [], nests: [{ x: -323.4, y: 328.2, worm: false }] }));
  assert.equal(new TeamNests(board.dir).list().length, 1);
  for (const b of [OLDER, NEWER]) rememberBody(mira, b);
  await teamBodies(board, 'mira', mira, NOW);
  f.memory.moveTo('vulcanus');
  const need = async () => (await namesChests(tool('craft', () => ({ ok: false, reason: 'x', missing: { 'cannon-shell': 5 } })), { board: juno, agent: 'juno' }).get('craft')!.run(f.hands, {}) as { reason: string }).reason;
  assert.match(await need(), /: mira's body at -323\.4, 298\.2 on nauvis: 50 cannon-shell \(you are on vulcanus, died 26 min ago; careful: a biter nest 30 tiles from it, fetch it only when the way and the place are open, else leave it\)$/);
  f.memory.moveTo('nauvis');
  juno.surface = 'nauvis';
  const take = (i: object, r: object) => namesChests(tool('take_from', () => r), { board: juno, agent: 'juno' }).get('take_from')!.run(f.hands, { name: BODY, x: -323.4, y: 298, count: 0, ...i });
  await take({ item: 'cannon-shell' }, { ok: true, taken: { 'cannon-shell': 30 } });
  assert.match(await need(), /20 cannon-shell/);
  await take({}, { ok: true, taken: { 'cannon-shell': 5, coal: 20 }, left: { slots: 1, holds: { 'cannon-shell': 15 } } });
  assert.match(await need(), /15 cannon-shell/);
  await take({}, { ok: true, taken: { 'cannon-shell': 15 } });
  assert.equal(await need(), 'x');
  await teamBodies(board, 'mira', mira, NOW);
  assert.ok(ownBodies(mira).find((b) => b.x === OLDER.x)!.gone, 'the owner knows it');
  assert.ok(!ownBodies(mira).find((b) => b.x === NEWER.x)!.gone);
});

test('not found, or no longer marked on the map: the body is gone; with another place on the screen nothing is concluded', async () => {
  const run = async (over: object, corpses: { x: number; y: number }[], memory?: Memory) => {
    const f = fakeHands({ self: async () => ({ ...me, ...over }) });
    (f.hands as any).life = async (): Promise<Life> => ({ alive: true, tick: NOW, position: me.position, respawnTicks: null, body: 1, corpses: corpses.map((position) => ({ position, tick: 1 })) });
    if (memory) (f.hands.looks as any).memory = memory; else for (const b of [OLDER, NEWER]) rememberBody(f.memory, b);
    return { f, reason: (await namesChests(tool('craft', () => ({ ok: false, reason: 'x', missing: LACKS }))).get('craft')!.run(f.hands, {}) as { reason: string }).reason };
  };
  const a = await run({}, [NEWER]);
  assert.match(a.reason, /45 gun-turret/);
  assert.doesNotMatch(a.reason, /cannon-shell/);
  assert.match((await run({ render_mode: 'chart' }, [])).reason, /45 gun-turret.*50 cannon-shell/);
  await namesChests(tool('take_from', () => ({ ok: false, reason: 'not found' }))).get('take_from')!.run(a.f.hands, { name: BODY, x: 15.5, y: 193.1, count: 0 });
  assert.equal((await run({}, [NEWER], (a.f.hands.looks as any).memory)).reason, 'x');
});

test('the newest knowledge wins, a body stays gone against an older look, and one from far later than now is another game\'s', () => {
  const gone = { ...OLDER, items: {}, tick: NOW - MIN, gone: true as const };
  assert.deepEqual(mergeBodies([gone], [OLDER], NOW), [gone]);
  assert.deepEqual(mergeBodies([OLDER], [{ x: OLDER.x, y: OLDER.y, surface: 'nauvis', items: { coal: 1 }, tick: NOW }], NOW), [{ ...OLDER, items: { coal: 1 }, tick: NOW }], 'whose it is stays');
  assert.deepEqual(mergeBodies([], [{ ...OLDER, tick: NOW + AHEAD_TICKS + 1 }], NOW), []);
  assert.equal(mergeBodies([], [{ ...OLDER, tick: NOW + AHEAD_TICKS }], NOW).length, 1, 'the clocks of two agents differ a little');
  const mates = { ...gone, tick: 1003 };
  assert.deepEqual(mergeBodies([mates], [{ ...OLDER, tick: 900 }], 1000), [mates], 'a slightly older clock does not bring it back');
  assert.equal(mergeBodies([], [{ ...OLDER, tick: NOW }], NOW).length, 1);
});

test('the bodies survive a restart and a change of planet', () => {
  const m = new Memory(), back = new Memory();
  rememberBody(m, OLDER);
  m.moveTo('vulcanus');
  back.restore(JSON.parse(JSON.stringify(m.snapshot())));
  assert.deepEqual([ownBodies(m), ownBodies(back)], [[OLDER], [OLDER]]);
});

test('the words: the five largest amounts, and every turret, shell, magazine and module', () => {
  assert.equal(contentsText({ 'iron-plate': 900, stone: 800, coal: 700, wood: 600, 'copper-plate': 500, pipe: 400, 'gun-turret': 45, 'cannon-shell': 50, 'speed-module-3': 2, 'firearm-magazine': 9, rail: 1 }),
    '900 iron-plate, 800 stone, 700 coal, 600 wood, 500 copper-plate, 50 cannon-shell, 45 gun-turret, 9 firearm-magazine, 2 speed-module-3 and 2 more kinds');
});

test('two deaths while a tool ran: each body has the bag of its own life, and the line after the respawn says what the last one holds', async () => {
  const bags = new BagLog(), memory = new Memory(), bag = (tick: number, items: Record<string, number>, health: number | null = 250) => bags.note({ tick, health, inventory: Object.entries(items).map(([name, count]) => ({ name, count, quality: 'normal' })), guns: [], ammo: [{ name: 'firearm-magazine', count: 10, quality: 'normal' }], cursor: null } as never);
  let life: Life = { alive: true, tick: 100, position: { x: 0, y: 0 }, respawnTicks: null, body: 1, corpses: [] }, shared = 0;
  const watch = makeDeathWatch({ agent: 'mira', memory, clock: { tick: async () => 9000 }, share: async () => { shared++; },
    hands: { life: async () => life, ready: async () => ({ ok: true }), bag: async () => bag(100, { 'cannon-shell': 50 }), held: (a, u) => bags.held(a, u) } });
  assert.equal(await watch.probe(), undefined, 'the bag is read here');
  bag(1000, {}, null); // dead
  bag(2000, {}); bag(3000, { 'gun-turret': 45, 'piercing-rounds-magazine': 1607 });
  bag(6000, {});
  life = { ...life, tick: 9000, body: 3, corpses: [{ position: { x: 15.5, y: 193.1 }, tick: 5000 }, { position: { x: -323.4, y: 298.2 }, tick: 900 }] };
  const d = (await watch.probe())!;
  await watch.recover(d);
  assert.equal(shared, 1);
  assert.deepEqual(ownBodies(memory).map((b) => [b.died, b.items]), [[900, { 'cannon-shell': 50, 'firearm-magazine': 10 }], [5000, { 'gun-turret': 45, 'piercing-rounds-magazine': 1607, 'firearm-magazine': 10 }]]);
  const f = memory.recall<DeathFact>(DEATH_KIND, 'me', { tick: 0, wall: 0 })!.value;
  assert.match(deathLine(f, 9000, 'nauvis', { from: { x: 0, y: 0 } }), /to take everything back at once\. It holds 1607 piercing-rounds-magazine, 45 gun-turret, 10 firearm-magazine and it is 194 tiles from you\. You do not know what killed you/);
  assert.match(deathLine({ ...f, surface: 'vulcanus' }, 9000, 'nauvis', { from: { x: 0, y: 0 } }), /get new equipment here\. It holds 1607 piercing-rounds-magazine, 45 gun-turret, 10 firearm-magazine\.$/);
  assert.match(deathLine(f, 9000, 'nauvis', { emptied: true }), /look at your inventory\. The corpse with your items is empty or gone by now\.$/);
  assert.match(deathLine(f, 9000, 'nauvis', { before: 1 }), / You have died 2 times near that place: do not go back without a better kit or a mate\.$/);
  assert.doesNotMatch(deathLine(f, 9000, 'nauvis', { before: 0 }), /You have died/);
});

test('without any read of the bag in that life nothing is claimed of the body', async () => {
  const memory = new Memory();
  memory.remember('inventory', 'me', [{ name: 'coal', count: 5 }], { tick: 50, wall: 0 });
  let life: Life = { alive: true, tick: 100, position: { x: 0, y: 0 }, respawnTicks: null, body: 1, corpses: [{ position: { x: 9, y: 9 }, tick: 60 }] };
  const watch = makeDeathWatch({ agent: 'mira', memory, clock: { tick: async () => 900 }, hands: { life: async () => life, ready: async () => ({ ok: true }) } });
  await watch.probe();
  life = { ...life, body: 2, corpses: [{ position: { x: 1, y: 1 }, tick: 500 }, ...life.corpses] };
  const d = (await watch.probe())!;
  assert.equal(d.holds, undefined);
  await watch.recover(d);
  assert.deepEqual(ownBodies(memory).map((b) => [b.died, b.items]), [[60, { coal: 5 }]]); // the look at tick 50 belongs to the life that ended at 60
});

test('the kit turn of the combat role names the bodies too', () => {
  assert.match(kitPlaces({ lacking: { 'gun-turret': 5 }, bag: [], recipes: {}, chests: [], bodies: 'your body at 1, 2 on nauvis: 45 gun-turret (3 tiles from you, died 2 min ago)', memory: new Memory(), from: me.position, tick: NOW }), /^Bodies of dead players that hold some \(take_from character-corpse\): your body at 1, 2 on nauvis: 45 gun-turret \(3 tiles from you, died 2 min ago\)\./);
});
