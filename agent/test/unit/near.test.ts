import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearTarget } from '../../src/near.ts';
import { LOOK_WALK_MAX_TILES, walkingFirst, type Tool } from '../../src/tools.ts';

type Thing = { name: string; type: string; position: { x: number; y: number } };
const chest = (x: number, y: number, name = 'wooden-chest'): Thing => ({ name, type: 'container', position: { x, y } });

/** Hands that see square one-tile things, as the nearby sense does (distance to the box). */
const hands = (things: Thing[]) => ({
  async nearby(radius: number, o: { center: { x: number; y: number }; names?: string[] }) {
    return things.filter((e) => (!o.names || o.names.includes(e.name)) &&
      Math.hypot(Math.max(Math.abs(o.center.x - e.position.x) - 0.35, 0), Math.max(Math.abs(o.center.y - e.position.y) - 0.35, 0)) <= radius);
  },
}) as any;

/** A tool that records where it was sent and finds only what stands exactly there. */
function fake(name: string, things: Thing[], reason = 'not found') {
  const calls: { x: number; y: number }[] = [];
  const tool = nearTarget({
    name, description: '', input_schema: {} as any,
    async run(_h, i) {
      calls.push({ x: i.x as number, y: i.y as number });
      return things.some((e) => e.name === i.name && e.position.x === i.x && e.position.y === i.y) ? { ok: true } : { ok: false, reason };
    },
  } as Tool);
  const run = (x: number, y: number, what = 'wooden-chest') => tool.run(hands(things), { name: what, x, y }, undefined as any);
  const bare = (x: number, y: number) => tool.run(hands(things), { x, y }, undefined as any);
  return { run, bare, calls };
}

const ALL = ['look_at', 'open_entity', 'take_from', 'insert_into', 'put_in_slot', 'pick_from_slot'];

test('every tool takes the only thing of the name beside the point, and says so', async () => {
  for (const name of ALL) {
    const f = fake(name, [chest(-18.5, 96.5)]);
    const r = await f.run(-18, 96);
    assert.equal(r.ok, true, name);
    assert.equal(r.near, 'took wooden-chest at -18.5, 96.5 (you said -18, 96)');
  }
});

test('exactly there: the call is left as it is', async () => {
  const f = fake('take_from', [chest(0.5, 0.5), chest(1.5, 0.5)]);
  const r = await f.run(0.5, 0.5);
  assert.deepEqual([r.ok, r.near, f.calls], [true, undefined, [{ x: 0.5, y: 0.5 }]]);
});

test('another kind of chest exactly there is taken, and named; beside the point or for another machine it is not', async () => {
  for (const name of ALL) {
    const f = fake(name, [chest(50.5, 90.5, 'iron-chest')]);
    const r = await f.run(50.5, 90.5);
    assert.deepEqual([r.ok, r.near], [true, 'iron-chest stands there, not wooden-chest'], name);
  }
  assert.equal((await fake('take_from', [chest(51.5, 90.5, 'iron-chest')]).run(50.5, 90.5)).ok, false);
  assert.equal((await fake('take_from', [chest(50.5, 90.5, 'iron-chest')]).run(50.5, 90.5, 'stone-furnace')).ok, false);
});

test('two as near: nothing is chosen, both are listed', async () => {
  for (const name of ALL) {
    const f = fake(name, [chest(-0.5, 0.5), chest(1.5, 0.5)]);
    const r = await f.run(0.5, 0.5);
    assert.equal(r.ok, false, name);
    assert.match(String(r.reason), /^2 wooden-chest near 0.5, 0.5, none exactly there: at -0.5, 0.5; 1.5, 0.5\./);
    assert.equal(f.calls.length, 0);
  }
});

test('the limit is 1.5 tiles to the box, itself included', async () => {
  assert.equal((await fake('open_entity', [chest(0, 0)]).run(1.85, 0)).ok, true);
  assert.equal((await fake('open_entity', [chest(0, 0)]).run(1.9, 0)).reason, 'not found');
});

test('another machine exactly there is named in the failure', async () => {
  for (const reason of ['not found', 'nothing there']) {
    const r = await fake('look_at', [chest(0.5, 0.5, 'iron-chest')], reason).run(0.5, 0.5, 'stone-furnace');
    assert.equal(r.reason, `${reason}: iron-chest here, not stone-furnace (at 0.5, 0.5)`);
  }
  const r = await fake('take_from', [chest(0.5, 0.5, 'iron-chest')], 'out of reach').run(0.5, 0.5, 'stone-furnace');
  assert.equal(r.reason, 'out of reach');
});

test('rotate and pick_up_entity are not redirected: the failure names what stands near, with positions', async () => {
  for (const name of ['rotate', 'pick_up_entity']) {
    const f = fake(name, [{ name: 'transport-belt', type: 'transport-belt', position: { x: 1.5, y: 0.5 } }]);
    const r = await f.run(0.5, 0.5, 'transport-belt');
    assert.deepEqual([r.ok, r.near, f.calls], [false, undefined, [{ x: 0.5, y: 0.5 }]], name);
    assert.equal(r.reason, 'not found: near 0.5, 0.5 stands transport-belt at 1.5, 0.5');
  }
});

test('a sense that fails leaves the tool as it was', async () => {
  const tool = nearTarget({ name: 'rotate', description: '', input_schema: {} as any, run: async () => ({ ok: false, reason: 'no character' }) } as Tool);
  const h = { nearby: async () => { throw new Error('dead'); } } as any;
  assert.deepEqual(await tool.run(h, { name: 'x', x: 0, y: 0 }, undefined as any), { ok: false, reason: 'no character' });
});

test('look_at walks 170 tiles, up to its limit', async () => {
  let walked = false;
  const look = walkingFirst({ name: 'look_at', description: '', input_schema: {} as any, run: async () => (walked ? { ok: true } : { ok: false, reason: 'off screen' }) } as Tool, ['off screen'], LOOK_WALK_MAX_TILES);
  const h = { self: async () => ({ position: { x: 0, y: 0 } }), walkTo: async (p: unknown) => { walked = true; return { ok: true, position: p }; } } as any;
  assert.equal((await look.run(h, { x: 170, y: 0 }, undefined as any)).ok, true);
  walked = false;
  assert.match(String((await look.run(h, { x: 251, y: 0 }, undefined as any)).reason), /at most 250/);
});

const empty = (stands: any[], reason = 'nothing there') => fake('look_at', stands, reason);

test('an empty look_at names at most five things, nearest first, with exact positions, with or without a name', async () => {
  const six = [1, 2, 3, 4, 4.5, 5].map((d) => chest(0.5 + d, 0.5));
  const f = empty(six);
  for (const r of [await f.bare(0.5, 0.5), await f.run(0.5, 0.5, 'stone-furnace')]) {
    assert.equal(r.reason, 'nothing there: near 0.5, 0.5 stands ' + [1.5, 2.5, 3.5, 4.5, 5].map((x) => `wooden-chest at ${x}, 0.5`).join('; '));
  }
});

test('an empty look_at names a ghost as one, and passes over robots, characters and ore', async () => {
  const stands = [{ name: 'character', type: 'character', position: { x: 0.5, y: 1.5 } }, { name: 'logistic-robot', type: 'logistic-robot', position: { x: 0.5, y: 2 } },
    { name: 'iron-ore', type: 'resource', position: { x: 1.5, y: 0.5 } }, { name: 'entity-ghost', type: 'entity-ghost', ghost: 'inserter', position: { x: 2.5, y: 0.5 } }];
  assert.equal((await empty(stands).bare(0.5, 0.5)).reason, 'nothing there: near 0.5, 0.5 stands ghost of inserter at 2.5, 0.5');
});

test('an empty look_at still names a chest when 25 robots nearer than it crowd the list', async () => {
  // The fake honours the limit as the sense does (default 200): with a smaller limit the robots would take the whole answer.
  const robots = Array.from({ length: 25 }, (_, k) => ({ name: 'logistic-robot', type: 'logistic-robot', position: { x: 0.5, y: 0.5 + k * 0.01 } }));
  const stands = [...robots, chest(3.5, 0.5)];
  const limited = {
    async nearby(radius: number, o: { center: { x: number; y: number }; names?: string[]; limit?: number }) {
      const inRange = stands.filter((e) => Math.hypot(e.position.x - o.center.x, e.position.y - o.center.y) <= radius)
        .sort((a, b) => Math.hypot(a.position.x - o.center.x, a.position.y - o.center.y) - Math.hypot(b.position.x - o.center.x, b.position.y - o.center.y));
      return inRange.slice(0, o.limit ?? 200);
    },
  } as any;
  const tool = nearTarget({ name: 'look_at', description: '', input_schema: {} as any, run: async () => ({ ok: false, reason: 'nothing there' }) } as Tool);
  const r = await tool.run(limited, { x: 0, y: 0 }, undefined as any);
  assert.equal(r.reason, 'nothing there: near 0, 0 stands wooden-chest at 3.5, 0.5');
});

test('an empty look_at with nothing within 5 tiles of the box says so', async () => {
  // A chest's box reaches 0.35 from its centre.
  assert.match(String((await empty([chest(5.35, 0)]).bare(0, 0)).reason), /stands wooden-chest/);
  assert.equal((await empty([chest(5.5, 0)]).bare(0, 0)).reason, 'nothing there: nothing stands within 5 tiles of 0, 0');
});

test('only an empty look is added to, and a failed read leaves it bare', async () => {
  assert.equal((await empty([chest(1, 0)], 'too far').bare(0, 0)).reason, 'too far');
  const tool = nearTarget({ name: 'look_at', description: '', input_schema: {} as any, run: async () => ({ ok: false, reason: 'nothing there' }) } as Tool);
  const h = { nearby: async () => { throw new Error('dead'); } } as any;
  assert.deepEqual(await tool.run(h, { x: 0, y: 0 }, undefined as any), { ok: false, reason: 'nothing there' });
});
