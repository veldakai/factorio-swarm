// How fast the board is with several processes at it: node agent/test/sim/board-bench.ts BOARD.json [board.ts] [--seconds 10] [--procs 4]
// [--pause 0]. It copies the file into a temporary folder and starts the processes. The mix of calls is what the four agents of a real
// game did on 25 Dec 2026, reckoned from which fields each write of the file changed in 45 s. With --pause each of four loops in a
// process rests that many ms on average between two calls; without it a process asks again at once. Prints one line of JSON.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Board } from '../../src/board.ts';

const NAMES = ['mira', 'otto', 'kit', 'juno', 'pax', 'lena', 'ivo', 'tess'];
const q = (a: number[], p: number) => +(a[Math.min(a.length - 1, Math.floor(a.length * p))] ?? 0).toFixed(1);

/** Calls in 100, by what they do. */
const MIX: [number, (b: Board, me: string, n: number) => Promise<unknown>][] = [
  [18, (b, me, n) => b.check(me, [{ x1: n % 90, y1: 500, x2: n % 90, y2: 500 }], 'place_entity')],
  [12, (b, me) => b.allTasks(me)],
  [10, (b, me) => b.list(me, 1e9)],
  [10, (b, me) => b.losses(me, (book) => book.list.filter((l) => !l.done), { read: true })],
  [3, (b, me) => b.losses(me, (book) => { book.hot = [...book.hot, { x: 1, y: 1, at: book.now }].slice(-100); })],
  [20, (b, me, n) => b.standing(me, { x: n % 50, y: 3, alive: true, armed: true })],
  [6, (b, me, n) => b.attackLook(me, [], { x: n % 50, y: 3, alive: true, armed: true })],
  [4, (b, me, n) => b.turretLooks(me, [{ x: 7000 + (n % 5), y: 0, ammo: 10, tick: n } as never])],
  [2, (b, me, n) => b.claimFuel(me, ['bench ' + (n % 7)], 1000)],
  [1, (b, me, n) => b.message(me, 'all', 'line ' + n)],
  [3, (b, me) => b.myClaims(me)],
  [3, (b, me) => b.turretHolder(me)],
  [2, (b) => b.awayAgents()],
  [2, (b) => b.plans()],
  [2, (b) => b.freshVerdicts()],
  [2, (b) => b.boilerLooks(1e9)],
];

async function worker(dir: string, boardTs: string, me: string, seconds: number, pause: number) {
  // both versions take the lock with mkdir and give it back with rm: what they do between is the time under it
  const waits: number[] = [], holds: number[] = [], calls: number[] = [], lock = path.join(dir, 'board.lock');
  let asked = 0, got = 0, failed = 0;
  const mkdir = fs.mkdirSync, rm = fs.rmSync;
  fs.mkdirSync = ((p: string, o?: never) => {
    if (p !== lock) return mkdir(p, o);
    asked ||= performance.now();
    mkdir(p, o);
    got = performance.now(); waits.push(got - asked); asked = 0;
  }) as typeof fs.mkdirSync;
  fs.rmSync = ((p: string, o?: never) => { rm(p, o); if (p === lock) holds.push(performance.now() - got); }) as typeof fs.rmSync;
  const { Board: Made } = await import(boardTs) as { Board: typeof Board };
  const board = new Made(dir), wheel = MIX.flatMap(([n, f]) => Array.from({ length: n }, () => f));
  let n = 0;
  const end = Date.now() + seconds * 1000;
  const loop = async () => {
    while (Date.now() < end) {
      const f = wheel[Math.floor(Math.random() * wheel.length)]!, from = performance.now();
      await f(board, me, n++).catch(() => { failed++; });
      calls.push(performance.now() - from);
      await new Promise((r) => (pause ? setTimeout(r, pause * 2 * Math.random()) : setImmediate(r)));
    }
  };
  await Promise.all(Array.from({ length: pause ? 4 : 1 }, loop));
  fs.writeFileSync(path.join(dir, `bench-${me}.out`), JSON.stringify({ waits, holds, calls, failed }));
}

const [file, ...more] = process.argv.slice(2), opt = (name: string, or: number) => { const i = more.indexOf('--' + name); return i < 0 ? or : Number(more[i + 1]); };
if (file === 'worker') await worker(more[0]!, more[1]!, more[2]!, Number(more[3]), Number(more[4]));
else if (file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-bench-')), boardTs = path.resolve(more[0]?.endsWith('.ts') ? more[0] : path.join(import.meta.dirname, '../../src/board.ts'));
  const seconds = opt('seconds', 10), names = NAMES.slice(0, opt('procs', 4));
  fs.copyFileSync(file, path.join(dir, 'board.json'));
  try {
    const codes = await Promise.all(names.map((n) => new Promise<number | null>((done) => {
      spawn(process.execPath, [import.meta.filename, 'worker', dir, boardTs, n, String(seconds), String(opt('pause', 0))], { stdio: 'inherit', timeout: (seconds + 60) * 1000 }).on('exit', done);
    })));
    if (codes.some((c) => c !== 0)) throw new Error('a process of the bench failed: ' + codes.join(', '));
    const all = names.map((n) => JSON.parse(fs.readFileSync(path.join(dir, `bench-${n}.out`), 'utf8')) as { waits: number[]; holds: number[]; calls: number[]; failed: number });
    const list = (k: 'waits' | 'holds' | 'calls') => all.flatMap((a) => a[k]).sort((a, b) => a - b);
    const calls = list('calls'), holds = list('holds'), waits = list('waits'), sum = holds.reduce((a, b) => a + b, 0), of = (l: number[]) => ({ p50: q(l, 0.5), p95: q(l, 0.95), max: q(l, 1) });
    console.log(JSON.stringify({
      calls_per_s: +(calls.length / seconds).toFixed(1), failed: all.reduce((n, a) => n + a.failed, 0), locked: +(holds.length / calls.length).toFixed(2), lock_share: +(sum / seconds / 1000).toFixed(2),
      under_lock_ms: of(holds), wait_ms: of(waits), call_ms: of(calls), bytes: fs.statSync(path.join(dir, 'board.json')).size,
    }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
