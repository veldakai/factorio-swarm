// Claude through the owner's subscription: the unmodified claude program in headless mode, one long-lived process for one conversation.
// The program would run tools itself; here every tool call it makes waits in GameMcp until the loop has run the tool and calls again, so
// call() looks like one Messages API request: it returns as soon as the assistant message with all its tool_use blocks is complete.
// What the loop hands in is compared with what the process already has. When it is no continuation (a new task, a changed history) a new
// process starts and gets the whole history back, block by block.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClaudeLogin } from '../../rig/src/claude-login.ts';
import type { PlanLimit, RateLimitInfo } from '../../rig/src/plan-limit.ts';
import type { Usage } from './budget.ts';
import { GameMcp } from './game-mcp.ts';
import { ModelError, type Block, type Message, type Model, type ModelErrorKind, type ModelRequest, type ModelResponse, type StopReason } from './model.ts';

const PREFIX = 'mcp__g__';
/** The tool the program offers for --json-schema. */
const STRUCTURED = 'StructuredOutput';
/** A process nobody called for this long is ended: its prompt cache (5 minutes) is cold, so starting anew with the history costs the same. */
const IDLE_MS = 10 * 60_000;
/** The program reports the plan's usage just after an answer; a process with no further question is kept this long for it. */
const REPORT_WAIT_MS = 1000;
/** The program reads a text on its input before it sees the last tool result, which starts the next request. */
const TEXT_FIRST_MS = 30;

export type CliOptions = {
  model: string;
  login: Pick<ClaudeLogin, 'env' | 'command' | 'prepare'>;
  limit?: Pick<PlanLimit, 'hold' | 'note' | 'paceMs' | 'answered'>;
  /** In the names of the temporary directories, so that the next start of this agent finds what a killed one left. */
  agent?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxTokens?: number;
  /** One answer: from the request to its end. */
  timeoutMs?: number;
  idleMs?: number;
};
type Start = { system: string; tools: ModelRequest['tools']; schema?: Record<string, unknown>; /** false: no thinking at all (a reflex). */ think?: boolean };

const KINDS: Record<string, ModelErrorKind> = {
  authentication_failed: 'auth', oauth_org_not_allowed: 'auth', billing_error: 'billing', rate_limit: 'rate_limit', overloaded: 'overloaded',
  invalid_request: 'bad_request', model_not_found: 'bad_request', server_error: 'api',
};
const live = new Set<Conversation>();
let hooked = false;
/**
 * Ends the program when this process is gone, also after a SIGKILL. Without it a program whose game tools no longer answer calls the model
 * again and again, as fast as it can (seen: over a hundred requests in the first second).
 */
const WATCHDOG = 'while kill -0 "$2" 2>/dev/null; do kill -0 "$1" 2>/dev/null || { kill -9 "$2"; exit; }; sleep 1; done';
function guard(pid: number): void {
  const w = spawn('/bin/sh', ['-c', WATCHDOG, 'swarm-claude-watchdog', String(process.pid), String(pid)], { detached: true, stdio: 'ignore' });
  w.on('error', () => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }); // no watchdog, no program
  w.unref();
}

type Ev = { type?: string; subtype?: string; apiKeySource?: string; tools?: string[]; error?: string; parent_tool_use_id?: string | null; is_error?: boolean; num_turns?: number; result?: string;
  rate_limit_info?: RateLimitInfo; message?: { id?: string; model?: string; content?: Block[] }; event?: { type?: string; message?: { id: string; model: string; usage?: RawUsage }; delta?: { stop_reason?: string; stop_details?: ModelResponse['stopDetails'] }; usage?: RawUsage } };
type RawUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

const TEMP = 'swarm-claude-';
const tempPrefix = (agent: string | undefined): string => `${TEMP}${agent ? `${agent}-` : ''}${process.pid}-`;
const running = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** Removes the temporary directories of this agent whose process is gone (it was killed). Those of other agents and of a run that is still going stay. */
export function clearTemp(agent: string, root: string = os.tmpdir()): string[] {
  const gone = fs.readdirSync(root).filter((d) => {
    const m = d.startsWith(`${TEMP}${agent}-`) ? /^(\d+)-[A-Za-z0-9]{6}$/.exec(d.slice(TEMP.length + agent.length + 1)) : null;
    return m !== null && !running(Number(m[1]));
  });
  for (const d of gone) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  return gone;
}

const blocksOf = (m: Message): Block[] => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content);
const resultText = (c: unknown): string => (typeof c === 'string' ? c : JSON.stringify(c));

/** One claude process and what it knows. */
class Conversation {
  readonly key: string;
  /** Every message the process has, as JSON. */
  known: string[] = [];
  /** tool_use ids of the last answer that wait for a result. */
  private open: string[] = [];
  dead?: ModelError;
  private readonly o: CliOptions;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly mcp?: GameMcp;
  private readonly dir: string;
  private readonly tools: number;
  private current?: { id: string; model: string; usage: RawUsage; content: Block[]; stop?: string; details?: ModelResponse['stopDetails'] };
  private waiter?: { ok: (r: ModelResponse) => void; bad: (e: ModelError) => void };
  private quiet?: () => void; // a message that asks for no answer was taken
  /** The last answer ended the turn: its result line is still to come, perhaps after the next question went out. */
  private closing = false;
  /** The usage report of the last answer was seen; leaving: no more questions, the process waits only for that report. */
  private reported = false;
  private leaving = false;
  private stderr = '';
  private idle?: ReturnType<typeof setTimeout>;

  private constructor(o: CliOptions, s: Start, key: string, dir: string, mcp?: GameMcp) {
    this.o = o; this.key = key; this.dir = dir; this.mcp = mcp; this.tools = s.tools.length;
    const at = (name: string, text: string): string => { const f = path.join(dir, name); fs.writeFileSync(f, text, { mode: 0o600 }); return f; };
    const work = path.join(dir, 'work'); // empty: the program looks for files where it runs
    fs.mkdirSync(work);
    const args = ['-p', '--model', o.model, '--effort', o.effort ?? 'medium', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--system-prompt-file', at('system.txt', s.system),
      '--no-session-persistence', '--disable-slash-commands', '--permission-mode', 'dontAsk', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      ...(mcp ? ['--mcp-config', at('mcp.json', JSON.stringify({ mcpServers: { g: { type: 'http', url: mcp.url } } })), '--allowedTools', PREFIX + '*'] : []),
      ...(s.schema ? ['--json-schema', JSON.stringify(s.schema)] : [])];
    const env = { ...o.login.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(o.maxTokens ?? 16_000), ...(s.think === false ? { MAX_THINKING_TOKENS: '0' } : {}) };
    this.child = spawn(o.login.command[0]!, [...o.login.command.slice(1), ...args], { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'] });
    if (this.child.pid) guard(this.child.pid);
    this.child.unref();
    for (const s of [this.child.stdin, this.child.stdout, this.child.stderr]) (s as unknown as { unref?: () => void }).unref?.();
    let buf = '';
    this.child.stdout.setEncoding('utf8').on('data', (d: string) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) this.line(line); }
    });
    this.child.stderr.setEncoding('utf8').on('data', (d: string) => { this.stderr = (this.stderr + d).slice(-400); });
    this.child.stdin.on('error', () => { /* the exit says it */ });
    this.child.on('error', (e) => this.end(new ModelError('client', `claude could not be started: ${e.message}`)));
    this.child.on('exit', (code, sig) => this.end(new ModelError('connection', `claude ended (${sig ?? code})${this.stderr.trim() ? ': ' + this.stderr.trim().replace(/\s+/g, ' ') : ''}`)));
    live.add(this);
    if (!hooked) { hooked = true; process.on('exit', () => { for (const c of live) c.end(); }); }
  }

  static async start(o: CliOptions, s: Start, key = ''): Promise<Conversation> {
    try { await o.login.prepare(); } catch (e) { throw new ModelError('auth', (e as Error).message); }
    const mcp = s.tools.length ? await GameMcp.open(s.tools) : undefined;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix(o.agent)));
    try { return new Conversation(o, s, key, dir, mcp); } catch (e) { mcp?.close(); fs.rmSync(dir, { recursive: true, force: true }); throw e; }
  }

  get pid(): number | undefined { return this.child.pid; }

  /** Ends the process at once; whoever waits for an answer gets why. */
  end(why = new ModelError('aborted', 'the call was ended')): void {
    if (this.dead) return;
    this.dead = why;
    live.delete(this);
    clearTimeout(this.idle);
    this.child.kill('SIGKILL');
    this.mcp?.close();
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.waiter?.bad(why); this.waiter = undefined;
    this.quiet?.();
  }

  /** No more questions: ends the process as soon as it has reported the plan's usage, at the latest after REPORT_WAIT_MS. Nobody waits for this. */
  retire(): void {
    if (this.dead) return;
    if (this.reported) return this.end();
    this.leaving = true;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.end(), REPORT_WAIT_MS);
    this.idle.unref(); // at the end of the run the exit hook ends the process
  }

  private put(o: object): void { this.child.stdin.write(JSON.stringify(o) + '\n'); }
  private user(content: Block[], quiet = false): void { this.put({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '', ...(quiet ? { shouldQuery: false } : {}) }); }

  private line(text: string): void {
    let e: Ev;
    try { e = JSON.parse(text); } catch { return; }
    if (this.dead || e.parent_tool_use_id) return;
    if (e.type === 'system' && e.subtype === 'init') {
      // The login was checked before the start; this is the program's own word for this process.
      if (e.apiKeySource !== 'none') return this.end(new ModelError('auth', `claude would use an API key (${String(e.apiKeySource).slice(0, 40)}) and not the subscription: stopped`));
      const have = (e.tools ?? []).filter((t) => t.startsWith(PREFIX)).length;
      if (have !== this.tools) return this.end(new ModelError('connection', `claude has ${have} of the ${this.tools} game tools`));
    } else if (e.type === 'rate_limit_event' && e.rate_limit_info) {
      try { this.o.limit?.note(e.rate_limit_info, this.o.model); } catch (x) { console.error(`the plan's usage could not be kept: ${(x as Error).message.slice(0, 160)}`); }
      this.reported = true;
      if (this.leaving) this.end();
    } else if (e.type === 'stream_event') this.stream(e.event!);
    else if (e.type === 'assistant') {
      if (e.error) return this.end(new ModelError(KINDS[e.error] ?? 'unknown', String(blocksOf({ role: 'assistant', content: e.message?.content ?? [] })[0]?.text ?? e.error).slice(0, 300)));
      if (this.current && e.message?.id === this.current.id) this.current.content.push(...(e.message.content ?? []));
    } else if (e.type === 'result') {
      if (this.closing) { this.closing = false; return; }
      if (this.quiet) { this.quiet(); return; }
      if (this.waiter) this.end(new ModelError(e.is_error ? 'api' : 'unknown', `claude ended the turn without an answer: ${String(e.result ?? e.subtype).slice(0, 200)}`));
    }
  }

  private stream(e: NonNullable<Ev['event']>): void {
    if (e.type === 'message_start' && e.message) {
      // Nobody asked: the program went on by itself. It is stopped before that costs more; the next call starts a new one with the history.
      if (!this.waiter) return this.end(new ModelError('unknown', 'claude went on by itself'));
      this.current = { id: e.message.id, model: e.message.model, usage: { ...e.message.usage }, content: [] };
    } else if (e.type === 'message_delta' && this.current) {
      for (const [k, v] of Object.entries(e.usage ?? {})) if (typeof v === 'number') (this.current.usage as Record<string, number>)[k] = v; // totals so far, not differences
      if (e.delta?.stop_reason) { this.current.stop = e.delta.stop_reason; this.current.details = e.delta.stop_details ?? undefined; }
    } else if (e.type === 'message_stop' && this.current && this.waiter) {
      const { current: c, waiter } = this, u = c.usage;
      this.current = undefined; this.waiter = undefined;
      const content = c.content.map((b) => (b.type === 'tool_use' && String(b.name).startsWith(PREFIX) ? { ...b, name: String(b.name).slice(PREFIX.length) } : b));
      this.open = content.filter((b) => b.type === 'tool_use').map((b) => String(b.id));
      const stop = (c.stop ?? 'end_turn') as StopReason;
      this.closing = stop === 'end_turn';
      const usage: Usage = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 };
      waiter.ok({ content, stopReason: stop, usage, model: c.model, effort: this.o.effort ?? 'medium', ...(c.details ? { stopDetails: c.details } : {}) });
      // After any other end (max_tokens, a refusal) the program would try again by itself.
      if (stop !== 'tool_use' && stop !== 'end_turn') this.end(new ModelError('unknown', `ended after ${stop}`));
    }
  }

  /** Whether these messages are what the process has and more from the user, with a result for every open tool call. */
  continues(messages: Message[]): boolean {
    const more = messages.slice(this.known.length);
    if (this.dead || !this.known.length || !more.length || more.some((m) => m.role !== 'user') || this.known.some((k, i) => JSON.stringify(messages[i]) !== k)) return false;
    const answered = more.flatMap(blocksOf).filter((b) => b.type === 'tool_result').map((b) => String(b.tool_use_id));
    return answered.length === this.open.length && this.open.every((id) => answered.includes(id));
  }

  /** Gives a new process the history before the last user message. */
  async replay(turns: Message[]): Promise<void> {
    for (const m of turns) {
      if (this.dead) throw this.dead;
      if (m.role === 'assistant') {
        const content = blocksOf(m).map((b) => (b.type === 'tool_use' ? { ...b, name: PREFIX + String(b.name) } : b));
        this.put({ type: 'assistant', message: { id: `msg_${randomUUID().replaceAll('-', '')}`, type: 'message', role: 'assistant', model: this.o.model, content, stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } }, parent_tool_use_id: null, session_id: '' });
        continue;
      }
      // Taken only when its (empty) result comes: a message sent before that would be joined with it.
      const taken = new Promise<void>((r) => { this.quiet = () => { this.quiet = undefined; r(); }; });
      this.user(blocksOf(m), true);
      await taken;
    }
    if (this.dead) throw this.dead;
  }

  /** Sends what is new and resolves with the next assistant message. */
  ask(messages: Message[], signal: AbortSignal): Promise<ModelResponse> {
    clearTimeout(this.idle);
    const more = messages.slice(this.known.length).filter((m) => m.role === 'user').flatMap(blocksOf);
    const results = this.open.length ? more.filter((b) => b.type === 'tool_result') : [];
    const rest = this.open.length ? more.filter((b) => b.type !== 'tool_result') : more;
    this.reported = false;
    return new Promise<ModelResponse>((ok, bad) => {
      if (this.dead) return bad(this.dead);
      const abort = () => this.end(new ModelError('aborted', 'the call was aborted'));
      const timer = setTimeout(() => this.end(new ModelError('connection', `no answer from claude in ${Math.round((this.o.timeoutMs ?? 120_000) / 1000)} s`)), this.o.timeoutMs ?? 120_000);
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); };
      this.waiter = {
        ok: (r) => {
          done();
          this.known = [...messages, { role: 'assistant', content: r.content } as Message].map((m) => JSON.stringify(m));
          this.idle = setTimeout(() => this.end(new ModelError('unknown', 'ended after a long idle time')), this.o.idleMs ?? IDLE_MS);
          this.idle.unref();
          ok(r);
        },
        bad: (e) => { done(); bad(e); },
      };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) return abort();
      if (rest.length) this.user(rest);
      const hand = (b: Block) => this.mcp?.hand(String(b.tool_use_id), { text: resultText(b.content), isError: b.is_error === true });
      this.open = [];
      results.slice(0, -1).forEach(hand);
      const last = results.at(-1);
      if (last) { if (rest.length) setTimeout(() => hand(last), TEXT_FIRST_MS); else hand(last); }
    });
  }
}

/** A call the plan has no room for fails here, before anything is sent. */
function refuseOverLimit(o: CliOptions): void {
  const stop = o.limit?.hold(o.model);
  if (stop) throw new ModelError('rate_limit', stop.reason);
}

const wait = (ms: number, signal: AbortSignal): Promise<void> => new Promise((ok, bad) => {
  if (signal.aborted) return bad(new ModelError('aborted', 'the call was aborted'));
  const stop = () => { clearTimeout(t); bad(new ModelError('aborted', 'the call was aborted')); };
  const t = setTimeout(() => { signal.removeEventListener('abort', stop); ok(); }, ms);
  signal.addEventListener('abort', stop, { once: true });
});

export class ClaudeCliModel implements Model {
  readonly id: string;
  /** started: processes; replayed: those that had to be given an earlier history. */
  readonly stats = { calls: 0, started: 0, replayed: 0 };
  private readonly o: CliOptions;
  /** By system prompt and tools: a side question with other tools does not end the conversation of the task. */
  private readonly talks = new Map<string, Conversation>();
  private lastMs = 0;

  constructor(o: CliOptions) { this.o = o; this.id = o.model; }

  async call(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
    refuseOverLimit(this.o);
    const pace = this.o.limit?.paceMs(this.lastMs) ?? 0;
    if (pace > 0) await wait(pace, signal);
    const names = req.tools.map((t) => t.name).join(), key = JSON.stringify([req.system, req.tools]);
    let talk = this.talks.get(names);
    const from = Date.now();
    if (!talk || talk.key !== key || !talk.continues(req.messages)) {
      talk?.end();
      this.talks.delete(names);
      talk = await Conversation.start(this.o, req, key);
      this.talks.set(names, talk);
      this.stats.started++;
      const lastReply = req.messages.findLastIndex((m) => m.role === 'assistant');
      if (lastReply >= 0) {
        this.stats.replayed++;
        const stop = () => talk!.end(new ModelError('aborted', 'the call was aborted'));
        signal.addEventListener('abort', stop, { once: true });
        const timer = setTimeout(() => talk!.end(new ModelError('connection', 'claude did not take the history')), 20_000);
        try { await talk.replay(joined(req.messages.slice(0, lastReply + 1))); } finally { clearTimeout(timer); signal.removeEventListener('abort', stop); }
        talk.known = req.messages.slice(0, lastReply + 1).map((m) => JSON.stringify(m));
      }
    }
    this.stats.calls++;
    try { return await talk.ask(req.messages, signal); } finally { this.lastMs = Date.now() - from; this.o.limit?.answered(); }
  }

  /** The processes that run now. */
  pids(): number[] { return [...this.talks.values()].filter((t) => !t.dead).map((t) => t.pid!).filter(Boolean); }
  close(): void { for (const t of this.talks.values()) t.end(); this.talks.clear(); }
}

/** Neighbouring user messages as one: the program takes a turn, not a list. */
function joined(messages: Message[]): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    const last = out.at(-1);
    if (m.role === 'user' && last?.role === 'user') out[out.length - 1] = { role: 'user', content: [...blocksOf(last), ...blocksOf(m)] };
    else out.push(m);
  }
  return out;
}

export type JsonAnswer = { text: string; usage: Usage; model: string; stopReason: StopReason; stopDetails?: ModelResponse['stopDetails'] };
/** One question with a typed answer (a reflex, a plan) in a process of its own. text is the JSON of the answer. */
export async function askJson(o: CliOptions & { think?: boolean }, q: { system: string; user: string; schema: Record<string, unknown> }, signal: AbortSignal): Promise<JsonAnswer> {
  refuseOverLimit(o);
  const talk = await Conversation.start(o, { system: q.system, tools: [], schema: q.schema, ...(o.think !== undefined ? { think: o.think } : {}) });
  try {
    const r = await talk.ask([{ role: 'user', content: q.user }], signal);
    const typed = r.content.find((b) => b.type === 'tool_use' && b.name === STRUCTURED);
    const text = typed ? JSON.stringify(typed.input) : r.content.filter((b) => b.type === 'text').map((b) => String(b.text)).join('');
    return { text, usage: r.usage, model: r.model, stopReason: typed ? 'end_turn' : r.stopReason, ...(r.stopDetails ? { stopDetails: r.stopDetails } : {}) };
  } finally { talk.retire(); }
}
