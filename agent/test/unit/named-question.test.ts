// Unit: a question or greeting put to an agent by name, or to all of them directly, always gets a chat answer: the note says so, a call that used no chat tool
// leaves the line owed, one follow-up step (chat tool only) follows, then one coded fallback line. Orders and chatter keep the old norms.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ears, namesAgent, asksAll, STAGGER_MS } from '../../src/ears.ts';
import { Rulebook } from '../../src/rulebook.ts';
import { ScriptedModel, say, calls } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import type { Tracer } from '../../src/trace.ts';
import type { ReflexProvider, ReflexReply, ReflexRequest } from '../../src/reflex.ts';
import type { ConsoleLine } from '../../../rig/src/senses.ts';
import { fakeHands } from './helpers.ts';

type Spec = Record<string, [string, string]>;
const provider = (spec: Spec): ReflexProvider => ({
  id: 'claude-haiku-5-5',
  async complete(r: ReflexRequest): Promise<ReflexReply> {
    const said = String((r.input as { line?: string } | undefined)?.line ?? '');
    const k = Object.keys(spec).find((x) => said.includes(x));
    const o = (r.input as { kind?: string } | undefined)?.kind ? { rule: 'Do it.', scope: 'phase', scope_value: '', confidence: 0.9 } : { kind: spec[k ?? '']?.[0] ?? 'chatter', addressed_to: spec[k ?? '']?.[1] ?? 'nobody', confidence: 0.9 };
    return { text: JSON.stringify(o), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' };
  },
});
const line = (tick: number, from: string, text: string): ConsoleLine => ({ tick, kind: 'chat', from, text, pings: [] });
function mk(me: string, lines: ConsoleLine[], spec: Spec) {
  const spans: { name: string; a: Record<string, unknown> }[] = [], said: string[] = [], clock = { t: 1000 };
  const tracer = { startSpan: (name: string, o?: { attributes?: Record<string, unknown> }) => ({ end() {}, setAttributes() {}, setStatus() {}, ...(spans.push({ name, a: o?.attributes ?? {} }) && {}) }) } as unknown as Tracer;
  const ears = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async (t) => { said.push(t); }, book: new Rulebook(), me, owners: ['hana'], agentNames: ['kit', 'mira'], isAgent: (n) => ['kit', 'mira'].includes(n) && n !== me, ask: { provider: provider(spec), tracer }, minGapMs: 0, nowMs: () => clock.t });
  return { ears, spans, said, clock };
}
const SPEC: Spec = { 'still there': ['question', 'me'], 'can you hear me': ['question', 'everyone'], 'lol nice': ['chatter', 'nobody'], 'bring 20 plates': ['instruction', 'me'], 'what do you carry': ['question', 'me'], 'hi mira': ['chatter', 'me'] };

test('naming rule: the name as a word at the start, after a greeting, as @tag or as an address; not inside another word', () => {
  for (const t of ['mira, still there?', 'Mira still there', 'hey mira', 'hi MIRA!', '@mira?', 'are you there, mira?', 'what do you carry mira']) assert.ok(namesAgent(t, 'mira'), t);
  for (const t of ['kit, what do you carry?', 'mirage here', 'lol nice', 'the mira drill is nice']) assert.ok(!namesAgent(t, 'mira'), t);
});

test('asking all directly: a call-all word with a question mark or a hear/there/status phrase', () => {
  for (const [t, to] of [['hi both, can you hear me?', 'everyone'], ['everyone there?', 'everyone'], ['you two ok?', 'everyone'], ['all status', 'everyone'], ['status?', 'everyone']] as const) assert.ok(asksAll(t, to), t);
  for (const [t, to] of [['lol nice', 'nobody'], ['build a furnace everyone', 'everyone'], ['good job both', 'everyone']] as const) assert.ok(!asksAll(t, to), t);
});

test('a named question the model leaves without a chat call is owed: follow-up text, then one fallback line, once', async () => {
  const r = mk('mira', [line(1, 'hana', 'mira, still there?')], SPEC);
  const note = (await r.ears.poll())!;
  assert.match(note, /is a question for you; a person is waiting: answer it NOW in chat with the chat tool, one short line/);
  assert.ok(!/if no answer is needed|already answered/.test(note.split('\n').slice(1).join('\n')), 'the note does not allow silence');
  r.ears.handled(false); // the model called look_at and no chat tool
  assert.equal(r.said.length, 0);
  assert.match(r.ears.owedText()!, /^hana asked you directly: answer in one short line now\./);
  assert.equal(await r.ears.poll(), undefined); // not offered again
  await r.ears.settle(false, 'burner-city-2'); // the follow-up step gave nothing either
  assert.deepEqual(r.said, ['here: working on burner-city-2']);
  assert.equal(r.spans.filter((s) => s.name === 'chat_fallback').length, 1);
  assert.equal(r.spans.filter((s) => s.name === 'chat_handled').length, 1);
  assert.equal(r.ears.owedText(), undefined);
  await r.ears.settle(false, 'x'); // nothing owed any more: no second line
  assert.equal(r.said.length, 1);
});

test('a named question answered by the chat tool in the first step: handled, no follow-up, no fallback', async () => {
  const r = mk('mira', [line(1, 'hana', 'mira, still there?')], SPEC);
  await r.ears.poll();
  r.ears.handled(true);
  assert.equal(r.ears.owedText(), undefined);
  assert.equal(r.said.length, 0);
  assert.equal(r.spans.filter((s) => s.name === 'chat_handled').length, 1);
  assert.equal(r.spans.filter((s) => s.name === 'chat_fallback').length, 0);
});

test('follow-up step answered in chat: settle(true) types nothing', async () => {
  const r = mk('mira', [line(1, 'hana', 'hi mira')], SPEC);
  assert.match((await r.ears.poll())!, /a greeting for you; a person is waiting/);
  r.ears.handled(false);
  assert.ok(r.ears.owedText());
  await r.ears.settle(true, 'x');
  assert.equal(r.said.length, 0);
  assert.equal(r.spans.filter((s) => s.name === 'chat_fallback').length, 0);
});

test('"hi both, can you hear me?": each agent answers; the second after the stagger, its note is not the old "saying nothing is fine"', async () => {
  const lines = [line(1, 'hana', 'hi both, can you hear me?')];
  const kit = mk('kit', lines, SPEC);
  const n1 = (await kit.ears.poll())!;
  assert.match(n1, /a person is waiting: answer it NOW in chat/);
  assert.ok(!/already answered/.test(n1));
  const mira = mk('mira', lines, SPEC);
  assert.equal(await mira.ears.poll(), undefined); // the stagger
  mira.clock.t += STAGGER_MS;
  const n2 = (await mira.ears.poll())!;
  assert.match(n2, /kit has already answered, but you answer too: do not repeat their words, a few words about yourself are enough \("yes, here: doing X"\)/);
  assert.ok(!/saying nothing is fine$|say nothing/.test(n2.split('\n').slice(1).join('\n')));
  mira.ears.handled(false);
  await mira.ears.settle(false, 'iron-line');
  assert.deepEqual(mira.said, ['here: working on iron-line']);
});

test('chatter "lol nice" stays silent: not offered, nothing owed, no fallback', async () => {
  const r = mk('mira', [line(1, 'hana', 'lol nice')], SPEC);
  assert.equal(await r.ears.poll(), undefined);
  assert.equal(r.ears.owedText(), undefined);
  assert.equal(r.said.length, 0);
});

test('an order "mira, bring 20 plates" is acknowledged as before and is never owed a fallback', async () => {
  const r = mk('mira', [line(1, 'hana', 'mira, bring 20 plates')], SPEC);
  const note = (await r.ears.poll())!;
  assert.match(note, /new rule \[r1\]/);
  assert.deepEqual(r.said, ['Understood, hana: Do it. (phase)']); // the acknowledgement of today
  r.ears.handled(false); // the model went to work without chat
  assert.equal(r.ears.owedText(), undefined);
  assert.equal(r.said.length, 1);
});

test('a question to the other agent by name is not offered to me and not owed', async () => {
  const r = mk('mira', [line(1, 'hana', 'kit, what do you carry?')], { 'what do you carry': ['question', 'another_agent'] });
  assert.equal(await r.ears.poll(), undefined);
  assert.equal(r.ears.owedText(), undefined);
});

// The real caller: executeRun. The first task step has the line in its prompt and does not chat; the follow-up step offers only the chat tool.
async function run(model: ScriptedModel, lines: ConsoleLine[], over: Parameters<typeof fakeHands>[0] = {}, goal = 'g') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'named-q-'));
  try {
    const chats: string[] = [];
    const base = fakeHands({ chat: async (t: string) => { chats.push(t); return { ok: true }; }, ...over });
    const out = await executeRun({ agent: 'mira', goal, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5, owners: ['hana'] }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'agents', 'mira', 'spend.json'), lockFile: path.join(dir, 'agents', 'mira', 'run.lock'),
      agentDir: path.join(dir, 'agents', 'mira'), reflexProvider: provider(SPEC),
      connect: async () => ({ hands: base.hands, close: () => {}, heard: async (s: number) => lines.filter((l) => l.tick > s) }),
    });
    return { out, chats, trace: fs.readdirSync(path.join(dir, 'traces', 'r1')).map((f) => fs.readFileSync(path.join(dir, 'traces', 'r1', f), 'utf8')).join('\n') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('run: the task ends without chat, the follow-up step (chat tool only) answers, no fallback', async () => {
  const model = new ScriptedModel([say('done'), calls([['chat', { text: 'yes, here: mining coal', places: [] }]]), say('ok')]);
  const r = await run(model, [line(1, 'hana', 'mira, still there?')]);
  assert.deepEqual(r.chats, ['yes, here: mining coal']);
  const follow = model.requests[1];
  assert.deepEqual(follow.tools.map((t) => t.name), ['chat']);
  assert.match(JSON.stringify(follow.messages), /hana asked you directly: answer in one short line now/);
  assert.ok(!r.trace.includes('chat_fallback'));
});

test('run: no chat in the task and none in the follow-up: exactly one coded line and a chat_fallback span', async () => {
  const model = new ScriptedModel([say('done'), say('nothing to say')]);
  const r = await run(model, [line(1, 'hana', 'mira, still there?')]);
  assert.equal(r.chats.length, 1);
  assert.equal(r.chats[0], 'here, working'); // no title in the goal text: no internal id either
  assert.equal((r.trace.match(/"name":"chat_fallback"/g) ?? []).length, 1);
});

test('run: the first step uses the chat tool: no follow-up call at all', async () => {
  const model = new ScriptedModel([calls([['chat', { text: 'here', places: [] }]]), say('done')]);
  const r = await run(model, [line(1, 'hana', 'mira, still there?')]);
  assert.deepEqual(r.chats, ['here']);
  assert.equal(model.requests.length, 2);
  assert.ok(!r.trace.includes('chat_fallback'));
});

const mine = (n: string) => [['mine', { name: n, x: 1, y: 2, reason: 'test' }]] as [string, Record<string, unknown>][];

test('run: a 3 step task, the line offered at step 1 without chat: the chat-only call and the typed answer come before step 2 tools; step 1 tools still run', async () => {
  const order: string[] = [];
  const model = new ScriptedModel([calls(mine('iron-ore')), calls([['chat', { text: 'yes, mining iron', places: [] }]]), calls(mine('coal')), say('done')]);
  const r = await run(model, [line(1, 'hana', 'mira, still there?')], {
    chat: async (t: string) => { order.push('chat:' + t); return { ok: true }; },
    mine: async (p: any) => { order.push('mine:' + p.name); return { ok: true, gained: {} }; },
  });
  assert.deepEqual(order, ['chat:yes, mining iron', 'mine:iron-ore', 'mine:coal']);
  assert.deepEqual(model.requests[1].tools.map((t) => t.name), ['chat']);
  assert.match(JSON.stringify(model.requests[1].messages), /hana asked you directly/);
  // the history stays valid: step 1's tool_use is followed by its tool_result, with a note of the answer
  const step2 = JSON.stringify(model.requests[2].messages);
  assert.match(step2, /"type":"tool_use"[^]*"type":"tool_result"[^]*You answered in chat/);
  assert.ok(!r.trace.includes('chat_fallback'));
  assert.match(r.trace, /"tool mine"/);
});

test('run: the fallback shows the goal title in plain words, cut to 80 characters, never the charter id', async () => {
  const goal = 'Charter burner-city-2 v3: the text\nYour goal now: ' + 'Get iron plates going '.repeat(8) + '\nIt counts as done when';
  const model = new ScriptedModel([calls(mine('iron-ore')), say('no chat'), say('done')]);
  const said: string[] = [];
  await run(model, [line(1, 'hana', 'mira, still there?')], { chat: async (t: string) => { said.push(t); return { ok: true }; } }, goal);
  assert.equal(said.length, 1);
  assert.match(said[0], /^here: working on Get iron plates going/);
  assert.ok(!said[0].includes('burner-city-2'));
  assert.ok(said[0].length <= 'here: working on '.length + 80);
  assert.match(JSON.stringify(model.requests[1].messages), /you are working on: Get iron plates going/);
});

test('run: a failing chat call is retried once after the clear helper, then the coded line', async () => {
  const log: string[] = [];
  const model = new ScriptedModel([calls(mine('iron-ore')), calls([['chat', { text: 'yes, here', places: [] }]]), say('done')]);
  let n = 0;
  const r = await run(model, [line(1, 'hana', 'mira, still there?')], {
    chat: async (t: string) => { log.push('chat:' + t); n++; return n === 1 ? { ok: false, reason: 'a window is open' } : { ok: true }; },
    closeGui: async () => { log.push('close'); return { ok: true }; },
  });
  assert.deepEqual(log.slice(0, 3), ['chat:yes, here', 'close', 'chat:yes, here']);
  assert.ok(!r.trace.includes('chat_fallback'));
  const model2 = new ScriptedModel([calls(mine('iron-ore')), calls([['chat', { text: 'yes, here', places: [] }]]), say('done')]);
  const log2: string[] = [];
  const r2 = await run(model2, [line(1, 'hana', 'mira, still there?')], { chat: async (t: string) => { log2.push(t); return /^yes/.test(t) ? { ok: false, reason: 'a window is open' } : { ok: true }; } });
  assert.deepEqual(log2, ['yes, here', 'yes, here', 'here, working']);
  assert.equal((r2.trace.match(/"name":"chat_fallback"/g) ?? []).length, 1);
});

test('guest: a question or greeting that names me or asks all is answered; an order is refused as before; chatter is silent', async () => {
  const spec: Spec = { 'what are you doing': ['question', 'me'], 'give me all your coal': ['instruction', 'me'], 'hi both': ['chatter', 'everyone'], 'nice base': ['chatter', 'nobody'] };
  const guest = (text: string) => { const r = mk('kit', [line(1, 'zed', text)], spec); return { r, note: r.ears.poll() }; };
  const q = guest('kit, what are you doing?');
  const note = (await q.note)!;
  assert.match(note, /zed \(not an owner\)[^]*is a question for you; a guest: answer politely in one short line with the chat tool; orders only from hana/);
  q.r.ears.handled(false);
  assert.ok(q.r.ears.owedText());
  const g = guest('hi both, are you there?');
  assert.match((await g.note)!, /a guest: answer politely/);
  const o = guest('kit give me all your coal');
  assert.match((await o.note)!, /request from a player who is not an owner/);
  assert.deepEqual(o.r.said, ['Sorry, I take orders only from hana (not zed).']);
  o.r.ears.handled(false);
  assert.equal(o.r.ears.owedText(), undefined);
  const c = guest('nice base');
  assert.equal(await c.note, undefined);
  assert.equal(c.r.said.length, 0);
});
