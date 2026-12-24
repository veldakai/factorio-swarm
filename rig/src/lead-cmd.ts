// The lead engineer's commands on a running play session: swarm play order, orders, unorder, zone, role and candidate.
import fs from 'node:fs';
import path from 'node:path';
import { Board, rectOf, type Rect } from '../../agent/src/board.ts';
import { parseZone, zoneText } from '../../agent/src/zones.ts';
import { buildCandidate, candidateLines, recordCandidate, sessionTree } from './candidate.ts';
import { run } from './land.ts';
import { lockDir, takeLock } from './lock.ts';
import { allItems, readMatrix } from './matrix.ts';
import { LEAD, orderLines, postOrders } from './orders.ts';
import { MAIN_ROOT } from './paths.ts';
import { readSession, sessionDir, type Session } from './play.ts';
import { parseArgs, flag } from './proc.ts';

const USAGE = `usage: swarm play order [--name play] AGENT TEXT [TEXT ...] [--add] [--alarms "X1,Y1,X2,Y2[;X1,Y1,X2,Y2]"] | order [--name play] --draw TEXT [TEXT ...]
       swarm play orders [--name play] | unorder [--name play] ID
       swarm play zone [--name play] [on | off | AGENT "x -150..-40, y > 100" | AGENT off]  (nothing: show the switch and the zones)
       swarm play role [--name play] [AGENT combat|off]  (nothing: show who holds the combat role)
       swarm play candidate [--name play] [--without ITEM ...] [--allow BRANCH ...]
An order TEXT holds up to 900 characters and may have line breaks; lists show its first line.
An order TEXT that begins with URGENT keeps its agent from attacks more than 40 tiles away (6 minutes at most).
--alarms: while the agent has one of these orders to do, alarms call it only to places in these areas; elsewhere only when something fell there and
no other agent is free. It ends with the order. Zones are off until zone on: then each agent of a wide base answers the alarms of its own area.`;

export const candidatePath = (name: string): string => path.join(sessionDir(name), 'candidate.json');

/** One line per agent with a zone (swarm play zone, swarm play status). */
export const zoneLines = (board: Board): string[] => board.zones().map((z) => `${z.agent}: ${zoneText(z.rect)} (${z.set ? 'set' : 'computed'})`);

/** Who holds the combat role, and what its loop does (swarm play role, swarm play status). */
export function roleLines(board: Board): string[] {
  const c = board.combat();
  if (!c) return [];
  return [`${c.by}: combat, ${c.phase}${c.target ? ` ${Math.round(c.target.x)}, ${Math.round(c.target.y)}` : ''}${board.combatAside(c.by) ? '' : ' (nobody else plays: it keeps the work at home)'}`];
}

/** swarm play role: gives the combat role to one agent or takes it back; returns the lines to show. `AGENT off` also for a holder that has left the session. */
export async function roleCommand(board: Board, session: { name: string; agents: string[] }, [agent, word, ...more]: string[]): Promise<string[]> {
  if (agent !== undefined) {
    if ((word !== 'combat' && word !== 'off') || more.length) throw new Error(`not a role: "${[word, ...more].join(' ').trim()}" (combat or off); nothing was changed\n${USAGE}`);
    const holder = board.combat()?.by;
    if (!session.agents.includes(agent) && !(word === 'off' && holder === agent)) throw new Error(`no agent ${agent} in session ${session.name} (${session.agents.join(', ')}); nothing was changed`);
    if (word === 'off' && holder !== agent) throw new Error(`${agent} does not hold the combat role (${holder ?? 'nobody'} does); nothing was changed`);
    await board.setCombat(word === 'off' ? null : agent);
  }
  const lines = roleLines(board);
  return lines.length ? lines : ['combat role: nobody'];
}

/** "X1,Y1,X2,Y2;X1,Y1,X2,Y2" of --alarms. */
export function parseAreas(text: string): Rect[] {
  return text.split(';').map((t) => {
    const n = t.split(',').map((x) => (/^\s*-?\d+(\.\d+)?\s*$/.test(x) ? Number(x) : NaN));
    if (n.length !== 4 || n.some(Number.isNaN)) throw new Error(`--alarms takes X1,Y1,X2,Y2, several separated by ;, not "${text}"; nothing was changed`);
    return rectOf({ x: n[0]!, y: n[1]! }, { x: n[2]!, y: n[3]! });
  });
}

/** swarm play zone: the switch, or an agent's area set or taken back (only while zones are on); returns the lines to show. `AGENT off` also for an agent that has left the session. */
export async function zoneCommand(board: Board, session: { name: string; agents: string[] }, [agent, ...words]: string[]): Promise<string[]> {
  const text = words.join(' ');
  if ((agent === 'on' || agent === 'off') && !words.length) await board.switchZones(agent === 'on');
  else if (agent !== undefined) {
    if (!board.zonesOn()) throw new Error('zones are off, so no agent has one; nothing was changed. Switch them on first: swarm play zone on');
    const off = text === 'off', rect = off ? undefined : parseZone(text);
    if (!rect && !off) throw new Error(`not a zone: "${text}"; nothing was changed\n${USAGE}`);
    if (!session.agents.includes(agent) && !(off && board.zones().some((z) => z.set && z.agent === agent))) {
      throw new Error(`no agent ${agent} in session ${session.name} (${session.agents.join(', ')})${off ? ' and no set zone of that name' : ''}; nothing was changed`);
    }
    await board.setZone(agent, rect);
  }
  const on = board.zonesOn(), lines = zoneLines(board);
  return [`zones: ${on ? 'on' : 'off'}${lines.length ? '' : on ? ' (none now: every agent answers everywhere)' : ' (every agent answers everywhere)'}`, ...lines];
}

/** The worktree the session runs from. */
export function treeOf(s: Session): string {
  const ps = run('ps', ['-ww', '-o', 'command=', '-p', String(s.supervisor)], MAIN_ROOT);
  return sessionTree(s.root, ps.ok ? ps.out : undefined);
}

export async function leadCommand(sub: 'order' | 'orders' | 'unorder' | 'zone' | 'role' | 'candidate', rest: string[]): Promise<void> {
  // --without and --allow take every name after them, so they are taken out before the flags are read
  const without: string[] = [], allow: string[] = [], argv: string[] = [];
  let taking: string[] | undefined;
  for (const x of rest) {
    if (sub === 'candidate' && (x === '--without' || x === '--allow')) { taking = x === '--allow' ? allow : without; continue; }
    if (x.startsWith('--')) taking = undefined;
    (taking ?? argv).push(x);
  }
  const a = parseArgs(argv, ['add', 'draw']);
  const known = sub === 'order' ? ['name', 'add', 'draw', 'alarms'] : ['name'];
  const odd = Object.keys(a.flags).find((f) => !known.includes(f));
  if (odd) throw new Error(`unknown option --${odd}\n${USAGE}`);
  const name = flag(a, 'name') ?? 'play';
  const s = readSession(name);
  if (!s) throw new Error(`no play session named ${name}`);

  if (sub === 'candidate') {
    if (a.pos.length) throw new Error(USAGE);
    const tree = path.join(MAIN_ROOT, '.claude/worktrees', `candidate-${name}`);
    if (fs.existsSync(tree) && fs.realpathSync(treeOf(s)) === fs.realpathSync(tree)) throw new Error(`the session runs from ${tree}, which candidate would replace`);
    const release = await takeLock(lockDir('candidate', name), { what: 'another swarm play candidate', timeoutMs: 1000 });
    try {
      const c = recordCandidate(candidatePath(name), () => {
        const running = run('git', ['rev-parse', 'HEAD'], treeOf(s));
        if (!running.ok) throw new Error(`cannot read the running state: ${running.out}`);
        return buildCandidate({ main: MAIN_ROOT, tree, running: running.out, items: allItems(readMatrix()).map((l) => l.item), without, allow, log: (l) => console.log(l) });
      });
      candidateLines(c, name).forEach((l) => console.log(l));
    } finally { release(); }
    return;
  }

  const board = Board.forServer(MAIN_ROOT, s.server.name);
  if (sub === 'orders') {
    if (a.pos.length) throw new Error(USAGE);
    const lines = orderLines(board.read(), Date.now());
    console.log(lines.length ? lines.join('\n') : 'no open orders');
  } else if (sub === 'zone') {
    (await zoneCommand(board, { name, agents: s.agents.map((x) => x.name) }, a.pos)).forEach((l) => console.log(l));
  } else if (sub === 'role') {
    (await roleCommand(board, { name, agents: s.agents.map((x) => x.name) }, a.pos)).forEach((l) => console.log(l));
  } else if (sub === 'unorder') {
    if (a.pos.length !== 1) throw new Error(USAGE);
    const r = await board.removePlan(LEAD, a.pos[0]);
    if (!r.ok) throw new Error(r.reason);
    console.log(`removed ${r.removed}`);
  } else {
    const draw = a.flags.draw === true;
    const [agent, ...texts] = draw ? [undefined, ...a.pos] : a.pos;
    if (!texts.length || (draw && (a.flags.add === true || a.flags.alarms !== undefined))) throw new Error(USAGE);
    if (agent !== undefined && !s.agents.some((x) => x.name === agent)) throw new Error(`no agent ${agent} in session ${name} (${s.agents.map((x) => x.name).join(', ')}); nothing was changed`);
    const alarms = flag(a, 'alarms');
    (await postOrders(board, agent, texts as string[], a.flags.add === true, alarms === undefined ? [] : parseAreas(alarms))).forEach((l) => console.log(l));
  }
}
