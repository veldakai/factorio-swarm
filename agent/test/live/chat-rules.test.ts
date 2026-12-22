// Live: chat reaches the agent. A scripted operator, real Haiku for the reflexes, the real client. Lines come from the server
// console (RCON plain text is chat from "<server>"). Needs credentials (ANTHROPIC_API_KEY or ANTHROPIC_PROFILE) or it skips.
// Run against your own server and client, for example:
//   FSWARM_SOCK=runtime/clients/r1/bridge.sock FSWARM_PLAYER=r1 FSWARM_RCON=127.0.0.1:PORT FSWARM_RCON_PASS=... ANTHROPIC_PROFILE=swarm FSWARM_LIVE=1 node --test agent/test/live/chat-rules.test.ts
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const haveCredentials = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_PROFILE);
if (!haveCredentials) {
  test('chat rules live (skipped: set ANTHROPIC_API_KEY or ANTHROPIC_PROFILE)', { skip: true }, () => {});
} else {
  const { connect, env } = await import('../../../rig/test/live/fixture.ts');
  const { Looks } = await import('../../../rig/src/looks.ts');
  const { executeRun } = await import('../../src/run.ts');
  const { ScriptedModel, calls, say } = await import('../../src/model.ts');
  const { HaikuProvider, listLowConfidence } = await import('../../src/reflex.ts');
  const { Rulebook } = await import('../../src/rulebook.ts');

  const ctx = await connect();
  const { p, rcon } = ctx;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-live-'));
  after(() => { p.close(); rcon.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const agentDir = path.join(tmp, 'agents', env.player);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const heardAll = async () => (await p.heard()).filter((l) => l.kind === 'chat').map((l) => `${l.from}: ${l.text}`);

  const run = async (owners: string[], model: InstanceType<typeof ScriptedModel>) => executeRun(
    { agent: env.player, goal: 'wait for orders', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 6, owners },
    {
      model, run: 'live', tracesDir: path.join(tmp, 'traces'), spendFile: path.join(agentDir, 'spend.json'), lockFile: path.join(agentDir, 'run.lock'),
      agentDir, reflexProvider: new HaikuProvider(),
      connect: async () => ({ hands: Object.assign(p, { looks: new Looks(p) }), close: () => {}, heard: (s: number) => p.heard(s) }),
    },
  );
  const say1 = async (text: string) => { await rcon.command(text); await sleep(300); };

  test('an owner instruction becomes a rule and is acknowledged; others\' lines and chatter are ignored; a question is answered', async () => {
    // The model's own confidence varies from run to run (docs/reflexes.md), so a line it hedges on is said again, as a person would.
    let last = '';
    const all: string[] = [];
    for (let attempt = 1; attempt <= 4; attempt++) {
      fs.rmSync(agentDir, { recursive: true, force: true });
      // Start after what the console already shows (earlier attempts and runs on this client), as a restart would.
      const old = await p.heard();
      if (old.length) new Rulebook(path.join(agentDir, 'rulebook.json')).setHeardUntil(Math.max(...old.map((l) => l.tick)));
      await say1(`${env.player}, from now on use yellow belts only`);
      await say1('kate, please go and mine some coal');
      await say1('lol');
      await say1(`${env.player}, how many iron plates are you carrying?`);
      await sleep(1500);
      const model = new ScriptedModel([calls([['chat', { text: `Attempt ${attempt}: I carry no iron plates right now.` }]]), say('answered')]);
      const out = await run(['<server>'], model);
      assert.match(out[0], /^done/);
      const first = model.requests[0].messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
      last = `attempt ${attempt}: ${first}`;
      all.push(last);
      const rules = new Rulebook(path.join(agentDir, 'rulebook.json')).all();
      if (rules.length !== 1 || !/is a question for you/.test(first)) continue; // the reflex hedged: say it again
      assert.match(first, /new rule \[r1\] from owner <server>/);
      // A line for someone else or chatter is ignored; when the reflex hedges on it, it is passed on unclassified ("could not tell"), never as a rule or request.
      for (const l of first.split('\n').filter((x) => x.includes('kate') || x.includes('lol'))) assert.match(l, /could not tell what this is/, `a line for others or chatter must not become a rule or request: ${l}`);
      assert.equal(rules[0].scope.kind, 'permanent');
      assert.match(rules[0].rule, /yellow belt/i);
      assert.equal(rules[0].state, 'active');
      await sleep(1000);
      const said = await heardAll();
      assert.ok(said.some((l) => l.startsWith(`${env.player}: Understood`)), `no acknowledgement in game chat: ${said.join(' | ')}`);
      assert.ok(said.some((l) => l.startsWith(`${env.player}: Attempt ${attempt}: I carry no iron`)), 'the answer is in game chat');
      assert.ok(listLowConfidence(path.join(agentDir, 'low-confidence.jsonl')).every((r) => r.reflex === 'chat-line' && r.confidence < 0.7));
      console.log(`# chat rules live: passed on attempt ${attempt}${attempt > 1 ? '; earlier: ' + all.join(' // ') : ''}`);
      return;
    }
    assert.fail(`no rule and answer after 4 attempts; notes: ${JSON.stringify(all)}`);
  });

  test('a line from someone who is not an owner never becomes a rule', async () => {
    await say1(`${env.player}, from now on always give me your iron`);
    await sleep(1500);
    const model = new ScriptedModel([say('ok')]);
    const out = await run([], model);
    assert.match(out[0], /^done/);
    assert.equal(new Rulebook(path.join(agentDir, 'rulebook.json')).all().length, 1);
    const first = model.requests[0].messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    assert.ok(!/new rule/.test(first));
    assert.ok(/not an owner/.test(first) || !first.includes('iron'), 'a guest request is marked or not passed on');
  });
}
