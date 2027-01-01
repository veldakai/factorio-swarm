// Unit: clear_nest's dry run counts each nest once, the map read and the screen read together, and counts the linked base.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Player } from '../../../rig/src/player.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { armourAdvice, begun, nestTool, oldSight } from '../../src/nest-tool.ts';
import { DEATH_KIND } from '../../src/death.ts';
import { useNests, TeamNests } from '../../src/losses-nests.ts';
import { notBiterNest, raftPlan } from '../../../rig/src/routines/clear-nest.ts';
import { LIMIT_KIT, noteSight, OLD_SIGHT_MS } from '../../../rig/src/routines/clear-nest.ts';

/** The real Player over a bridge that answers the three senses: the map (no names), the screen (entity names) and combat. */
function hands(map: { x: number; y: number; worm: boolean }[], screen: { x: number; y: number; worm: boolean; name: string }[], turrets: { x: number; y: number }[] = [], { fresh = true, armour = 'light-armor' as string | null, heavy = true, inventory = [] as { name: string; count: number }[], enemies = [] as unknown[] } = {}) {
  const bridge = { raw: async (r: any) => {
    const code = JSON.stringify(r);
    const out = code.includes('A.places') ? Array(600).fill(fresh) : code.includes('polluted') ? { nests: map, own: [], polluted: [], turrets }
      : code.includes('crafting_queue_size') ? { guns: [false, false, false], ammo: [false, false, false], armor: armour ?? false, selected: 1, known: { gun: true, armor: heavy }, queued: [] } : code.includes('acid') ? { box: { x1: -60, y1: -40, x2: 60, y2: 40 }, nests: screen, turrets, acid: [] }
      : { tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 120, loadedSlot: 1, selectedSlot: 1, spare: 0, armour, enemies };
    return { ok: true, result: JSON.stringify(out) };
  }, close() {} };
  const p = new Player(bridge as never, 't');
  Object.assign(p, { closeMap: async () => ({ ok: true }), self: async () => ({ inventory: [{ name: 'gun-turret', count: 6 }, ...inventory] }) });
  const rect = { left_top: { x: -200, y: -200 }, right_bottom: { x: 200, y: 200 } };
  return noBoardHands(Object.assign(p, { looks: { p, map: async () => ({ ok: true, value: { rect } }) } }) as never);
}
const dry = (h: ReturnType<typeof hands>, x: number) => nestTool().run(h, { x, y: 0, max_seconds: 240, dry_run: true }) as Promise<any>;

test('a look at the map that shows no nest there drops it from what is remembered', async () => {
  const h = hands([{ x: 30, y: 0, worm: false }], []), memory = new Memory();
  Object.assign((h as any).looks, { memory });
  memory.remember('threats', 'me', { lines: [], radius: 96, nests: [{ x: 30, y: 0, worm: false }, { x: 60, y: 0, worm: false }, { x: 900, y: 0, worm: false }] }, { tick: 1, wall: 1 });
  await dry(h, 30);
  assert.deepEqual(memory.recall<any>('threats', 'me', { tick: 1, wall: 1 })!.value.nests.map((n: any) => n.x), [30, 900]);
});

test('after a restart a fogged nest the memory holds stays known through a dry run', async () => {
  const h = hands([{ x: 30, y: 0, worm: false }], []), memory = new Memory();
  Object.assign((h as any).looks, { memory });
  const bridge = (h as any).looks.p.bridge, raw = bridge.raw;
  bridge.raw = async (r: any) => { // as the real sense: a fogged nest is listed only when the caller knows it
    const res = await raw(r), sent = /\[==\[(.*)\]==\]/.exec(r.code ?? '')?.[1];
    if (!sent || !r.code.includes('polluted')) return res;
    const out = JSON.parse(res.result);
    return { ok: true, result: JSON.stringify({ ...out, nests: [...out.nests, ...JSON.parse(sent).known.filter((n: any) => n.x === 100)] }) };
  };
  memory.remember('threats', 'me', { lines: [], radius: 96, nests: [{ x: 30, y: 0, worm: false }, { x: 100, y: 0, worm: false }] }, { tick: 1, wall: 1 });
  await dry(h, 30);
  assert.deepEqual(memory.recall<any>('threats', 'me', { tick: 1, wall: 1 })!.value.nests.map((n: any) => n.x), [30, 100]);
});

test('a waiting chat line is not a stop for the watch: the routine hears it and ends by itself', async () => {
  const h = hands([{ x: 30, y: 0, worm: false }], []);
  Object.assign(h, { closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), looks: { ...(h as any).looks, changed() {}, memory: { invalidate() {}, recall() {} } } });
  const tool = nestTool(async () => true);
  assert.equal(await tool.watch!(h)(), undefined);
  const r = await tool.run(h, { x: 30, y: 0, max_seconds: 240, dry_run: false }) as any;
  assert.deepEqual([r.ok, r.interrupted], [false, 'chat'], JSON.stringify(r));
});

test('dry run: 2 spawners and 1 small worm on screen and on the map are counted once', async () => {
  const names = [['biter-spawner', false, 30], ['spitter-spawner', false, 36], ['small-worm-turret', true, 33]] as const;
  const r = await dry(hands(names.map(([, worm, x]) => ({ x, y: 0, worm })), names.map(([name, worm, x]) => ({ x, y: 0, worm, name }))), 33);
  assert.deepEqual([r.ok, r.spawners, r.worms, r.advice.startsWith('go')], [true, 2, 1, true], JSON.stringify(r));
});

test('a gleba spawner is refused, dry or not, with what to do instead; a biter spawner still plans', async () => {
  const named = (name: string) => {
    const h = hands([{ x: 30, y: 0, worm: false }], []), bridge = (h as any).looks.p.bridge, raw = bridge.raw;
    bridge.raw = async (r: any) => (r.code?.includes('A.nests') ? { ok: true, result: JSON.stringify([{ i: 1, name }]) } : raw(r)); // off screen: only the map names it
    return h;
  };
  for (const name of ['gleba-spawner', 'gleba-spawner-small']) for (const dry_run of [true, false]) {
    const r = await nestTool().run(named(name), { x: 30, y: 0, max_seconds: 240, dry_run }) as any;
    assert.equal(r.ok, false, JSON.stringify(r));
    if (name === 'gleba-spawner-small') { assert.match(r.reason, /^not started: clear_nest does not walk or place at a pentapod nest; 1 small egg raft: /); continue; }
    const advice = 'do not go there; no laser turrets and no laser_strike against pentapods; artillery (playbook gleba-base).';
    assert.ok(r.reason.startsWith(`not started: clear_nest is for biter nests only (biter-spawner, spitter-spawner); ${name} there, whose pentapods kill you: ${advice}`), r.reason);
  }
  const r = await dry(named('biter-spawner'), 30);
  assert.deepEqual([r.ok, r.spawners], [true, 1], JSON.stringify(r));
  // The routine itself, for a caller that names them: nothing is walked.
  assert.match(notBiterNest([{ x: 0, y: 0, worm: false, name: 'gleba-spawner' }, { x: 9, y: 0, worm: true, name: 'small-worm-turret' }])!, /gleba-spawner there/);
});

/** A map of spawners at these places, named by the sense that names them. */
function pentapods(names: string[], opts: Parameters<typeof hands>[3] = {}) {
  const h = hands(names.map((_, i) => ({ x: 100 + 8 * i, y: 0, worm: false })), [], [], opts), bridge = (h as any).looks.p.bridge, raw = bridge.raw;
  bridge.raw = async (r: any) => (r.code?.includes('A.nests') ? { ok: true, result: JSON.stringify(names.map((name, i) => ({ i: i + 1, name }))) } : raw(r));
  return h;
}

test('small egg rafts give the turret-creep plan, dry or not, with what is held; the own gun keeps its magazines', async () => {
  const h = pentapods(['gleba-spawner-small', 'gleba-spawner-small']);
  Object.assign(h, { self: async () => ({ inventory: [{ name: 'gun-turret', count: 39 }, { name: 'firearm-magazine', count: 50 }], ammo: [{ name: 'firearm-magazine', count: 40 }], guns: [{ name: 'submachine-gun', count: 1 }] }) });
  for (const dry_run of [true, false]) {
    const r = await nestTool().run(h, { x: 100, y: 0, max_seconds: 240, dry_run }) as any;
    assert.deepEqual([r.ok, r.rafts, r.distance, r.need, r.carried], [false, [{ x: 100, y: 0 }, { x: 108, y: 0 }], 100, { turrets: 4, magazines: 80, magazines_at_least: 40 }, { turrets: 39, magazines: 80 }]);
    assert.equal(r.reason, 'not started: clear_nest does not walk or place at a pentapod nest; 2 small egg rafts: do the turret creep in plan yourself. You have 39 of 4 gun-turret and 80 of 80 magazines (40 at least)');
    assert.equal(r.plan.length, 5);
    assert.match(r.plan.join(' '), /outside 60 tiles.*about 14 tiles closer \(a place within 18 tiles.*within 18 tiles of the rafts.*pentapod-egg/);
  }
});

test('a big raft among the small ones, or a worm, gets no plan', async () => {
  const r = await dry(pentapods(['gleba-spawner-small', 'gleba-spawner']), 100);
  assert.equal(r.plan, undefined);
  assert.match(r.reason, /gleba-spawner and gleba-spawner-small there.*do not go there.*artillery/);
  assert.equal(raftPlan([{ x: 0, y: 0, worm: false, name: 'gleba-spawner-small' }, { x: 1, y: 0, worm: true, name: 'small-worm-turret' }], { x: 0, y: 0 }, { inventory: [] }), undefined);
  assert.equal(raftPlan([], { x: 0, y: 0 }, { inventory: [] }), undefined);
});

test('a remembered nest the map in sight no longer shows is said to be gone and forgotten; under fog or never held, today\'s sentence', async () => {
  const tail = '; nothing to clear here: go on with your order';
  const run = async (fresh: boolean, held: boolean) => {
    const h = hands([], [], [], { fresh }), memory = new Memory();
    Object.assign((h as any).looks, { memory });
    if (held) memory.remember('threats', 'me', { lines: [], radius: 96, nests: [{ x: 40, y: 107, worm: false }] }, { tick: 1, wall: 1 });
    return (await nestTool().run(h, { x: 40, y: 107, max_seconds: 240, dry_run: true }) as any).reason;
  };
  assert.equal(await run(true, true), `the nest at 40, 107 is gone${tail}`);
  const none = `no worm or spawner is charted within 40 tiles of there${tail}. This is no scan: do not try dry runs at guessed points, look_threats shows the nests on the map. No nest on this planet has been seen by you or the team.`;
  assert.equal(await run(true, false), none);
  assert.equal(await run(false, true), none);
});

test('a nest the team\'s list still holds under fog is named as out of sight, not as nothing to clear', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nests-'));
  try {
    const h = hands([], [], [], { fresh: false }), memory = new Memory(), list = new TeamNests(dir);
    Object.assign((h as any).looks, { memory });
    useNests(memory, { dir } as never, 't');
    list.saw([{ x: 40, y: 107, worm: false }], 1);
    const r = await nestTool().run(h, { x: 40, y: 107, max_seconds: 240, dry_run: true }) as any;
    assert.equal(r.reason, 'not started: no nest is in sight within 40 tiles of there, but the nest at 40, 107 is out of sight and the walking guard still counts it. Looking at the place on the map settles it: look_at there once it is in sight (no walk needed; a radar or roboport near it brings it in sight), then call clear_nest again');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the team\'s list forgets a gone nest, and says it gone again on the next call', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nests-'));
  try {
    const h = hands([], []), memory = new Memory(), list = new TeamNests(dir);
    Object.assign((h as any).looks, { memory });
    useNests(memory, { dir } as never, 't');
    list.saw([{ x: 40, y: 107, worm: false }], 1);
    for (let i = 0; i < 2; i++) assert.match((await nestTool().run(h, { x: 40, y: 107, max_seconds: 240, dry_run: true }) as any).reason, /^the nest at 40, 107 is gone/);
    assert.deepEqual(list.list(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('dry run: aiming at the edge of a base counts all of it, and a medium worm on screen is refused', async () => {
  const map = [30, 65, 100, 135, 170, 205].map((x) => ({ x, y: 0, worm: false }));
  const r = await dry(hands(map, []), -5);
  assert.deepEqual([r.spawners, r.worms], [6, 0]);
  assert.match(r.advice, /do not: too big: 6 spawners/);
  const m = await dry(hands([{ x: 30, y: 0, worm: true }], [{ x: 30, y: 0, worm: true, name: 'medium-worm-turret' }]), 30);
  assert.deepEqual([m.worms, m.bring.piercing, m.advice, m.lacking.some((l: string) => /piercing-rounds-magazine/.test(l))], [1, 400, 'get what is lacking first. Until you have them leave this nest: hold the side that faces it with loaded gun turrets and have the rounds made or fetched (playbook defence)', true]);
});

test('after a call that began and broke off, the next one there asks for less', async () => {
  const h = hands([30, 36, 42].map((x) => ({ x, y: 0, worm: false })), []);
  assert.deepEqual((await dry(h, 30)).bring, { turrets: 8, magazines: 300 });
  begun.set((h.looks as any).p, { at: { x: 30, y: 0 }, left: [{ x: 10, y: 0 }, { x: 12, y: 0 }] });
  const next = await dry(h, 30);
  assert.deepEqual([next.bring, next.lacking], [{ turrets: 6, magazines: 120 }, []]);
});

test('the tool text says what ends the routine, what does not, and what 5 spawners need', () => {
  const d = nestTool().description;
  assert.match(d, /person writes in chat/);
  assert.match(d, /NOW order on the team board and an attack on the base do not end it/);
  assert.match(d, /12 turrets, 400 magazines and a submachine gun/);
});

test('a call that breaks off remembers what stands out there; a turret fetched since is not counted', async () => {
  const nests = [30, 36, 42].map((x) => ({ x, y: 0, worm: false }));
  const h = hands(nests, nests.map((n) => ({ ...n, name: 'biter-spawner' })), [{ x: 10, y: 0 }]);
  Object.assign(h, { closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), self: async () => ({ inventory: [] }), looks: { ...(h as any).looks, changed() {}, memory: { invalidate() {}, recall() {} } } });
  const key = (h.looks as any).p;
  begun.set(key, { at: { x: 30, y: 0 }, left: [{ x: 10, y: 0 }, { x: 12, y: 5 }] });
  assert.match((await dry(h, 30)).lacking.join(), /5 more gun-turret \(you carry 1,/);
  const r = await nestTool().run(h, { x: 30, y: 0, max_seconds: 240, dry_run: false }) as any;
  assert.deepEqual(r.left_standing, [{ x: 10, y: 0 }], r.reason);
  assert.deepEqual(begun.get(key), { at: { x: 30, y: 0 }, left: [{ x: 10, y: 0 }] });
});

test('dry run names the way and the armour: none worn, and the steel for heavy armour', async () => {
  const r = await dry(hands([{ x: 30, y: 0, worm: false }], [], [], { armour: null }), 30);
  assert.equal(r.biters_seen, 0);
  assert.match(r.way, /^direct/);
  assert.deepEqual([r.armour, r.lacking], ['heavy-armor can be made now from 100 copper-plate and 50 steel-plate (the bag lacks 100 copper-plate and 50 steel-plate): call gear_up; light-armor (40 iron-plate) is enough where no medium worm stands: craft it and put it on', []]); // one spawner: advice only
  assert.match(armourAdvice(null, 50)!, /carry the steel: call gear_up first/);
  assert.match(armourAdvice('light-armor', 50)!, /gear_up/);
  assert.equal(armourAdvice('light-armor', 49), undefined);
  assert.equal(armourAdvice('heavy-armor', 500), undefined);
});

test('without armour and with 2 spawners it refuses, dry or not, and names the armour that can be made now and its parts', async () => {
  const nests = [30, 36].map((x) => ({ x, y: 0, worm: false }));
  const inventory = [{ name: 'copper-plate', count: 100 }, { name: 'steel-plate', count: 40 }];
  const d = await dry(hands(nests, [], [], { armour: null, inventory }), 30);
  assert.deepEqual([d.lacking, d.advice], [['armour worn (you wear none, and it has 2 spawners)'], 'get what is lacking first']);
  assert.match(d.armour, /^heavy-armor can be made now from 100 copper-plate and 50 steel-plate \(the bag lacks 10 steel-plate\): call gear_up; light-armor \(40 iron-plate\) is enough where no medium worm stands: craft it and put it on$/);
  for (const [heavy, said] of [[true, /not started, you lack: armour worn .*2 spawners\): heavy-armor can be made now from 100 copper-plate and 50 steel-plate/], [false, /light-armor can be made now from 40 iron-plate \(the bag lacks 40 iron-plate\): craft it and put it on \(heavy-armor is not researched\)/]] as const) {
    const h = hands(nests, nests.map((n) => ({ ...n, name: 'biter-spawner' })), [], { armour: null, heavy, inventory });
    Object.assign(h, { closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), looks: { ...(h as any).looks, changed() {}, memory: { invalidate() {}, recall() {} } } });
    assert.match((await nestTool().run(h, { x: 30, y: 0, max_seconds: 240, dry_run: false }) as any).reason, said);
  }
  assert.deepEqual((await dry(hands(nests, []), 30)).lacking, [], 'light armour is armour');
});

test('dry run: a sight over 10 minutes old, or of unknown age, is said and asks for the parts of the biggest size; at 10 minutes it does not', async () => {
  const nests = [{ x: 30, y: 0, worm: false }], h = hands(nests, [], [], { fresh: false }), bridge = (h as any).looks.p.bridge;
  const unknown = await dry(h, 30);
  assert.match(unknown.sight, /when it was last seen is not known: it may have grown/);
  assert.deepEqual(unknown.bring, LIMIT_KIT);
  assert.match(unknown.lacking.join('; '), /14 more gun-turret.*980 more magazines.*400 more piercing.*heavy-armor worn/);
  assert.match(unknown.advice, /biggest nest this takes.*go to 50 tiles from it and call dry_run again/);
  noteSight(bridge, nests, Date.now() - OLD_SIGHT_MS - 5 * 60_000);
  assert.match((await dry(h, 30)).sight, /last seen 15 minutes ago: it may have grown/);
  noteSight(bridge, nests, Date.now() - OLD_SIGHT_MS + 5000);
  const young = await dry(h, 30);
  assert.deepEqual([young.sight, young.bring, young.lacking], [undefined, { turrets: 4, magazines: 80 }, []]);
  assert.deepEqual([oldSight(OLD_SIGHT_MS), typeof oldSight(OLD_SIGHT_MS + 1)], [undefined, 'string']);
  assert.equal((await dry(hands(nests, []), 30)).sight, undefined, 'in sight now');
});

test('the deadline leaves room for the walk home on top of the time given', () => {
  assert.equal(nestTool().deadlineSeconds!({ max_seconds: 420, dry_run: false }), 420 + 45 + 120);
});

test('dry run: a big biter, a medium or a big spitter on screen is named and the nest refused, also in the next calls when it is out of sight', async () => {
  const enemies: unknown[] = [{ name: 'medium-spitter', kind: 'unit', count: 2, nearest: { x: 30, y: 0 }, distance: 30 }];
  const h = hands([{ x: 30, y: 0, worm: false }], [], [], { enemies });
  Object.assign(h, { closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), looks: { ...(h as any).looks, changed() {}, memory: { invalidate() {}, recall() {} } } });
  assert.match((await dry(h, 30)).advice, /^do not: too strong: medium-spitter seen .*Instead hold the base/);
  enemies.length = 0;
  assert.match((await dry(h, 30)).advice, /^do not: too strong: medium-spitter/);
  assert.match((await nestTool().run(h, { x: 30, y: 0, max_seconds: 240, dry_run: false }) as any).reason, /^not started: too strong: medium-spitter/);
  assert.equal((await dry(h, 30)).next, undefined, 'no tank at hand');
  const armed = hands([{ x: 30, y: 0, worm: false }], [], [], { enemies: [{ name: 'medium-spitter', kind: 'unit', count: 2, nearest: { x: 30, y: 0 }, distance: 30 }], inventory: [{ name: 'tank', count: 1 }] });
  Object.assign(armed, { closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), looks: { ...(armed as any).looks, changed() {}, memory: { invalidate() {}, recall() {} } } });
  assert.match((await dry(armed, 30)).next, /^your tank is at hand: call tank_nest at 30, 0 with dry_run true/);
  assert.match((await nestTool().run(armed, { x: 30, y: 0, max_seconds: 240, dry_run: false }) as any).next, /call tank_nest at 30, 0/);
  const lasered = (done: string[]) => Object.assign(armed, { looks: { ...(armed as any).looks, memory: { invalidate() {}, recall: (kind: string) => (kind === 'technologies' ? { value: { researched: done } } : undefined) } } });
  lasered(['laser-turret', 'construction-robotics']);
  assert.equal((await dry(armed, 30)).next, 'call laser_strike with action creep and dry_run true at 30, 0', 'with lasers and robots the nest is laser_strike\'s');
  assert.equal((await nestTool().run(armed, { x: 30, y: 0, max_seconds: 240, dry_run: false }) as any).next, 'call laser_strike with action creep and dry_run true at 30, 0');
  lasered(['laser-turret']);
  assert.match((await dry(armed, 30)).next, /tank_nest/, 'no construction robots: as before');
  enemies.push({ name: 'medium-biter', kind: 'unit', count: 2, nearest: { x: 30, y: 0 }, distance: 30 });
  const other = await dry(hands([{ x: 30, y: 0, worm: false }], [], [], { enemies }), 30); // another client has seen no spitter
  assert.deepEqual([other.advice, other.bring.piercing], ['get what is lacking first. Until you have them leave this nest: hold the side that faces it with loaded gun turrets and have the rounds made or fetched (playbook defence)', 400]);
});

test('dry run: medium biters seen ask for 400 piercing rounds and name a chest the agent saw them in; at 400 it goes', async () => {
  const nests = [{ x: 30, y: 0, worm: false }], enemies = [{ name: 'medium-biter', kind: 'unit', count: 1, nearest: { x: 30, y: 0 }, distance: 30 }];
  const rounds = (count: number) => hands(nests, [], [], { enemies, inventory: [{ name: 'piercing-rounds-magazine', count }] });
  const h = rounds(399), memory = new Memory();
  Object.assign((h as any).looks, { memory });
  memory.remember('at', 'iron-chest@5,6', { name: 'iron-chest', type: 'container', position: { x: 5, y: 6 }, contents: [{ name: 'piercing-rounds-magazine', count: 800 }] }, { tick: 1, wall: 1 });
  assert.match((await dry(h, 30)).lacking.join('; '), /1 more piercing-rounds-magazine \(you carry 399, need 400: medium biters or spitters were seen on this map\): you saw 800 in the iron-chest at 5, 6/);
  assert.deepEqual((await dry(rounds(400), 30)).lacking, []);
});

test('after an own death within the hour the plan is the strict one, also when the death lies beyond the rafts\' own 80 tiles', async () => {
  const h = pentapods(['gleba-spawner-small']), memory = new Memory();
  Object.assign((h as any).looks, { memory });
  memory.remember(DEATH_KIND, 'past', [{ x: -20, y: 0, surface: memory.surface, at: Date.now() }], { tick: 1, wall: Date.now() }); // 120 tiles from the raft
  const r = await dry(h, 100);
  assert.equal(r.need.turrets, 8);
  assert.match(r.plan[1], /^you died near there lately.*4 loaded gun-turret within 30 tiles/);
});

test('a call on empty ground names the charted nests, nearest first, and the way for egg rafts', async () => {
  const h = hands([], []), memory = new Memory();
  Object.assign((h as any).looks, { memory });
  Object.assign(h, { self: async () => ({ position: { x: 0, y: 0 }, inventory: [] }) });
  memory.remember('threats', 'me', { lines: [], radius: 96, nests: [{ x: 900, y: 0, worm: false, name: 'gleba-spawner' }, { x: 300, y: 400, worm: false, name: 'gleba-spawner-small' }] }, { tick: 1, wall: 1 });
  const r = await dry(h, 30);
  assert.equal(r.reason, 'no worm or spawner is charted within 40 tiles of there; nothing to clear here: go on with your order. This is no scan: do not try dry runs at guessed points, look_threats shows the nests on the map. Charted nests you or the team have seen on this planet, nearest first: gleba-spawner-small at 300, 400 (500 tiles); gleba-spawner at 900, 0 (900 tiles). Egg rafts: for small ones clear_nest dry_run at their place gives the turret creep; bigger ones only artillery (playbook gleba-base, When it stands).');
});
