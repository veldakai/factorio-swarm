// Jev (TypeSafe's typed-question model) as a reflex provider, and the shadow wrapper that asks it beside the real provider.
// Plain HTTPS through fetch; no dependency. Each enum output of a reflex becomes one Choice question over the inputs as state;
// our confidence is the product of the top probabilities (the chance that every answer is right), not the summary field.
// The key is read from the environment, sent only in the Authorization header, and scrubbed from every error text.
import fs from 'node:fs';
import path from 'node:path';
import { ModelError } from './model.ts';
import type { Span, Tracer } from './trace.ts';
import type { Input, ReflexDef, ReflexProvider, ReflexReply, ReflexRequest } from './reflex.ts';

export const JEV_KEY_VARS = ['JEV_API_KEY_FACTORIO', 'TYPESAFE_API_KEY', 'JEV_API_KEY'];
export const JEV_DEFAULT_URL = 'https://api.typesafe.ai';
/** Pinned, so answers do not change when an alias moves. */
export const JEV_DEFAULT_MODEL = 'jev-1.16.0';

type Env = Record<string, string | undefined>;
export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: 'error' }) => Promise<{ status: number; headers: { get(n: string): string | null }; text(): Promise<string> }>;

/** The first key variable that is set, by priority; undefined when none is. Never returns the name of a variable that is empty. */
const keyFrom = (env: Env): string | undefined => JEV_KEY_VARS.map((k) => env[k]).find((v) => v && v.trim());
export const jevConfigured = (env: Env = process.env): boolean => !!keyFrom(env);

/** The request body of one reflex ask. Exported so tests and the report can show exactly what is sent. */
export function buildJevBody(model: string, def: ReflexDef, input: Input): Record<string, unknown> {
  const inputs = def.inputs.map((f) => `${f.name}: ${f.description}`).join('\n');
  const questions: Record<string, unknown> = {};
  for (const f of def.outputs) {
    if (!f.answers) throw new ModelError('client', `Jev answers enum fields only; "${f.name}" is free text`);
    questions[f.name] = {
      type: 'choice',
      instructions: `${def.question}\n\nThe state holds:\n${inputs}\n\n${f.description}`,
      criteria: Object.fromEntries(f.answers.map((a) => [a.value, a.meaning])),
    };
  }
  return { model, state: input, questions };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type JevOptions = { env?: Env; fetch?: FetchFn; timeoutMs?: number; retryDelayMs?: number; /** Confidence below which an answer escalates; default: the reflex definition's. Also JEV_THRESHOLD. */ threshold?: number; warn?: (line: string) => void };

export class JevProvider implements ReflexProvider {
  readonly id = 'jev';
  readonly url: string;
  readonly model: string;
  readonly threshold?: number;
  private readonly key: string;
  private readonly fetchFn: FetchFn;
  private readonly timeoutMs: number;
  private readonly retryDelayMs: number;
  constructor(o: JevOptions = {}) {
    const env = o.env ?? process.env;
    const key = keyFrom(env);
    if (!key) throw new Error(`Jev is not configured: set one of ${JEV_KEY_VARS.join(', ')} (JEV_API_URL and JEV_MODEL are optional)`);
    this.key = key.trim();
    const base = (env.JEV_API_URL?.trim() || JEV_DEFAULT_URL).replace(/\/+$/, '');
    // the key travels in a header: https only (no exception for localhost; tests inject fetch), and a foreign host is said out loud
    let host: string;
    try { const u = new URL(base); if (u.protocol !== 'https:') throw new Error('not https'); host = u.host; } catch { throw new Error('JEV_API_URL must be an https URL (the key is sent in a header)'); }
    if (host !== new URL(JEV_DEFAULT_URL).host) (o.warn ?? ((l: string) => console.error(l)))(`warning: Jev requests go to ${host}, not the vendor's ${new URL(JEV_DEFAULT_URL).host}`);
    const th = o.threshold ?? (env.JEV_THRESHOLD?.trim() ? Number(env.JEV_THRESHOLD) : undefined);
    if (th !== undefined && !(th >= 0 && th <= 1)) throw new Error('the Jev threshold must be a number from 0 to 1');
    this.threshold = th;
    this.url = base.endsWith('/v1/systemone') ? base : `${base}/v1/systemone`;
    this.model = env.JEV_MODEL?.trim() || JEV_DEFAULT_MODEL;
    this.fetchFn = o.fetch ?? (fetch as unknown as FetchFn);
    this.timeoutMs = o.timeoutMs ?? 10_000;
    this.retryDelayMs = o.retryDelayMs ?? 400;
  }

  private scrub(s: string): string { return s.split(this.key).join('[key]'); }

  /** One HTTP attempt: the status and body text, or a ModelError. */
  private async attempt(body: string, signal: AbortSignal): Promise<{ status: number; text: string; retryAfter: number }> {
    const own = AbortSignal.timeout(this.timeoutMs);
    let res;
    try {
      res = await this.fetchFn(this.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` }, body, signal: AbortSignal.any([signal, own]), redirect: 'error' });
      const text = await res.text();
      const ra = Number(res.headers.get('retry-after'));
      return { status: res.status, text, retryAfter: Number.isFinite(ra) && ra > 0 ? ra * 1000 : 0 };
    } catch (e) {
      if (signal.aborted) throw new ModelError('aborted', 'Jev call aborted');
      if (own.aborted) throw new ModelError('aborted', `Jev did not answer within ${this.timeoutMs} ms`);
      throw new ModelError('connection', this.scrub(`Jev connection failed: ${e instanceof Error ? e.message : String(e)}`).slice(0, 200));
    }
  }

  private httpError(status: number, text: string): ModelError {
    let detail = text;
    try { const d = JSON.parse(text)?.detail; if (d !== undefined) detail = typeof d === 'string' ? d : JSON.stringify(d); } catch { /* keep the raw text */ }
    const msg = this.scrub(`Jev HTTP ${status}: ${detail.replace(/\s+/g, ' ').slice(0, 200)}`);
    if (status === 401 || status === 403) return new ModelError('auth', msg, status);
    if (status === 402) return new ModelError('billing', msg, status);
    if (status === 429) return new ModelError('rate_limit', msg, status);
    if (status === 400 || status === 422) return new ModelError('bad_request', msg, status);
    if (status >= 500) return new ModelError('overloaded', msg, status);
    return new ModelError('api', msg, status);
  }

  async complete(req: ReflexRequest, signal: AbortSignal): Promise<ReflexReply> {
    if (!req.def || !req.input) throw new ModelError('client', 'Jev needs the reflex definition and input with the request');
    const body = JSON.stringify(buildJevBody(this.model, req.def, req.input));
    let r = await this.attempt(body, signal).catch((e) => e as ModelError);
    // one retry, for a transient trouble only: a dropped connection, 429 or a 5xx
    const transient = r instanceof ModelError ? r.kind === 'connection' : r.status === 429 || r.status >= 500;
    if (transient) {
      await sleep(Math.min(2000, r instanceof ModelError ? this.retryDelayMs : Math.max(this.retryDelayMs, r.retryAfter)));
      if (signal.aborted) throw new ModelError('aborted', 'Jev call aborted');
      r = await this.attempt(body, signal).catch((e) => e as ModelError);
    }
    if (r instanceof ModelError) throw r;
    if (r.status !== 200) throw this.httpError(r.status, r.text);
    return this.reply(req.def, r.text);
  }

  private reply(def: ReflexDef, text: string): ReflexReply {
    let j: any;
    try { j = JSON.parse(text); } catch { throw new ModelError('api', 'Jev reply is not valid JSON'); }
    const out: Record<string, unknown> = {};
    const probabilities: Record<string, Record<string, number>> = {};
    let confidence = 1;
    for (const f of def.outputs) {
      const a = j?.answers?.[f.name];
      const ps = a?.probabilities;
      if (a?.type !== 'choice' || typeof a.choice !== 'string' || !ps || typeof ps !== 'object') throw new ModelError('api', `Jev reply has no choice answer for "${f.name}"`);
      out[f.name] = a.choice;
      probabilities[f.name] = ps;
      const p = Number(ps[a.choice]);
      confidence *= Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0;
    }
    out.confidence = confidence;
    const u = j.usage ?? {};
    return {
      text: JSON.stringify(out),
      usage: { input: Number(u.input_tokens) || 0, output: Number(u.output_tokens) || 0, cacheRead: 0, cacheWrite: 0 },
      model: typeof j.model === 'string' ? j.model : this.model,
      stopReason: 'end_turn',
      probabilities,
    };
  }
}

// ---------- shadow ----------

export type ShadowSide = { model: string; ms: number; answer?: Record<string, string>; confidence?: number; probabilities?: Record<string, Record<string, number>>; costUsd?: number; error?: string };
/** One line of shadow.jsonl: both answers to the same ask. agree is null when either side gave no answer. */
export type ShadowRecord = { at: string; reflex: string; version: number; hash: string; input: Input; primary: ShadowSide; jev: ShadowSide; agree: boolean | null; fields: Record<string, boolean> | null };

/** Appends one line per record. The file is capped: past maxBytes (default 1 MB) it moves to FILE.1, replacing the one before. */
export const shadowLog = (file: string, maxBytes = 1_000_000) => (r: ShadowRecord): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, file + '.1'); } catch { /* no file yet */ }
  fs.appendFileSync(file, JSON.stringify(r) + '\n');
};

export type ShadowOptions = { timeoutMs?: number; log: (r: ShadowRecord) => void; tracer?: Tracer; parent?: Span; price?: (model: string, inputTokens: number) => number };

const parse = (r: ReflexReply): { answer: Record<string, string>; confidence: number } | undefined => {
  try {
    const { confidence, ...rest } = JSON.parse(r.text);
    return { answer: rest, confidence: typeof confidence === 'number' ? confidence : 0 };
  } catch { return undefined; }
};
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 200);

/**
 * Answers with the primary provider and asks the shadow beside it. The caller gets the primary's reply (or error) as soon as it
 * has it; the shadow never delays, changes or fails an ask. It has its own short timeout, and when both are done one record
 * is logged and one span written. A failing log or tracer is swallowed.
 */
export class ShadowProvider implements ReflexProvider {
  readonly id: string;
  readonly threshold?: number;
  private readonly primary: ReflexProvider;
  private readonly shadow: ReflexProvider;
  private readonly o: ShadowOptions;
  constructor(primary: ReflexProvider, shadow: ReflexProvider, o: ShadowOptions) { this.primary = primary; this.shadow = shadow; this.o = o; this.id = primary.id; this.threshold = primary.threshold; }

  async complete(req: ReflexRequest, signal: AbortSignal): Promise<ReflexReply> {
    const t0 = Date.now();
    const side = async (p: ReflexProvider, sig: AbortSignal): Promise<{ reply?: ReflexReply; error?: unknown; ms: number }> => {
      try { const reply = await p.complete(req, sig); return { reply, ms: Date.now() - t0 }; } catch (error) { return { error, ms: Date.now() - t0 }; }
    };
    const shadowP = req.def ? side(this.shadow, AbortSignal.timeout(this.o.timeoutMs ?? 3000)) : undefined;
    const prim = await side(this.primary, signal);
    if (shadowP && req.def && req.input) {
      const def = req.def, input = req.input;
      void shadowP.then((sh) => { try { this.record(def, input, prim, sh); } catch { /* shadowing never breaks an ask */ } });
    }
    if (prim.error !== undefined) throw prim.error;
    return prim.reply!;
  }

  private record(def: ReflexDef, input: Input, prim: { reply?: ReflexReply; error?: unknown; ms: number }, sh: { reply?: ReflexReply; error?: unknown; ms: number }): void {
    const mk = (s: typeof prim, fallbackModel: string): ShadowSide => {
      const p = s.reply && parse(s.reply);
      return { model: s.reply?.model ?? fallbackModel, ms: s.ms, ...(p ? { answer: p.answer, confidence: p.confidence } : {}), ...(s.reply?.probabilities ? { probabilities: s.reply.probabilities } : {}),
        ...(s.reply && this.o.price ? { costUsd: this.o.price(s.reply.model, s.reply.usage.input) } : {}),
        ...(s.error !== undefined ? { error: errText(s.error) } : s.reply && !p ? { error: 'reply is not valid JSON' } : {}) };
    };
    const a = mk(prim, this.primary.id), b = mk(sh, this.shadow.id);
    const fields = a.answer && b.answer ? Object.fromEntries(def.outputs.map((f) => [f.name, a.answer![f.name] === b.answer![f.name]])) : null;
    const agree = fields ? Object.values(fields).every(Boolean) : null;
    this.o.log({ at: new Date().toISOString(), reflex: def.name, version: def.version, hash: def.hash, input, primary: a, jev: b, agree, fields });
    const span = this.o.tracer?.startSpan('shadow jev', { parent: this.o.parent, kind: 'CLIENT', attributes: { 'swarm.rung': 'shadow', 'swarm.reflex': def.name, 'swarm.reflex_version': def.version } });
    span?.setAttributes({
      'swarm.shadow.agree': agree === null ? 'none' : agree ? 'yes' : 'no', 'swarm.shadow.primary_ms': a.ms, 'swarm.shadow.jev_ms': b.ms,
      'swarm.shadow.primary_confidence': a.confidence ?? -1, 'swarm.shadow.jev_confidence': b.confidence ?? -1, 'swarm.cost_usd': b.costUsd ?? 0,
      ...(b.error ? { 'swarm.shadow.jev_error': b.error } : {}),
    });
    span?.setStatus(b.error ? 'ERROR' : 'OK', b.error);
    span?.end();
  }
}

/**
 * The provider to give the agent: the primary alone, or with Jev in shadow. Shadow sends real chat lines to an outside vendor,
 * so a key in the environment is never enough: it needs enabled (the --shadow-jev flag) and a key.
 */
export function withJevShadow(primary: ReflexProvider, o: { enabled: boolean; env?: Env; log: (r: ShadowRecord) => void; tracer?: Tracer; price?: ShadowOptions['price']; fetch?: FetchFn; timeoutMs?: number }): ReflexProvider {
  const env = o.env ?? process.env;
  if (!o.enabled || !jevConfigured(env)) return primary;
  return new ShadowProvider(primary, new JevProvider({ env, fetch: o.fetch, timeoutMs: o.timeoutMs ?? 3000, retryDelayMs: 200 }), { log: o.log, tracer: o.tracer, price: o.price, timeoutMs: o.timeoutMs });
}
