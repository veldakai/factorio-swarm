// Hand mining never takes a neighbour: the button is up whenever another thing is under the cursor or the target is gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';

type Thing = { name: string; type: string; position: { x: number; y: number } };
const chest: Thing = { name: 'iron-chest', type: 'container', position: { x: -113.5, y: 111.5 } };
const pole: Thing = { name: 'medium-electric-pole', type: 'electric-pole', position: { x: -112.5, y: 111.5 } };

/**
 * A world that mines what is selected once the button has been down on it for HELD reads of the character.
 * `under(n, things)` says what the cursor meets at the n-th read.
 */
function world(under: (n: number, standing: Set<Thing>) => Thing | null, over: { drift?: number; also?: Thing; things?: Thing[]; goes?: Thing; onBelt?: boolean } = {}) {
  const HELD = 3;
  const standing = new Set(over.things ?? [chest, pole]);
  const target = over.things?.[0] ?? chest;
  const bag = new Map<string, number>();
  const log = { down: false, presses: 0, moves: [] as { x: number; y: number }[] };
  let reads = 0, on: Thing | null = null, held = 0, x = 0;
  const gain = (t: Thing) => { standing.delete(t); setTimeout(() => bag.set(t.name, 1), 300); }; // the item comes late
  const p: any = Object.create(Player.prototype);
  Object.assign(p, {
    stopped: () => undefined,
    bagged: (name: string) => { bag.set(name, 1); },
    self: async () => {
      const s = under(log.down ? ++reads : reads, standing);
      held = log.down && s === on ? held + 1 : 0;
      on = s;
      if (s && held >= HELD && standing.has(s)) { gain(s); if (s === target && over.also) gain(over.also); if (s === target && over.goes) standing.delete(over.goes); }
      if (log.down) x += over.drift ?? 0;
      return { reach: { reach: 10, resource: 2.7 }, opened: 'none', position: { x, y: 0 }, mining: { mining: log.down }, selected: s, inventory: [...bag].map(([name, count]) => ({ name, count })) };
    },
    nearby: async (radius: number, o: { names?: string[]; types?: string[] }) => o.types ? (over.onBelt ? [{ position: { x: x + 0.1, y: 0.1 } }] : []) : [...standing]
      .filter((t) => !o.names || o.names.includes(t.name))
      .map((t) => ({ ...t, reachable: true, minable: true, box: { left_top: t.position, right_bottom: t.position } })),
    standForClick: async () => ({ ok: true }),
    select: async () => ({ ok: true, screen: { x: 0, y: 0 }, at: chest.position }),
    aim: async () => ({ ok: true, screen: { x: 0, y: 0 } }),
    view: async () => ({}),
    toScreen: (at: { x: number }, v: { position: { x: number } }) => ({ x: (at.x - chest.position.x - v.position.x) * 32, y: 0 }),
    moveMouse: async (s: { x: number; y: number }) => { log.moves.push(s); },
    call: async (r: { down: boolean }) => { log.down = r.down; held = 0; if (r.down) log.presses++; },
    letGo: async () => { log.down = false; held = 0; },
  });
  return { p, log, standing };
}
const stands = (s: Set<Thing>) => [...s].map((t) => t.name);
const mine = (p: any) => p.mine({ name: chest.name, position: chest.position });

test('a neighbour under the pointer: released at once, and it fails naming what is there', async () => {
  const w = world(() => pole, { onBelt: true });
  const r = await mine(w.p);
  assert.match(r.reason, /not on a belt/);
  assert.doesNotMatch((await mine(world(() => pole).p)).reason, /belt/);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^medium-electric-pole at -112\.5, 111\.5 is under the cursor instead of iron-chest/);
  assert.deepEqual(stands(w.standing), ['iron-chest', 'medium-electric-pole']);
  assert.equal(w.log.down, false);
  assert.equal(w.log.presses, 4);
});

test('a neighbour once: the pointer goes back and the target is mined', async () => {
  const w = world((n) => (n === 2 ? pole : chest));
  const r = await mine(w.p);
  assert.equal(r.ok, true);
  assert.equal(r.also_mined, undefined);
  assert.deepEqual(stands(w.standing), ['medium-electric-pole']);
  assert.equal(w.log.presses, 2);
});

test('the target vanished and the cursor meets a neighbour: the button is already up', async () => {
  const w = world((_n, standing) => (standing.has(chest) ? chest : pole));
  const r = await mine(w.p);
  assert.equal(r.ok, true);
  assert.deepEqual(r.gained, { 'iron-chest': 1 });
  assert.deepEqual(stands(w.standing), ['medium-electric-pole']);
});

test('carried along: the pointer follows the target while the game still has it selected', async () => {
  const w = world(() => chest, { drift: 0.2 });
  assert.equal((await mine(w.p)).ok, true);
  assert.ok(w.log.moves.some((m) => m.x < -5), JSON.stringify(w.log.moves));
});

test('something else went all the same: mine and pick_up_entity name it and its place', async () => {
  const said = 'also mined, not asked for: medium-electric-pole at -112.5, 111.5. Put it back';
  const list = [{ name: 'medium-electric-pole', x: -112.5, y: 111.5 }];
  for (const tool of ['mine', 'pickUpEntity']) {
    const w = world((_n, standing) => (standing.has(chest) ? chest : null), { also: pole });
    const r = await w.p[tool]({ name: chest.name, position: chest.position });
    assert.equal(r.ok, true);
    assert.equal(r.why, said);
    assert.deepEqual(r.also_mined, list);
  }
});

test('another belt removed by someone else while a belt is mined: maybe mined, not ours, nothing to put back', async () => {
  const belt = (x: number): Thing => ({ name: 'transport-belt', type: 'transport-belt', position: { x, y: chest.position.y } });
  const [mined, taken] = [belt(chest.position.x), belt(chest.position.x + 2)];
  const w = world((_n, standing) => (standing.has(mined) ? mined : null), { things: [mined, taken], goes: taken });
  const r = await w.p.pickUpEntity({ name: mined.name, position: mined.position });
  assert.equal(r.ok, true);
  assert.equal(r.why, 'gone since mining began, and may have been mined: transport-belt at -111.5, 111.5');
  assert.equal(r.also_mined, undefined);
  assert.deepEqual(r.maybe_mined, [{ name: 'transport-belt', x: -111.5, y: 111.5 }]);
});

test('a robot under the cursor every third read, more often than there are presses: the chest is still mined', async () => {
  const robot: Thing = { name: 'construction-robot', type: 'construction-robot', position: { x: -113.4, y: 111.2 } };
  const w = world((n) => (n > 0 && n <= 18 && n % 3 === 0 ? robot : chest));
  const r = await mine(w.p);
  assert.equal(r.ok, true, r.reason);
  assert.ok(w.log.presses > 4, String(w.log.presses));
  assert.equal(r.why, undefined);
  assert.equal(w.log.down, false);
});

test('one bag slot free and the chest reported still there: why and also_mined are kept', async () => {
  const w = world(() => chest);
  const also_mined = [{ name: 'medium-electric-pole', x: -112.5, y: 111.5 }];
  Object.assign(w.p, { mine: async () => ({ ok: true, gained: {}, why: 'also mined', also_mined }), freeSlots: async () => 1, until: async () => ({ held: false }) });
  const r = await w.p.pickUpEntity({ name: chest.name, position: chest.position });
  assert.equal(r.ok, false);
  assert.match(r.reason, /is still there/);
  assert.equal(r.why, 'also mined');
  assert.deepEqual(r.also_mined, also_mined);
});

test('the chest goes just after the last look at it, a neighbour under the cursor: mined, not blocked', async () => {
  const w = world(() => pole);
  const nearby = w.p.nearby;
  let looks = 0;
  w.p.nearby = async (radius: number, o: { names?: string[] }) => {
    const found = await nearby(radius, o);
    if (radius === 0.1 && ++looks === 4) { w.standing.delete(chest); setTimeout(() => w.p.bagged('iron-chest'), 100); } // the 4th press's read still saw it
    return found;
  };
  const r = await mine(w.p);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.gained, { 'iron-chest': 1 });
  assert.equal(w.log.down, false);
});
