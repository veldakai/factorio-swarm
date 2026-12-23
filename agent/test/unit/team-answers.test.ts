// Unit: a teammate's answer is heard (once, without starting a conversation), a request and an idle wait name the chests that hold the item.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ears, ANSWER_MS, TOLD_MS } from '../../src/ears.ts';
import { Rulebook } from '../../src/rulebook.ts';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { chestsWith } from '../../src/chests.ts';
import { defaultTools, ToolRegistry, type Tool } from '../../src/tools.ts';
import type { ConsoleLine } from '../../../rig/src/senses.ts';
import { fakeHands } from './helpers.ts';

const line = (tick: number, from: string, text: string, pings: ConsoleLine['pings'] = []): ConsoleLine => ({ tick, kind: 'chat', from, text, pings });
const ANSWER = 'kit: over 800 iron plates wait in the iron chest at that place.';
function mk(lines: ConsoleLine[], me = 'kit', over: Partial<ConstructorParameters<typeof Ears>[0]> = {}) {
  let now = 1_000_000;
  const said: string[] = [];
  const team = ['kit', 'mira', 'juno'].filter((n) => n !== me);
  const ears = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async (t) => { said.push(t); }, book: new Rulebook(), me, owners: ['miro'], agentNames: team, isAgent: (n) => team.includes(n), ask: {} as never, minGapMs: 0, nowMs: () => now, ...over });
  return { ears, said, pass: (ms: number) => { now += ms; }, now: () => now };
}

test('the case replayed: the answer ends the wait and is in the prompt once, with its place and the request', async () => {
  const lines: ConsoleLine[] = [];
  let at = 0;
  const m = mk(lines, 'kit', { asked: async () => ({ id: 'r539', at }) });
  at = m.now();
  assert.equal(await m.ears.answered(), false);
  lines.push(line(1140, 'mira', ANSWER, [{ x: 12, y: -4 }]));
  assert.equal(await m.ears.waiting(), false, 'other tools are not ended');
  assert.equal(await m.ears.answered(), true);
  const note = (await m.ears.poll())!;
  assert.match(note, /mira, a teammate, quoted: .*800 iron plates.*place named: \(12, -4\).*your request r539/);
  assert.equal(await m.ears.answered(), false);
  m.ears.handled();
  assert.equal(await m.ears.poll(), undefined);
  assert.equal(m.said.length, 0);
});

test('other teammate lines are ignored; after my own question one without my name counts, for three minutes', async () => {
  const lines = [line(1, 'mira', 'I am smelting iron'), line(2, 'kit', 'who has iron plates?'), line(3, 'mira', 'juno, take mine'), line(4, 'juno', 'the chest by the lake has 800'), line(20_000, 'mira', 'still smelting')];
  const note = (await mk(lines).ears.poll())!;
  assert.match(note, /chest by the lake/);
  assert.doesNotMatch(note, /smelting|take mine/);
});

test('at most three lines, the newest first, and none after five minutes', async () => {
  const lines = [line(1, 'kit', 'anyone got plates?'), line(2, 'mira', 'kit one'), line(3, 'juno', 'kit two')];
  const team = ['mira', 'juno', 'ada', 'bo'];
  const m = mk(lines, 'kit', { agentNames: team, isAgent: (n) => team.includes(n) });
  lines.push(line(4, 'ada', 'kit three'), line(5, 'bo', 'kit four'));
  const note = (await m.ears.poll())!;
  assert.ok(note.indexOf('kit four') < note.indexOf('kit three'));
  assert.doesNotMatch(note, /kit one/);
  await m.ears.failed();
  m.pass(TOLD_MS);
  assert.equal(await m.ears.poll(), undefined);
});

test('a request older than three minutes opens nothing', async () => {
  let at = 0;
  const lines = [line(1, 'mira', 'the lake chest is full')];
  const m = mk(lines, 'kit', { asked: async () => ({ id: 'r1', at }) });
  at = m.now() - ANSWER_MS - 1;
  assert.equal(await m.ears.poll(), undefined);
});

test('two agents that name each other do not go on for more than one line each', async () => {
  const lines: ConsoleLine[] = [];
  const a = mk(lines, 'kit'), b = mk(lines, 'mira');
  let tick = 0, toKit = 0, toMira = 0;
  const say = async (from: string, text: string) => {
    lines.push(line(++tick, from, text));
    if (await a.ears.poll()) toKit++;
    if (await b.ears.poll()) toMira++;
    a.ears.handled(); b.ears.handled();
  };
  await say('kit', 'mira, need plates?');
  for (let k = 0; k < 3; k++) { await say('mira', 'kit, yes, in the chest'); await say('kit', 'mira, thanks'); }
  assert.deepEqual([toKit, toMira], [1, 1]);
});

test('a human line that begins with my name stays a human line', async () => {
  const provider = { id: 'claude-haiku-5-5', complete: async () => ({ text: JSON.stringify({ kind: 'question', addressed_to: 'me', confidence: 0.9 }), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' }) };
  const m = mk([line(1, 'kate', 'kit how much iron?')], 'kit', { ask: { provider } as never });
  assert.equal(await m.ears.answered(), false);
  assert.equal(await m.ears.waiting(), true);
  const note = (await m.ears.poll())!;
  assert.match(note, /a guest: answer politely/);
  assert.doesNotMatch(note, /a teammate, quoted/);
});

const chest = { name: 'iron-chest', type: 'container', position: { x: 12, y: -4 }, contents: [{ name: 'iron-plate', count: 800 }] };
const newBoard = () => new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'team-answers-')));

test('board_request answers with a teammate\'s chest before it posts; asked again it posts', async () => {
  const board = newBoard(), tick = async () => 5000;
  const mira = fakeHands();
  mira.memory.remember('at', 'iron-chest@12,-4', chest, { tick: 4000, wall: Date.now() });
  const nothing: Tool = { name: 'glance', description: '', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, effect: 'read', run: async () => ({ ok: true }) };
  const reg = new ToolRegistry(); reg.add(nothing);
  await withBoard(reg, board, 'mira', tick).tools.get('glance')!.run(mira.hands, {});
  const ask = withBoard(new ToolRegistry(), board, 'kit', tick).tools.get('board_request')!;
  const kit = fakeHands();
  const first = await ask.run(kit.hands, { text: 'need: 170 iron plates' });
  assert.match(String(first.reason), /800 iron-plate in the iron-chest at 12, -4/);
  assert.equal((await board.list('kit')).requests.length, 0);
  assert.equal((await ask.run(kit.hands, { text: 'need: 170 iron plates' })).ok, true);
  assert.equal(chestsWith([{ name: 'iron-chest', x: 0, y: 0, items: { 'iron-plate': 169 }, tick: 1 }], '170 iron plates', { x: 0, y: 0 }, 2), '');
});

test('a second wait for a delivery is refused and names the chest', async () => {
  const board = newBoard(), tick = async () => 5000;
  await board.chests('mira', () => [{ name: 'iron-chest', x: 12, y: -4, items: { 'iron-plate': 800 }, tick: 4000 }]);
  const waiter = { wait: async () => ({ held: false, waited: 8, idle: 8, lines: ['a', 'b'] }) };
  const wait = withBoard(defaultTools({ waiter: waiter as never }), board, 'kit', tick).tools.get('wait_until')!;
  const kit = fakeHands({ self: async () => ({ position: { x: 0, y: 0 }, inventory: [], crafting: [] }) });
  const input = { until: 'items', what: 'iron-plate', where: 'inventory', count: 170, max_seconds: 90 };
  assert.equal((await wait.run(kit.hands, input)).ok, true);
  const second = await wait.run(kit.hands, input);
  assert.equal(second.ok, false);
  assert.match(String(second.reason), /800 iron-plate in the iron-chest at 12, -4/);
});
