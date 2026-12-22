// Unit: chat norms (not hard gags): the real agent list, chatter is not offered, a broadcast question is answered by the first agent first and by the rest after a stagger, at most one chat turn per 10 s, no answer twice after a restart, and one chat abort of the final sequence per run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ears, agentList, teamOf, BURST_MS, STAGGER_MS } from '../../src/ears.ts';
import { Rulebook } from '../../src/rulebook.ts';
import { readEarsState, writeEarsState } from '../../src/resume.ts';
import { agentEnv, type PlayOpts } from '../../../rig/src/play.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { createTracer, type Tracer } from '../../src/trace.ts';
import type { ReflexProvider, ReflexReply, ReflexRequest } from '../../src/reflex.ts';
import type { ConsoleLine } from '../../../rig/src/senses.ts';

type Spec = Record<string, [string, string]>;
const provider = (spec: Spec, calls?: { n: number }): ReflexProvider => ({
  id: 'claude-haiku-5-5',
  async complete(r: ReflexRequest): Promise<ReflexReply> {
    if (calls) calls.n++;
    const said = String((r.input as { line?: string } | undefined)?.line ?? '');
    const text = Object.keys(spec).find((k) => said.includes(k));
    const o = (r.input as { kind?: string } | undefined)?.kind ? { rule: 'Do it.', scope: 'phase', scope_value: '', confidence: 0.9 } : { kind: spec[text ?? '']?.[0] ?? 'chatter', addressed_to: spec[text ?? '']?.[1] ?? 'nobody', confidence: 0.9 };
    return { text: JSON.stringify(o), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' };
  },
});
const line = (tick: number, from: string, text: string): ConsoleLine => ({ tick, kind: 'chat', from, text, pings: [] });
function mk(me: string, lines: ConsoleLine[], spec: Spec, over: Partial<ConstructorParameters<typeof Ears>[0]> = {}) {
  const spans: { name: string; a: Record<string, unknown> }[] = [], calls = { n: 0 };
  const tracer = { startSpan: (name: string, o?: { attributes?: Record<string, unknown> }) => ({ end() {}, setAttributes() {}, setStatus() {}, ...(spans.push({ name, a: o?.attributes ?? {} }) && {}) }) } as unknown as Tracer;
  const clock = { t: 1000 };
  const others = ['ada', 'bo'].filter((n) => n !== me);
  const ears = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async () => {}, book: new Rulebook(), me, owners: ['hana'], agentNames: ['ada', 'bo'], isAgent: (n) => others.includes(n), ask: { provider: provider(spec, calls), tracer }, minGapMs: 0, nowMs: () => clock.t, ...over });
  return { ears, spans, clock, calls };
}

test('agent list: FSWARM_AGENTS wins over the client directories; a human with a client directory is heard', async () => {
  assert.deepEqual(agentList({ FSWARM_AGENTS: 'juno,pax' }, () => ['juno', 'pax', 'hana']), ['juno', 'pax']);
  assert.deepEqual(agentList({}, () => ['solo']), ['solo']); // a single agent run by hand: the directories
  assert.deepEqual(agentList({ FSWARM_AGENTS: ' ' }, () => ['solo']), ['solo']);
  // hana is no owner of this run (a guest), her client directory exists, and she is a human whatever the directories say
  const team = agentList({ FSWARM_AGENTS: 'juno,pax' }, () => ['juno', 'pax', 'hana']);
  const { ears } = mk('juno', [line(1, 'hana', 'juno, hello?')], { hello: ['question', 'me'] }, { owners: [], agentNames: teamOf(team, []), isAgent: (n) => team.includes(n) });
  assert.equal(await ears.waiting(), true);
  assert.match((await ears.poll())!, /hana \(not an owner\), quoted: "juno, hello\?" is a question for you/);
});

test('swarm play gives every agent FSWARM_AGENTS with the session agents and lists it among the added variables', () => {
  const o = { agents: ['juno', 'pax'], name: 's', team: false } as unknown as PlayOpts;
  assert.equal(agentEnv(o, { FSWARM_AGENTS: 'stale,names' }, undefined).FSWARM_AGENTS, 'juno,pax');
});

test('(a) chatter and talk to nobody are not offered and get a span; a line naming me, an order or a question is offered', async () => {
  const spec: Spec = { 'lol nice': ['chatter', 'nobody'], 'ada, thanks': ['chatter', 'me'], 'build a furnace': ['instruction', 'nobody'], 'any coal': ['question', 'nobody'] };
  const { ears, spans, calls } = mk('ada', [line(1, 'hana', 'lol nice')], spec);
  assert.equal(await ears.poll(), undefined);
  assert.equal(calls.n, 1); // one reflex call per line
  assert.equal(spans.filter((s) => s.name === 'chat_heard').length, 1);
  assert.equal(spans.find((s) => s.name === 'chat_heard')!.a['swarm.chat_did'], 'chatter: not offered');
  for (const l of ['ada, thanks', 'build a furnace', 'any coal here?']) {
    const r = mk('ada', [line(1, 'hana', l)], spec);
    assert.ok(await r.ears.poll(), `offered: ${l}`);
  }
});

test('(b) an order to everyone reaches every agent at once; (c) a question to everyone: the first name at once, the other after 4 s with a note; (d) silence is allowed', async () => {
  const spec: Spec = { 'stop, everyone': ['instruction', 'everyone'], 'what are you two': ['question', 'everyone'] };
  for (const me of ['ada', 'bo']) { // (b)
    const r = mk(me, [line(1, 'hana', 'stop, everyone stand still')], spec);
    assert.match((await r.ears.poll())!, /new rule \[r1\]/);
  }
  const lines = [line(1, 'hana', 'hi, what are you two working on?')];
  const first = mk('ada', lines, spec);
  const note1 = (await first.ears.poll())!;
  assert.match(note1, /is a question for you and the team/);
  assert.ok(!/already answered/.test(note1));
  assert.match(note1, /saying nothing is fine/); // (d) in the header
  assert.match(note1, /a person is waiting: answer it NOW in chat/); // "you two" with a question mark asks all of them directly: no "say nothing" (changed: it was "if no answer is needed, say nothing")
  const second = mk('bo', lines, spec);
  assert.equal(await second.ears.poll(), undefined); // held: the stagger
  assert.match(String(second.spans.find((s) => s.name === 'chat_heard')!.a['swarm.chat_did']), /offered to the model after 4 s/);
  second.clock.t += STAGGER_MS - 1;
  assert.equal(await second.ears.waiting(), false);
  assert.equal(await second.ears.poll(), undefined);
  second.clock.t += 1; // exactly the stagger
  assert.equal(await second.ears.waiting(), true);
  const note2 = (await second.ears.poll())!;
  assert.match(note2, /ada has already answered, but you answer too: do not repeat their words/); // changed with the same line: a direct question to all is answered by each
});

test('bursts: 10 owner lines in 10 s make at most 2 model turns, every line has a chat_heard span, the first starts a turn at once', async () => {
  const lines: ConsoleLine[] = [];
  const spec: Spec = {}; for (let i = 0; i < 10; i++) spec[`question ${i}`] = ['question', 'me'];
  const r = mk('ada', lines, spec);
  let turns = 0; const notes: string[] = [];
  for (let s = 0; s <= 10; s++) { // one second a step; a line each second
    if (s < 10) lines.push(line(s + 1, 'hana', `ada, question ${s}`));
    if (await r.ears.waiting()) { turns++; notes.push((await r.ears.poll())!); r.ears.handled(); }
    r.clock.t += 1000;
  }
  assert.ok(turns <= 2 && turns >= 1, `turns ${turns}`);
  assert.ok(/question 0\b/.test(notes[0]!), 'the first line started a turn at once');
  assert.equal(r.spans.filter((s) => s.name === 'chat_heard').length, 10);
  assert.equal(r.calls.n, 10); // one reflex call per line
  // exactly BURST_MS after the turn began the next lines are heard
  const b = mk('ada', [], spec);
  const ls = [line(1, 'hana', 'ada, question 1')];
  const b2 = mk('ada', ls, spec);
  assert.equal(await b2.ears.waiting(), true); await b2.ears.poll(); b2.ears.handled();
  ls.push(line(2, 'hana', 'ada, question 2'));
  b2.clock.t += BURST_MS - 1; assert.equal(await b2.ears.waiting(), false);
  b2.clock.t += 1; assert.equal(await b2.ears.waiting(), true);
  void b;
});

test('more than 6 lines in one turn: the older ones are summarised, not dropped silently', async () => {
  const spec: Spec = {}; const lines: ConsoleLine[] = [];
  for (let i = 0; i < 8; i++) { spec[`q${i}`] = ['question', 'me']; lines.push(line(i + 1, 'hana', `ada, q${i}`)); }
  const r = mk('ada', lines, spec);
  const note = (await r.ears.poll())!;
  assert.match(note, /and 2 more earlier lines/);
  assert.ok(note.includes('ada, q7') && !note.includes('ada, q1"'));
  r.ears.handled();
  assert.equal(await r.ears.poll(), undefined); // all eight are handled
  assert.equal(r.spans.filter((s) => s.name === 'chat_handled').length, 8);
});

test('restart: a line answered 45 s later is not replayed; a line a model call handled is kept in the ears state and not replayed', async () => {
  const NOW = 100_000;
  const spec: Spec = { 'how much': ['question', 'me'], 'and this': ['question', 'me'] };
  const lines = [line(NOW - 5000, 'hana', 'ada, how much coal?'), line(NOW - 5000 + 2700, 'ada', 'I carry 40'), line(NOW - 500, 'hana', 'ada, and this?')];
  const book = new Rulebook(); book.setHeardUntil(NOW);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ears-'));
  const file = path.join(dir, 'ears.json');
  try {
    const first = mk('ada', lines, spec, { book, now: async () => NOW, handledTicks: [], onHandled: (t) => writeEarsState(file, t) });
    const all = (await first.ears.poll())!;
    assert.match(all, /^Earlier chat, handled already.*how much coal.*I carry 40/m); // what was said before comes along as context
    const note = all.replace(/^Earlier chat, handled already.*\n/m, '');
    assert.ok(note.includes('and this?') && !note.includes('how much')); // answered 45 s later: not again
    first.ears.handled();
    assert.deepEqual(readEarsState(file), [NOW - 500]);
    const book2 = new Rulebook(); book2.setHeardUntil(NOW);
    const second = mk('ada', lines, spec, { book: book2, now: async () => NOW, handledTicks: readEarsState(file) });
    assert.equal(await second.ears.poll(), undefined); // the first is unanswered in chat but handled: not replayed; the other was handled
    assert.deepEqual(readEarsState(path.join(dir, 'none.json')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const finalCharter: Charter = { name: 'fin', version: 1, text: 'Fuel.', profile: {}, goals: [
  { id: 'fuelled', title: 'A drill holds fuel', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } },
  { id: 'rate', title: 'Plates later', kind: 'task', later: 'not yet', check: { kind: 'rate', item: 'iron-plate', perMinute: 5, windowMinutes: 10 } },
] };
test('final sequence: a chat abort settles the hand and window; the next sequence in the run is stopped by an order or a line naming the agent, not by chatter', async () => {
  const aborted: boolean[] = []; let settled = 0, urgent = false, chat = false, runs = 0, tick = 0, n = 0;
  const memory = new Memory();
  memory.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 12, y: 3 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, { tick: 0, wall: 0 });
  const ctl = new AbortController();
  await runCharter({
    agent: 'a1', charter: finalCharter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick = n++ === 0 ? 0 : 8000 + n) }, signal: ctl.signal,
    stay: { chatWaiting: async () => chat, chatUrgent: async () => urgent, settle: async () => { settled++; }, helpEveryMs: 1e12, waitMs: 0, say: async () => {} },
    sleep: async () => {},
    upkeep: { step: async () => undefined, supply: async (s: { signal?: AbortSignal }) => {
      runs++;
      if (runs === 1) setTimeout(() => { chat = true; }, 100); // chatter arrives in the first round: stops it
      if (runs === 3) setTimeout(() => { urgent = true; }, 100); // an order arrives in the third: stops it
      await new Promise<void>((r) => { const t = setTimeout(r, runs === 2 ? 2600 : 5000); s.signal?.addEventListener('abort', () => { clearTimeout(t); r(); }); });
      aborted.push(!!s.signal?.aborted);
      return { ok: true } as never;
    } } as never,
    lookProduction: async () => { if (runs >= 3) ctl.abort(new Error('over')); },
    runOne: async () => ({ kind: 'done', steps: 1, costUsd: 0, text: 'ok' }) as never,
  }).catch(() => {});
  assert.deepEqual(aborted, [true, false, true]); // chatter stopped the first; the second ran its whole round although chat was still waiting; the order stopped the third
  assert.equal(settled, 2); // each abort cleared the hand and closed the window once
});

test('urgent: a line naming the agent or an order is urgent, chatter and a line from another agent or the agent itself is not', async () => {
  const lines = [line(1, 'hana', 'lol nice'), line(2, 'bo', 'ada, hello'), line(3, 'ada', 'stop')];
  const r = mk('ada', lines, {});
  assert.equal(await r.ears.urgent(), false);
  lines.push(line(4, 'hana', 'stop, everyone'));
  assert.equal(await r.ears.urgent(), true);
  const n = mk('ada', [line(1, 'hana', 'ada, how are you?')], {});
  assert.equal(await n.ears.urgent(), true);
});
