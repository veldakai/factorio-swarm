// swarm eval ab: the same milestone case on the same seeds and save, once without and once with one playbook, and a paired
// summary per seed. Playbook changes are judged by this, not by one run. Costs money: --budget and --billing are required.
import { runSuite, type Episode } from './run.ts';
import { loadCases, type MilestoneCase } from './schema.ts';
import { checkBudget, requireBilling } from './milestone.ts';
import { loadCharter } from '../../../agent/src/goals.ts';

export function variantsOf(base: string[], playbook: string): { off: string[]; on: string[] } {
  return { off: base.filter((p) => p !== playbook), on: base.includes(playbook) ? [...base] : [...base, playbook] };
}

const med = (v: number[]): number | null => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const fmt = (n: number | null, d = 0): string => (n === null ? '-' : n.toFixed(d));

/** Per seed the off and on episode side by side, then the paired deltas (on minus off) and a count of seeds better, worse
 *  and equal: a seed is better when on passes and off does not, or both pass and on needs fewer model calls; mirrored for worse. */
export function pairedSummary(off: Episode[], on: Episode[]): string[] {
  const lines: string[] = [];
  const seeds = [...new Set([...off, ...on].map((e) => e.seed))];
  const d: Record<string, number[]> = { calls: [], cost: [], wall: [], ticks: [] };
  let better = 0, worse = 0, equal = 0, pairs = 0;
  const one = (e?: Episode) => (e ? `${e.verdict.toUpperCase().padEnd(4)} ${String(e.modelCalls).padStart(3)} calls $${e.costUsd.toFixed(4)} ${String(Math.round(e.wallMs / 1000)).padStart(4)} s ${String(e.ticks).padStart(6)} ticks` : '(no episode)');
  for (const s of seeds) {
    const a = off.find((e) => e.seed === s), b = on.find((e) => e.seed === s);
    lines.push(`seed ${s}  off: ${one(a)}  |  on: ${one(b)}`);
    if (a?.overloaded || b?.overloaded) { lines.push(`  seed ${s}: an episode was overloaded (highest load above the cores), left out of the pairs`); continue; }
    if (!a || !b || a.verdict === 'infra' || b.verdict === 'infra') continue;
    pairs++;
    d.calls.push(b.modelCalls - a.modelCalls); d.cost.push(b.costUsd - a.costUsd); d.wall.push((b.wallMs - a.wallMs) / 1000); d.ticks.push(b.ticks - a.ticks);
    if (a.pass !== b.pass) { if (b.pass) better++; else worse++; }
    else if (b.modelCalls < a.modelCalls) better++; else if (b.modelCalls > a.modelCalls) worse++; else equal++;
  }
  const passes = (e: Episode[]) => e.filter((x) => x.pass).length;
  lines.push(`passes: off ${passes(off)}/${off.length}, on ${passes(on)}/${on.length}`);
  lines.push(`paired deltas (on minus off, median over ${pairs} seed(s)): calls ${fmt(med(d.calls))}, cost $${fmt(med(d.cost), 4)}, wall ${fmt(med(d.wall))} s, ticks ${fmt(med(d.ticks))}`);
  lines.push(`on is better on ${better} seed(s), worse on ${worse}, equal on ${equal} (a pass beats a fail, then fewer model calls decide; ${pairs} pairs is a hint, not a proof)`);
  return lines;
}

export async function runAb(o: { caseId: string; playbook: string; slots: string[]; seeds?: number[]; budget?: number; billing?: string; log?: (s: string) => void }): Promise<{ lines: string[]; off: Episode[]; on: Episode[] }> {
  const log = o.log ?? console.log;
  const billing = requireBilling(o.billing);
  const loaded = loadCases().find((l) => l.case.level === 'milestone' && l.case.id === o.caseId);
  if (!loaded) throw new Error(`no milestone case ${o.caseId}`);
  const c = loaded.case as MilestoneCase;
  // A charter's own list replaces --playbook (agent/src/run.ts), so off and on would load the same set.
  if (loadCharter(c.charter).playbooks) throw new Error(`eval ab: charter ${c.charter} lists its own playbooks, which override --playbook; use a case whose charter has none`);
  const v = variantsOf(c.agents[0].playbooks, o.playbook);
  const n = o.seeds?.length ?? (Array.isArray(c.world.seeds) ? c.world.seeds.length : 4);
  const expect = c.limits.expectUsd ?? c.limits.usd;
  const est = checkBudget(Array.from({ length: 2 * n }, () => ({ expectUsd: expect })), o.budget);
  log(`A/B ${c.id}: playbook ${o.playbook} off (${v.off.join(', ') || 'none'}) and on (${v.on.join(', ')}) on ${n} seed(s); estimate ${est.toFixed(2)} USD, budget ${o.budget} USD`);
  const off = await runSuite({ level: 'milestone', slots: o.slots, seeds: o.seeds, caseId: c.id, budget: o.budget, billing, playbooks: v.off, variant: 'off', log });
  const spent = off.episodes.reduce((t, e) => t + e.costUsd, 0);
  const on = await runSuite({ level: 'milestone', slots: o.slots, seeds: o.seeds, caseId: c.id, budget: o.budget! - spent, billing, playbooks: v.on, variant: 'on', log });
  const lines = pairedSummary(off.episodes, on.episodes);
  return { lines, off: off.episodes, on: on.episodes };
}
