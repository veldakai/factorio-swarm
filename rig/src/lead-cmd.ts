// The lead engineer's commands on a running play session: swarm play order, orders, unorder and candidate.
import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../../agent/src/board.ts';
import { buildCandidate, candidateLines, sessionTree } from './candidate.ts';
import { run } from './land.ts';
import { lockDir, takeLock } from './lock.ts';
import { allItems, readMatrix } from './matrix.ts';
import { LEAD, orderLines, postOrders } from './orders.ts';
import { MAIN_ROOT, writeJson } from './paths.ts';
import { readSession, sessionDir, type Session } from './play.ts';
import { parseArgs, flag } from './proc.ts';

const USAGE = `usage: swarm play order [--name play] AGENT TEXT [TEXT ...] [--add] | order [--name play] --draw TEXT [TEXT ...]
       swarm play orders [--name play] | unorder [--name play] ID
       swarm play candidate [--name play] [--without ITEM ...]`;

export const candidatePath = (name: string): string => path.join(sessionDir(name), 'candidate.json');

/** The worktree the session runs from. */
export function treeOf(s: Session): string {
  const ps = run('ps', ['-ww', '-o', 'command=', '-p', String(s.supervisor)], MAIN_ROOT);
  return sessionTree(s.root, ps.ok ? ps.out : undefined);
}

export async function leadCommand(sub: 'order' | 'orders' | 'unorder' | 'candidate', rest: string[]): Promise<void> {
  // --without takes every item named after it, so it is taken out before the flags are read
  const without: string[] = [], argv: string[] = [];
  for (let i = 0, taking = false; i < rest.length; i++) {
    if (sub === 'candidate' && rest[i] === '--without') { taking = true; continue; }
    if (rest[i].startsWith('--')) taking = false;
    (taking ? without : argv).push(rest[i]);
  }
  const a = parseArgs(argv, ['add', 'draw']);
  const known = sub === 'order' ? ['name', 'add', 'draw'] : ['name'];
  const odd = Object.keys(a.flags).find((f) => !known.includes(f));
  if (odd) throw new Error(`unknown option --${odd}\n${USAGE}`);
  const name = flag(a, 'name') ?? 'play';
  const s = readSession(name);
  if (!s) throw new Error(`no play session named ${name}`);

  if (sub === 'candidate') {
    if (a.pos.length) throw new Error(USAGE);
    const running = run('git', ['rev-parse', 'HEAD'], treeOf(s));
    if (!running.ok) throw new Error(`cannot read the running state: ${running.out}`);
    const tree = path.join(MAIN_ROOT, '.claude/worktrees', `candidate-${name}`);
    if (fs.existsSync(tree) && fs.realpathSync(treeOf(s)) === fs.realpathSync(tree)) throw new Error(`the session runs from ${tree}, which candidate would replace`);
    const release = await takeLock(lockDir('candidate', name), { what: 'another swarm play candidate', timeoutMs: 1000 });
    try {
      const c = buildCandidate({ main: MAIN_ROOT, tree, running: running.out, items: allItems(readMatrix()).map((l) => l.item), without, log: (l) => console.log(l) });
      fs.mkdirSync(sessionDir(name), { recursive: true });
      writeJson(candidatePath(name), { hash: c.hash, running: c.running, main: c.main, at: new Date().toISOString() });
      candidateLines(c, name).forEach((l) => console.log(l));
    } finally { release(); }
    return;
  }

  const board = Board.forServer(MAIN_ROOT, s.server.name);
  if (sub === 'orders') {
    if (a.pos.length) throw new Error(USAGE);
    const lines = orderLines(board.read(), Date.now());
    console.log(lines.length ? lines.join('\n') : 'no open orders');
  } else if (sub === 'unorder') {
    if (a.pos.length !== 1) throw new Error(USAGE);
    const r = await board.removePlan(LEAD, a.pos[0]);
    if (!r.ok) throw new Error(r.reason);
    console.log(`removed ${r.removed}`);
  } else {
    const draw = a.flags.draw === true;
    const [agent, ...texts] = draw ? [undefined, ...a.pos] : a.pos;
    if (!texts.length || (draw && a.flags.add === true)) throw new Error(USAGE);
    if (agent !== undefined && !s.agents.some((x) => x.name === agent)) throw new Error(`no agent ${agent} in session ${name} (${s.agents.map((x) => x.name).join(', ')}); nothing was changed`);
    (await postOrders(board, agent, texts as string[], a.flags.add === true)).forEach((l) => console.log(l));
  }
}
