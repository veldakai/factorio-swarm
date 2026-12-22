// Unit: which remembered machine looks a tool voids, and the hover after a transfer (fake player over the real Memory).
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const run = (name: string, h: any, input: Record<string, unknown> = {}): Promise<any> => defaultTools().get(name)!.run(h, input);
const NOW = { tick: 5000, wall: 0 };
const fact = (name: string, x: number, y: number, over: object = {}) => ({ name, type: name.includes('chest') ? 'container' : 'furnace', position: { x, y }, status: 'working', ...over });
const seed = (m: any, ...facts: any[]) => { for (const f of facts) m.remember('at', `${f.name}@${f.position.x},${f.position.y}`, f, { tick: 1000, wall: 0 }); };
const stale = (m: any, name: string, x: number, y: number) => m.recall('at', `${name}@${x},${y}`, NOW)?.stale;
const off = { at: async () => ({ ok: false, reason: 'off screen' }) }; // no hover re-records anything

test('craft and start_research leave the looks of machines fresh', async () => {
  for (const [tool, input] of [['craft', { recipe: 'iron-gear-wheel' }], ['start_research', { names: ['automation'] }]] as const) {
    const { hands, memory } = fakeHands({}, off);
    seed(memory, fact('stone-furnace', 3, 3));
    assert.equal((await run(tool, hands, input)).ok, true);
    assert.equal(stale(memory, 'stone-furnace', 3, 3), false, tool);
  }
});

test('mine and pick_up_entity void only the looks within 2 tiles of the target (2 itself counts, 2.1 does not)', async () => {
  for (const [tool, input] of [['mine', { name: 'iron-ore', x: 10, y: 10, reason: '' }], ['pick_up_entity', { name: 'transport-belt', x: 10, y: 10, reason: '' }]] as const) {
    const { hands, memory } = fakeHands({}, off);
    seed(memory, fact('stone-furnace', 12, 10), fact('stone-furnace', 12.1, 10), fact('stone-furnace', 16, 10));
    await run(tool, hands, input);
    assert.deepEqual([stale(memory, 'stone-furnace', 12, 10), stale(memory, 'stone-furnace', 12.1, 10), stale(memory, 'stone-furnace', 16, 10)], [true, false, false], tool);
  }
});

test('rotate and set_recipe void only the target: a neighbour one tile away stays fresh', async () => {
  for (const [tool, name, input] of [['rotate', 'transport-belt', { name: 'transport-belt', x: 10, y: 10, direction: 'east', reason: '' }], ['set_recipe', 'assembling-machine-1', { name: 'assembling-machine-1', x: 10, y: 10, recipe: 'iron-gear-wheel', reason: '' }]] as const) {
    const { hands, memory } = fakeHands({}, off);
    seed(memory, fact(name, 10, 10), fact(name, 11, 10));
    assert.equal((await run(tool, hands, input)).ok, true, tool);
    assert.deepEqual([stale(memory, name, 10, 10), stale(memory, name, 11, 10)], [true, false], tool);
  }
});

test('place records a fresh look of the new entity after it is placed; a failed place records none', async () => {
  const hover: string[] = [];
  const mk = (ok: boolean) => {
    const w = fakeHands({ place: async () => (ok ? { ok: true, entity: { name: 'stone-furnace', position: { x: 20, y: 20 } } } : { ok: false, reason: 'not in inventory' }) },
      { at: async (t: any) => { hover.push('hover'); const v = fact('stone-furnace', t.position.x, t.position.y); w.memory.remember('at', `stone-furnace@${t.position.x},${t.position.y}`, v, { tick: 5000, wall: 0 }); return { ok: true, value: v, tick: 5000, ageTicks: 0, remembered: false }; } });
    return w;
  };
  const w = mk(true);
  seed(w.memory, fact('stone-furnace', 40, 40));
  assert.equal((await run('place', w.hands, { item: 'stone-furnace', x: 20, y: 20, reason: '' })).ok, true);
  assert.equal(stale(w.memory, 'stone-furnace', 20, 20), false);
  assert.equal(stale(w.memory, 'stone-furnace', 40, 40), false);
  const names = w.calls.map((c) => c[0]);
  assert.ok(names.lastIndexOf('looks.at') > names.indexOf('place'), 'look after place');
  const n = hover.length;
  const bad = mk(false);
  await run('place', bad.hands, { item: 'stone-furnace', x: 20, y: 20, reason: '' });
  assert.equal(hover.length, n);
});

test('a transfer on a chest voids the looks within 3 tiles of it (3 counts), a fuelled furnace voids no neighbour', async () => {
  const w = fakeHands({}, off);
  seed(w.memory, fact('wooden-chest', 10, 10), fact('burner-mining-drill', 13, 10), fact('burner-mining-drill', 13.1, 10), fact('inserter', 9, 10));
  assert.equal((await run('take_from', w.hands, { name: 'wooden-chest', x: 10, y: 10, reason: '' })).ok, true);
  assert.deepEqual([stale(w.memory, 'wooden-chest', 10, 10), stale(w.memory, 'burner-mining-drill', 13, 10), stale(w.memory, 'burner-mining-drill', 13.1, 10), stale(w.memory, 'inserter', 9, 10)], [true, true, false, true]);
  const f = fakeHands({}, off);
  seed(f.memory, fact('stone-furnace', 10, 10), fact('inserter', 11, 10));
  await run('insert_into', f.hands, { name: 'stone-furnace', x: 10, y: 10, item: 'coal', count: 5 });
  assert.deepEqual([stale(f.memory, 'stone-furnace', 10, 10), stale(f.memory, 'inserter', 11, 10)], [true, false]);
});

// ---------- the hover can come in the tick of the click and still show the old count ----------

/** A drill with 5 coal that the click raises to 20; the hover shows the old 5 for the first oldReads reads. The game tick moves on at every self(). */
function slowWorld(oldReads: number, tool: 'insert_into' | 'take_from' = 'insert_into') {
  const st = { reads: 0, tick: 3000, coal: 5 };
  const DRILL = 'burner-mining-drill';
  const w = fakeHands({
    self: async () => ({ tick: ++st.tick, position: { x: 10, y: 6 } }),
    insertInto: async () => { st.coal = 20; return { ok: true, moved: 15, requested: 15 }; },
    takeFrom: async () => { st.coal = 0; return { ok: true, taken: { coal: 5 } }; },
  }, { at: async () => {
    st.reads++;
    const coal = st.reads <= oldReads ? 5 : st.coal;
    const v = { name: DRILL, type: 'mining-drill', position: { x: 10, y: 4 }, status: 'working', fuel: [{ name: 'coal', count: coal }] };
    w.memory.remember('at', `${DRILL}@10,4`, v, { tick: st.tick, wall: 0 });
    return { ok: true, value: v, tick: st.tick, ageTicks: 0, remembered: false };
  } });
  seed(w.memory, { name: DRILL, type: 'mining-drill', position: { x: 10, y: 4 }, status: 'working', fuel: [{ name: 'coal', count: 5 }] });
  const input = tool === 'insert_into' ? { name: DRILL, x: 10, y: 4, item: 'coal', count: 15 } : { name: DRILL, x: 10, y: 4, item: 'coal', reason: '' };
  return { w, st, input };
}

test('hover after insert_into: a first read that shows the old count is read again after the next tick and the new value is reported', async () => {
  const { w, st, input } = slowWorld(1);
  const r = await run('insert_into', w.hands, input);
  assert.equal(st.reads, 2);
  assert.deepEqual(r.now_in_it.fuel, [{ name: 'coal', count: 20 }]);
  assert.equal(r.now_in_it.note, undefined);
  assert.deepEqual(w.memory.recall<any>('at', 'burner-mining-drill@10,4', NOW)!.value.fuel, [{ name: 'coal', count: 20 }]);
});

test('hover after insert_into: still the old count after 3 reads is recorded as seen and said so; take_from reads again the same way', async () => {
  const { w, st, input } = slowWorld(99);
  const r = await run('insert_into', w.hands, input);
  assert.equal(st.reads, 3, 'bounded');
  assert.deepEqual(r.now_in_it.fuel, [{ name: 'coal', count: 5 }]);
  assert.match(r.now_in_it.note, /did not change in 3 reads/);
  const t = slowWorld(1, 'take_from');
  const rt = await run('take_from', t.w.hands, t.input);
  assert.equal(t.st.reads, 2);
  assert.deepEqual(rt.now_in_it.fuel, [{ name: 'coal', count: 0 }]);
});

test('hover after: a count that changed on the first read is not read again; a game that does not advance is not waited for', async () => {
  const a = slowWorld(0);
  await run('insert_into', a.w.hands, a.input);
  assert.equal(a.st.reads, 1);
  const b = slowWorld(99);
  const frozen = fakeHands({ self: async () => ({ tick: 3000, position: { x: 10, y: 6 } }), insertInto: async () => ({ ok: true, moved: 15, requested: 15 }) }, { at: async () => { b.st.reads++; return { ok: true, value: { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 4 }, status: 'working', fuel: [{ name: 'coal', count: 5 }] }, tick: 3000, ageTicks: 0, remembered: false }; } });
  seed(frozen.memory, { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 10, y: 4 }, status: 'working', fuel: [{ name: 'coal', count: 5 }] });
  const t0 = Date.now();
  const r = await run('insert_into', frozen.hands, a.input);
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(b.st.reads, 1);
  assert.equal(r.ok, true);
});
