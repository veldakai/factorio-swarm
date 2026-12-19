// `swarm reflex eval NAME`: loads the definition and its cases, asks the provider and prints the report.
import { Budget } from './budget.ts';
import { HaikuProvider, JevProvider, loadReflex, type ReflexProvider } from './reflex.ts';
import { formatReport, loadCases, runEval, type EvalArgs } from './reflex-eval.ts';

export async function runReflexEval(a: EvalArgs): Promise<string[]> {
  const def = loadReflex(a.name);
  const all = loadCases(a.name);
  const cases = a.split === 'all' ? all : all.filter((c) => c.split === a.split);
  if (!cases.length) throw new Error(`no ${a.split} cases for ${a.name}`);
  const provider: ReflexProvider = a.provider === 'jev' ? new JevProvider() : new HaikuProvider(); // before anything is sent
  const budget = new Budget({ capUsdPerHour: a.capUsd });
  const report = await runEval(def, cases, { provider, budget });
  return [...formatReport(report, a.misses), `split ${a.split}, spend cap $${a.capUsd.toFixed(2)}${budget.check().ok ? '' : ' (REACHED: the rest of the cases got no answer)'}`];
}
