// Which game processes give way when the machine is busy: every server and client that no running play session (swarm play) owns.
// Several lab games at high speed once took the machine to a load of 45 beside the owner's game.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RUNTIME, readJson } from './paths.ts';
import { isRunning } from './proc.ts';

/** Unix niceness of a lab game: it takes what the owner's game and desktop leave. */
export const LAB_NICE = 10;

export type Play = { name: string; server?: { port?: number } };
export type Game = { server: string } | { port: number };

/** 0 for the server of a running play session and the clients on its port, else LAB_NICE. */
export function niceFor(game: Game, plays: Play[]): number {
  return plays.some((p) => ('server' in game ? p.name === game.server : p.server?.port === game.port)) ? 0 : LAB_NICE;
}

/** The play sessions whose supervisor runs. */
export function runningPlays(root = path.join(RUNTIME, 'play'), running: typeof isRunning = isRunning): Play[] {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).flatMap((n) => {
    const s = readJson<Play & { supervisor?: number }>(path.join(root, n, 'session.json'));
    return s && running(s.supervisor, 'play') ? [{ name: s.name, server: s.server }] : [];
  });
}

/** True when this process is the supervisor of play session name: the server it starts is the played game. Needs no ps, which can fail on a busy machine. */
export function startsPlay(name: string, root = path.join(RUNTIME, 'play')): boolean {
  return readJson<{ supervisor?: number }>(path.join(root, name, 'session.json'))?.supervisor === process.pid;
}

/** Lowers a game's priority when it is a lab game. A failure costs only the courtesy, never the start. */
export function giveWay(pid: number, game: Game): void {
  try {
    const nice = niceFor(game, runningPlays());
    if (nice) os.setPriority(pid, nice);
  } catch { /* the process is gone, or the session file is being written */ }
}
