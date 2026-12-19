// Level 2 brains that cost nothing: a coded routine called with arguments, or the real agent loop answered by a
// script instead of a model. Both act through the slot's own Player and Looks, exactly as an agent does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Looks } from '../looks.ts';
import type { BehaviourCase, ScriptStep } from './schema.ts';
import type { Ctx } from './ctx.ts';
import type { Slot } from './slots.ts';

type Outcome = { ok: boolean; reason?: string; [k: string]: unknown };

/** "x+3" and "y-2" are the anchor plus an offset; "@h.x", "@h.y", "@h.name" (with an optional +n) read a handle; anything else is kept. */
export function resolveInput(v: unknown, ctx: Ctx): unknown {
  if (typeof v !== 'string') return v;
  const a = /^(x|y)([+-][\d.]+)?$/.exec(v);
  if (a) return ctx.anchor[a[1] as 'x' | 'y'] + Number(a[2] ?? 0);
  const h = /^@(\w+)\.(x|y|name)([+-][\d.]+)?$/.exec(v);
  if (h) {
    const handle = ctx.handles.get('@' + h[1]);
    if (!handle) throw new Error(`script: no handle @${h[1]}`);
    if (h[2] === 'name') return handle.name;
    return handle.position[h[2] as 'x' | 'y'] + Number(h[3] ?? 0);
  }
  return v;
}

export const resolveInputs = (input: Record<string, unknown>, ctx: Ctx): Record<string, unknown> =>
  Object.fromEntries(Object.entries(input).map(([k, v]) => [k, resolveInput(v, ctx)]));

/** Calls rig/src/routines/NAME.ts, which exports a function NAME(hands, args). */
async function runRoutine(slot: Slot, b: { routine: string; args?: Record<string, unknown> }): Promise<Outcome> {
  const file = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'routines', `${b.routine}.ts`);
  if (!fs.existsSync(file)) return { ok: false, reason: `no routine ${b.routine} (rig/src/routines/${b.routine}.ts)` };
  const mod = await import(file);
  const fn = mod[b.routine];
  if (typeof fn !== 'function') throw new Error(`routine file ${b.routine}.ts does not export a function ${b.routine}`);
  const hands = Object.assign(slot.player, { looks: new Looks(slot.player) });
  const r = await fn(hands, b.args ?? {});
  return r && typeof r.ok === 'boolean' ? r : { ok: true, value: r };
}

/** The real run loop (agent/src/run.ts executeRun) with a ScriptedModel: real tools, real game, no API call. */
async function runScript(slot: Slot, ctx: Ctx, c: BehaviourCase, script: ScriptStep[]): Promise<Outcome> {
  const { executeRun } = await import('../../../agent/src/run.ts');
  const { ScriptedModel, say, calls } = await import('../../../agent/src/model.ts');
  const model = new ScriptedModel(script.map((s) => (): any => ('say' in s ? say(s.say) : calls(s.calls.map(([n, i]) => [n, resolveInputs(i, ctx)] as [string, Record<string, unknown>])))));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-eval-'));
  try {
    const looks = new Looks(slot.player);
    const lines: string[] = await executeRun({ agent: slot.client, goal: c.proves, model: model.id, capUsdPerHour: 1, maxSteps: c.limits.steps ?? 20 }, {
      model, run: 'eval', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'),
      connect: async () => ({ hands: Object.assign(slot.player, { looks }) as any, close: () => {}, memory: looks.memory }),
    });
    return lines[0]?.startsWith('done') ? { ok: true, lines } : { ok: false, reason: lines[0] ?? 'no outcome', lines };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function runBrain(slot: Slot, ctx: Ctx, c: BehaviourCase): Promise<Outcome> {
  return c.brain.kind === 'routine' ? runRoutine(slot, c.brain) : runScript(slot, ctx, c, c.brain.script);
}
