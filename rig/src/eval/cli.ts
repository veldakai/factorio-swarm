// swarm eval check | run: validate the case files, or run a level on a slot.
import { flag, parseArgs } from '../proc.ts';
import { loadCases } from './schema.ts';
import { runActionSuite, summary } from './run.ts';

const USAGE = 'usage: swarm eval check | swarm eval run --level action [--case ID] [--seed N] [--slot ev1] [--keep]';

export async function evalCommand(sub: string | undefined, rest: string[]): Promise<void> {
  if (sub === 'check') {
    const all = loadCases();
    const by = new Map<string, number>();
    for (const l of all) by.set(l.case.level, (by.get(l.case.level) ?? 0) + 1);
    console.log(`${all.length} case files valid (${[...by].map(([k, n]) => `${n} ${k}`).join(', ')})`);
    return;
  }
  if (sub !== 'run') throw new Error(USAGE);
  const a = parseArgs(rest, ['keep']);
  const level = flag(a, 'level');
  if (level !== 'action') throw new Error(level ? `level "${level}" has no runner yet (only action)` : USAGE);
  const seed = flag(a, 'seed');
  if (seed !== undefined && !Number.isInteger(Number(seed))) throw new Error('--seed must be a whole number');
  const { episodes, file } = await runActionSuite({ slot: flag(a, 'slot') ?? 'ev1', seed: seed === undefined ? undefined : Number(seed), caseId: flag(a, 'case'), keep: a.flags.keep === true });
  console.log(summary(episodes) + `\nresults: ${file}`);
  if (episodes.some((e) => !e.pass)) throw new Error('some cases did not pass');
}
