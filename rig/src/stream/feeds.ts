// What the stream tool learns about the games it shows: which window each feed is, whether the owner's own game runs, and
// the one status line per agent. Read-only: bridge pings, ps, the play session file and the agents' trace tails.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { RUNTIME } from '../paths.ts';
import { bridgeRequest, clientRunning, listClients, type ClientInfo } from '../client.ts';
import { currentGoal, readSession, sessionAlive, type Session } from '../play.ts';

export type WindowItem = { name: string; value: number };

export type ClientWindow = { agent: string; running: boolean; profile?: string; window: number };

/** One agent client: is it running, in which profile, and the number of its window (the id OBS lists), 0 when none. */
export async function clientWindow(info: ClientInfo): Promise<ClientWindow> {
  const running = clientRunning(info);
  if (!running) return { agent: info.agent, running, profile: info.profile, window: 0 };
  try {
    const r = await bridgeRequest(info.agent, { op: 'ping' }, 800);
    const w = (r.ns_windows as { number?: number }[] | undefined)?.[0]?.number;
    return { agent: info.agent, running, profile: info.profile, window: Number.isInteger(w) ? w! : 0 };
  } catch { return { agent: info.agent, running, profile: info.profile, window: 0 }; }
}

export const allClientWindows = (): Promise<ClientWindow[]> => Promise.all(listClients().map(clientWindow));

/** The windows OBS can capture right now, as the screen capture source lists them: "[App] title" with the window id. */
export const capturable = (items: WindowItem[]): Set<number> => new Set(items.filter((i) => i.value > 0).map((i) => i.value));

/** The owner's own game window: a Factorio window OBS lists that is none of our clients' windows. 0 when there is none. */
export function ownerWindow(items: WindowItem[], ourWindows: Set<number>): number {
  return items.find((i) => i.value > 0 && /^\[Factorio/i.test(i.name) && !ourWindows.has(i.value))?.value ?? 0;
}

/** True when `ps` lists a Factorio game process whose executable is outside this repository's runtime folder (the owner's Steam copy). */
export function ownerGameRunning(psText: string, runtimeDir: string = RUNTIME): boolean {
  return psText.split('\n').some((l) => {
    const m = /^\s*\d+\s+(.*)$/.exec(l);
    if (!m) return false;
    const exe = m[1].split(' --')[0];
    return /\/Factorio\.app\/Contents\/MacOS\/factorio\b|\/factorio\.app\/Contents\/MacOS\/factorio\b/i.test(exe) && !exe.startsWith(runtimeDir + path.sep);
  });
}

export const psList = (): Promise<string> => new Promise((r) => execFile('ps', ['-axww', '-o', 'pid=,command='], { timeout: 3000, maxBuffer: 16 << 20 }, (_e, out) => r(out ?? '')));

export type PlaySession = { session?: Session; agents: string[]; alive: boolean };

/** The agents of a play session that is still running; none when the file is missing or the session ended. */
export function playAgents(name: string | null): PlaySession {
  if (!name) return { agents: [], alive: false };
  const s = readSession(name);
  if (!s || s.ended) return { session: s, agents: [], alive: false };
  return { session: s, agents: s.agents.map((a) => a.name), alive: sessionAlive(s) };
}

/** The status line of an agent's tile: its state and its goal now, short. */
export function agentLine(s: Session | undefined, agent: string, goal: string | undefined, now = Date.now()): string {
  const a = s?.agents.find((x) => x.name === agent);
  const state = !a ? 'not in a session' : a.state === 'stopped' ? 'stopped' : a.state === 'exited' ? 'stopped' : s?.paused ? 'paused' : a.state === 'starting' ? 'starting' : 'playing';
  void now;
  const g = (goal ?? '').replace(/\s+/g, ' ').trim();
  return g ? `${state}: ${g.length > 70 ? g.slice(0, 69) + '…' : g}` : state;
}

/** What the agent is doing according to the why strip (obs/why-model.ts writes now.json); undefined when that is older than 4 minutes. */
export function doingNow(agent: string, now = Date.now(), file = path.join(streamDir(), 'now.json')): string | undefined {
  return nowOf(agent, now, file)?.doing;
}

/** Where the agent is and its role ("Nauvis · fighter"), from the same file; '' when that is not known. */
export function whereNow(agent: string, now = Date.now(), file = path.join(streamDir(), 'now.json')): string {
  const a = nowOf(agent, now, file);
  return [a?.place, a?.role].filter(Boolean).join(' · ');
}

/** Why the agent does that, from the same file; '' when that is not known. */
export function whyNow(agent: string, now = Date.now(), file = path.join(streamDir(), 'now.json')): string {
  return nowOf(agent, now, file)?.why ?? '';
}

type NowLine = { place?: string; role?: string; doing: string; why?: string; at: number };
function nowOf(agent: string, now: number, file: string): NowLine | undefined {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { at: number; agents: Record<string, NowLine> };
    const a = j.agents[agent];
    return a && now - j.at < 4 * 60_000 && now - a.at < 4 * 60_000 ? a : undefined;
  } catch { return undefined; }
}

/** Goal text of an agent with a cache by trace mtime is left to the caller; this reads the tail of its newest model log. */
export function goalOf(agent: string, sinceMs: number): string | undefined {
  const doing = doingNow(agent);
  if (doing) return doing;
  try { return currentGoal(agent, sinceMs); } catch { return undefined; }
}

export const streamDir = (): string => path.join(RUNTIME, 'stream');
export const layoutFile = (): string => path.join(streamDir(), 'layout.json');
export const controlFile = (): string => path.join(streamDir(), 'control.json');
export const ensureDir = (d: string): void => { fs.mkdirSync(d, { recursive: true }); };
