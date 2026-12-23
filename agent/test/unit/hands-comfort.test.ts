import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyEnds, endsText, walkingFirst, type Tool } from '../../src/tools.ts';

const hovered = (ends: any, status?: string) => ({ name: 'inserter', type: 'inserter', position: { x: 0.5, y: 0.5 }, status, ends }) as any;
const belt = { position: { x: 0.5, y: 1.5 }, name: 'transport-belt', type: 'transport-belt' };
const chest = { position: { x: 0.5, y: -0.5 }, name: 'iron-chest', type: 'container' };

test('both ends are named, empty ground and a full chest are said', () => {
  assert.equal(endsText(hovered({ pickup: belt, drop: chest })), 'takes from transport-belt at 0.5,1.5, puts into iron-chest at 0.5,-0.5');
  assert.match(endsText(hovered({ pickup: belt, drop: chest }, 'waiting_for_space_in_destination'))!, /from a belt into a chest that is full$/);
  assert.match(endsText(hovered({ pickup: { position: { x: 0.5, y: 1.5 } }, drop: chest }))!, /^takes from empty ground at 0.5,1.5/);
  assert.equal(endsText(hovered(undefined)), undefined);
});

test('the plan line names at most 5 inserters with an empty end', async () => {
  const h = { looks: { at: async () => ({ ok: true, value: hovered({ pickup: belt, drop: { position: { x: 0.5, y: -0.5 } } }) }) } } as any;
  const line = await emptyEnds(h, Array.from({ length: 7 }, (_, x) => ({ name: 'inserter', x, y: 0.5 })));
  assert.match(line!, /^7 inserters have an end on empty ground: .*; and 2 more$/);
  assert.equal(line!.split('takes from').length - 1, 5);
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
