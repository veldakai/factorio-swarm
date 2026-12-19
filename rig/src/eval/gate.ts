// swarm eval gate stage-N: the only command that may run held-out seeds. It takes the suites that exist for the
// stage on one commit and prints each gate row as measured, failed or not built. Today: level 1 and the free level 2 cases on the dev seeds.
import { runActionSuite, runSuite, summary } from './run.ts';
import { readSeedSets } from './seeds.ts';

/** Gate rows per stage that this runner cannot measure yet; they are listed, never silently skipped. */
const NOT_BUILT: Record<string, string[]> = {
  'stage-1': ['ms-burner-city on held-out and dev seeds (level 3 runner)', 'operator level 2', 'tool failure rate, belief agreement, idle share (traces)'],
};

export async function runGate(stage: string, o: { slot: string; slots?: string[]; seed?: number; log?: (s: string) => void }): Promise<boolean> {
  const log = o.log ?? console.log;
  if (!NOT_BUILT[stage]) throw new Error(`unknown gate ${stage} (known: ${Object.keys(NOT_BUILT).join(', ')})`);
  const sets = readSeedSets();
  log(`gate ${stage}: dev seeds ${sets?.dev.map((c) => c.seed).join(' ') ?? 'none chosen'}; held-out seeds ${sets?.heldout.map((c) => c.seed).join(' ') ?? 'none chosen'} (hidden from every other command)`);
  const { episodes, file } = await runActionSuite({ slot: o.slot, seed: o.seed ?? sets?.dev[0]?.seed, viaGate: true, log });
  const ok = episodes.length > 0 && episodes.every((e) => e.verdict === 'pass');
  log(`row level 1: ${ok ? 'PASS' : 'FAIL'}  (${summary(episodes)}; flaky counts as a fail at a gate)\nresults: ${file}`);
  const l2 = await runSuite({ level: 'behaviour', slots: o.slots ?? [o.slot], viaGate: true, log });
  const ok2 = l2.episodes.length > 0 && l2.episodes.every((e) => e.verdict === 'pass');
  log(`row free level 2: ${ok2 ? 'PASS' : 'FAIL'}  (${summary(l2.episodes)}; dev seeds)\nresults: ${l2.file}`);
  for (const r of NOT_BUILT[stage]) log(`row NOT BUILT: ${r}`);
  return ok && ok2;
}
