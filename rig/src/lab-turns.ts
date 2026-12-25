// Turns for lab games: at most LAB_SERVERS servers that swarm play did not make run at once on this machine, and none starts while a
// swarm land or swarm play candidate runs its checks. Who runs is read from the process list at every look, so nothing a killed process
// leaves behind holds anybody up. A play session's server never waits, is never counted and never named.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { lockDir, takeLock } from './lock.ts';
import { BIN, readJson, serverDir } from './paths.ts';
import { sleep } from './proc.ts';

const MINUTE = 60_000;
export const LAB_SERVERS = 2;
export const TURN_MS = 15 * MINUTE;
/** A lab server without a client for this long is named to whoever starts the next one. */
export const IDLE_MS = 20 * MINUTE;
const POLL_MS = 3000;
/** A waiting start shows itself at every look; one that was silent for this long (stopped, hung) is passed over. */
const SILENT_MS = 30_000;

export type Proc = { pid: number; ppid: number; ageMs: number; command: string };

/** The rows of ps -o pid=,ppid=,etime=,command= (etime is [[days-]hours:]minutes:seconds). */
export function parsePs(out: string): Proc[] {
  return out.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(line);
    if (!m) return [];
    const [d, h, min, s] = m.slice(3, 7).map((x) => Number(x ?? 0));
    return [{ pid: Number(m[1]), ppid: Number(m[2]), ageMs: (((d * 24 + h) * 60 + min) * 60 + s) * 1000, command: m[7] }];
  });
}

export async function processes(): Promise<Proc[]> {
  const { stdout } = await promisify(execFile)('ps', ['-axww', '-o', 'pid=,ppid=,etime=,command='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 64 << 20 });
  return parsePs(stdout);
}

/** The server directory was made by swarm play, whatever became of the session: its supervisor may have crashed while the owner's game goes on. */
export const isPlayServer = (dir: string): boolean => fs.existsSync(path.join(dir, 'play-session.json'));

export type LabServer = { name: string; dir: string; pid: number; port: number; ageMs: number };
/** The running servers that are no play session's. The directory is that of the command line. */
export function labServers(procs: Proc[], isPlay: (dir: string) => boolean = isPlayServer): LabServer[] {
  return procs.flatMap((p) => {
    if (!p.command.startsWith(BIN + ' ')) return [];
    const m = / -c (\/.*\/([^/]+))\/config\/config\.ini --start-server-load-latest .*--port (\d+)/.exec(p.command);
    return m && !isPlay(m[1]) ? [{ name: m[2], dir: m[1], pid: p.pid, port: Number(m[3]), ageMs: p.ageMs }] : [];
  });
}

/** The run a process belongs to: the topmost of the unbroken line of node processes above it (a test file, its runner), itself at least. A shell
 *  ends the line, so two builders of one session are two runs. */
export function runOf(procs: Proc[], pid: number): Proc | undefined {
  let top: Proc | undefined;
  for (let p = procs.find((x) => x.pid === pid); p && (!top || /^\S*node(?: |$)/.test(p.command)); p = procs.find((x) => x.pid === top!.ppid)) top = p;
  return top;
}

export type Heavy = { what: string; pid: number; ageMs: number };
/** Landings and candidates whose checks run now: the command's process lives and has a type check or npm test as a child (one that only
 *  queues, or does git work, has none). */
export function heavyRuns(procs: Proc[]): Heavy[] {
  return procs.flatMap((p) => {
    const what = /^\S*node \S*rig\/src\/cli\.ts (land|play candidate)(?: |$)/.exec(p.command)?.[1];
    const check = what && procs.find((c) => c.ppid === p.pid && /\bnpm\b.*\btest\b|\btsc\b/.test(c.command));
    return check ? [{ what: `swarm ${what}`, pid: p.pid, ageMs: check.ageMs }] : [];
  });
}

/** How long a lab server has had no client: since the last one left, else since its start; 0 while one is in the game or on its way.
 *  log is its server.out, which holds every run since the server was created. */
export function idleMs(s: LabServer, procs: Proc[], log: string, now: number): number {
  if (procs.some((p) => p.command.startsWith(BIN + ' ') && p.command.includes(`--mp-connect 127.0.0.1:${s.port} `))) return 0;
  const run = log.slice(Math.max(0, log.lastIndexOf('; Factorio ')));
  const inGame = new Set<string>();
  let since = now - s.ageMs;
  for (const m of run.matchAll(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) \[(JOIN|LEAVE)\] (.*) (?:joined|left) the game/gm)) {
    if (m[3] === 'JOIN') inGame.add(m[4]);
    else { inGame.delete(m[4]); since = Date.parse(`${m[1]}T${m[2]}`); }
  }
  return inGame.size ? 0 : Math.max(0, now - since);
}

const span = (ms: number): string => { const m = Math.floor(ms / MINUTE); return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** The queue: a file TIME-PID-SERVER for each waiting start, touched at every look. The live ones that came before mine, oldest first; the files of dead and silent ones are removed. */
function ahead(dir: string, mine: string): string[] {
  fs.mkdirSync(dir, { recursive: true });
  return fs.readdirSync(dir).sort().filter((f) => {
    const file = path.join(dir, f);
    let age = Infinity;
    try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { return false; } // got its turn just now
    if (alive(Number(f.split('-')[1])) && age < SILENT_MS) return f < mine;
    fs.rmSync(file, { force: true });
    return false;
  }).map((f) => f.split('-').slice(2).join('-'));
}

export type TurnIo = {
  procs(): Promise<Proc[]>; isPlay(dir: string): boolean; pid: number;
  /** The run (runOf) that started the server in dir. */ holder(dir: string): number | undefined; serverLog(name: string): string;
  lock(): Promise<() => void>; queue: string; now(): number; sleep(ms: number): Promise<void>; say(line: string): void;
};
const realIo: TurnIo = {
  procs: processes,
  isPlay: isPlayServer, pid: process.pid,
  holder: (dir) => readJson<{ holder?: number }>(path.join(dir, 'server.json'))?.holder,
  serverLog: (name) => { try { return fs.readFileSync(path.join(serverDir(name), 'server.out'), 'utf8'); } catch { return ''; } },
  lock: () => takeLock(lockDir('lab', 'start'), { what: 'the start of another lab server', timeoutMs: MINUTE }),
  queue: path.join(path.dirname(lockDir('lab', 'start')), 'lab-queue'), now: Date.now, sleep, say: (l) => console.error(l),
};

/** No turn came within the limit: the machine is full, not a fault of the lab. */
export class NoTurnError extends Error {}

let starting: Promise<unknown> = Promise.resolve();

/** Runs start (which must have started the server's process when it returns) as soon as the server name may run, and says in one line for whom it waits. Look and
 *  start are one step under a lock that is held only for that moment, so two starts never both take the last place.
 *  A run that holds one server gets its second beside the full number and before the queue, one such at a time: two runs that each hold one
 *  and want another would else wait for each other. start gets the pid of its run, to be kept with the server. */
export async function labTurn<T>(name: string, start: (holder?: number) => T, io: Partial<TurnIo> = {}): Promise<T> {
  const d: TurnIo = { ...realIo, ...io };
  if (d.isPlay(serverDir(name))) return start();
  const began = d.now(), end = began + TURN_MS;
  const ticket = `${String(began).padStart(15, '0')}-${process.pid}-${name}`;
  let said = '';
  try { for (;;) {
    const look = async (): Promise<{ value: T } | { why: string; key: string; idle: string }> => {
      let release: () => void;
      try { release = await d.lock(); } catch (e) { return { why: (e as Error).message, key: 'lock', idle: '' }; }
      try {
        let procs: Proc[];
        try { procs = await d.procs(); } catch (e) { return { why: `the process list could not be read (${(e as Error).message.split('\n')[0]})`, key: 'ps', idle: '' }; }
        const labs = labServers(procs, d.isPlay), heavy = heavyRuns(procs);
        const run = runOf(procs, d.pid);
        const held = labs.filter((s) => run && d.holder(s.dir) === run.pid && run.ageMs >= s.ageMs); // a younger run only has the pid of the one that started it
        const second = held.length === 1 && labs.length <= LAB_SERVERS;
        const idle = labs.map((s) => ({ s, ms: idleMs(s, procs, d.serverLog(s.name), d.now()) })).filter((x) => x.ms >= IDLE_MS)
          .map(({ s, ms }) => `; ${s.name} (up ${span(s.ageMs)}) has had no client for ${span(ms)}: ask its owner`).join('');
        const before = ahead(d.queue, ticket);
        const full = !second && labs.length >= LAB_SERVERS ? labs : [], queued = !second && !full.length && labs.length + before.length >= LAB_SERVERS ? before : [];
        if (!full.length && !queued.length && !heavy.length) {
          if (said) d.say(`lab server ${name}: its turn after ${span(d.now() - began)}`);
          else if (idle) d.say(`lab server ${name} starts${idle}`);
          return { value: start(run?.pid) };
        }
        fs.writeFileSync(path.join(d.queue, ticket), '');
        const why = [
          ...heavy.map((h) => `the checks of ${h.what} (pid ${h.pid}, ${span(h.ageMs)})`),
          ...(full.length ? [`one of ${full.length} running lab servers to end (at most ${LAB_SERVERS} at once): ${full.map((s) => `${s.name} (${span(s.ageMs)})`).join(', ')}`] : []),
          ...(queued.length ? [`the starts that came before it: ${queued.join(', ')}`] : []),
        ].join(' and ');
        return { why, key: [...[...heavy, ...full].map((x) => x.pid), ...queued].join(), idle };
      } finally { release(); }
    };
    const turn = starting.then(look); // tasks of one process share the lock, so they queue here
    starting = turn.catch(() => {});
    const r = await turn;
    if ('value' in r) return r.value;
    const waited = d.now() - began;
    if (d.now() >= end) throw new NoTurnError(`lab server ${name} not started: it waited ${span(waited)} for ${r.why}. Try again later${r.idle}`);
    if (r.key !== said) {
      said = r.key;
      d.say(`lab server ${name} waits for ${r.why}; waited ${span(waited)} of at most ${span(TURN_MS)}${r.idle}`);
    }
    await d.sleep(Math.min(POLL_MS, end - d.now()));
  } } finally { fs.rmSync(path.join(d.queue, ticket), { force: true }); }
}
