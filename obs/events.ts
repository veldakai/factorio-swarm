// What the loader emits besides rows: development metrics (to Prometheus) and one log line per phase event and commit (to Loki).
import type { Line, PhaseLine } from '../rig/src/work.ts';
import { isPhaseLine } from '../rig/src/work.ts';
import type { MetricSet, Hist } from './otlp.ts';
import type { Row } from './sqlgen.ts';

export const SERVICE = 'swarm-dev';

/** Phase duration buckets in seconds: 30 s up to 1 h. */
export const PHASE_BOUNDS = [30, 60, 120, 300, 600, 1200, 1800, 3600];

/** A cumulative histogram of the given values. */
export function histogram(values: number[], bounds = PHASE_BOUNDS): Hist {
  const counts = new Array(bounds.length + 1).fill(0);
  let sum = 0;
  for (const v of values) {
    sum += v;
    const i = bounds.findIndex((b) => v <= b);
    counts[i < 0 ? bounds.length : i]++;
  }
  return { bounds, counts, sum, count: values.length };
}

/** Seconds of each phase that was followed by another phase line of the same item, by phase. */
export function finishedPhaseSeconds(lines: Line[]): Record<string, number[]> {
  const byItem = new Map<string, PhaseLine[]>();
  for (const l of lines) if (isPhaseLine(l)) byItem.set(l.item, [...(byItem.get(l.item) ?? []), l]);
  const out: Record<string, number[]> = {};
  for (const ls of byItem.values()) {
    const s = [...ls].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    s.forEach((l, i) => {
      if (i + 1 < s.length) (out[l.phase] ??= []).push(Math.max(0, (Date.parse(s[i + 1].at) - Date.parse(l.at)) / 1000));
    });
  }
  return out;
}

export type MetricInput = {
  usage: Row[]; // run_usage rows with the run's role as `role`
  itemStates: string[]; // one entry per matrix item
  currentPhases: (string | null)[]; // one entry per item with phase lines (null: none)
  phaseSeconds: Record<string, number[]>;
  commits: number;
};

/** Labels are role, model, kind, state and phase only: ids never become labels. */
export function devMetrics(i: MetricInput): MetricSet[] {
  const tokens = new Map<string, number>();
  const cost = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  for (const r of i.usage) {
    const base = JSON.stringify([r.role, r.model]);
    for (const [kind, col] of [['input', 'input'], ['output', 'output'], ['cache_read', 'cache_read'], ['cache_write', 'cache_write']] as const) add(tokens, JSON.stringify([r.role, r.model, kind]), Number(r[col]));
    add(cost, base, Number(r.cost_usd));
  }
  const count = (xs: (string | null)[], label: string) => {
    const m = new Map<string, number>();
    for (const x of xs) add(m, x ?? 'none', 1);
    return [...m].map(([k, value]) => ({ value, attrs: { [label]: k } }));
  };
  return [
    { name: 'swarm.dev.tokens', kind: 'sum', points: [...tokens].map(([k, value]) => { const [role, model, kind] = JSON.parse(k); return { value, attrs: { role, model, kind } }; }) },
    { name: 'swarm.dev.cost_usd', kind: 'sum', points: [...cost].map(([k, value]) => { const [role, model] = JSON.parse(k); return { value, attrs: { role, model } }; }) },
    { name: 'swarm.dev.items', kind: 'gauge', points: count(i.itemStates, 'state') },
    { name: 'swarm.dev.items_in_phase', kind: 'gauge', points: count(i.currentPhases, 'phase') },
    { name: 'swarm.dev.phase_seconds', kind: 'histogram', points: Object.entries(i.phaseSeconds).map(([phase, v]) => ({ hist: histogram(v), attrs: { phase } })) },
    { name: 'swarm.dev.commits', kind: 'sum', points: [{ value: i.commits }] },
  ];
}

export type FeedEvent = { kind: 'phase' | 'commit'; key: string; item: string; atMs: number; body: string };

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** One feed event per phase line and per commit. The key says what was sent, so each is sent once. */
export function feedEvents(phases: Row[], commits: Row[]): FeedEvent[] {
  const out: FeedEvent[] = [];
  const seen = new Set<string>();
  for (const p of phases) {
    const who = [p.agent, p.model].filter(Boolean).join(' ');
    // The first line of an item, time and phase keeps the plain key (what was sent before is not sent again); a second one gets its line id too.
    const plain = `${p.item}|${p.occurred_at}|${p.phase}`;
    const key = seen.has(plain) ? `${plain}|${p.line_id}` : plain;
    seen.add(plain);
    out.push({ kind: 'phase', key, item: String(p.item), atMs: Date.parse(String(p.occurred_at)), body: oneLine(`${p.item}: ${p.phase}${who ? ` (${who})` : ''}${p.note ? ` - ${p.note}` : ''}`) });
  }
  for (const c of commits) {
    out.push({ kind: 'commit', key: String(c.hash), item: String(c.item ?? ''), atMs: Date.parse(String(c.committed_at)), body: oneLine(`commit ${String(c.hash).slice(0, 7)}${c.item ? ` [${c.item}]` : ''}: ${c.subject} (+${c.insertions} -${c.deletions}, ${c.files_changed} files)`) });
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

/**
 * Sends each event and marks it as sent right away, one at a time. A crash between the send and the mark means the
 * line goes out once more on the next run (at worst twice); it is never lost, because nothing is marked before it was sent.
 * Stops after maxFailed failed sends (the store is down). A failing mark ends the pass with the error.
 */
export async function deliver(events: FeedEvent[], send: (e: FeedEvent) => Promise<boolean>, mark: (e: FeedEvent) => void, maxFailed = 3): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const e of events) {
    if (await send(e)) {
      mark(e);
      sent++;
    } else if (++failed >= maxFailed) break;
  }
  return { sent, failed };
}

export const unsent = (events: FeedEvent[], sent: Set<string>): FeedEvent[] => events.filter((e) => !sent.has(`${e.kind}\0${e.key}`));
