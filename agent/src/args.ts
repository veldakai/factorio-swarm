// Argument parsing for `swarm agent run`. No SDK import here: the CLI tests use it.
import { parseArgs, flag } from '../../rig/src/proc.ts';
import { DEFAULT_MODEL } from './defaults.ts';
import { OWNERSHIP_MODES, type OwnershipMode } from './ownership.ts';
import { parseBilling, type Billing } from '../../rig/src/claude-login.ts';
import { parseMaxShare } from '../../rig/src/plan-limit.ts';

/** Exactly one of goal (one task) and charter (a run driven by charters/NAME.json). */
export type RunArgs = { agent: string; goal?: string; charter?: string; model: string; capUsdPerHour: number; /** The stronger model's own limit (--strong-cap); 0: never used. */ strongCapUsdPerHour?: number; maxSteps: number; playbooks?: string[]; /** Players whose chat may become rules (--owner NAME, repeatable). */ owners?: string[];
  /** Rung 5: the planner owns the goal tree (--planner). */ planner?: boolean;
  /** Team play (--team): take one part of the charter at a time from the board (FSWARM_BOARD=SERVER); needs --charter, not --planner. */ team?: boolean;
  /** Play-session mode (--stay): the run does not end while goals are open, and stands by when all hold (agent/src/driver.ts). */ stay?: boolean;
  /** Carry the memory of the world over a restart in the same game (--resume; --no-resume turns it off). On for --stay runs, off elsewhere: evaluation episodes start clean. */ resume?: boolean;
  /** Whose builds an agent may touch: open or norm, the default (--ownership MODE); see agent/src/hands-guard.ts. */ ownership?: OwnershipMode;
  /** Who pays for the Claude calls: the owner's subscription (default) or API credits (--billing). */ billing?: Billing;
  /** The agents stop at this percentage of a subscription window (--max-share). */ maxShare?: number;
  /** Ask Jev beside the reflex provider and log it (--shadow-jev). Sends real chat lines to an outside vendor, so only on request. */ shadowJev?: boolean };

export const DEFAULT_CAP_USD_PER_HOUR = 1;
export const DEFAULT_MAX_STEPS = 50;

const USAGE = 'usage: swarm agent run <agent> (--goal "text" | --charter NAME) [--model ID] [--cap DOLLARS_PER_HOUR] [--strong-cap DOLLARS_PER_HOUR] [--max-steps N] [--playbook NAME]... [--owner PLAYER]... [--planner] [--shadow-jev] [--team] [--stay] [--resume|--no-resume] [--ownership open|norm] [--billing subscription|api] [--max-share PERCENT]';

export function parseRunArgs(argv: string[]): RunArgs {
  // parseArgs keeps one value per flag; --playbook may repeat, so take those out first.
  const playbooks: string[] = [];
  const owners: string[] = [];
  let planner = false;
  let shadowJev = false;
  let team = false;
  let stay = false;
  let resumeFlag: boolean | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--playbook') {
      if (i + 1 >= argv.length) throw new Error('--playbook needs a value');
      playbooks.push(argv[++i]);
    } else if (argv[i] === '--owner') {
      if (i + 1 >= argv.length) throw new Error('--owner needs a player name');
      owners.push(argv[++i]);
    } else if (argv[i] === '--planner') planner = true;
    else if (argv[i] === '--shadow-jev') shadowJev = true;
    else if (argv[i] === '--team') team = true;
    else if (argv[i] === '--stay') stay = true;
    else if (argv[i] === '--resume') resumeFlag = true;
    else if (argv[i] === '--no-resume') resumeFlag = false;
    else rest.push(argv[i]);
  }
  const a = parseArgs(rest);
  const agent = a.pos[0];
  const goal = flag(a, 'goal');
  const charter = flag(a, 'charter');
  if (goal && charter) throw new Error('give --goal or --charter, not both');
  if (!agent || (!goal && !charter) || a.pos.length > 1) throw new Error(USAGE);
  if (planner && !charter) throw new Error('--planner needs --charter');
  if (team && (!charter || planner)) throw new Error('--team needs --charter and cannot be combined with --planner');
  const resume = resumeFlag ?? stay;
  const ownership = flag(a, 'ownership');
  if (ownership !== undefined && !(OWNERSHIP_MODES as readonly string[]).includes(ownership)) throw new Error('--ownership must be open or norm');
  const cap = Number(flag(a, 'cap') ?? DEFAULT_CAP_USD_PER_HOUR);
  const maxSteps = Number(flag(a, 'max-steps') ?? DEFAULT_MAX_STEPS);
  if (!Number.isFinite(cap) || cap < 0) throw new Error('--cap must be dollars per hour, 0 or more');
  const strong = flag(a, 'strong-cap');
  if (strong !== undefined && !(Number(strong) >= 0 && Number.isFinite(Number(strong)))) throw new Error('--strong-cap must be dollars per hour, 0 or more');
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error('--max-steps must be a whole number, 1 or more');
  return { agent, ...(goal ? { goal } : { charter }), model: flag(a, 'model') ?? DEFAULT_MODEL, capUsdPerHour: cap, ...(strong !== undefined ? { strongCapUsdPerHour: Number(strong) } : {}), maxSteps, ...(playbooks.length ? { playbooks } : {}), ...(owners.length ? { owners } : {}), ...(planner ? { planner } : {}), ...(shadowJev ? { shadowJev } : {}), ...(team ? { team } : {}), ...(stay ? { stay } : {}), ...(resume ? { resume } : {}), ...(ownership ? { ownership: ownership as OwnershipMode } : {}),
    ...(flag(a, 'billing') !== undefined ? { billing: parseBilling(flag(a, 'billing')) } : {}), ...(flag(a, 'max-share') !== undefined ? { maxShare: parseMaxShare(flag(a, 'max-share')) } : {}) };
}
