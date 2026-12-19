// swarm eval gate stage-N: the only command that may run held-out seeds. It takes the suites that exist for the
// stage on one commit and prints each gate row as measured, failed or not built. Today: level 1 and the free level 2 cases on the dev and the four held-out seeds.
import { runSuite, summary, type Episode } from './run.ts';
import { BUILDERS, buildSave, staleReason } from './saves.ts';
import { readSeedSets } from './seeds.ts';

/** Gate rows per stage that this runner cannot measure yet; they are listed, never silently skipped. */
const NOT_BUILT: Record<string, string[]> = {
  'stage-1': ['ms-burner-city on held-out seeds (level 3 costs money: run with swarm eval run --level milestone; the gate does not spend)', 'operator level 2', 'tool failure rate, belief agreement, idle share (traces)'],
};

export async function runGate(stage: string, o: { slot: string; slots?: string[]; seed?: number; log?: (s: string) => void }): Promise<boolean> {
  const log = o.log ?? console.log;
  if (!NOT_BUILT[stage]) throw new Error(`unknown gate ${stage} (known: ${Object.keys(NOT_BUILT).join(', ')})`);
  const sets = readSeedSets();
  log(`gate ${stage}: dev seeds ${sets?.dev.map((c) => c.seed).join(' ') ?? 'none chosen'}; held-out seeds ${sets?.heldout.map((c) => c.seed).join(' ') ?? 'none chosen'} (hidden from every other command)`);
  const seeds = o.seed !== undefined ? [o.seed] : sets ? [...sets.dev, ...sets.heldout].map((c) => c.seed) : undefined;
  if (!seeds) throw new Error('no seeds chosen (swarm eval seeds screen, then choose)');
  const bySet = (eps: Episode[]) => ['dev', 'heldout', 'adhoc'].map((k) => [k, eps.filter((e) => e.seedSet === k)] as const).filter(([, e]) => e.length).map(([k, e]) => `${k}: ${summary(e)}`).join('; ');
  const slots = o.slots ?? [o.slot];
  const l1 = await runSuite({ level: 'action', slots, seeds, viaGate: true, log });
  const ok = l1.episodes.length > 0 && l1.episodes.every((e) => e.verdict === 'pass');
  log(`row level 1: ${ok ? 'PASS' : 'FAIL'}  (${bySet(l1.episodes)}; flaky counts as a fail at a gate)\nresults: ${l1.file}`);
  // The gate builds the milestone saves its cases need on the held-out seeds (no other command may name them).
  for (const name of Object.keys(BUILDERS)) {
    const missing = (sets?.heldout ?? []).map((c) => c.seed).filter((s) => o.seed === undefined && staleReason(name, s));
    if (missing.length) { log(`building save ${name} for ${missing.length} held-out seed(s)`); await buildSave(name, missing, log, true); }
  }
  const l2 = await runSuite({ level: 'behaviour', slots, seeds, viaGate: true, log });
  const ok2 = l2.episodes.length > 0 && l2.episodes.every((e) => e.verdict === 'pass');
  log(`row free level 2: ${ok2 ? 'PASS' : 'FAIL'}  (${bySet(l2.episodes)})\nresults: ${l2.file}`);
  for (const r of NOT_BUILT[stage]) log(`row NOT BUILT: ${r}`);
  return ok && ok2;
}
