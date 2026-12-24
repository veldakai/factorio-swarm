import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Combat, Enemy } from '../../../rig/src/combat.ts';
import { fight, retreatPoint, unarmed, type FightHands } from '../../../rig/src/routines/fight.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { attackWatch, noteFoes } from '../../src/fight-tool.ts';
import { causeOf, seenEnemies } from '../../src/death.ts';
import { defaultTools, validateInput } from '../../src/tools.ts';

const biter = (distance: number, count = 1): Enemy => ({ name: 'small-biter', kind: 'unit', count, distance, nearest: { x: distance, y: 0 } });
const state = (o: Partial<Combat> = {}): Combat => ({
  tick: 1000, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', ammo: 'firearm-magazine', magazines: 5, loadedSlot: 1,
  selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts: [], ...o,
});
function setup(reads: (Combat | Error)[]) {
  const log: string[] = [], mouse: string[] = [];
  let t = 0, i = 0;
  const hands = {
    bridge: undefined as never, name: 'x',
    key: async (_c: string, down: boolean) => { log.push(down ? 'C down' : 'C up'); },
    tap: async (k: string) => { log.push(`tap ${k}`); },
    walkTo: async (to: { x: number; y: number }) => { log.push(`walk ${to.x},${to.y}`); t += 1000; return { ok: false }; },
    closeMap: async () => {}, closeGui: async () => {}, wheel: async () => {}, releaseAll: async () => { log.push('release'); },
    view: async () => ({ position: { x: 3, y: 4 }, zoom: 1, density: 1, render_mode: 'game' }),
    toScreen: (w: { x: number; y: number }) => ({ x: w.x * 10, y: w.y * 10 }),
    moveMouse: async (p: { x: number; y: number }) => { mouse.push(`${log.length} ${p.x},${p.y}`); },
  } satisfies FightHands;
  const read = async () => { const r = reads[Math.min(i++, reads.length - 1)]!; if (r instanceof Error) throw r; return r; };
  return { hands, log, mouse, opts: { target: { x: 0, y: 0 }, maxSeconds: 60, read, now: () => t, sleep: async (ms: number) => { t += ms; } } };
}
const held = (log: string[]) => log.filter((l) => l.startsWith('C ')).at(-1);

test('with a post it goes there and closes in on nothing from it; without one it does', async () => {
  const far = { ...biter(30), nearest: { x: 30, y: 0 } };
  const at = (x: number) => state({ position: { x, y: 0 }, enemies: [{ ...far, distance: 30 - x }] });
  const s = setup([at(0), at(0), at(0), state()]);
  await fight(s.hands, { ...s.opts, post: { x: 0, y: 0 } });
  assert.deepEqual(s.log.filter((l) => l.startsWith('walk')), []);
  const off = setup([at(-8), at(-8), state({ position: { x: 0, y: 0 } })]);
  await fight(off.hands, { ...off.opts, post: { x: 0, y: 0 } });
  assert.ok(off.log.includes('walk 0,0') && !off.log.includes('walk 30,0'), off.log.join('; '));
  const free = setup([at(0), at(0), at(0), state()]);
  await fight(free.hands, free.opts);
  assert.ok(free.log.includes('walk 30,0'), free.log.join('; '));
});

test('shoots while enemies are near, stops 3 s after the last one, releases the key', async () => {
  const s = setup([state(), state({ enemies: [biter(8, 3)] }), state({ enemies: [biter(8)] }), state()]);
  const r = await fight(s.hands, s.opts);
  assert.equal(r.ok, true);
  assert.deepEqual(r.enemies_seen, { 'small-biter': 3 });
  assert.equal(r.magazines_left, 5);
  assert.deepEqual(s.log, ['C down', 'C up']);
});

test('the mouse is put next to the body before the shoot key goes down', async () => {
  const s = setup([state({ enemies: [biter(8)] }), state({ enemies: [biter(8)] }), state()]);
  await fight(s.hands, s.opts);
  assert.deepEqual(s.log, ['C down', 'C up']);
  assert.deepEqual(s.mouse, ['0 42,41', '0 40,40']); // one tile east of the body; nothing in the log yet, so before the key
});

test('a sense that throws mid-fight: ok false, the key is released', async () => {
  const s = setup([state({ enemies: [biter(8)] }), state({ enemies: [biter(8)] }), new Error('senses: gone')]);
  const r = await fight(s.hands, s.opts);
  assert.equal(r.ok, false);
  assert.match(r.reason, /gone/);
  assert.equal(held(s.log), 'C up');
});

test('steps back under 40 percent and gives up under 25, not at it', async () => {
  const hurt = setup([state({ health: 62.5, enemies: [biter(8)] }), state({ health: 62.5, enemies: [biter(8)] }), state({ health: 62, enemies: [biter(8)] }), state({ health: 62, enemies: [biter(15)] }), state({ health: 62, enemies: [biter(15.1)] })]); // hurt before, not falling
  const r = await fight(hurt.hands, { ...hurt.opts });
  assert.match(r.reason, /gave up/);
  assert.deepEqual(hurt.log, ['C down', 'walk -6,0', 'walk -10,0', 'walk -10,0', 'C up'], 'it keeps shooting while biters follow');
  assert.equal(held(hurt.log), 'C up');
});

test('self-defence (leash) does not run after a far enemy or a nest', async () => {
  const s = setup([state({ enemies: [biter(21), { ...biter(16), name: 'biter-spawner', kind: 'unit-spawner' }] })]);
  const r = await fight(s.hands, { ...s.opts, leash: 20 });
  assert.equal(r.ok, true);
  assert.deepEqual(s.log, []);
});

test('the map is closed before the first look', async () => {
  const s = setup([state()]);
  const order: string[] = [];
  await fight({ ...s.hands, closeMap: async () => { order.push('map'); } }, { ...s.opts, read: async () => { order.push('look'); return state(); } });
  assert.deepEqual(order.slice(0, 2), ['map', 'look']);
});

test('closes in on a far enemy, and the time ends it', async () => {
  const s = setup([state({ enemies: [biter(25)] })]);
  const r = await fight(s.hands, { ...s.opts, maxSeconds: 3 });
  assert.match(r.reason, /time is over/);
  assert.ok(s.log.includes('walk 25,0'));
  assert.equal(held(s.log), 'C up');
});

test('no gun, no ammunition and ammunition running out are said plainly', async () => {
  assert.match(unarmed(state({ gun: null, loadedSlot: null }))!, /no gun.*4 iron plates/);
  assert.match(unarmed(state({ magazines: 0, loadedSlot: null, spare: 2 }))!, /2 magazines are in your bag/);
  const s = setup([state({ enemies: [biter(5)] }), state({ enemies: [biter(5)] }), state({ enemies: [biter(5)], loadedSlot: null, magazines: 0 })]);
  const r = await fight(s.hands, s.opts);
  assert.match(r.reason, /out of ammunition/);
  assert.equal(held(s.log), 'C up');
});

test('the retreat goes to a turret away from the enemy, else straight away', () => {
  assert.deepEqual(retreatPoint({ x: 0, y: 0 }, { x: 5, y: 0 }, [{ x: 10, y: 0 }]), { x: -6, y: 0 });
  assert.deepEqual(retreatPoint({ x: 0, y: 0 }, { x: 5, y: 0 }, [{ x: 0, y: 10 }, { x: -20, y: 0 }]), { x: 0, y: 6 });
});

test('an attack is told once; a wait is woken once; old alerts are no news', async () => {
  let clock = 0;
  const alert = (tick: number, x: number) => ({ type: 'entity_under_attack' as const, name: 'burner-mining-drill', x, y: -12, tick });
  let c = state({ tick: 10_000, alerts: [alert(10_000 - 480, 76)], enemies: [biter(8, 5)] });
  const w = attackWatch(async () => c, new Memory(), () => (clock += 5000));
  assert.equal(await w.wake(), true);
  assert.equal(await w.wake(), false);
  assert.equal(await w.line(), 'ATTACK at 76, -12: burner-mining-drill hit 8 s ago, 5 small-biter seen. Go and fight (fight tool), or say who does. When it is over, do one round there (rebuild what fell, repair, magazines into the turrets), then go back to your order.');
  assert.equal(await w.line(), undefined);
  c = state({ tick: 11_000, alerts: [alert(11_000, 116)] }); // 40 tiles: the same attack
  assert.equal(await w.line(), undefined);
  c = state({ tick: 11_000, alerts: [alert(11_000, 117)] });
  assert.match((await w.line())!, /^ATTACK at 117/);
  c = state({ tick: 100_000, alerts: [alert(100_000 - 1801, 76)] });
  assert.equal(await w.line(), undefined);
});

test('the registry has the fight tool', () => {
  const t = defaultTools().get('fight')!;
  assert.equal(validateInput(t.input_schema, { x: 1, y: 2, max_seconds: 60 }), null);
});

test('hurt on the way to a far place: it turns back, at under half health and not at it, and reaches no further', async () => {
  const far = { target: { x: 200, y: 0 } };
  const s = setup([state(), state(), state({ health: 120 }), state({ health: 120 })]);
  const r = await fight(s.hands, { ...s.opts, ...far });
  assert.equal(r.ok, false);
  assert.match(r.reason, /turned back on the way, hurt: the place at 200, 0 was not reached/);
  assert.ok(r.turned_back);
  const at = setup([state(), state(), state({ health: 125 })]);
  assert.equal((await fight(at.hands, { ...at.opts, ...far, maxSeconds: 10 })).turned_back, undefined);
});

test('what the fight saw names the death: spitters and acid', () => {
  const memory = new Memory();
  noteFoes(memory, state({ enemies: [{ name: 'small-spitter', kind: 'unit', count: 3, distance: 9, nearest: { x: 9, y: 0 } }] }), [{ x: 1, y: 1 }]);
  const seen = seenEnemies(memory, { x: 0, y: 0 }, state().tick + 60)!;
  assert.equal(causeOf(seen.enemies, seen.ageS), 'probably killed by small-spitter x3, acid puddle x1 (seen 1 s before)');
});
