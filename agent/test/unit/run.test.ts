// Unit tests: `swarm agent run` wiring with a fake connection and a fake SDK client (no game, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { executeRun, failedRun, rateReadable } from '../../src/run.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { defaultTools, ToolRegistry } from '../../src/tools.ts';
import type { PlanModel } from '../../src/planner.ts';
import { AnthropicModel, ScriptedModel, say } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';
import { takeLock } from '../../src/lock.ts';

const args = { agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 };

function deps(dir: string, model: any) {
  let closed = 0, connected = 0;
  return {
    d: { model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'agents', 'a1', 'spend.json'), lockFile: path.join(dir, 'agents', 'a1', 'run.lock'),
      connect: async () => { connected++; return { hands: fakeHands().hands, close: () => { closed++; } }; } },
    closed: () => closed, connected: () => connected,
  };
}

test('a stopped run (signal) puts the client back to neutral and names what stays open; a neutral step that hangs does not hold the exit longer than its bound', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const ctl = new AbortController();
    ctl.abort(new Error('SIGTERM'));
    const warns: string[] = [];
    let neutralCalls = 0;
    const mk = (neutral: () => Promise<{ ok: boolean; open: string[] }>) => {
      const t = deps(dir, new ScriptedModel([say('all done')]));
      const connect = async () => ({ hands: fakeHands().hands, close: () => {}, neutral: async () => { neutralCalls++; return neutral(); } });
      return { ...t.d, connect, signal: ctl.signal, warn: (l: string) => warns.push(l) };
    };
    await executeRun(args, mk(async () => ({ ok: false, open: ['the map (chart_zoomed_in)'] })));
    assert.equal(neutralCalls, 1);
    assert.deepEqual(warns, ['stop: still open: the map (chart_zoomed_in)']);
    const t0 = Date.now();
    await executeRun(args, mk(() => new Promise(() => {})));
    assert.equal(neutralCalls, 2);
    assert.ok(Date.now() - t0 >= 5500 && Date.now() - t0 < 9000, `bound held: ${Date.now() - t0} ms`);
    // a run that was not signalled does not touch the client at the end
    const t = deps(dir, new ScriptedModel([say('all done')]));
    await executeRun(args, { ...t.d, connect: async () => ({ hands: fakeHands().hands, close: () => {}, neutral: async () => { neutralCalls++; return { ok: true, open: [] }; } }) });
    assert.equal(neutralCalls, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a credentials error from the SDK prints one line, closes the bridge and leaves no trace file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    for (const err of [new Anthropic.CredentialsError('Could not resolve authentication\nmethod'), new Anthropic.AuthenticationError(401, {}, 'bad key', new Headers())]) {
      const model = new AnthropicModel({ client: { beta: { messages: { create: async () => { throw err; } } } } as any });
      const t = deps(dir, model);
      await assert.rejects(executeRun(args, t.d), (e: Error) => /^no usable credentials \(/.test(e.message) && !e.message.includes('\n') && /ant auth login/.test(e.message));
      assert.equal(t.closed(), 1);
      assert.equal(fs.existsSync(path.join(dir, 'traces', 'r1')), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a rejected first request stops with one line naming the problem, no trace and no spend', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const err = Anthropic.APIError.generate(400, { error: { type: 'invalid_request_error', message: "tools.2.custom: bad\nschema" } }, "tools.2.custom: bad\nschema", new Headers());
    const model = new AnthropicModel({ client: { beta: { messages: { create: async () => { throw err; } } } } as any });
    const t = deps(dir, model);
    await assert.rejects(executeRun(args, t.d), (e: Error) => /^the API rejected the first request/.test(e.message) && e.message.includes('tools.2.custom: bad schema') && !e.message.includes('\n'));
    assert.equal(t.closed(), 1);
    assert.equal(fs.existsSync(path.join(dir, 'traces', 'r1')), false);
    assert.equal(fs.existsSync(t.d.spendFile), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a normal run returns the outcome lines, writes the trace and keeps the spend for the next run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const t = deps(dir, new ScriptedModel([say('all done')]));
    const lines = await executeRun(args, t.d);
    assert.match(lines[0], /^done: all done/);
    assert.equal(t.closed(), 1);
    assert.ok(fs.existsSync(path.join(dir, 'traces', 'r1', 'a1.jsonl')));
    const spend = JSON.parse(fs.readFileSync(t.d.spendFile, 'utf8'));
    assert.equal(spend.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a credentials error after the first model call keeps the trace and reports the stopped outcome', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    let n = 0;
    const model = new AnthropicModel({ client: { beta: { messages: { create: async () => {
      if (n++ === 0) return { model: 'claude-sonnet-5-5', stop_reason: 'tool_use', stop_details: null, content: [{ type: 'tool_use', id: 'x', name: 'glance', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } };
      throw new Anthropic.AuthenticationError(401, {}, 'expired', new Headers());
    } } } } as any });
    const t = deps(dir, model);
    const lines = await executeRun(args, t.d);
    assert.match(lines[0], /^stopped \(model_error\): auth/);
    assert.ok(fs.existsSync(path.join(dir, 'traces', 'r1', 'a1.jsonl')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a second run for the same agent is refused at once, a stale lock is taken over, and the lock is released', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    const t = deps(dir, new ScriptedModel([say('ok')]));
    const lock = t.d.lockFile;
    const release = takeLock(lock, 'agent a1'); // "another run" (this process)
    await assert.rejects(executeRun(args, t.d), /agent a1 is already running \(pid \d+/);
    assert.equal(t.connected(), 0);
    assert.ok(fs.existsSync(lock)); // the refused run did not remove the owner's lock
    release();
    assert.equal(fs.existsSync(lock), false);
    // stale: a pid that is gone
    fs.writeFileSync(lock, '2147483646');
    const lines = await executeRun(args, t.d);
    assert.match(lines[0], /^done/);
    assert.equal(fs.existsSync(lock), false); // released on exit
    // released on a failing run too
    const bad = deps(dir, new ScriptedModel([]));
    await executeRun(args, bad.d).catch(() => {});
    assert.equal(fs.existsSync(lock), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rateReadable follows the tool registry: true with look_production, false without', () => {
  assert.equal(rateReadable(defaultTools()), true);
  assert.equal(rateReadable(new ToolRegistry()), false);
});

test('--planner: the planner is told the production look exists, its calls are in the spend record, and a failed start plan ends the run as stopped with a failing first line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  try {
    fs.mkdirSync(path.join(dir, 'charters'));
    fs.writeFileSync(path.join(dir, 'charters', 'intent.json'), JSON.stringify({ name: 'intent', version: 1, text: 'build something', profile: {}, goals: [] }));
    const prompts: string[] = [];
    const planModel: PlanModel = { id: 'claude-opus-5-5', async call(_s, user) { prompts.push(user); return { text: '{"goals":[],"drops":[],"tasks":[],"looks":[],"note":""}', stopReason: 'end_turn', usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, model: 'claude-opus-5-5' }; } };
    const t = deps(dir, new ScriptedModel([]));
    const lines = await executeRun({ ...args, goal: undefined, charter: 'intent', planner: true } as any, { ...t.d, chartersDir: path.join(dir, 'charters'), planModel,
      connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => 100 }) });
    assert.match(lines[0], /^stopped \(planner\): .*rejected/);
    assert.ok(failedRun(lines[0]));
    assert.equal(prompts.length, 2); // asked, sent back once
    assert.match(prompts[0], /look_production/);
    assert.ok(!/no production statistics look/.test(prompts[0]));
    const spend = JSON.parse(fs.readFileSync(t.d.spendFile, 'utf8')) as { usd: number }[];
    assert.equal(spend.length, 2); // both plan calls are in the agent's own record
    assert.ok(spend.every((e) => e.usd > 0));
    assert.ok(fs.existsSync(path.join(dir, 'agents', 'a1', 'planner-spend.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
