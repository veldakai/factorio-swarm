import test from 'node:test';
import assert from 'node:assert/strict';
import { endsText, walkingFirst, walkTo, type Tool } from '../../src/tools.ts';
import { inserterReport } from '../../src/inserter-plan.ts';

const hovered = (ends: any, status?: string) => ({ name: 'inserter', type: 'inserter', position: { x: 0.5, y: 0.5 }, status, ends }) as any;
const belt = { position: { x: 0.5, y: 1.5 }, name: 'transport-belt', type: 'transport-belt' };
const chest = { position: { x: 0.5, y: -0.5 }, name: 'iron-chest', type: 'container' };

test('both ends are named, empty ground and a full chest are said', () => {
  assert.equal(endsText(hovered({ pickup: belt, drop: chest })), 'takes from transport-belt at 0.5,1.5, puts into iron-chest at 0.5,-0.5');
  assert.match(endsText(hovered({ pickup: belt, drop: chest }, 'waiting_for_space_in_destination'))!, /; the chest it puts into is full$/);
  assert.match(endsText(hovered({ pickup: { position: { x: 0.5, y: 1.5 } }, drop: chest }))!, /^takes from empty ground at 0.5,1.5/);
  assert.equal(endsText(hovered(undefined)), undefined);
});

test('walking first: 250 tiles is walked, farther is refused once in full', async () => {
  const walked: unknown[] = [];
  const h = { self: async () => ({ position: { x: 0, y: 0 } }), walkTo: async (p: unknown) => { walked.push(p); return { ok: true, position: p }; } } as any;
  const tool = walkingFirst({ name: 't', description: '', input_schema: {} as any, run: async () => ({ ok: false, reason: 'out of reach' }) } as Tool, 'out of reach');
  const ctx = { signal: new AbortController().signal };
  await tool.run(h, { x: 250, y: 0 }, ctx);
  assert.equal(walked.length, 1);
  assert.match((await tool.run(h, { x: 260, y: 0 }, ctx) as any).reason, /too far to walk first: 260 tiles \(at most 250\)/);
  assert.equal((await tool.run(h, { x: 261, y: 1 }, ctx) as any).reason, 'too far, as just said');
});

test('walking first: a wide building whose middle cannot be walked to is used from its edge when that is in reach', async () => {
  for (const [inReach, by, reason] of [[true, 27, undefined], [false, 27, 'could not walk there first: no path'], [true, 0, 'could not walk there first: no path']] as const) {
    let x = 0, runs = 0;
    const h = { self: async () => ({ position: { x, y: 0 } }), walkTo: async () => { x = by; return { ok: false, reason: 'no path' }; } } as any;
    const tool = walkingFirst({ name: 't', description: '', input_schema: {} as any, run: async () => (++runs > 1 && inReach ? { ok: true } : { ok: false, reason: 'out of reach' }) } as Tool, 'out of reach');
    const r = await tool.run(h, { x: 31, y: 0 }, { signal: new AbortController().signal }) as any;
    assert.deepEqual([r.ok, r.reason, runs], [!reason, reason, by ? 2 : 1]);
  }
});

test('walk_to that stops short says why and that the target is not reachable', async () => {
  const h = { looks: {}, walkTo: async (_: unknown, near = 0.5) => near < 2
    ? { ok: false, reason: 'no path: stone-wall near the target' }
    : { ok: true, position: { x: 8, y: 0 } } } as any;
  const r = await walkTo.run(h, { x: 10, y: 0 }, { signal: new AbortController().signal }) as any;
  assert.equal(r.note, '10, 0 itself is not reachable from here (no path: stone-wall near the target): stopped at 8, 0, 2 tiles from it');
});

test('a full destination chest is said for any source', () => {
  const drill = { position: { x: 0.5, y: 1.5 }, name: 'burner-mining-drill', type: 'mining-drill' };
  assert.match(endsText(hovered({ pickup: drill, drop: chest }, 'waiting_for_space_in_destination'))!, /; the chest it puts into is full$/);
});

test('inserters off screen are counted as not checked', async () => {
  const at = async (q: { position: { x: number } }) => q.position.x === 0
    ? { ok: true, value: hovered({ pickup: belt, drop: chest }) }
    : { ok: false, reason: 'off screen' };
  const r = await inserterReport({ looks: { at } } as any, [0, 1, 2].map((x) => ({ name: 'inserter', x, y: 0.5 })), true);
  assert.deepEqual(r, { inserters: ['1 x inserter: transport-belt -> iron-chest (at 0,0.5)', '2 inserters were not checked (off screen or could not be hovered)'] });
});
