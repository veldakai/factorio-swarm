// Unit: clear_nest's dry run counts each nest once, the map read and the screen read together, and counts the linked base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { Player } from '../../../rig/src/player.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { armourAdvice, begun, nestTool, oldSight } from '../../src/nest-tool.ts';
import { notBiterNest } from '../../../rig/src/routines/clear-nest.ts';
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
    const advice = name === 'gleba-spawner-small'
      ? '4 gun-turret, 4 magazines each, 15 tiles off on dry ground; when no wriggler comes any more, fight.'
      : 'do not go there; no laser turrets and no laser_strike against pentapods; artillery (playbook gleba-base).';
    assert.ok(r.reason.startsWith(`not started: clear_nest is for biter nests only (biter-spawner, spitter-spawner); ${name} there, whose pentapods kill you: ${advice}`), r.reason);
  }
  const r = await dry(named('biter-spawner'), 30);
  assert.deepEqual([r.ok, r.spawners], [true, 1], JSON.stringify(r));
  // The routine itself, for a caller that names them: nothing is walked.
  assert.match(notBiterNest([{ x: 0, y: 0, worm: false, name: 'gleba-spawner' }, { x: 9, y: 0, worm: true, name: 'small-worm-turret' }])!, /gleba-spawner there/);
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
