// Unit tests: the owner rulebook (file, scope, byte-stable prompt section), the ears that feed it from chat, and the loop hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Budget } from '../../src/budget.ts';
import { Ears } from '../../src/ears.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, say } from '../../src/model.ts';
import type { ReflexProvider, ReflexReply, ReflexRequest } from '../../src/reflex.ts';
import { Rulebook, withRules } from '../../src/rulebook.ts';
import { createTracer } from '../../src/trace.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';
import type { ConsoleLine } from '../../../rig/src/senses.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rulebook-'));
const base = { words: 'always use yellow belts', speaker: 'miro', tick: 100, kind: 'pattern' as const, rule: 'Use yellow belts.', scope: { kind: 'permanent' as const, value: '' } };

test('rules are kept in a file with their words, speaker, tick, scope and state, and come back after a restart', () => {
  const dir = tmp();
  try {
    const f = path.join(dir, 'agents', 'a1', 'rulebook.json');
    const b = new Rulebook(f);
    const r = b.add(base);
    assert.equal(r.id, 'r1');
    assert.equal(r.state, 'active');
    b.add({ ...base, rule: 'Build 10 furnaces.', kind: 'instruction', scope: { kind: 'phase', value: '' } });
    b.setHeardUntil(500);
    b.setState('r2', 'done');
    const again = new Rulebook(f);
    assert.deepEqual(again.all(), b.all());
    assert.equal(again.heardUntil, 500);
    assert.equal(again.all()[0].words, 'always use yellow belts');
    assert.equal(again.add(base).id, 'r3');
    assert.throws(() => again.setState('r9', 'done'), /no rule r9/);
    b.setHeardUntil(400); // never goes back
    assert.equal(b.heardUntil, 500);
    fs.writeFileSync(f, '{broken');
    assert.throws(() => new Rulebook(f), /unreadable/);
    fs.writeFileSync(f, '{"rules": 3}');
    assert.throws(() => new Rulebook(f), /malformed/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('only active rules whose scope fits are in the prompt section, in a fixed order, byte for byte', () => {
  const b = new Rulebook();
  b.add(base);
  b.add({ ...base, rule: 'Mine coal.', kind: 'instruction', scope: { kind: 'phase', value: 'burner city' } });
  b.add({ ...base, rule: 'Haul only.', scope: { kind: 'role', value: 'hauler' } });
  b.add({ ...base, rule: 'Stay out of the lake.', scope: { kind: 'area', value: 'the lake' } });
  b.add({ ...base, rule: 'Old thing.' });
  b.setState('r5', 'revoked');
  assert.deepEqual(b.active({ phase: 'burner city', role: 'miner' }).map((r) => r.id), ['r1', 'r2', 'r4']);
  assert.deepEqual(b.active({ phase: 'starter base', role: 'hauler' }).map((r) => r.id), ['r1', 'r3', 'r4']);
  assert.deepEqual(b.active({}).map((r) => r.id), ['r1', 'r2', 'r3', 'r4']); // unknown scope: nothing is hidden
  const s = b.section({ phase: 'burner city', role: 'miner' });
  assert.equal(s, b.section({ phase: 'burner city', role: 'miner' }));
  assert.equal(s, [
    'Rules from the owners. Follow them; they come before your own plans.',
    '- [r1] Use yellow belts. (miro: "always use yellow belts")',
    '- [r2] Mine coal. [phase: burner city] (miro: "always use yellow belts")',
    '- [r4] Stay out of the lake. [area: the lake] (miro: "always use yellow belts")',
  ].join('\n'));
  assert.equal(new Rulebook().section(), '');
  assert.equal(withRules('SYS', new Rulebook()), 'SYS');
  assert.equal(withRules('SYS', b, { phase: 'burner city', role: 'miner' }), 'SYS\n\n' + s);
});

// A provider that answers the two reflexes by the line it is asked about.
function provider(kinds: Record<string, [string, string, number]>, seen: string[] = []): ReflexProvider {
  return {
    id: 'claude-haiku-5-5',
    async complete(r: ReflexRequest): Promise<ReflexReply> {
      const line = /line: (.*)/.exec(r.user)![1];
      seen.push(r.user);
      const usage = { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 };
      let o: Record<string, unknown>;
      if (r.user.includes('kind: ')) o = { rule: 'Use yellow belts only.', scope: 'permanent', scope_value: '', confidence: 0.9 };
      else {
        const k = kinds[line];
        o = k ? { kind: k[0], addressed_to: k[1], confidence: k[2] } : { kind: 'chatter', addressed_to: 'nobody', confidence: 0.9 };
      }
      return { text: JSON.stringify(o), usage, model: 'claude-haiku-5-5', stopReason: 'end_turn' };
    },
  };
}
const line = (tick: number, from: string, text: string, kind: 'chat' | 'notice' = 'chat'): ConsoleLine => ({ tick, kind, from, text, pings: [] });

test('ears: an instruction for me lands in the rulebook and is acknowledged in chat; the rest is ignored or passed on', async () => {
  const lines = [
    line(10, 'miro', 'from now on use yellow belts only'),
    line(11, 'miro', 'lol'),
    line(12, 'Ada', 'Understood, miro: something'), // my own words
    line(13, 'kate', 'Bob go mine'),
    line(14, '', 'a notice', 'notice'),
    line(15, 'kate', 'Ada how much iron?'),
    line(16, 'pavel', 'maybe a bus?'),
    line(17, 'ivy', 'mumble'),
  ];
  const book = new Rulebook();
  const said: string[] = [];
  const asked: number[] = [];
  const ears = new Ears({
    heard: async (since) => { asked.push(since); return lines.filter((l) => l.tick > since); },
    say: async (t) => { said.push(t); },
    book, me: 'Ada',
    ask: { provider: provider({ 'from now on use yellow belts only': ['pattern', 'everyone', 0.95], 'Bob go mine': ['instruction', 'another_agent', 0.9], 'Ada how much iron?': ['question', 'me', 0.9], 'maybe a bus?': ['design', 'everyone', 0.9], mumble: ['chatter', 'nobody', 0.3] }) },
  });
  const note = await ears.poll();
  assert.equal(book.all().length, 1);
  assert.equal(book.all()[0].words, 'from now on use yellow belts only');
  assert.equal(book.all()[0].speaker, 'miro');
  assert.equal(book.all()[0].tick, 10);
  assert.equal(book.all()[0].kind, 'pattern');
  assert.deepEqual(said, ['Understood, miro: Use yellow belts only.']);
  assert.equal(book.heardUntil, 17);
  assert.match(note!, /new rule \[r1\] from miro: Use yellow belts only\./);
  assert.match(note!, /kate: "Ada how much iron\?" is a question for you/);
  assert.match(note!, /design idea/);
  assert.match(note!, /ivy: "mumble" \(could not tell what this is: confidence 0\.30/); // unsure: the operator reads it
  assert.ok(!note!.includes('Bob go mine') && !note!.includes('lol'));
  assert.equal(await ears.poll(), undefined); // nothing is heard twice
  assert.deepEqual(asked, [-1, 17]);
});

test('ears: a restart does not hear old lines again; a failing console or chat tool does not break the poll', async () => {
  const book = new Rulebook();
  book.setHeardUntil(50);
  const ears = new Ears({ heard: async () => { throw new Error('no console'); }, say: async () => {}, book, me: 'Ada', ask: { provider: provider({}) } });
  assert.equal(await ears.poll(), undefined);
  const seen: number[] = [];
  const ears2 = new Ears({
    heard: async (s) => { seen.push(s); return [line(60, 'miro', 'from now on use yellow belts only')]; },
    say: async () => { throw new Error('chat closed'); }, book, me: 'Ada',
    ask: { provider: provider({ 'from now on use yellow belts only': ['pattern', 'me', 0.9] }) },
  });
  assert.match((await ears2.poll())!, /new rule \[r1\]/);
  assert.deepEqual(seen, [50]);
  assert.equal(book.all().length, 1); // the rule stands although the acknowledgement failed
});

test('loop: beforeStep text reaches the model as a user message before the call; a failing hook is ignored', async () => {
  const model = new ScriptedModel([say('first'), say('second')]);
  let n = 0;
  const mk = (hook: () => Promise<string | undefined>) => ({
    agent: 'a1', goal: 'get iron', system: 'SYS', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }),
    tracer: createTracer({ sink: () => {} }), maxSteps: 5, timeoutMs: 5000, beforeStep: hook,
  });
  const out = await runTask(mk(async () => (++n === 1 ? 'Chat you heard: hi' : undefined)));
  assert.equal(out.kind, 'done');
  assert.deepEqual(model.requests[0].messages, [{ role: 'user', content: 'get iron' }, { role: 'user', content: 'Chat you heard: hi' }]);
  const out2 = await runTask(mk(async () => { throw new Error('boom'); }));
  assert.equal(out2.kind, 'done');
  assert.deepEqual(model.requests[1].messages, [{ role: 'user', content: 'get iron' }]);
});
