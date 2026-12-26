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
/** A field is tried this often in AGAIN_MS, then left until that time is over. */
export const TRIES = 2;
export const AGAIN_MS = 60 * 60_000;
/** A field is reported, and offered to somebody under an order, at most this often. */
export const SAY_MS = 30 * 60_000;
/** Empty drills this near to an earlier place are the same field: its middle moves as more of them run dry. */
export const SAME_TILES = 30;
/** The job is held longer than a task can last (TASK_TIMEOUT_MS in run.ts, 30 minutes, and the coded duties in between that it does not count). */
export const JOB_MS = 45 * 60_000;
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
  board: Pick<Board, 'claimFuel' | 'message' | 'events' | 'orders'>;
  trouble?: () => boolean; now?: () => number;
  /** Who is at that place for the fall of its ore (fall-duty.ts): the field is not given to a second one. */
  taken?: (at: Pos) => string | undefined;
};
/** left: the task was cut off (an order, a death) before it ran its course. */
export type DrillJob = { text: string; done(): Promise<void>; left?(): Promise<void> };

const LINE = /^Empty drills at (-?[\d.]+), (-?[\d.]+): (.*)$/;
/** Whether this duty named empty drills within so many tiles of a place lately: it hands them out itself. */
export const fieldNamed = (board: Pick<Board, 'events'>, at: Pos, tiles: number, now: number): boolean => board.events('message').some((m) => {
  const x = now - m.at < SAY_MS ? String(m.text).match(LINE) : null;
  return x !== null && Math.hypot(+x[1]! - at.x, +x[2]! - at.y) <= tiles;
});
const place = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const count = (f: EmptyField) => `${f.drills.length} of ${f.of} ${f.ore} drills`;
/** What the board says about this field. mover: who said that it moves the drills and has not said how that ended. It counts beside the claim,
 *  because the end of a fuel round (Board.endFuel) drops every claim of its agent, this one too. */
function history(board: DrillDutyOptions['board'], f: EmptyField, now: number) {
  const said = board.events('message').flatMap((m) => { const x = String(m.text).match(LINE); return x && Math.hypot(+x[1]! - f.at.x, +x[2]! - f.at.y) <= SAME_TILES ? [{ at: m.at, text: x[3]! }] : []; });
  const last = (re: RegExp) => said.filter((m) => re.test(m.text)).at(-1)?.at;
  const end = said.findLastIndex((m) => /^moved\.| still there after try /.test(m.text)), taken = said.slice(end + 1).findLast((m) => now - m.at < JOB_MS && / moves them \(try /.test(m.text));
  return { mover: taken?.text.split(' moves them ')[0], tries: said.filter((m) => / moves them /.test(m.text) && now - m.at < AGAIN_MS).length, reported: last(/ no ore left/), first: said.find((m) => / no ore left/.test(m.text) && now - m.at < AGAIN_MS)?.at, offered: last(/^offered /) };
}

export const moveCall = (f: { ore: string; at: Pos }) => `build_mine with move_empty true, ore ${f.ore}, x ${place(f.at).replace(', ', ', y ')} (output_side and drills do not matter)`;
export const jobText = (f: EmptyField): string => [
  `Move empty drills before your goal. You alone have this job: ${count(f)} round ${place(f.at)} stand on ground with no ore left, and what lives on their belt runs dry.`,
  `Call ${moveCall(f)}: first with dry_run true. It shows where they go, the minutes of ore under each, and what your bag is short of: get that, then the same call with dry_run false, again until it names nothing under next.`,
  'When there is no place left on this field, it names the next one: do what its next says when no nest lies on the way, else tell the others with board_message.',
  'Then call finish_task with status done, or failed with the reason.',
].join('\n');

export function drillDuty(o: DrillDutyOptions): { /** The job, when one is due and this agent is the one to take it. waits: its open orders all wait, so it has nothing else to do. No model call and no walking here. */ job(waits?: boolean): Promise<DrillJob | undefined>; /** For an agent under an order: one line about a field nobody took for OFFER_MS. The first call of a run instead tells of a move that a restart cut off, whoever gave the work. */ offer(): Promise<string | undefined>;
  /** The agent is on another surface: the drills it knew are not there. */ moved(): void } {
  const trouble = o.trouble ?? recentTrouble, now = o.now ?? Date.now;
  let known: DrillSeen[] = [], looked = -Infinity, trips = 0, asked = false;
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
  const due = async (wait: number): Promise<{ fields: { f: EmptyField; tries: number; offered?: number }[]; tick: number }> => {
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
      if (h.tries < TRIES && now() - (h.first ?? now()) >= wait + far(f) * MS_PER_TILE) out.push({ f, tries: h.tries, ...(h.offered === undefined ? {} : { offered: h.offered }) });
    }
    return { fields: out, tick };
  };
  return {
    job: async (waits = false) => {
      if (trouble() || now() - looked < LOOK_MS) return undefined;
      const orders = await o.board.orders(o.agent);
      if (orders.length && (!waits || orders.some((p) => FIGHT.test(p.text))) || underAttack(await o.hands.combat())) return undefined;
      const { fields: [x], tick } = await due(0);
      if (!x || !(await o.board.claimFuel(o.agent, [JOB_KEY], JOB_MS)).length) return undefined;
      const say = (rest: string) => o.board.message(o.agent, 'all', `Empty drills at ${place(x.f.at)}: ${rest}`, tick, true);
      await say(`${o.agent} moves them (try ${x.tries + 1} of ${TRIES}).`);
      const trip = trips;
      const end = async () => {
        try {
          if (trip !== trips) return; // on another planet now, whose board page this is not: the claim lapses by itself
          const still = (await look()).find((f) => f.ore === x.f.ore && Math.hypot(f.at.x - x.f.at.x, f.at.y - x.f.at.y) <= SAME_TILES);
          await afterAct(o.board, 'drill job over', () => say(!still ? 'moved.' : `${still.drills.length} still there after try ${x.tries + 1}${x.tries + 1 < TRIES ? '' : '; left for an hour'}.`));
        } finally { await o.board.claimFuel(o.agent, [JOB_KEY], 0).catch(() => []); } // it lapses by itself
      };
      return { text: jobText(x.f), done: end, left: end }; // cut off or not: what still stands there is said, and the field is free for the next try
    },
    offer: async () => {
      if (trouble()) return undefined;
      const line = await cutOff();
      if (line) return line;
      if (now() - looked < LOOK_MS) return undefined;
      const orders = await o.board.orders(o.agent);
      if (!orders.length || orders.some((p) => FIGHT.test(p.text)) || underAttack(await o.hands.combat())) return undefined;
      const { fields, tick } = await due(OFFER_MS), x = fields.find((y) => y.offered === undefined || now() - y.offered >= SAY_MS);
      if (!x || !(await o.board.claimFuel(o.agent, [JOB_KEY], LOOK_MS)).length) return undefined;
      await o.board.message(o.agent, 'all', `Empty drills at ${place(x.f.at)}: offered to ${o.agent}.`, tick, true);
      await o.board.claimFuel(o.agent, [JOB_KEY], 0);
      return `${count(x.f)} round ${place(x.f.at)} stand on ground with no ore left and nobody is free. Your order stays first; when it allows, call ${moveCall(x.f)}, first with dry_run true.`;
    },
    moved: () => { trips++; known = []; },
  };
}
