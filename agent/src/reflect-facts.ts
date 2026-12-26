// The facts of a look back, read in a process of its own: reading takes a second of work and much memory, which the playing agent must not feel.
// Run by reflect-run.ts with one JSON argument (FactsAsk); prints one line of JSON (FactsGot). Reads files only.
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import type { Pos } from '../../rig/src/senses.ts';
import { begunSince, gauge, nestsKnown, type Gauge } from './look-back.ts';
import { readRecords } from './look-back-read.ts';
import { factsOf, type Fact } from './reflect.ts';

/** judge: earlier decisions: the number, the step, and when it was decided (ms). */
export type FactsAsk = { gameDir: string; tracesDir: string; agent: string; kind: 'short' | 'full'; judge: { gauge?: Gauge; step: string; from: number }[] };
/** later: the number in the last hour, null when nobody can tell or no whole hour is over since; worked: the records show that the step was begun. */
export type Judged = { later: number | null; worked: boolean };
export type FactsGot = { facts: Fact[]; /** In the order of judge. */ judged: Judged[]; /** Where the agent knows nests, on its surface. */ nests: Pos[] };

const HOUR = 3_600_000;
/** The hour of play and the hour of the clock are not the same to the second (ms). */
const SHORT_OF = 2 * 60_000;
export async function readFacts(q: FactsAsk, at: number = Date.now()): Promise<FactsGot> {
  const { records: r } = await readRecords({ gameDir: q.gameDir, tracesDir: q.tracesDir, at, now: at, agents: [q.agent] });
  return { facts: factsOf(r, q.agent, at, q.kind), nests: nestsKnown(r, q.agent, at), judged: q.judge.map((j) => ({
    later: (j.gauge && at - j.from >= HOUR - SHORT_OF ? gauge(r, q.agent, j.gauge, Math.max(j.from, at - HOUR), at) : undefined) ?? null, worked: begunSince(r, q.agent, j.step, j.from, at) })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { os.setPriority(10); } catch { /* it runs as it is */ }
  process.stdout.write(JSON.stringify(await readFacts(JSON.parse(process.argv[2] ?? '{}') as FactsAsk)));
}
