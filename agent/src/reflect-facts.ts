// The facts of a look back, read in a process of its own: reading takes a second of work and much memory, which the playing agent must not feel.
// Run by reflect-run.ts with one JSON argument (FactsAsk); prints one line of JSON (FactsGot). Reads files only.
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { gauge, type Gauge } from './look-back.ts';
import { readRecords } from './look-back-read.ts';
import { factsOf, type Fact } from './reflect.ts';

/** judge: numbers of earlier decisions, each over the time since then (ms). */
export type FactsAsk = { gameDir: string; tracesDir: string; agent: string; kind: 'short' | 'full'; judge: { gauge: Gauge; from: number }[] };
export type FactsGot = { facts: Fact[]; /** In the order of judge; null: nobody can tell. */ values: (number | null)[] };

export async function readFacts(q: FactsAsk, at: number = Date.now()): Promise<FactsGot> {
  const { records } = await readRecords({ gameDir: q.gameDir, tracesDir: q.tracesDir, at, now: at, agents: [q.agent] });
  return { facts: factsOf(records, q.agent, at, q.kind), values: q.judge.map((j) => gauge(records, q.agent, j.gauge, j.from, at) ?? null) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { os.setPriority(10); } catch { /* it runs as it is */ }
  process.stdout.write(JSON.stringify(await readFacts(JSON.parse(process.argv[2] ?? '{}') as FactsAsk)));
}
