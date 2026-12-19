// The work log (status/work-log.jsonl): which phase each build-matrix item is in, who is on it,
// what it has cost and when it will probably be done. Pure functions over parsed lines plus a clock.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.ts';
import type { State } from './matrix.ts';

/** Blended dollars per million tokens by model family (matched by substring). An estimate, from total tokens only. */
export const RATES: [family: string, usdPerMillion: number][] = [['haiku', 0.15], ['sonnet', 3], ['opus', 6], ['fable', 12]];
export const UNKNOWN_RATE = 3;

/** Default phase durations (ms), used until three finished phases of that name are in the log. */
export const DEFAULT_MS: Record<string, number> = { brief: 2 * 60_000, build: 8 * 60_000, review: 3 * 60_000, fix: 3 * 60_000 };
const MIN_SAMPLES = 3;

export const PHASES = ['brief', 'build', 'review', 'fix', 'accepted', 'committed', 'blocked'] as const;
export type Phase = (typeof PHASES)[number];
export const ROLES = ['lead', 'builder', 'reviewer', 'council'] as const;
export type Role = (typeof ROLES)[number];

export type PhaseLine = { at: string; item: string; phase: Phase; agent?: string; model?: string; note?: string; commit?: string };
export type SpendLine = { at: string; item: string; role: Role; agent?: string; model?: string; tokens: number; ms?: number };
export type Line = PhaseLine | SpendLine;

export type Totals = { tokens: number; costUsd: number };
export type ItemSummary = {
  item: string;
  phase: Phase | null;
  since: string | null;
  agent?: string;
  model?: string;
  note?: string;
  history: { phase: Phase; at: string; ms: number }[];
  tokens: number;
  costUsd: number; // estimate
  phaseLeftMs: number | null; // estimate for the current phase minus time spent in it; negative when overdue
  etaMs: number | null; // estimated time to done; null when finished, blocked or unknown
  overdue: boolean; // the current phase has run longer than its estimate
};
export type Summary = { items: ItemSummary[]; total: Totals; byRole: Record<string, Totals>; byModel: Record<string, Totals>; skipped: number };

/** The work log file; FSWARM_WORKLOG overrides it (used by tests and demos). */
export const workLogPath = () => process.env.FSWARM_WORKLOG ?? path.join(ROOT, 'status/work-log.jsonl');

export const isPhase = (s: string): s is Phase => (PHASES as readonly string[]).includes(s);
export const isRole = (s: string): s is Role => (ROLES as readonly string[]).includes(s);
export const isPhaseLine = (l: Line): l is PhaseLine => 'phase' in l;

/** The build-matrix state an item takes when it enters a phase. */
export const matrixState = (p: Phase): State => (p === 'accepted' || p === 'committed' ? 'done' : p === 'blocked' ? 'blocked' : 'doing');

export function rateFor(model?: string): number {
  const id = (model ?? '').toLowerCase();
  return RATES.find(([family]) => id.includes(family))?.[1] ?? UNKNOWN_RATE;
}
export const costOf = (tokens: number, model?: string): number => (tokens / 1e6) * rateFor(model);

/** Parses the log text; lines that are not a valid phase or spend line are skipped and counted. */
export function parseLog(text: string): { lines: Line[]; skipped: number } {
  const lines: Line[] = [];
  let skipped = 0;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    try {
      const o = JSON.parse(raw);
      const ok = o && typeof o === 'object' && typeof o.item === 'string' && typeof o.at === 'string' && Number.isFinite(Date.parse(o.at));
      const phase = ok && typeof o.phase === 'string' && isPhase(o.phase);
      const spend = ok && !('phase' in o) && typeof o.role === 'string' && isRole(o.role) && Number.isFinite(o.tokens) && o.tokens >= 0;
      if (phase || spend) lines.push(o as Line);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { lines, skipped };
}

export const readLog = (file = workLogPath()) => parseLog(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

export function appendLine(line: Line, file = workLogPath()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(line) + '\n');
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Phases still ahead of an item in the normal flow, after the current one. */
const AHEAD: Partial<Record<Phase, Phase[]>> = { brief: ['build', 'review'], build: ['review'], fix: ['review'] };

const add = (t: Record<string, Totals>, key: string, tokens: number, costUsd: number) => {
  t[key] ??= { tokens: 0, costUsd: 0 };
  t[key].tokens += tokens;
  t[key].costUsd += costUsd;
};

export function summary(lines: Line[], now: number, skipped = 0): Summary {
  const phaseLines = new Map<string, PhaseLine[]>();
  const order: string[] = [];
  const seen = (id: string) => {
    if (!order.includes(id)) order.push(id);
  };
  const total: Totals = { tokens: 0, costUsd: 0 };
  const byRole: Record<string, Totals> = {};
  const byModel: Record<string, Totals> = {};
  const spent = new Map<string, Totals>();

  for (const l of lines) {
    seen(l.item);
    if (isPhaseLine(l)) {
      phaseLines.set(l.item, [...(phaseLines.get(l.item) ?? []), l]);
    } else {
      const cost = costOf(l.tokens, l.model);
      total.tokens += l.tokens;
      total.costUsd += cost;
      add(byRole, l.role, l.tokens, cost);
      add(byModel, l.model ?? 'unknown', l.tokens, cost);
      const t = spent.get(l.item) ?? { tokens: 0, costUsd: 0 };
      t.tokens += l.tokens;
      t.costUsd += cost;
      spent.set(l.item, t);
    }
  }

  // Durations of finished phases (those followed by another line), across all items, for the medians.
  const histories = new Map<string, ItemSummary['history']>();
  const samples: Record<string, number[]> = {};
  for (const [id, pls] of phaseLines) {
    const h = pls.map((p, i) => {
      const next = pls[i + 1];
      const ms = next ? Date.parse(next.at) - Date.parse(p.at) : p.phase === 'committed' ? 0 : Math.max(0, now - Date.parse(p.at));
      if (next) (samples[p.phase] ??= []).push(ms);
      return { phase: p.phase, at: p.at, ms };
    });
    histories.set(id, h);
  }
  const estimate = (p: string): number => {
    const s = samples[p] ?? [];
    return s.length >= MIN_SAMPLES ? median(s) : (DEFAULT_MS[p] ?? 0);
  };

  const items: ItemSummary[] = order.map((id) => {
    const pls = phaseLines.get(id) ?? [];
    const last = pls[pls.length - 1];
    const history = histories.get(id) ?? [];
    const t = spent.get(id) ?? { tokens: 0, costUsd: 0 };
    let etaMs: number | null = null;
    let phaseLeftMs: number | null = null;
    let overdue = false;
    if (last && last.phase in DEFAULT_MS) {
      const left = estimate(last.phase) - history[history.length - 1].ms;
      overdue = left < 0;
      phaseLeftMs = left;
      etaMs = Math.max(0, left) + (AHEAD[last.phase] ?? []).reduce((a, p) => a + estimate(p), 0);
    }
    return {
      item: id,
      phase: last?.phase ?? null,
      since: last?.at ?? null,
      agent: last?.agent,
      model: last?.model,
      note: last?.note,
      history,
      tokens: t.tokens,
      phaseLeftMs,
      costUsd: t.costUsd,
      etaMs,
      overdue,
    };
  });
  return { items, total, byRole, byModel, skipped };
}
