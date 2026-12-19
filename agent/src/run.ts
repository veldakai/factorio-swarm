// `swarm agent run`: connects to the agent's running client and runs one task with the real model.
import fs from 'node:fs';
import path from 'node:path';
import { Player } from '../../rig/src/player.ts';
import { Looks } from '../../rig/src/looks.ts';
import { RUNTIME, requireName } from '../../rig/src/paths.ts';
import { loadClient, sockPath } from '../../rig/src/client.ts';
import { parseRunArgs, type RunArgs } from './args.ts';
import { Budget } from './budget.ts';
import { runTask, type Outcome } from './loop.ts';
import { AnthropicModel, type Model } from './model.ts';
import { OPERATOR_PROMPT } from './prompt.ts';
import { composeSystem, listPlaybooks, loadPlaybook, playbookId, PLAYBOOKS_DIR } from './playbooks.ts';
import { defaultTools, type Hands } from './tools.ts';
import { fileTracer } from './trace.ts';
import { takeLock } from './lock.ts';

const TASK_TIMEOUT_MS = 30 * 60_000;

/** The lines printed after a task. */
export function describeOutcome(o: Outcome, traceFile: string): string[] {
  const head = o.kind === 'done'
    ? `${o.problem ? 'problem reported' : 'done'}: ${o.text}`
    : `stopped (${o.reason}): ${o.detail}`;
  return [head, `steps ${o.steps}, cost $${o.costUsd.toFixed(4)}`, `trace ${traceFile}`];
}

export type Connection = { hands: Hands; close(): void };
export type RunDeps = { model: Model; connect: () => Promise<Connection>; tracesDir: string; run: string; spendFile: string; lockFile: string; playbooksDir?: string; warn?: (line: string) => void };

/**
 * Connects, runs the task, always closes the connection. Returns the lines to print; throws one-line errors.
 * A credentials failure on the very first model call removes the trace (nothing useful in it) and reports one line;
 * later ones keep the trace and report the normal stopped outcome. One run per agent: a second one is refused.
 */
export async function executeRun(a: RunArgs, d: RunDeps): Promise<string[]> {
  const release = takeLock(d.lockFile, `agent ${a.agent}`);
  try {
    return await runLocked(a, d);
  } finally {
    release();
  }
}

async function runLocked(a: RunArgs, d: RunDeps): Promise<string[]> {
  const dir = d.playbooksDir ?? PLAYBOOKS_DIR;
  const loaded = [...new Set(a.playbooks ?? [])].map((n) => loadPlaybook(n, dir)); // before anything is touched
  const system = composeSystem(OPERATOR_PROMPT, loaded, listPlaybooks(dir, (m) => (d.warn ?? ((l) => console.error(l)))(`warning: ${m} (skipped in the catalogue)`)));
  const budget = new Budget({ capUsdPerHour: a.capUsdPerHour, file: d.spendFile });
  const { tracer, file } = fileTracer(d.tracesDir, d.run, a.agent);
  const conn = await d.connect();
  try {
    const out = await runTask({
      agent: a.agent, goal: a.goal, system, playbooks: loaded.map(playbookId).sort(), model: d.model,
      tools: defaultTools(), hands: conn.hands, budget, tracer, maxSteps: a.maxSteps, timeoutMs: TASK_TIMEOUT_MS,
    });
    if (out.kind === 'stopped' && out.reason === 'model_error' && /^(auth|client):/.test(out.detail) && out.steps <= 1) {
      fs.rmSync(file, { force: true });
      try { fs.rmdirSync(path.dirname(file)); } catch { /* not empty or gone */ }
      throw new Error(`no usable credentials (${out.detail.replace(/\s+/g, ' ').slice(0, 160)}): set ANTHROPIC_API_KEY or run \`ant auth login\``);
    }
    return describeOutcome(out, file);
  } finally {
    conn.close();
  }
}

export async function runAgentCommand(argv: string[]): Promise<void> {
  const a = parseRunArgs(argv);
  requireName('agent', a.agent);
  // The model comes first: a construction error must not touch the game or leave a trace file.
  let model: Model;
  try {
    model = new AnthropicModel({ model: a.model });
  } catch (e) {
    throw new Error(`cannot set up the model (${(e as Error).message.replace(/\s+/g, ' ').slice(0, 160)}): set ANTHROPIC_API_KEY or run \`ant auth login\``);
  }
  loadClient(a.agent); // throws a clear message when the client was never started
  if (!fs.existsSync(sockPath(a.agent))) throw new Error(`client ${a.agent} has no bridge socket: is it running? (swarm status)`);
  const run = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const lines = await executeRun(a, {
    model, run, tracesDir: path.join(RUNTIME, 'traces'), spendFile: path.join(RUNTIME, 'agents', a.agent, 'spend.json'), lockFile: path.join(RUNTIME, 'agents', a.agent, 'run.lock'),
    connect: async () => { const p = await Player.connect(sockPath(a.agent), a.agent); return { hands: Object.assign(p, { looks: new Looks(p) }), close: () => p.close() }; },
  });
  for (const line of lines) console.log(line);
  if (lines[0].startsWith('stopped')) throw new Error(`task stopped: ${lines[0].slice(9, lines[0].indexOf(')'))}`);
}
