// Unit: the owner is always heard (the "dress" deafness): a stand-in human client is no agent, every owner line is offered, a pending order never blocks a later line, every heard line has a span, a restart hears recent unanswered owner lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ears, MAX_TRIES, ORDER_TICKS, REPLAY_TICKS, teamOf } from '../../src/ears.ts';
import { Rulebook } from '../../src/rulebook.ts';
import type { ReflexProvider, ReflexReply, ReflexRequest } from '../../src/reflex.ts';
import type { ConsoleLine } from '../../../rig/src/senses.ts';
import type { Tracer } from '../../src/trace.ts';

type Spec = Record<string, [string, string]>; // line text -> [kind, addressed_to]
const provider = (spec: Spec): ReflexProvider => ({
  id: 'claude-haiku-5-5',
  async complete(r: ReflexRequest): Promise<ReflexReply> {
    const said = String((r.input as { line?: string } | undefined)?.line ?? '');
    const text = Object.keys(spec).find((k) => said.includes(k));
    const o = (r.input as { kind?: string } | undefined)?.kind ? { rule: 'Do it.', scope: 'phase', scope_value: '', confidence: 0.9 } : { kind: spec[text ?? '']?.[0] ?? 'chatter', addressed_to: spec[text ?? '']?.[1] ?? 'nobody', confidence: 0.9 };
    return { text: JSON.stringify(o), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' };
  },
});
const line = (tick: number, from: string, text: string): ConsoleLine => ({ tick, kind: 'chat', from, text, pings: [] });
function mk(lines: ConsoleLine[], spec: Spec, over: Partial<ConstructorParameters<typeof Ears>[0]> = {}) {
  const said: string[] = [], spans: { name: string; a: Record<string, unknown> }[] = [];
  const tracer = { startSpan: (name: string, o?: { attributes?: Record<string, unknown> }) => ({ end() {}, setAttributes() {}, setStatus() {}, ...(spans.push({ name, a: o?.attributes ?? {} }) && {}) }) } as unknown as Tracer;
  const book = new Rulebook();
  const ears = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async (t) => { said.push(t); }, book, me: 'ada', owners: ['hana'], agentNames: ['bo'], isAgent: (n) => n === 'bo', ask: { provider: provider(spec), tracer }, minGapMs: 0, ...over });
  return { ears, said, spans, book };
}

test('the owner whose client directory is among the client names is not an agent: teamOf, and the owner is heard', async () => {
  assert.deepEqual(teamOf(['ada', 'bo', 'hana'], ['hana']), ['ada', 'bo']);
  const team = teamOf(['ada', 'bo', 'hana'], ['hana']);
  const { ears, spans } = mk([line(1, 'hana', 'ada, can you hear me?')], { 'can you hear me': ['question', 'me'] }, { agentNames: team, isAgent: (n) => team.includes(n) });
  assert.equal(await ears.waiting(), true);
  assert.match((await ears.poll())!, /hana, quoted: "ada, can you hear me\?" is a question/);
  assert.equal(spans.find((s) => s.name === 'chat_heard')!.a['swarm.chat_from'], 'hana');
  // the old wiring (every client directory is an agent) is the deafness: the line is consumed and never offered
  const deaf = mk([line(1, 'hana', 'ada, can you hear me?')], { 'can you hear me': ['question', 'me'] }, { agentNames: ['ada', 'bo', 'hana'], isAgent: (n) => ['ada', 'bo', 'hana'].includes(n) });
  assert.equal(await deaf.ears.waiting(), false);
});

test('an owner order is pending: a second owner line (stop) is classified, offered and acted on beside it', async () => {
  const lines = [line(1, 'hana', 'ada, bring me 20 iron plates')];
  let clock = 1000;
  const { ears, said, book } = mk(lines, { 'bring me 20 iron': ['instruction', 'me'], 'stop, everyone': ['instruction', 'everyone'] }, { nowMs: () => clock });
  assert.match((await ears.poll())!, /new rule \[r1\]/);
  // the order is not finished and no model call has completed
  lines.push(line(2, 'hana', 'stop, everyone stand still'));
  assert.equal(await ears.waiting(), false); // 10 s have not passed since the chat turn began
  clock += 10_000; // exactly BURST_MS
  assert.equal(await ears.waiting(), true);
  const note = (await ears.poll())!;
  assert.match(note, /new rule \[r1\] from owner hana/); // the pending order is still in the note
  assert.match(note, /new rule \[r2\] from owner hana/);
  assert.equal(book.all().length, 2);
  assert.equal(said.length, 2); // each line was acknowledged
  ears.handled();
  assert.equal(await ears.poll(), undefined);
});

test('an owner line is offered unless it is chatter, to nobody or plainly for the other agent; a guest chatter or other-agent line is not', async () => {
  const lines = [
    line(1, 'hana', 'hi, what are you two working on?'), // question to everyone
    line(2, 'hana', 'you can use my chest'), // chatter to nobody
    line(3, 'hana', 'ok carry on'),
    line(4, 'hana', 'bo, bring coal'), // for the other agent
    line(5, 'hana', 'bo, tell ada to stop'), // names me too: mine
    line(6, 'zed', 'nice base'), // a guest's chatter
  ];
  const { ears } = mk(lines, { 'what are you two': ['question', 'everyone'], 'use my chest': ['chatter', 'nobody'], 'carry on': ['chatter', 'nobody'], 'bo, bring coal': ['instruction', 'another_agent'], 'tell ada to stop': ['instruction', 'another_agent'], 'nice base': ['chatter', 'nobody'] });
  const note = (await ears.poll())!.replace(/^Earlier chat, handled already.*\n/m, '');
  assert.match(note, /what are you two working on/);
  assert.ok(!note.includes('use my chest') && !note.includes('carry on')); // talk to nobody is not offered (a span says so)
  assert.ok(!note.includes('bo, bring coal'));
  assert.match(note, /new rule \[r1\]/); // "bo, tell ada to stop" names me: it is mine whatever the reflex says
  assert.ok(!note.includes('nice base'));
});

test('every heard line gets a chat_heard span saying what was done; handled and dropped lines get their own span', async () => {
  const lines = [line(1, 'ada', 'my own words'), line(2, 'bo', 'hi'), line(3, 'hana', 'ada, how much coal?'), line(4, 'hana', 'bo, bring coal')];
  const { ears, spans, said } = mk(lines, { 'how much coal': ['question', 'me'], 'bo, bring coal': ['instruction', 'another_agent'] });
  await ears.poll();
  const heard = spans.filter((s) => s.name === 'chat_heard').map((s) => [s.a['swarm.chat_tick'], s.a['swarm.chat_did']]);
  assert.equal(heard.length, 4);
  assert.match(String(heard[0]![1]), /my own line/);
  assert.match(String(heard[1]![1]), /another agent/);
  assert.match(String(heard[2]![1]), /offered to the model; classified question to me/);
  assert.match(String(heard[3]![1]), /for the other agent, not offered/);
  assert.equal(spans.find((s) => s.name === 'chat_heard' && s.a['swarm.chat_tick'] === 3)!.a['swarm.chat_owner'], true);
  for (let k = 1; k <= MAX_TRIES; k++) { await ears.poll(); await ears.failed(); }
  assert.equal(spans.filter((s) => s.name === 'chat_dropped').length, 1);
  assert.match(String(spans.find((s) => s.name === 'chat_dropped')!.a['swarm.chat_did']), /3 model calls .* failed; said so in chat/);
  assert.equal(said.filter((t) => /could not process your last message/.test(t)).length, 1); // said once
  const { ears: e2, spans: s2 } = mk([line(1, 'hana', 'ada, how much coal?')], { 'how much coal': ['question', 'me'] });
  await e2.poll(); e2.handled();
  assert.equal(s2.filter((s) => s.name === 'chat_handled').length, 1);
});

test('restart: an owner line 60 s old that no line of mine followed is heard again; answered, older, guest and ruled lines are not', async () => {
  const NOW = 100_000;
  const lines = [
    line(NOW - REPLAY_TICKS - 1, 'hana', 'ada, too old'), // 2 min and a tick
    line(NOW - 3600, 'hana', 'ada, sixty seconds ago'),
    line(NOW - 3000, 'zed', 'ada, a guest'),
    line(NOW - 4000, 'hana', 'ada, you answered this'),
    line(NOW - 3900, 'ada', 'Yes hana.'), // a line of mine after it, however late, is the answer
    line(NOW - 7000, 'hana', 'ada, unrelated chatter of mine came 45 s later'),
    line(NOW - 7000 + 2700, 'ada', 'ada: furnace fuelled'), // 45 s later: it answered, and a late answer counts
  ].sort((x, y) => x.tick - y.tick);
  const book = new Rulebook();
  book.setHeardUntil(NOW); // an earlier run took everything
  const { ears } = mk(lines, { 'sixty seconds': ['question', 'me'], 'exactly two': ['question', 'me'], 'too old': ['question', 'me'], 'a guest': ['question', 'me'], 'you answered': ['question', 'me'], 'unrelated chatter': ['question', 'me'] }, { book, now: async () => NOW });
  const note = (await ears.poll())!.replace(/^Earlier chat, handled already.*\n/m, '');
  assert.match(note, /sixty seconds ago/);
  assert.ok(!note.includes('too old') && !note.includes('a guest') && !note.includes('you answered') && !note.includes('45 s later')); // answered 45 s later: not answered twice
  ears.handled();
  assert.equal(await ears.poll(), undefined); // only at the first poll
  // the boundary: exactly two minutes old is heard
  const bk = new Rulebook(); bk.setHeardUntil(NOW);
  assert.match((await mk([line(NOW - REPLAY_TICKS, 'hana', 'ada, exactly two minutes')], { 'exactly two': ['question', 'me'] }, { book: bk, now: async () => NOW }).ears.poll())!, /exactly two minutes/);
  // a line that already has a rule is not ruled twice
  const book2 = new Rulebook();
  book2.add({ words: 'ada, mine coal', speaker: 'hana', tick: NOW - 100, kind: 'instruction', rule: 'Mine coal.', scope: { kind: 'phase', value: '' } });
  book2.setHeardUntil(NOW - 100);
  const r2 = mk([line(NOW - 100, 'hana', 'ada, mine coal')], { 'mine coal': ['instruction', 'me'] }, { book: book2, now: async () => NOW });
  assert.equal(await r2.ears.poll(), undefined);
  assert.equal(book2.all().length, 1);
  // without a clock nothing is replayed, as before
  const book3 = new Rulebook(); book3.setHeardUntil(NOW);
  assert.equal(await mk([line(NOW - 100, 'hana', 'ada, hello')], { hello: ['question', 'me'] }, { book: book3 }).ears.poll(), undefined);
});

test('restart: a failing clock still hears the lines after heardUntil, and a failing first read is retried at the next poll', async () => {
  const book = new Rulebook(); book.setHeardUntil(5);
  const r = mk([line(4, 'hana', 'ada, old'), line(6, 'hana', 'ada, new')], { old: ['question', 'me'], new: ['question', 'me'] }, { book, now: async () => { throw new Error('no tick'); } });
  const note = (await r.ears.poll())!.replace(/^Earlier chat, handled already.*\n/m, '');
  assert.match(note, /ada, new/); assert.ok(!note.includes('ada, old'));
  let fail = true;
  const r2 = mk([line(9, 'hana', 'ada, hello')], { hello: ['question', 'me'] }, { now: async () => 9, heard: async (s) => { if (fail) { fail = false; throw new Error('console'); } return [line(9, 'hana', 'ada, hello')].filter((l) => l.tick > s); } });
  assert.equal(await r2.ears.poll(), undefined);
  assert.match((await r2.ears.poll())!, /ada, hello/);
});

test('an order of the moment stops being a rule after ORDER_TICKS; a stop, a pattern and a younger order stay', async () => {
  const book = new Rulebook();
  const add = (words: string, tick: number, kind: 'instruction' | 'pattern' = 'instruction') => book.add({ words, speaker: 'hana', tick, kind, rule: words, scope: { kind: 'phase', value: '' } }).id;
  const old = add('remove the iron chest', 100), stop = add('stop mining there', 100), pattern = add('use yellow belts', 100, 'pattern'), young = add('bring me coal', 200);
  const NOW = 100 + ORDER_TICKS;
  const { ears, spans } = mk([], {}, { book, now: async () => NOW });
  await ears.poll();
  assert.deepEqual(book.active().map((r) => r.id), [stop, pattern, young]);
  assert.equal(book.all().find((r) => r.id === old)!.state, 'done');
  assert.equal(spans.filter((s) => s.name === 'order_over').length, 1);
});

test('an owner order that names nobody is never left to the other agent; one that names the other is', async () => {
  const spec: Spec = { 'why are we': ['instruction', 'another_agent'], 'bo, bring': ['instruction', 'another_agent'] };
  const a = mk([line(1, 'hana', 'why are we mining into chests? automate this')], spec);
  assert.match((await a.ears.poll())!, /TOP PRIORITY/);
  assert.equal(await mk([line(1, 'hana', 'bo, bring coal')], spec).ears.poll(), undefined);
});
