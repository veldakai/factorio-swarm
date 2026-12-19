// Evaluating a reflex against its labelled cases: accuracy per field, confusion tables, escalation rate, cost, latency.
import fs from 'node:fs';
import path from 'node:path';
import { ask, REFLEXES_DIR, type Asked, type AskDeps, type Input, type ReflexDef } from './reflex.ts';

export type Case = { input: Input; expect: Record<string, string>; split: 'tune' | 'held' };

/** reflexes/cases/NAME.jsonl, one case per line. */
export function loadCases(name: string, dir: string = REFLEXES_DIR): Case[] {
  const file = path.join(dir, 'cases', `${name}.jsonl`);
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new Error(`no case file ${file}`); }
  return text.split('\n').filter((l) => l.trim()).map((l, i) => {
    const c = JSON.parse(l) as Case;
    if (!c.input || !c.expect || (c.split !== 'tune' && c.split !== 'held')) throw new Error(`${file} line ${i + 1}: needs input, expect and split (tune or held)`);
    return c;
  });
}

export type FieldReport = {
  field: string;
  /** Right answers over all cases; an escalated case counts by its answer, a case with no answer counts as wrong. */
  accuracy: number;
  /** Right answers over the cases that were not escalated. */
  confidentAccuracy: number;
  /** expected -> predicted ("-" when there was no answer) -> count */
  confusion: Record<string, Record<string, number>>;
};
export type EvalReport = {
  reflex: string;
  version: number;
  provider: string;
  n: number;
  fields: FieldReport[];
  escalationRate: number;
  noAnswerRate: number;
  costPer1000: number;
  totalCost: number;
  latencyMs: { mean: number; p50: number; p95: number };
  /** Confidence is the model's own claim, so it is checked against the facts: accuracy (every field right) by confidence band. */
  bands: { band: string; n: number; accuracy: number }[];
  misses: { input: Input; expect: Record<string, string>; got: Record<string, string> | null; confidence: number; reason?: string }[];
};

/** Asks every case (a few at a time) and tallies. A budget that runs out shows as escalations with no answer. */
export async function runEval(def: ReflexDef, cases: Case[], deps: AskDeps, concurrency = 4): Promise<EvalReport> {
  const results: Asked[] = new Array(cases.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= cases.length) return;
      results[i] = await ask(def, cases[i].input, deps);
    }
  }));
  const n = cases.length;
  const fields: FieldReport[] = def.outputs.filter((f) => f.answers).map((f) => {
    const confusion: FieldReport['confusion'] = {};
    let right = 0, confident = 0, confidentRight = 0;
    cases.forEach((c, i) => {
      const got = results[i].answer?.[f.name] ?? '-';
      const row = (confusion[c.expect[f.name]] ??= {});
      row[got] = (row[got] ?? 0) + 1;
      if (got === c.expect[f.name]) right++;
      if (!results[i].escalate) { confident++; if (got === c.expect[f.name]) confidentRight++; }
    });
    return { field: f.name, accuracy: right / n, confidentAccuracy: confident ? confidentRight / confident : 0, confusion };
  });
  const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
  const totalCost = results.reduce((a, r) => a + r.cost, 0);
  const misses = cases.flatMap((c, i) => {
    const r = results[i];
    const wrong = def.outputs.some((f) => f.answers && r.answer?.[f.name] !== c.expect[f.name]);
    return wrong || r.escalate ? [{ input: c.input, expect: c.expect, got: r.answer, confidence: r.confidence, reason: r.reason }] : [];
  });
  const BANDS: [string, (c: number) => boolean][] = [['below 0.6', (c) => c < 0.6], ['0.6 to 0.8', (c) => c >= 0.6 && c <= 0.8], ['above 0.8', (c) => c > 0.8]];
  const bands = BANDS.map(([band, inBand]) => {
    const idx = cases.map((_, i) => i).filter((i) => inBand(results[i].confidence));
    const right = idx.filter((i) => def.outputs.every((f) => !f.answers || results[i].answer?.[f.name] === cases[i].expect[f.name])).length;
    return { band, n: idx.length, accuracy: idx.length ? right / idx.length : 0 };
  });
  return {
    reflex: def.name, version: def.version, provider: deps.provider.id, n, fields,
    escalationRate: results.filter((r) => r.escalate).length / n,
    noAnswerRate: results.filter((r) => !r.answer).length / n,
    costPer1000: (totalCost / n) * 1000, totalCost,
    latencyMs: { mean: sorted.reduce((a, b) => a + b, 0) / n, p50: sorted[Math.floor(n * 0.5)] ?? 0, p95: sorted[Math.min(n - 1, Math.floor(n * 0.95))] ?? 0 },
    bands, misses,
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** The lines the CLI prints. */
export function formatReport(r: EvalReport, showMisses = false): string[] {
  const out = [`reflex ${r.reflex} v${r.version} on ${r.provider}: ${r.n} cases`];
  for (const f of r.fields) {
    out.push(`${f.field}: accuracy ${pct(f.accuracy)}, among confident answers ${pct(f.confidentAccuracy)}`);
    const cols = [...new Set(Object.values(f.confusion).flatMap((row) => Object.keys(row)))].sort();
    const rows = Object.keys(f.confusion).sort();
    const w = Math.max(...rows.map((x) => x.length), 8);
    out.push(`  ${'expected \\ got'.padEnd(w + 2)}${cols.map((c) => c.padStart(14)).join('')}`);
    for (const e of rows) out.push(`  ${e.padEnd(w + 2)}${cols.map((c) => String(f.confusion[e][c] ?? 0).padStart(14)).join('')}`);
  }
  out.push(`accuracy by the model's own confidence (every field right): ${r.bands.map((b) => `${b.band}: ${b.n ? pct(b.accuracy) : '-'} of ${b.n}`).join(', ')}`);
  out.push(`escalation rate ${pct(r.escalationRate)} (no answer at all ${pct(r.noAnswerRate)})`);
  out.push(`cost $${r.totalCost.toFixed(4)} total, $${r.costPer1000.toFixed(3)} per 1000 lines`);
  out.push(`latency mean ${r.latencyMs.mean.toFixed(0)} ms, p50 ${r.latencyMs.p50} ms, p95 ${r.latencyMs.p95} ms`);
  if (showMisses) for (const m of r.misses) out.push(`miss: ${JSON.stringify(m.input.line ?? m.input)} expected ${JSON.stringify(m.expect)} got ${JSON.stringify(m.got)} conf ${m.confidence.toFixed(2)}${m.reason ? ' (' + m.reason + ')' : ''}`);
  return out;
}

export type EvalArgs = { name: string; split: 'tune' | 'held' | 'all'; provider: 'haiku' | 'jev'; capUsd: number; misses: boolean };
