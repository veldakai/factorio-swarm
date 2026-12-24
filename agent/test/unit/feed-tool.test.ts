// Unit: the agents' side of the feed check: mixed gets an item through the real registry and guarded hands to the Player, and look_at and
// look_by_hand say which foreign item holds a standing machine up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTools, lookAt } from '../../src/tools.ts';
import { byHandTool } from '../../src/by-hand-tool.ts';
import { heldUp } from '../../src/feed-tool.ts';
import { Player } from '../../../rig/src/player.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { fakeHands } from './helpers.ts';

const CHEST = { name: 'steel-chest', x: 3, y: 3 };
const LINE = { foreign: [{ item: 'firearm-magazine', count: 10, tiles: [{ x: 25.5, y: 114.5 }, { x: 27.5, y: 114.5 }] }], hands: [{ name: 'inserter', x: 28.5, y: 114.5, item: 'firearm-magazine', count: 1, has: ['chemical-science-pack'] }] };
const LAB = { name: 'lab', x: 5, y: 5, lacks: ['chemical-science-pack'], lines: [1], hands: [] };
const HELD = /^the lab at 5,5 waits for chemical-science-pack; the inserter 28\.5,114\.5 that brings it holds a firearm-magazine, 10 more lie on 25\.5\.\.27\.5,114\.5\./;

test('mixed is a parameter of insert_into in the registry and reaches the hands only when it is true and for a chest', async () => {
  const tools = defaultTools();
  assert.ok(tools.get('insert_into')!.input_schema.required.includes('mixed'));
  const opts = async (name: string, input: Record<string, unknown>, method: string) => {
    const f = fakeHands();
    assert.equal((await tools.get(name)!.run(f.hands, input)).ok, true);
    return (f.calls.find((c) => c[0] === method)!.at(-1) as { mixed?: boolean })?.mixed;
  };
  const put = { ...CHEST, item: 'wood', count: 5, exact: false, also: [] };
  assert.equal(await opts('insert_into', { ...put, mixed: true }, 'insertInto'), true);
  assert.equal(await opts('insert_into', { ...put, count: 0, mixed: true }, 'insertInto'), true);
  assert.equal(await opts('insert_into', { ...put, mixed: false }, 'insertInto'), undefined);
  assert.equal(await opts('insert_into', { ...put, name: 'lab', mixed: true }, 'insertInto'), undefined);
});

test('the real Player behind its guard: refused without mixed, past the check with it', async () => {
  let asked = 0;
  const p = new Player({ raw: async (r: any) => {
    if (r.op !== 'lua') return { ok: true };
    if (!r.code.includes('can_reach_entity(c)')) return { ok: true, result: '[]' };
    asked++;
    return { ok: true, result: JSON.stringify({ chest: CHEST, via: { name: 'inserter', x: 2, y: 3 }, feeds: [{ name: 'lab', count: 27 }] }) };
  }, close() {} } as any, 't');
  p.timeoutMs = 150;
  const h = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any), tool = defaultTools().get('insert_into')!;
  const put = { ...CHEST, item: 'firearm-magazine', count: 0, exact: false, also: [] };
  assert.match(String((await tool.run(h, { ...put, mixed: false })).reason), /feeds 27 labs/);
  const n = asked;
  assert.doesNotMatch(String((await tool.run(h, { ...put, mixed: true })).reason), /feeds 27 labs/);
  assert.equal(asked, n, 'with mixed nothing is asked');
});

test('insert_into passes on that no machine behind the chest was on screen', async () => {
  const f = fakeHands({ insertInto: async () => ({ ok: true, moved: 5, requested: 9, why: 'you had only 5', note: 'no machine it feeds is on screen' }) });
  const r = await defaultTools().get('insert_into')!.run(f.hands, { ...CHEST, item: 'wood', count: 9, exact: true, also: [], mixed: false });
  assert.equal(r.note, 'moved 5 of 9 asked; you had only 5; no machine it feeds is on screen');
});

/** Hands whose bridge answers every read with this. */
function looking(status: string, answer: unknown) {
  let reads = 0;
  const f = fakeHands({}, { at: async (_e: unknown, o?: { refresh?: boolean }) => ({ ok: true, value: { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status }, ageTicks: 0, remembered: !o?.refresh, tick: 1 }) });
  (f.hands.looks as any).p = { name: 'a1', window: { w: 1280, h: 720, pxPerPt: 1 }, bridge: { raw: async () => { reads++; return answer === undefined ? { ok: false, error: 'no such member' } : { ok: true, result: JSON.stringify(answer) }; } } };
  return { h: f.hands, reads: () => reads };
}

test('look_at on a waiting lab names the item that holds it up; a working one, or a remembered look, costs no read', async () => {
  const jam = looking('missing_science_packs', { machines: [LAB], lines: [LINE] });
  assert.match(String((await lookAt.run(jam.h, { name: 'lab', x: 5, y: 5, refresh: true })).held_up), HELD);
  const n = jam.reads();
  assert.equal((await lookAt.run(jam.h, { name: 'lab', x: 5, y: 5 })).held_up, undefined);
  assert.equal(await heldUp(looking('working', undefined).h, { name: 'lab', type: 'lab', position: { x: 5, y: 5 }, status: 'working' } as any), undefined);
  assert.ok(n >= 1);
  const free = looking('missing_science_packs', { machines: [], lines: [] });
  assert.equal((await lookAt.run(free.h, { name: 'lab', x: 5, y: 5, refresh: true })).held_up, undefined);
  assert.match(String((await lookAt.run(looking('missing_science_packs', undefined).h, { name: 'lab', x: 5, y: 5, refresh: true })).held_up), /could not be read: .*no such member/);
});

test('look_by_hand puts the blocked feed first, asks only when a machine stands, and says when it could not look', async () => {
  const run = async (status: string, back: () => Promise<any>) => {
    let asked = 0;
    const f = fakeHands();
    (f.hands.looks as any).p = { name: 'a1', bridge: { raw: async () => ({ ok: true, result: '5' }) } };
    const read = async () => ({ parts: [{ id: 1, name: 'lab', type: 'lab', x: 5, y: 5, status }], fuels: [], ammo: [], packs: ['chemical-science-pack'] });
    const r = await byHandTool(read as any, (async () => { asked++; return back(); }) as any).run(f.hands, { x: 5, y: 5, radius: 20 });
    return { r: r as any, asked };
  };
  const jam = await run('missing_science_packs', async () => ({ machines: [LAB], lines: [LINE], cut: true }));
  assert.match(jam.r.rows[0], HELD);
  assert.equal(jam.r.rows.length, 2);
  assert.match(jam.r.feeds_note, /at most 120 waiting machines/);
  assert.equal((await run('working', async () => assert.fail())).asked, 0);
  const bad = await run('missing_science_packs', async () => { throw new Error('boom'); });
  assert.equal(bad.r.ok, true);
  assert.match(bad.r.feeds_note, /could not be read: boom/);
});
