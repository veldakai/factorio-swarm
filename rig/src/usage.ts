// Token usage and cost measured from Claude Code transcripts: the lead's session and its sub-agent runs.
// Pure parsing and arithmetic (plus one loader that reads files). Only ids, models, timestamps and token
// counts are read from a transcript; message text is never looked at, kept or printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './paths.ts';

/** Tokens of one model call, by billing kind. input is the uncached part only. */
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
export const KINDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
export const noTokens = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
export const sumTokens = (t: Tokens): number => t.input + t.output + t.cacheRead + t.cacheWrite;
export const addTokens = (a: Tokens, b: Tokens): void => { for (const k of KINDS) a[k] += b[k]; };

/** USD per million tokens. Copied from agent/src/budget.ts PRICES (rig/ must not import agent/); cacheWrite is the 5-minute rate. */
export type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };
const PRICES: [family: string, Price][] = [
  ['haiku', { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }], // claude-haiku-5-5
  ['sonnet-5-5', { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }], // claude-sonnet-5-5
  ['sonnet', { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }], // claude-sonnet-5
  ['opus', { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }], // claude-opus-5-5
  ['fable', { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 }], // claude-fable-5-2
];
/** A model of no known family is billed at the dearest rates (as agent/src/budget.ts does). */
const UNKNOWN: Price = PRICES[PRICES.length - 1][1];

/** The price of a model id, matched by family (substring, first match wins); known is false for an unknown family. */
export function priceFor(model: string): { price: Price; known: boolean } {
  const id = model.toLowerCase();
  const hit = PRICES.find(([family]) => id.includes(family));
  return { price: hit?.[1] ?? UNKNOWN, known: !!hit };
}

export function costUsd(model: string, t: Tokens): number {
  const p = priceFor(model).price;
  return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite) / 1e6;
}

/** One model call. */
export type Msg = { id: string; at: number; model: string; tokens: Tokens };
/** One run: the lead's session, or one sub-agent. */
export type Run = { id: string; kind: 'lead' | 'agent'; agentType?: string; role: string; msgs: Msg[]; first: number; last: number };

/**
 * Model calls in a transcript. A call is written on several lines with the same message id (one per content block, same
 * usage), and a resumed sub-agent appends to its file, so a message id counts once (first line). Lines without usage and
 * calls of the synthetic model (local notices) are skipped, as are lines that are not JSON.
 */
export function parseMessages(text: string): Msg[] {
  const seen = new Set<string>();
  const out: Msg[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.includes('"usage"')) continue; // cheap filter: most lines are not model calls
    let o: any;
    try { o = JSON.parse(raw); } catch { continue; }
    const m = o?.message;
    const u = m?.usage;
    if (o?.type !== 'assistant' || !u || typeof m.id !== 'string' || typeof m.model !== 'string' || m.model === '<synthetic>') continue;
    const at = Date.parse(o.timestamp);
    if (!Number.isFinite(at) || seen.has(m.id)) continue;
    seen.add(m.id);
    const n = (x: unknown) => (typeof x === 'number' && x >= 0 ? x : 0);
    out.push({ id: m.id, at, model: m.model, tokens: { input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens) } });
  }
  return out;
}

/** Role in the work log's vocabulary for a sub-agent type. */
export function roleOf(agentType?: string): string {
  if (!agentType) return 'agent';
  if (agentType.endsWith('-engineer')) return 'builder';
  if (agentType === 'work-reviewer' || agentType === 'play-reviewer') return 'reviewer';
  if (agentType === 'council-member') return 'council';
  return agentType;
}

export function makeRun(id: string, kind: Run['kind'], text: string, agentType?: string): Run {
  const msgs = parseMessages(text).sort((a, b) => a.at - b.at);
  return { id, kind, agentType, role: kind === 'lead' ? 'lead' : roleOf(agentType), msgs, first: msgs[0]?.at ?? 0, last: msgs[msgs.length - 1]?.at ?? 0 };
}

/** A run id as people write it: without the agent- prefix of the transcript file name, lower case. */
export const normRunId = (s: string): string => s.trim().toLowerCase().replace(/^agent-/, '');

export type Session = { dir: string; id: string; runs: Run[] };

/** The Claude Code transcripts directory of this project; FSWARM_TRANSCRIPTS overrides it. */
export function transcriptsDir(): string {
  if (process.env.FSWARM_TRANSCRIPTS) return process.env.FSWARM_TRANSCRIPTS;
  const config = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  return path.join(config, 'projects', ROOT.replace(/[^A-Za-z0-9]/g, '-'));
}

/**
 * Finds a session from a path. Accepts the project directory (the newest session in it is used), a session
 * directory (the one holding subagents/), or a session .jsonl file. Throws a one-line error when there is none.
 */
export function findSession(p: string): { lead: string; subagents: string; id: string } {
  if (!fs.existsSync(p)) throw new Error(`no transcripts at ${p} (set FSWARM_TRANSCRIPTS or pass --session DIR)`);
  const fromLead = (lead: string) => ({ lead, subagents: lead.replace(/\.jsonl$/, '') + '/subagents', id: path.basename(lead, '.jsonl') });
  if (fs.statSync(p).isFile()) return fromLead(p);
  if (fs.existsSync(path.join(p, 'subagents'))) return fromLead(p.replace(/\/+$/, '') + '.jsonl');
  const sessions = fs.readdirSync(p).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(p, f))
    .map((f) => ({ f, t: fs.statSync(f).mtimeMs })).sort((a, b) => b.t - a.t);
  if (!sessions.length) throw new Error(`no session transcripts (*.jsonl) in ${p}`);
  return fromLead(sessions[0].f);
}

/** Reads the lead's transcript and every sub-agent transcript of a session. */
export function loadSession(p: string): Session {
  const s = findSession(p);
  const runs: Run[] = [];
  if (fs.existsSync(s.lead)) runs.push(makeRun(s.id, 'lead', fs.readFileSync(s.lead, 'utf8')));
  if (fs.existsSync(s.subagents)) {
    for (const f of fs.readdirSync(s.subagents).filter((f) => /^agent-.*\.jsonl$/.test(f)).sort()) {
      let agentType: string | undefined;
      try { agentType = JSON.parse(fs.readFileSync(path.join(s.subagents, f.replace(/\.jsonl$/, '.meta.json')), 'utf8')).agentType; } catch { /* no meta: role stays generic */ }
      runs.push(makeRun(normRunId(f.replace(/\.jsonl$/, '')), 'agent', fs.readFileSync(path.join(s.subagents, f), 'utf8'), typeof agentType === 'string' ? agentType : undefined));
    }
  }
  return { dir: path.dirname(s.lead), id: s.id, runs };
}

export type Sum = { tokens: Tokens; costUsd: number };

/** Reads the session at `dir` (default: this project's newest session) and attributes it to items. Throws a one-line error when there are no transcripts. */
export const measure = (dir: string | undefined, lines: RunLink[], sinceMs?: number): Attribution => attribute(loadSession(dir ?? transcriptsDir()), lines, sinceMs);

/** What a phase line says about a run; the only fields attribution needs. */
export type RunLink = { at: string; item: string; run?: string };

/** Usage of one role and model, for one item (null: no phase line names the run). */
export type Row = { item: string | null; role: string; model: string; tokens: Tokens; costUsd: number };
export type Attribution = {
  session: string;
  first: number;
  last: number;
  rows: Row[];
  linkedRuns: number;
  unlinkedRuns: number;
  unknownModels: string[];
  /** Usage of calls at or after the sinceMs given to attribute (all kinds, all runs). */
  since: Sum;
};

/**
 * Attributes every call to an item. A run is linked by the phase lines that carry its id (--run). A call goes to the item
 * of the latest such line at or before the call (a call before the first line goes to the first line's item), so a run
 * that served several items is split by the time between its phase lines. Runs no line names, and the lead, have item null.
 */
export function attribute(session: Session, lines: RunLink[], sinceMs = Infinity): Attribution {
  const byRun = new Map<string, RunLink[]>();
  for (const l of lines) {
    if (!l.run) continue;
    const id = normRunId(l.run);
    byRun.set(id, [...(byRun.get(id) ?? []), l]);
  }
  const rows = new Map<string, Row>();
  const unknown = new Set<string>();
  const since: Sum = { tokens: noTokens(), costUsd: 0 };
  let linkedRuns = 0, unlinkedRuns = 0, first = Infinity, last = 0;
  for (const run of session.runs) {
    const links = (run.kind === 'agent' ? byRun.get(run.id) : undefined)?.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (run.kind === 'agent') links ? linkedRuns++ : unlinkedRuns++;
    for (const m of run.msgs) {
      first = Math.min(first, m.at);
      last = Math.max(last, m.at);
      let item: string | null = null;
      if (links) {
        item = links[0].item;
        for (const l of links) if (Date.parse(l.at) <= m.at) item = l.item;
      }
      if (!priceFor(m.model).known) unknown.add(m.model);
      const key = `${item}\0${run.role}\0${m.model}`;
      let r = rows.get(key);
      if (!r) rows.set(key, (r = { item, role: run.role, model: m.model, tokens: noTokens(), costUsd: 0 }));
      addTokens(r.tokens, m.tokens);
      const c = costUsd(m.model, m.tokens);
      r.costUsd += c;
      if (m.at >= sinceMs) { addTokens(since.tokens, m.tokens); since.costUsd += c; }
    }
  }
  return { session: session.id, first: Number.isFinite(first) ? first : 0, last, rows: [...rows.values()], linkedRuns, unlinkedRuns, unknownModels: [...unknown], since };
}

export const sumRows = (rows: Row[]): Sum => {
  const s: Sum = { tokens: noTokens(), costUsd: 0 };
  for (const r of rows) { addTokens(s.tokens, r.tokens); s.costUsd += r.costUsd; }
  return s;
};
