// Drills on mined-out ground (rig/src/dry-drills.ts) as work for the team on that planet, handed out as belt jams are (belt-duty.ts): a look
// between tasks, one board line per field, then the job for the model of the nearest free agent. Who is under an order gets one line instead.
// The job is one tool call: build_mine with move_empty. How often a field was tried goes by the board, so it holds over a restart.
import { emptyFields, readDrills, type DrillSeen, type EmptyField } from '../../rig/src/dry-drills.ts';
import type { Player } from '../../rig/src/player.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { unfinishedMoves } from '../../rig/src/routines/move-drills.ts';
import { FIGHT, MS_PER_TILE, OFFER_MS } from './belt-duty.ts';
import type { Board } from './board.ts';
import { afterAct } from './after-act.ts';
import { recentTrouble } from './self-defence.ts';

/** How often one agent looks. */
export const LOOK_MS = 60_000;
/** Under an order, before a step, it looks this often: ground is mined out slowly. */
export const OFFER_LOOK_MS = 5 * 60_000;
/** A field is tried this often in AGAIN_MS, then left until that time is over. */
export const TRIES = 2;
export const AGAIN_MS = 60 * 60_000;
/** A field is reported, and offered to somebody under an order, at most this often. */
export const SAY_MS = 30 * 60_000;
/** Empty drills this near to an earlier place are the same field: its middle moves as more of them run dry. */
export const SAME_TILES = 30;
/** The job is held longer than a task can last (TASK_TIMEOUT_MS in run.ts, 30 minutes, and the coded duties in between that it does not count). */
export const JOB_MS = 45 * 60_000;
/** So long after somebody took a job and did not get to the place, it is given again: first to another agent that does not hold the fighter's
 *  role, after twice the time to whoever is free. While its task goes on it is that agent's (the claim). The fall duty has the same rule. */
export const BACK_MS = 5 * 60_000;
/** One job is taken at most so often in an hour, whoever takes it. */
export const TURNS = 3, HOUR_MS = 60 * 60_000;
/** This near to the place of a job is there. */
export const THERE_TILES = 40;
export type Turn = { agent: string; at: number };
/** Whether a job, taken as turns say (the last one last), is not for this agent yet. went: somebody took it for the report that stands. */
export function heldBack(turns: Turn[], agent: string, fighter: string | undefined, now: number, went = true): boolean {
  const last = turns.at(-1);
  return !!last && now - last.at < BACK_MS * (went && [last.agent, fighter].includes(agent) ? 2 : 1);
}
export const spent = (turns: Turn[], now: number): boolean => turns.filter((t) => now - t.at < HOUR_MS).length >= TURNS;
const JOB_KEY = 'drill-job', SAY_KEY = 'drill-report';

export type DrillHands = {
  /** The drills in sight; of those given, the ones out of sight as they were. */
  drills(known: DrillSeen[]): Promise<DrillSeen[]>;
  self(): Promise<{ position: Pos }>;
  combat(): Promise<Combat>;
  /** Moves of this agent that were begun and not ended, with how many of their drills lie in its bag. */
  unfinished?(): Promise<Unfinished[]>;
};
export type Unfinished = { ore: string; at: Pos; from: string; kind: string; inBag: number };
export const drillHandsOf = (p: Pick<Player, 'bridge' | 'name' | 'self'>, memory?: Memory): DrillHands => ({
  drills: (known) => readDrills(p.bridge, p.name, known, memory), self: () => p.self(), combat: () => readCombat(p.bridge, p.name),
  ...(memory ? { unfinished: async () => {
    const open = unfinishedMoves(memory), bag = open.length ? (await p.self()).inventory : [];
    return open.map(({ kind, ...m }) => ({ ...m, kind, inBag: bag.reduce((n, i) => n + (i.name === kind ? i.count : 0), 0) }));
  } } : {}),
});

export type DrillDutyOptions = {
  agent: string; hands: DrillHands; tick: () => Promise<number>;
  board: Pick<Board, 'claimFuel' | 'message' | 'events' | 'orders' | 'proposal' | 'combat'>;
  trouble?: () => boolean; now?: () => number;
  /** Who is at that place for the fall of its ore (fall-duty.ts): the field is not given to a second one. */
  taken?: (at: Pos) => string | undefined;
};
/** left: the task was cut off (an order, a death) before it ran its course. */
export type DrillJob = { text: string; done(): Promise<void>; left?(): Promise<void> };

/** Whether one of these orders is still this agent's to do: not reported done and waiting for the lead (the driver's test). A coded job that is not
 *  about keeping the base alive does not lead the agent away from one. */
export const openOrder = (board: Pick<Board, 'proposal'>, agent: string, orders: { id: string }[]): boolean => orders.some((p) => board.proposal(p.id, agent)?.state !== 'proposed-done');

const LINE = /^Empty drills at (-?[\d.]+), (-?[\d.]+): (.*)$/;
/** Whether this duty named empty drills within so many tiles of a place lately: it hands them out itself. */
export const fieldNamed = (board: Pick<Board, 'events'>, at: Pos, tiles: number, now: number): boolean => board.events('message').some((m) => {
  const x = now - m.at < SAY_MS ? String(m.text).match(LINE) : null;
  return x !== null && Math.hypot(+x[1]! - at.x, +x[2]! - at.y) <= tiles;
});
const place = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
/** How a job line ends a take; nobody was there: it was left undone. */
const OVER = /^moved\.| still there after try | left it undone[.;]/, UNDONE = / left it undone[.;]/, TAKES = /^(.*) moves them \(try /;
const count = (f: EmptyField) => `${f.drills.length} of ${f.of} ${f.ore} drills`;
/** What the board says about this field. mover: who said that it moves the drills and has not said how that ended. It counts beside the claim,
 *  because the end of a fuel round (Board.endFuel) drops every claim of its agent, this one too. */
function history(board: DrillDutyOptions['board'], f: EmptyField, now: number) {
  const said = board.events('message').flatMap((m) => { const x = String(m.text).match(LINE); return x && Math.hypot(+x[1]! - f.at.x, +x[2]! - f.at.y) <= SAME_TILES ? [{ at: m.at, text: x[3]! }] : []; });
  const last = (re: RegExp) => said.filter((m) => re.test(m.text)).at(-1)?.at;
  const end = said.findLastIndex((m) => OVER.test(m.text)), taken = said.slice(end + 1).findLast((m) => now - m.at < JOB_MS && TAKES.test(m.text));
  const takes = said.flatMap((m, i) => { const t = m.text.match(TAKES); return t ? [{ agent: t[1]!, at: m.at, undone: UNDONE.test(said.slice(i + 1).find((n) => OVER.test(n.text))?.text ?? '') }] : []; });
  // a take that was left undone is no try: the field was not seen to by it
  return { mover: taken?.text.match(TAKES)![1], takes, tries: takes.filter((t) => !t.undone && now - t.at < AGAIN_MS).length, reported: last(/ no ore left/), first: said.find((m) => / no ore left/.test(m.text) && now - m.at < AGAIN_MS)?.at, offered: last(/^offered /) };
}

export const moveCall = (f: { ore: string; at: Pos }) => `build_mine with move_empty true, ore ${f.ore}, x ${place(f.at).replace(', ', ', y ')} (output_side and drills do not matter)`;
export const jobText = (f: EmptyField): string => [
  `Move empty drills before your goal. You alone have this job: ${count(f)} round ${place(f.at)} stand on ground with no ore left, and what lives on their belt runs dry.`,
  `Call ${moveCall(f)}: first with dry_run true. It shows where they go, the minutes of ore under each, and what your bag is short of: get that, then the same call with dry_run false, again until it names nothing under next.`,
  'When there is no place left on this field, it names the next one: do what its next says when no nest lies on the way, else tell the others with board_message.',
  'Then call finish_task with status done, or failed with the reason.',
].join('\n');

export function drillDuty(o: DrillDutyOptions): { /** The job, when one is due and this agent is the one to take it. None with an order that is not reported done; waits: the reported ones only wait, so it has nothing else to do. No model call and no walking here. */ job(waits?: boolean): Promise<DrillJob | undefined>; /** For an agent under an order: one line about a field nobody took for OFFER_MS. The first call of a run instead tells of a move that a restart cut off, whoever gave the work. */ offer(): Promise<string | undefined>;
  /** The agent is on another surface: the drills it knew are not there. */ moved(): void } {
  const trouble = o.trouble ?? recentTrouble, now = o.now ?? Date.now;
  let known: DrillSeen[] = [], looked = -Infinity, trips = 0, asked = false, checked = false;
  /** The job this agent's task is about now, and whether it was at the field. */
  let mine: { at: Pos; there: boolean } | undefined;
  const arrived = async () => {
    if (!mine || mine.there) return;
    const me = (await o.hands.self()).position;
    mine.there = Math.hypot(mine.at.x - me.x, mine.at.y - me.y) <= THERE_TILES;
  };
  /** A job that this agent had when its process ended, or when it left the planet, is nobody's: it is open again. */
  const letGo = async () => {
    if (checked) return;
    const open = new Map<string, Turn>();
    for (const m of o.board.events('message')) {
      const x = String(m.text).match(LINE), taker = x?.[3]!.match(TAKES);
      if (taker) open.set(`${x![1]}, ${x![2]}`, { agent: taker[1]!, at: m.at });
      else if (x && OVER.test(x[3]!)) open.delete(`${x[1]}, ${x[2]}`);
    }
    const had = [...open].filter(([, t]) => t.agent === o.agent && now() - t.at < JOB_MS);
    for (const [at] of had) await o.board.message(o.agent, 'all', `Empty drills at ${at}: ${o.agent} left it undone.`, await o.tick(), true);
    if (had.length) await o.board.claimFuel(o.agent, [JOB_KEY], 0);
    checked = true;
  };
  const look = async () => {
    const trip = trips, seen = await o.hands.drills(known);
    if (trip !== trips) throw new Error('the agent left for another surface during the look');
    return emptyFields(known = seen);
  };
  /** Said once in a run: the drills in the bag that no look at the ground shows. */
  const cutOff = async (): Promise<string | undefined> => {
    if (asked) return undefined;
    const open = (await o.hands.unfinished?.() ?? []).filter((m) => m.inBag > 0);
    asked = true;
    return open.map((m) => `Your bag holds ${m.inBag} ${m.kind} of a move you began before you were started again (${m.from}). Nobody else can finish it: ${moveCall(m)} with dry_run false goes on where it stopped.`).join('\n') || undefined;
  };
  /** The fields this agent may take now, nearest first; what is new goes on the board. */
  const due = async (wait: number): Promise<{ fields: { f: EmptyField; tries: number; takes: Turn[]; offered?: number }[]; tick: number }> => {
    looked = now();
    const fields = await look(), tick = await o.tick(), out = [];
    if (!fields.length) return { fields: [], tick };
    const me = (await o.hands.self()).position, far = (f: EmptyField) => Math.hypot(f.at.x - me.x, f.at.y - me.y);
    for (const f of fields.sort((a, b) => far(a) - far(b))) {
      let h = history(o.board, f, now());
      if (h.reported === undefined || now() - h.reported >= SAY_MS) {
        if (!(await o.board.claimFuel(o.agent, [SAY_KEY], LOOK_MS)).length) continue; // somebody is saying it
        await o.board.message(o.agent, 'all', `Empty drills at ${place(f.at)}: ${count(f)} stand on ground with no ore left.`, tick, true);
        await o.board.claimFuel(o.agent, [SAY_KEY], 0);
        h = history(o.board, f, now());
      }
      if (h.mover !== undefined && h.mover !== o.agent) continue;
      if ((o.taken?.(f.at) ?? o.agent) !== o.agent) continue;
      if (h.takes.at(-1)?.undone && heldBack(h.takes, o.agent, o.board.combat()?.by, now())) continue;
      if (h.tries < TRIES && now() - (h.first ?? now()) >= wait + far(f) * MS_PER_TILE) out.push({ f, tries: h.tries, takes: h.takes, ...(h.offered === undefined ? {} : { offered: h.offered }) });
    }
    return { fields: out, tick };
  };
  return {
    job: async (waits = false) => {
      await letGo();
      if (trouble() || now() - looked < LOOK_MS) return undefined;
      const orders = await o.board.orders(o.agent);
      if (openOrder(o.board, o.agent, orders) || orders.length && (!waits || orders.some((p) => FIGHT.test(p.text))) || underAttack(await o.hands.combat())) return undefined;
      const { fields, tick } = await due(0), c = await o.hands.combat(), x = fields.find((y) => !spent(y.takes, now()) && !underAttack(c, [y.f.at]));
      if (!x || !(await o.board.claimFuel(o.agent, [JOB_KEY], JOB_MS)).length) return undefined;
      const say = (rest: string) => o.board.message(o.agent, 'all', `Empty drills at ${place(x.f.at)}: ${rest}`, tick, true);
      await say(`${o.agent} moves them (try ${x.tries + 1} of ${TRIES}).`);
      const trip = trips;
      mine = { at: x.f.at, there: false };
      const end = async () => {
        try {
          if (trip !== trips) return; // on another planet now, whose board page this is not: the claim lapses by itself
          await arrived().catch(() => {}); // dead, or nothing to read: then nobody was seen there
          const there = !!mine?.there, still = (await look()).find((f) => f.ore === x.f.ore && Math.hypot(f.at.x - x.f.at.x, f.at.y - x.f.at.y) <= SAME_TILES);
          await afterAct(o.board, 'drill job over', () => say(!still ? 'moved.' : !there ? `${o.agent} left it undone; ${still.drills.length} still there.` : `${still.drills.length} still there after try ${x.tries + 1}${x.tries + 1 < TRIES ? '' : '; left for an hour'}.`));
        } finally { mine = undefined; await o.board.claimFuel(o.agent, [JOB_KEY], 0).catch(() => []); } // it lapses by itself
      };
      return { text: jobText(x.f), done: end, left: end }; // cut off or not: what still stands there is said, and the field is free for the next try
    },
    offer: async () => {
      await letGo();
      await arrived();
      if (trouble()) return undefined;
      const line = await cutOff();
      if (line) return line;
      if (mine || now() - looked < OFFER_LOOK_MS) return undefined; // with a job of its own, the offer below would let go of its claim
      const orders = await o.board.orders(o.agent);
      if (!orders.length || orders.some((p) => FIGHT.test(p.text)) || underAttack(await o.hands.combat())) return undefined;
      const { fields, tick } = await due(OFFER_MS), c = await o.hands.combat(), x = fields.find((y) => (y.offered === undefined || now() - y.offered >= SAY_MS) && !underAttack(c, [y.f.at]));
      if (!x || !(await o.board.claimFuel(o.agent, [JOB_KEY], LOOK_MS)).length) return undefined;
      await o.board.message(o.agent, 'all', `Empty drills at ${place(x.f.at)}: offered to ${o.agent}.`, tick, true);
      await o.board.claimFuel(o.agent, [JOB_KEY], 0);
      return `${count(x.f)} round ${place(x.f.at)} stand on ground with no ore left and nobody is free. Your order stays first; when it allows, call ${moveCall(x.f)}, first with dry_run true.`;
    },
    moved: () => { trips++; known = []; mine = undefined; checked = false; },
  };
}
