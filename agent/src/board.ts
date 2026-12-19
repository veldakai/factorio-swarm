// The shared task board of one game: tasks, area claims, messages between agents, and the guard that keeps an
// agent's world-changing tools out of areas claimed by others. A file per game (runtime/games/SERVER/board.json) with an
// append-only event log (events.jsonl) beside it. Safe for several processes: every operation runs under a lock directory.
// Positions are world tiles. A claim is a rectangle; a human's claim (human: true) never expires and protects what stands in it.
import fs from 'node:fs';
import path from 'node:path';

export type Rect = { x1: number; y1: number; x2: number; y2: number };
export type Pos = { x: number; y: number };
export type TaskState = 'open' | 'claimed' | 'done' | 'failed';
export type Task = { id: string; goal: string; state: TaskState; agent?: string; reason: string; by: string };
export type Claim = { id: string; rect: Rect; owner: string; human: boolean; purpose: string; expiresAt: number | null };
export type Msg = { id: number; from: string; to: string; text: string; tick: number | null; at: number };
type State = { seq: number; tasks: Task[]; claims: Claim[]; messages: Msg[] };
export type BoardEvent = { kind: string; at: number; agent?: string; [k: string]: unknown };
export type Res<T = object> = ({ ok: true } & T) | { ok: false; reason: string; [k: string]: unknown };

/** A claim lapses after this long without any board activity by its owner (a dead agent's claim). */
export const CLAIM_TTL_MS = 10 * 60_000;
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 10_000;
const MAX_MESSAGES = 200;

export const rectOf = (a: Pos, b: Pos): Rect => ({ x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) });
export const overlaps = (a: Rect, b: Rect) => a.x1 <= b.x2 && b.x1 <= a.x2 && a.y1 <= b.y2 && b.y1 <= a.y2;
export const contains = (r: Rect, p: Pos, margin = 0) => p.x >= r.x1 - margin && p.x <= r.x2 + margin && p.y >= r.y1 - margin && p.y <= r.y2 + margin;
const gap = (a: Rect, b: Rect) => Math.hypot(Math.max(0, a.x1 - b.x2, b.x1 - a.x2), Math.max(0, a.y1 - b.y2, b.y1 - a.y2));
const fmt = (r: Rect) => `(${r.x1},${r.y1})-(${r.x2},${r.y2})`;
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

export type BoardOptions = { now?: () => number; ttlMs?: number; onEvent?: (e: BoardEvent) => void };

export class Board {
  readonly dir: string;
  private readonly now: () => number;
  private readonly ttl: number;
  onEvent?: (e: BoardEvent) => void; // settable: the run sets it once it has a tracer

  constructor(dir: string, o: BoardOptions = {}) {
    this.dir = dir;
    this.now = o.now ?? Date.now;
    this.ttl = o.ttlMs ?? CLAIM_TTL_MS;
    this.onEvent = o.onEvent;
    fs.mkdirSync(dir, { recursive: true });
  }

  /** The board of a game server, under runtime/games/SERVER. */
  static forServer(root: string, server: string, o: BoardOptions = {}): Board {
    return new Board(path.join(root, 'runtime', 'games', server), o);
  }

  // ----- storage -----

  private withLock<T>(f: (s: State, emit: (e: Omit<BoardEvent, 'at'>) => void) => T): T {
    const lock = path.join(this.dir, 'board.lock');
    const until = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        fs.mkdirSync(lock);
        fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        let stale = false;
        try {
          const pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8'));
          stale = (pid > 0 && !alive(pid)) || Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS;
        } catch { stale = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0) > LOCK_STALE_MS; }
        if (stale) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
        if (Date.now() > until) throw new Error(`board ${this.dir} is locked by another process`);
        sleepSync(5);
      }
    }
    try {
      const file = path.join(this.dir, 'board.json');
      const s: State = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { seq: 0, tasks: [], claims: [], messages: [] };
      const events: BoardEvent[] = [];
      const emit = (e: Omit<BoardEvent, 'at'>) => { events.push({ ...e, at: this.now() } as BoardEvent); };
      const live = s.claims.filter((c) => c.expiresAt === null || c.expiresAt > this.now());
      for (const c of s.claims) if (!live.includes(c)) emit({ kind: 'claim_expired', claim: c.id, owner: c.owner, rect: c.rect });
      s.claims = live;
      const out = f(s, emit);
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(s));
      fs.renameSync(tmp, file);
      if (events.length) fs.appendFileSync(path.join(this.dir, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
      for (const e of events) try { this.onEvent?.(e); } catch { /* telemetry never breaks the board */ }
      return out;
    } finally {
      fs.rmSync(lock, { recursive: true, force: true });
    }
  }

  /** Any board activity by an agent keeps its claims alive. */
  private touch(s: State, agent: string) {
    for (const c of s.claims) if (c.owner === agent && !c.human) c.expiresAt = this.now() + this.ttl;
  }

  // ----- tasks -----

  post(goal: string, by = 'lead'): Task {
    return this.withLock((s, emit) => {
      const t: Task = { id: 't' + ++s.seq, goal, state: 'open', reason: '', by };
      s.tasks.push(t);
      emit({ kind: 'task_posted', task: t.id, goal, agent: by });
      return t;
    });
  }

  claimTask(id: string, agent: string): Res<{ task: Task }> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return { ok: false, reason: `no task ${id}` };
      if (t.state !== 'open') {
        emit({ kind: 'task_conflict', task: id, agent, owner: t.agent });
        return { ok: false, reason: `task ${id} is ${t.state}${t.agent ? ' (' + t.agent + ')' : ''}`, owner: t.agent };
      }
      t.state = 'claimed'; t.agent = agent;
      emit({ kind: 'task_claimed', task: id, agent });
      return { ok: true, task: t };
    });
  }

  /** Marks a task the agent holds done or failed, with a one-line reason. */
  complete(id: string, agent: string, state: 'done' | 'failed', reason: string): Res<{ task: Task }> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return { ok: false, reason: `no task ${id}` };
      if (t.state !== 'claimed' || t.agent !== agent) return { ok: false, reason: `task ${id} is not claimed by ${agent} (it is ${t.state}${t.agent ? ', ' + t.agent : ''})` };
      t.state = state; t.reason = reason.slice(0, 200);
      emit({ kind: 'task_' + state, task: id, agent, reason: t.reason });
      return { ok: true, task: t };
    });
  }

  // ----- area claims -----

  /** Claims a rectangle. Refused when it overlaps a live claim of anyone else (the reason names the owner). */
  claimArea(agent: string, rect: Rect, purpose: string, o: { human?: boolean } = {}): Res<{ claim: Claim }> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const r = rectOf({ x: rect.x1, y: rect.y1 }, { x: rect.x2, y: rect.y2 });
      const hit = s.claims.find((c) => c.owner !== agent && overlaps(c.rect, r));
      if (hit) {
        emit({ kind: 'claim_conflict', agent, rect: r, owner: hit.owner });
        return { ok: false, reason: `overlaps ${fmt(hit.rect)} claimed by ${hit.owner} for "${hit.purpose}"`, owner: hit.owner, rect: hit.rect };
      }
      const c: Claim = { id: 'c' + ++s.seq, rect: r, owner: agent, human: !!o.human, purpose: purpose.slice(0, 80), expiresAt: o.human ? null : this.now() + this.ttl };
      s.claims.push(c);
      emit({ kind: 'claim_area', agent, claim: c.id, rect: r, purpose: c.purpose, human: c.human });
      return { ok: true, claim: c };
    });
  }

  /** Releases a claim or a task the agent holds (a task goes back to open). Nobody releases another's claim. */
  release(agent: string, id: string): Res {
    return this.withLock((s, emit) => {
      const c = s.claims.find((x) => x.id === id);
      if (c) {
        if (c.owner !== agent) return { ok: false, reason: `claim ${id} belongs to ${c.owner}` };
        s.claims = s.claims.filter((x) => x !== c);
        emit({ kind: 'claim_released', agent, claim: id });
        this.touch(s, agent);
        return { ok: true };
      }
      const t = s.tasks.find((x) => x.id === id);
      if (t) {
        if (t.state !== 'claimed' || t.agent !== agent) return { ok: false, reason: `task ${id} is not claimed by ${agent}` };
        t.state = 'open'; t.agent = undefined;
        emit({ kind: 'task_released', agent, task: id });
        return { ok: true };
      }
      return { ok: false, reason: `nothing called ${id}` };
    });
  }

  // ----- messages -----

  message(from: string, to: string, text: string, tick: number | null = null): Msg {
    return this.withLock((s, emit) => {
      this.touch(s, from);
      const m: Msg = { id: ++s.seq, from, to, text: text.slice(0, 500), tick, at: this.now() };
      s.messages.push(m);
      if (s.messages.length > MAX_MESSAGES) s.messages.splice(0, s.messages.length - MAX_MESSAGES);
      emit({ kind: 'message', agent: from, to, text: m.text, tick });
      return m;
    });
  }

  // ----- reading -----

  /** What an agent needs: all live claims, open tasks and its own, messages to it or to all that are newer than `since`. */
  list(agent: string, since = 0): { tasks: Task[]; claims: Claim[]; messages: Msg[] } {
    return this.withLock((s) => {
      this.touch(s, agent);
      return {
        tasks: s.tasks.filter((t) => t.state === 'open' || t.agent === agent),
        claims: s.claims,
        messages: s.messages.filter((m) => m.id > since && m.from !== agent && (m.to === 'all' || m.to === agent)),
      };
    });
  }

  /** Is this position free for the agent to change? Refused when it is inside a live claim of anyone else. A refusal is counted. */
  check(agent: string, p: Pos, action: string, margin = 0): Res<{ owner?: undefined }> {
    return this.withLock((s, emit) => {
      this.touch(s, agent);
      const hit = s.claims.find((c) => c.owner !== agent && contains(c.rect, p, margin));
      if (!hit) return { ok: true };
      emit({ kind: 'violation_refused', agent, action, pos: p, owner: hit.owner, human: hit.human });
      return { ok: false, reason: `refused: (${p.x}, ${p.y}) is inside ${fmt(hit.rect)}, claimed by ${hit.owner}${hit.human ? ' (a human; protected)' : ''} for "${hit.purpose}". Work in your own claimed area or claim another one`, owner: hit.owner };
    });
  }

  /** The events logged so far, optionally of one kind. */
  events(kind?: string): BoardEvent[] {
    const f = path.join(this.dir, 'events.jsonl');
    if (!fs.existsSync(f)) return [];
    const all = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as BoardEvent);
    return kind ? all.filter((e) => e.kind === kind) : all;
  }

  /** Refused tool calls so far (of one agent). */
  violations(agent?: string): number {
    return this.events('violation_refused').filter((e) => !agent || e.agent === agent).length;
  }

  /** Human claims near a rectangle: who to tell in game chat. */
  humansNear(rect: Rect, within: number): Claim[] {
    return this.withLock((s) => s.claims.filter((c) => c.human && gap(c.rect, rect) <= within));
  }

  /** Compact text for the operator prompt: live claims, open and own tasks. Messages are shown separately, quoted. */
  summary(agent: string): string {
    const v = this.list(agent);
    const claims = v.claims.map((c) => `${c.id} ${c.owner}${c.human ? ' [human, protected]' : ''} ${fmt(c.rect)} ${c.purpose}`);
    const tasks = v.tasks.map((t) => `${t.id} [${t.state}${t.agent ? ' ' + t.agent : ''}] ${t.goal.slice(0, 100)}`);
    return `Board. Claims: ${claims.length ? claims.join('; ') : 'none'}. Tasks: ${tasks.length ? tasks.join('; ') : 'none'}.`;
  }
}

// ----- command line: a human or the lead protects an area -----
// node agent/src/board.ts SERVER protect X1 Y1 X2 Y2 OWNER "purpose"    |    SERVER post "goal"    |    SERVER show
if (import.meta.main) {
  const [server, cmd, ...rest] = process.argv.slice(2);
  const root = new URL('../../', import.meta.url).pathname;
  if (!server || !cmd) { console.error('usage: board.ts SERVER (protect X1 Y1 X2 Y2 OWNER [purpose] | post GOAL | show)'); process.exit(2); }
  const b = Board.forServer(root, server);
  if (cmd === 'protect') {
    const [x1, y1, x2, y2] = rest.slice(0, 4).map(Number);
    const r = b.claimArea(rest[4] ?? 'human', rectOf({ x: x1, y: y1 }, { x: x2, y: y2 }), rest[5] ?? 'human build', { human: true });
    console.log(JSON.stringify(r));
  } else if (cmd === 'post') console.log(JSON.stringify(b.post(rest.join(' '))));
  else console.log(JSON.stringify(b.list('operator'), null, 1));
}
