// One agent of alarm-rules.test.ts: the real run (executeRun of run.ts: self-defence, the game's alerts, the board, the fight tool, the
// guarded hands) with a coded player in the place of the model. It does what the lines it reads tell it, no more: fight where it is called,
// one round when told to, else wait at its post. Started by the test as a process of its own; orders and notes go over the IPC channel.
// node agent/test/live/alarm-agent.ts NAME DIR (DIR: board, traces and state of this case)
import '../../../rig/src/live-guard.ts';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { calls, type Message, type Model, type ModelRequest, type ModelResponse } from '../../src/model.ts';
import { connectPlayer, executeRun } from '../../src/run.ts';

type Call = [string, Record<string, unknown>];
type Pos = { x: number; y: number };
const [name = '', dir = ''] = process.argv.slice(2);
const note = (kind: string, more: Record<string, unknown> = {}) => { process.send?.({ kind, at: Date.now(), agent: name, ...more }); };

/** What the test asks for before the alarm: looks at the base, as an agent that built it has made. */
const orders: Call[] = [];
let post: Pos = { x: 0, y: 0 };
/** Where the team has turrets, as one who built them knows. */
let turrets: Pos[] = [];
process.on('message', (m: { do?: Call[]; post?: Pos; turrets?: Pos[]; stop?: true }) => {
  if (m.turrets) turrets = m.turrets;
  if (m.post) post = m.post;
  orders.push(...(m.do ?? []));
  if (m.stop) stop.abort(new Error('SIGTERM'));
});
process.on('disconnect', () => process.exit(1)); // the test has gone
const stop = new AbortController();

const place = (m: RegExpMatchArray): Pos => ({ x: Number(m[1]), y: Number(m[2]) });
/** The text of what came in since the last answer, and the results of its calls. */
function news(messages: Message[]): { text: string; results: Record<string, any>[] } {
  const last = messages.findLastIndex((m) => m.role === 'assistant'), lines: string[] = [], results: Record<string, any>[] = [];
  for (const m of messages.slice(last + 1)) {
    if (typeof m.content === 'string') { if (last >= 0) lines.push(m.content); continue; } // the first one is the goal
    for (const b of m.content as any[]) {
      if (b.type === 'text') lines.push(b.text);
      else if (b.type === 'tool_result') { try { results.push(JSON.parse(b.content)); } catch { results.push({ ok: false, reason: String(b.content) }); } }
    }
  }
  return { text: lines.join('\n'), results };
}

class CodedPlayer implements Model {
  readonly id = 'claude-sonnet-5-5';
  private last: Call | undefined;
  private job: { at: Pos; fight: Pos; again: number } | undefined;
  private round: Call[] = [];
  private away = false;

  async call(req: ModelRequest): Promise<ModelResponse> {
    const { text, results } = news(req.messages);
    if (this.last && results[0]) note('result', { tool: this.last[0], input: this.last[1], result: results[0] });
    if (text) note('heard', { text: text.slice(0, 1500) });
    this.last = this.next(text, results[0] ?? {});
    if (this.last[0] !== 'wait_until') note('does', { tool: this.last[0], input: this.last[1] });
    return calls([this.last]);
  }

  private fight(): Call { this.away = true; return ['fight', { x: this.job!.fight.x, y: this.job!.fight.y, max_seconds: 90 }]; }

  /** One round there: what fell, what is damaged, magazines. */
  private rounds(at: Pos): Call[] {
    const guns = turrets.filter((t) => Math.hypot(t.x - at.x, t.y - at.y) <= 25), [first, ...also] = guns;
    return [['rebuild_losses', { x: at.x, y: at.y, radius: 25, reason: '' }], ['repair_area', { x: at.x, y: at.y, radius: 20 }],
      ...(first ? [['insert_into', { name: 'gun-turret', x: first.x, y: first.y, item: 'firearm-magazine', count: 10, exact: false, also: also.map((t) => `${t.x},${t.y}`), mixed: false, reason: '' }] as Call] : [])];
  }

  private next(text: string, r: Record<string, any>): Call {
    const called = [...text.matchAll(/ATTACK at (-?\d+), (-?\d+): .*/g)].at(-1), over = text.match(/The attack at (-?\d+), (-?\d+) is over(.*)/);
    if (called) {
      const cover = called[0].match(/Nearest loaded turrets you know: \d+ at (-?\d+), (-?\d+).*Call fight there/);
      this.job = { at: place(called), fight: cover ? place(cover) : place(called), again: 0 };
      this.round = [];
      return this.fight();
    }
    if (over) {
      this.job = undefined;
      this.round = /do one round/.test(over[3]!) ? this.rounds(place(over)) : [];
    } else if (this.job && this.last?.[0] === 'fight') {
      const said = `${r.reason ?? ''} ${r.advice ?? ''}`, at = this.job.at;
      if (/call fight again/.test(said) && this.job.again++ < 4) return this.fight();
      if (/turn back to your work/.test(said) || /not walked there/.test(said)) this.job = undefined;
      else if (r.ok || /do one round there/.test(said)) { this.job = undefined; this.round = this.rounds(at); } // "When it is over, do one round there"
      // else: it fell back, turned back hurt or could not go. It stays where it is until a line says more.
    } else if (this.last?.[0] === 'rebuild_losses' && (Number(r.still_open) > 0 || (!r.ok && /call again|Wait at most/.test(String(r.reason)))) && this.again()) this.round.unshift(this.last);
    else if (this.last?.[0] === 'repair_area' && !r.ok && /call again|Wait at most/.test(String(r.reason)) && this.again()) this.round.unshift(this.last);
    const order = orders.shift();
    if (order) return order;
    if (this.waits) { this.waits = false; return ['wait_until', { until: 'seconds', what: '', where: '', count: 0, max_seconds: 8 }]; }
    const next = this.round.shift();
    if (next) return next;
    this.tries = 0;
    if (this.away && !this.job) { this.away = false; return ['walk_to', { x: post.x, y: post.y, tolerance: 3 }]; }
    return ['wait_until', { until: 'seconds', what: '', where: '', count: 0, max_seconds: 5 }];
  }
  private tries = 0;
  private waits = false;
  /** Told to call again: after a wait, a few times. */
  private again(): boolean { this.waits = this.tries++ < 5; return this.waits; }
}

const board = new Board(path.join(dir, 'board'));
const goal = 'Stay at your post. Answer what calls you.';
note('starts');
executeRun({ agent: name, goal, model: 'claude-sonnet-5-5', capUsdPerHour: 1000, maxSteps: 100_000 }, {
  model: new CodedPlayer(), run: 'alarm', board, agentNames: (process.env.FSWARM_ALARM_CLIENTS ?? 'alg1,alg2').split(','), signal: stop.signal,
  tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, `${name}-spend.json`), lockFile: path.join(dir, `${name}.lock`), agentDir: path.join(dir, name),
  connect: () => connectPlayer(name),
}).then((lines) => { note('ended', { lines }); }, (e) => { note('failed', { error: String((e as Error).stack ?? e) }); }).finally(() => setTimeout(() => process.exit(0), 200));
