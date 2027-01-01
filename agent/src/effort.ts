// The thinking effort of the agents' task models, set while a session runs: GAME/effort/settings.json, {"everyday":"high","strong":"high"},
// each optional. Read at every task, so a change needs no restart (like pace/settings.json). No file or a value that is none of EFFORTS: as built in.
import fs from 'node:fs';
import path from 'node:path';
import type { Model, ModelRequest, ModelResponse } from './model.ts';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export type EffortSetting = { everyday?: Effort; strong?: Effort };

export function readEffort(gameDir: string | undefined): EffortSetting {
  if (!gameDir) return {};
  try {
    const j = Object(JSON.parse(fs.readFileSync(path.join(gameDir, 'effort', 'settings.json'), 'utf8'))) as Record<string, unknown>;
    const out: EffortSetting = {};
    for (const k of ['everyday', 'strong'] as const) if (EFFORTS.includes(j[k] as Effort)) out[k] = j[k] as Effort;
    return out;
  } catch { return {}; }
}

/** For swarm play status. */
export function effortLine(s: EffortSetting): string {
  if (!s.everyday && !s.strong) return 'as built in';
  return `everyday ${s.everyday ?? 'as built in'}, strong ${s.strong ?? 'as built in'} (effort/settings.json)`;
}

/** One model at the effort that holds for the task: chosen at a task's first request (one message, the goal), kept until the next one. */
export class ByEffort implements Model {
  private current?: Model;
  private readonly pick: () => Model;

  constructor(pick: () => Model) { this.pick = pick; }

  get id(): string { return (this.current ??= this.pick()).id; }

  call(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
    if (req.messages.length === 1 || !this.current) this.current = this.pick();
    return this.current.call(req, signal);
  }
}
