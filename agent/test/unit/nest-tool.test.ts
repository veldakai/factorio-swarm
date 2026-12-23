// Unit: clear_nest's dry run counts each nest once, the map read and the screen read together, and counts the linked base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { Player } from '../../../rig/src/player.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { armourAdvice, begun, nestTool } from '../../src/nest-tool.ts';

/** The real Player over a bridge that answers the three senses: the map (no names), the screen (entity names) and combat. */
function hands(map: { x: number; y: number; worm: boolean }[], screen: { x: number; y: number; worm: boolean; name: string }[], turrets: { x: number; y: number }[] = []) {
  const bridge = { raw: async (r: any) => {
    const code = JSON.stringify(r);
    const out = code.includes('polluted') ? { nests: map, own: [], polluted: [], turrets }
      : code.includes('acid') ? { box: { x1: -60, y1: -40, x2: 60, y2: 40 }, nests: screen, turrets, acid: [] }
      : { tick: 1, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 120, loadedSlot: 1, selectedSlot: 1, spare: 0 };
    return { ok: true, result: JSON.stringify(out) };
  }, close() {} };
  const p = new Player(bridge as never, 't');
  Object.assign(p, { closeMap: async () => ({ ok: true }), self: async () => ({ inventory: [{ name: 'gun-turret', count: 6 }] }) });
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

test('dry run: aiming at the edge of a base counts all of it, and a medium worm on screen is refused', async () => {
  const map = [30, 65, 100, 135, 170, 205].map((x) => ({ x, y: 0, worm: false }));
  const r = await dry(hands(map, []), -5);
  assert.deepEqual([r.spawners, r.worms], [6, 0]);
  assert.match(r.advice, /do not: too big: 6 spawners/);
  const m = await dry(hands([{ x: 30, y: 0, worm: true }], [{ x: 30, y: 0, worm: true, name: 'medium-worm-turret' }]), 30);
  assert.deepEqual([m.worms, m.bring.piercing, m.advice, m.lacking.some((l: string) => /piercing-rounds-magazine/.test(l))], [1, 400, 'get what is lacking first', true]);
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
  const r = await dry(hands([{ x: 30, y: 0, worm: false }], []), 30);
  assert.equal(r.biters_seen, 0);
  assert.match(r.way, /^direct/);
  assert.match(r.armour, /no armour: call gear_up/);
  assert.match(armourAdvice(null, 50)!, /carry the steel: call gear_up first/);
  assert.match(armourAdvice('light-armor', 50)!, /gear_up/);
  assert.equal(armourAdvice('light-armor', 49), undefined);
  assert.equal(armourAdvice('heavy-armor', 500), undefined);
});

test('the deadline leaves room for the walk home on top of the time given', () => {
  assert.equal(nestTool().deadlineSeconds!({ max_seconds: 420, dry_run: false }), 420 + 45 + 120);
});
