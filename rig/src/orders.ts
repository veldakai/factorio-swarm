// swarm play order | orders | unorder: the lead engineer's orders on the team board of a running session.
import { HUMAN_PREFIX, headline, type Board, type Plan, type Rect } from '../../agent/src/board.ts';
import { zoneText } from '../../agent/src/zones.ts';

export const LEAD = HUMAN_PREFIX + 'lead';

const age = (ms: number): string => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3600_000 ? `${Math.round(ms / 60_000)}m` : `${(ms / 3600_000).toFixed(1)}h`);

const alarmText = (areas: Rect[]): string => `alarms only in ${areas.map(zoneText).join(' or ')}`;

/** One line per open NOW order, by agent in the order of work. */
export function orderLines(plans: Plan[], now: number): string[] {
  const rows = plans.flatMap((p) => {
    const m = p.closedAt === undefined && p.by.startsWith(HUMAN_PREFIX) && /^NOW(?: +([\w-]+))? *: *([^]*)$/.exec(p.text);
    return m ? [{ p, agent: m[1] ?? 'all', text: m[2] }] : [];
  }).sort((a, b) => a.agent.localeCompare(b.agent)); // stable: the board holds them in posting order
  return rows.map(({ p, agent, text }) => {
    const reports = (p.reports ?? []).map((r) => `${r.by} ${r.state}: ${r.line}`);
    const note = p.notes?.at(-1);
    const waiting = Object.entries(p.proposals ?? {}).filter(([by]) => !p.reports?.some((r) => r.by === by));
    const proposed = waiting.map(([by, x]) => `${by} ${x.state}: ${x.line}`);
    const status = waiting.length ? (waiting.some(([, x]) => x.state === 'proposed-failed') ? 'proposed-failed' : 'proposed-done') : reports.length ? 'reported' : note ? 'noted' : 'open';
    return [`${p.id} ${agent} ${age(now - p.at)} ${status}: ${headline(text)}`, ...(p.alarms ? [alarmText(p.alarms)] : []), ...reports, ...proposed, ...(note ? [`note ${note.by}: ${note.line}`] : [])].join(' | ').replace(/\s+/g, ' ');
  });
}

/** Posts orders (agent) or drawings (agent undefined); all of them or none. alarms: the areas in which alarms call the agent while it has one of these orders. Returns the lines to print. */
export async function postOrders(board: Board, agent: string | undefined, texts: string[], add: boolean, alarms: Rect[] = []): Promise<string[]> {
  const r = await board.postHuman(LEAD, agent, texts, add, alarms);
  if (!r.ok) throw new Error(r.reason);
  return [...r.removed.map((id) => `replaced ${id}`), ...r.posted.map((p) => `${p.id} ${headline(p.text)}${p.alarms ? ` | ${alarmText(p.alarms)}` : ''}`)];
}
