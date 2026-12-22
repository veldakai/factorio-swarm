// Flow cases: labelled cases for small decision reflexes, built from recorded operator runs. One case is one operator model call:
// the input is what the operator had just seen (goal, last tool results, bag, known patches), the label is what it then did, kept only
// when everything it called in that step worked (what turned out well). Deterministic: same traces and seed, same cases.
import fs from 'node:fs';
import path from 'node:path';
import type { SpanRecord } from './trace.ts';
import { classifyDecisions, loadModelByspan, loadSpans, type Decision } from './flow.ts';

export type FlowCase = { input: Record<string, string>; expect: Record<string, string>; split: 'tune' | 'held'; source: string };

const NOISE = new Set(['age_ticks', 'remembered', 'seen_at_tick', 'box', 'routine', 'version', 'quality', 'health', 'tiles']);
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '~' : s);

function strip(v: any): any {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !NOISE.has(k)).map(([k, x]) => [k, strip(x)]));
  return v;
}

/** A tool result in a few words: what a person would take from it. */
export function digest(tool: string, content: string): string {
  let j: any;
  try { j = JSON.parse(content); } catch { return clip(content, 120); }
  if (j.ok === false) return 'FAILED: ' + clip(String(j.reason ?? 'no reason'), 140);
  if (tool === 'look_inventory') return 'bag: ' + (Object.entries(j.items ?? {}).map(([k, v]) => k + ' ' + v).join(', ') || 'empty');
  if (tool === 'look_around') return 'around: ' + Object.entries(j.counts ?? {}).filter(([k]) => !k.startsWith('crash-site')).map(([k, v]) => k + ' ' + v).join(', ');
  if (tool === 'look_map') return 'patches: ' + (j.patches ?? []).map((p: any) => p.resource + ' at ' + Math.round(p.centroid.x) + ',' + Math.round(p.centroid.y)).join('; ');
  if (tool === 'open_entity') return 'opened ' + clip(JSON.stringify(strip(j.opened)), 240);
  if (tool === 'wait') return 'waited ' + j.waited_seconds + ' s';
  return clip(JSON.stringify(strip({ ...j, ok: undefined })), 160);
}

type Call = { id: string; name: string; input: any };

/** The cases of one run: every decision with its situation and what it did. */
export function runCases(file: string): { d: Decision; input: Record<string, string>; calls: { name: string; input: any; ok: boolean }[]; first: Call | null }[] {
  const spans = loadSpans(file);
  const model = loadModelByspan(file);
  const decisions = classifyDecisions(spans, model);
  const toolSpans = new Map<string, SpanRecord>();
  for (const s of spans) if (s.name.startsWith('tool ')) toolSpans.set(String(s.attributes['gen_ai.tool.call.id']), s);
  const results = new Map<string, string>();
  for (const r of model.values()) for (const m of r.request.messages) if (Array.isArray(m.content)) for (const b of m.content) if (b.type === 'tool_result') results.set(b.tool_use_id, typeof b.content === 'string' ? b.content : JSON.stringify(b.content));
  const out: ReturnType<typeof runCases> = [];
  let taskKey = -1;
  let goal = '', bag = 'not looked at yet', known = 'none yet', prev: Call[] = [];
  for (const d of decisions) {
    const rec = model.get(d.spanId);
    if (!rec) continue;
    if (d.task !== taskKey) {
      taskKey = d.task; bag = 'not looked at yet'; known = 'none yet'; prev = [];
      const first = String(rec.request.messages[0]?.content ?? '');
      const at = first.search(/Your goal (?:now|after that):/);
      goal = at >= 0 ? clip(first.slice(at, first.indexOf('When you are done')).replace(/\s+/g, ' ').trim(), 520) : clip(first, 300);
    }
    const note = (rec.request.messages as any[]).filter((m) => typeof m.content === 'string' && m.content.startsWith('Fuel upkeep')).map((m) => clip(m.content.replace(/\s+/g, ' '), 260)).join(' ') || 'none';
    const last = prev.length ? prev.map((c) => c.name + '(' + clip(JSON.stringify(c.input), 90) + ') -> ' + digest(c.name, results.get(c.id) ?? '{"ok":false,"reason":"no result"}')).join('\n') : 'the task has just started';
    for (const c of prev) {
      const r = results.get(c.id);
      if (!r) continue;
      if (c.name === 'look_inventory') bag = digest(c.name, r).replace(/^bag: /, '');
      if (c.name === 'look_map' && !r.includes('"ok":false')) known = digest(c.name, r).replace(/^patches: /, '');
    }
    const uses: Call[] = (rec.response.content as any[]).filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input }));
    const calls = uses.map((u) => {
      const sp = toolSpans.get(u.id);
      return { name: u.name, input: u.input, ok: sp ? sp.attributes['swarm.tool.ok'] === true : false };
    });
    out.push({ d, input: { goal, last, bag, known, note }, calls, first: uses[0] ?? null });
    prev = uses;
  }
  return out;
}

// ---------- reflex case builders ----------

const isLookTool = (n: string) => n.startsWith('look_') || n === 'glance' || n === 'open_entity' || n === 'close_gui';

const NEXT_TOOLS = ['walk_to', 'take_from', 'insert_into', 'place', 'craft', 'gather', 'refuel_round', 'other'];
export const NEXT_TOOL_LABEL = (n: string): string => (NEXT_TOOLS.includes(n) ? n : 'other');
export const LOOK_LABEL = (n: string): string => ({ look_inventory: 'inventory', look_around: 'around', look_at: 'entity', open_entity: 'entity', look_map: 'map', glance: 'glance' } as Record<string, string>)[n] ?? 'other';
const RAW = ['iron-ore', 'copper-ore', 'coal', 'stone'];
const MADE = ['burner-mining-drill', 'stone-furnace', 'iron-chest', 'iron-gear-wheel', 'lab'];
export const PICK_LABEL = (c: { name: string; input: any }): string | null => {
  const v = c.name === 'gather' ? c.input.resource : c.name === 'craft' ? c.input.recipe : c.name === 'place' ? c.input.item : null;
  if (!v) return null;
  return RAW.includes(v) || MADE.includes(v) ? v : 'other';
};

export type Spec = { name: string; kind: Decision['kind']; fields: string[]; label: (r: ReturnType<typeof runCases>[number]) => Record<string, string> | null };
export const SPECS: Spec[] = [
  { name: 'next-tool', kind: 'next_obvious', fields: ['goal', 'last', 'bag', 'note'], label: (r) => {
    const c = r.calls.find((x) => !isLookTool(x.name) && x.name !== 'wait');
    return c && r.calls.every((x) => x.ok) ? { tool: NEXT_TOOL_LABEL(c.name) } : null;
  } },
  { name: 'look-next', kind: 'look', fields: ['goal', 'last', 'bag', 'note'], label: (r) => (r.calls.length && r.calls.every((x) => x.ok) ? { look: LOOK_LABEL(r.calls[0].name) } : null) },
  { name: 'get-next', kind: 'pick', fields: ['goal', 'last', 'bag', 'known', 'note'], label: (r) => {
    const c = r.calls.find((x) => !isLookTool(x.name) && x.name !== 'wait');
    const p = c ? PICK_LABEL(c) : null;
    return c && p && r.calls.every((x) => x.ok) ? { item: p } : null;
  } },
  { name: 'after-failure', kind: 'after_failure', fields: ['goal', 'last', 'bag', 'note'], label: (r) => (r.calls.length && r.calls.every((x) => x.ok) ? { next: FAILURE_LABEL(r)! } : null) },
];

const FETCH = new Set(['gather', 'take_from', 'craft', 'mine', 'pick_from_slot']);
/** What the operator did right after a failed step: the same tool again, a move, a fetch, a look, or something else. */
export const FAILURE_LABEL = (r: { calls: { name: string }[]; d: Decision }): string | null => {
  const c = r.calls[0];
  if (!c) return null;
  if (r.d.failedTools?.includes(c.name)) return 'retry';
  if (c.name === 'walk_to') return 'move';
  if (FETCH.has(c.name)) return 'fetch';
  if (isLookTool(c.name)) return 'look';
  return 'other';
};

/** Seeded shuffle, so the same traces always give the same cases. */
function shuffle<T>(xs: T[], seed: number): T[] {
  const a = [...xs];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) & 0x7fffffff; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Up to n cases for a spec from the given trace files, at most one per distinct input, 1 in 3 for tuning. */
export function buildCases(spec: Spec, files: string[], n: number, seed = 7): FlowCase[] {
  const pool: FlowCase[] = [];
  const seen = new Set<string>();
  for (const f of files) for (const r of runCases(f)) {
    if (r.d.kind !== spec.kind) continue;
    const expect = spec.label(r);
    if (!expect) continue;
    const input = Object.fromEntries(spec.fields.map((k) => [k, r.input[k]]));
    const key = JSON.stringify(input);
    if (seen.has(key)) continue;
    seen.add(key);
    pool.push({ input, expect, split: 'held', source: path.basename(path.dirname(f)) + '/' + path.basename(f, '.jsonl') + ' task ' + r.d.task + ' step ' + r.d.step });
  }
  return shuffle(pool, seed).slice(0, n).map((c, i) => ({ ...c, split: i % 3 === 0 ? 'tune' : 'held' }));
}

export function writeCases(file: string, cases: FlowCase[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, cases.map((c) => JSON.stringify(c)).join('\n') + '\n');
}
