// Unit tests: `swarm agent run` wiring with a fake connection and a fake SDK client (no game, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { executeRun } from '../../src/run.ts';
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
