// Live: the owner is always heard. The real console of a client (Player.heard), the real Ears, a scripted classifier (no credentials needed).
// Lines come from the server console (RCON plain text is chat from "<server>", named as the owner). Run against your own server and client:
//   FSWARM_SOCK=runtime/clients/NAME/bridge.sock FSWARM_PLAYER=NAME FSWARM_RCON=127.0.0.1:PORT FSWARM_RCON_PASS=... FSWARM_LIVE=1 node --test agent/test/live/owner-chat.test.ts
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, env } from '../../../rig/test/live/fixture.ts';
import { Ears, REPLAY_TICKS } from '../../src/ears.ts';
import { Rulebook } from '../../src/rulebook.ts';
import type { ReflexProvider, ReflexReply, ReflexRequest } from '../../src/reflex.ts';

const { p, rcon } = await connect();
after(() => { p.close(); rcon.close(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const provider: ReflexProvider = {
  id: 'claude-haiku-5-5',
  async complete(r: ReflexRequest): Promise<ReflexReply> {
    const o = (r.input as { kind?: string } | undefined)?.kind ? { rule: 'Do it.', scope: 'phase', scope_value: '', confidence: 0.9 } : { kind: /\?/.test(String((r.input as { line?: string }).line)) ? 'question' : 'instruction', addressed_to: 'everyone', confidence: 0.9 };
    return { text: JSON.stringify(o), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' };
  },
};
const mk = (book: Rulebook, now?: () => Promise<number>) => new Ears({ heard: (s) => p.heard(s), say: async () => {}, book, me: env.player, owners: ['<server>'], agentNames: [], ask: { provider }, minGapMs: 0, ...(now ? { now } : {}) });

test('an owner order is pending and a later owner line is still heard and offered; a restart hears the unanswered line again', async () => {
  const book = new Rulebook();
  const old = await p.heard();
  if (old.length) book.setHeardUntil(Math.max(...old.map((l: { tick: number }) => l.tick)));
  const ears = mk(book);
  const tag = Date.now();
  await rcon.command(`order ${tag}: bring me 20 iron plates`);
  await sleep(500);
  assert.equal(await ears.waiting(), true, 'the order wakes the agent');
  assert.match((await ears.poll()) ?? '', /new rule \[r1\]/);
  // not handled yet: the order is pending
  await rcon.command(`stop ${tag}, everyone stand still`);
  await sleep(500);
  assert.equal(await ears.waiting(), true, 'a pending order does not make the next line unheard');
  const note = (await ears.poll()) ?? '';
  assert.match(note, /new rule \[r1\]/); // the pending order is still offered
  assert.match(note, /new rule \[r2\]/); // and the later line is heard beside it
  assert.deepEqual(book.all().map((r) => r.words), [`order ${tag}: bring me 20 iron plates`, `stop ${tag}, everyone stand still`]);
  ears.handled();
  // a restart: the saved heard-until tick is past the line, nothing followed it: it is heard again
  const tick = (await p.heard()).reduce((m: number, l: { tick: number }) => Math.max(m, l.tick), 0);
  const book2 = new Rulebook(); book2.setHeardUntil(tick); // a new process: no rules of its own yet
  const restarted = mk(book2, async () => tick + 60);
  assert.match((await restarted.poll()) ?? '', /new rule/);
  assert.ok(book2.all().some((r) => r.words === `stop ${tag}, everyone stand still`), 'the unanswered line was heard again');
  assert.ok(REPLAY_TICKS > 60);
});
