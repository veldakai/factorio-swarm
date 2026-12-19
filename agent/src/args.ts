// Argument parsing for `swarm agent run`. No SDK import here: the CLI tests use it.
import { parseArgs, flag } from '../../rig/src/proc.ts';
import { DEFAULT_MODEL } from './defaults.ts';

export type RunArgs = { agent: string; goal: string; model: string; capUsdPerHour: number; maxSteps: number };

export const DEFAULT_CAP_USD_PER_HOUR = 1;
export const DEFAULT_MAX_STEPS = 50;

const USAGE = 'usage: swarm agent run <agent> --goal "text" [--model ID] [--cap DOLLARS_PER_HOUR] [--max-steps N]';

export function parseRunArgs(argv: string[]): RunArgs {
  const a = parseArgs(argv);
  const agent = a.pos[0];
  const goal = flag(a, 'goal');
  if (!agent || !goal || a.pos.length > 1) throw new Error(USAGE);
  const cap = Number(flag(a, 'cap') ?? DEFAULT_CAP_USD_PER_HOUR);
  const maxSteps = Number(flag(a, 'max-steps') ?? DEFAULT_MAX_STEPS);
  if (!Number.isFinite(cap) || cap < 0) throw new Error('--cap must be dollars per hour, 0 or more');
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error('--max-steps must be a whole number, 1 or more');
  return { agent, goal, model: flag(a, 'model') ?? DEFAULT_MODEL, capUsdPerHour: cap, maxSteps };
}
