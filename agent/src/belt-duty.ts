// The belt duty: a belt that stands still because of items nobody there takes (rig/src/belt-junk.ts) is found between model
// steps, with no model call. It only says so: one quiet board line per place. With CLEARS on, the team clears it itself:
// what was taken off goes on the board, and the same place clogging again within 20 minutes becomes a team job.
// With CLEARS off, a reported jam is a job for the model of the nearest free agent (beltJob).
import { judge, beltEnds, packJam, sourceText, type End, type Jam } from '../../rig/src/belt-junk.ts';
import { clearBelt, type ClearHands, type ClearResult } from '../../rig/src/routines/clear-belt.ts';
import type { Player } from '../../rig/src/player.ts';
import type { Looks } from '../../rig/src/looks.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import type { Board } from './board.ts';
import { afterAct } from './after-act.ts';
import { recentTrouble } from './self-defence.ts';
import type { UpkeepReport } from './upkeep.ts';

/** Off: the duty only reports; it takes nothing off a belt and walks nowhere. */
export const CLEARS = false;
/** A place is reported at most this often. */
export const SAY_MS = 30 * 60_000;
export const GAP_TICKS = 150 * 60;
export const AGAIN_MS = 20 * 60_000;
/** A jam the duty could not clear is left for this long. */
export const SKIP_TICKS = 10 * 3600;
const CLAIM_KEY = 'belt-junk';
const CLAIM_MS = 150_000;
const WALK_MS = 60_000;
/** A jam further from the agent than this is left to someone nearer. */
export const FAR_TILES = 100;
/** How far from the end a chest is looked for. */
export const CHEST_TILES = 20;
const CHESTS = ['wooden-chest', 'iron-chest', 'steel-chest'];

export type BeltHands = {
  ends(): Promise<End[]>;
  self(): Promise<{ position: { x: number; y: number }; opened: string; cursor: unknown }>;
  combat(): Promise<Combat>;
  walkTo(p: { x: number; y: number }, reach: number, timeoutMs?: number): Promise<{ ok: boolean; reason?: string }>;
  clear(from: { x: number; y: number }, to: { x: number; y: number }): Promise<ClearResult>;
  /** Puts what was taken off into chests nearby that hold the same, never one within 2 tiles of `avoid`; says what went where. */
  stow?(items: Record<string, number>, avoid: { x: number; y: number }[], free?: Free): Promise<string>;
};
/** The duty's hands over guarded power hands. */
export type StowHands = Pick<Player, 'nearby' | 'walkTo' | 'stashInto'> & { looks: Pick<Looks, 'at'> };
/** Whether no teammate's claim holds the place. */
export type Free = (p: { x: number; y: number }) => Promise<boolean>;
/** Only a chest that holds the item already and is no teammate's; what finds none stays in the bag. */
export async function stow(h: StowHands, items: Record<string, number>, avoid: { x: number; y: number }[], free: Free = async () => true): Promise<string> {
  const near = [];
  for (const c of await h.nearby(CHEST_TILES, { names: CHESTS, resources: false, limit: 30 })) {
    if (!avoid.some((a) => Math.hypot(a.x - c.position.x, a.y - c.position.y) <= 2) && await free(c.position)) near.push(c);
  }
  const seen: { name: string; position: { x: number; y: number }; holds: string[] }[] = [];
  for (const c of near) {
    const l = await h.looks.at({ name: c.name, position: c.position }, { refresh: true });
    if (l.ok) seen.push({ name: c.name, position: c.position, holds: (l.value.contents ?? []).map((i) => i.name) });
  }
  const said: string[] = [];
  for (const [item, n] of Object.entries(items)) {
    const c = seen.find((x) => x.holds.includes(item));
    if (!c || !(await h.walkTo(c.position, 6, 20_000)).ok) continue;
    const r = await h.stashInto(c, item, n);
    const moved = 'moved' in r ? Number(r.moved ?? 0) : 0;
    if (moved > 0) said.push(`${moved} ${item} into the chest at ${c.position.x}, ${c.position.y}`);
  }
  return said.length ? `put ${said.join(', ')}` : 'kept in the bag';
}
export const beltHandsOf = (h: ClearHands & StowHands & Pick<BeltHands, 'self'>): BeltHands => ({
  stow: (items, avoid, free) => stow(h, items, avoid, free),
  ends: () => beltEnds(h.bridge, h.name),
  self: () => h.self(), combat: () => readCombat(h.bridge, h.name),
  walkTo: (p, reach, ms) => h.walkTo(p, reach, ms),
  clear: (a, z) => clearBelt(h, a, z, { maxSeconds: 60 }),
});

export type BeltDutyOptions = {
  agent: string;
  hands: BeltHands;
  tick: () => Promise<number>;
  board?: Pick<Board, 'claimFuel' | 'message' | 'list' | 'post' | 'allTasks' | 'events' | 'check'>;
  /** Default CLEARS. */
  clears?: boolean;
  trouble?: () => boolean;
  /** An error the duty does not pass on (duties.ts tells it). */
  failed?: (e: unknown) => void;
  now?: () => number;
};

const where = (j: Jam) => `${j.at.x}, ${j.at.y}`;
/** One jam job at a time in the team; the claim lapses by itself when the holder is gone. */
export const JOB_KEY = 'belt-job';
export const JOB_MS = 10 * 60_000;
/** How often one agent looks for a jam to take. */
export const LOOK_MS = 60_000;
/** An agent may take a jam this long after its report for each tile it is away: the nearest free one comes first. */
export const MS_PER_TILE = 200;
export const TRIES = 2;
/** A look from this near that finds no jam at a tried place says it is cleared. */
export const NEAR_TILES = 30;
/** A reported jam nobody took for this long goes as a line to an agent that is under an order. */
export const OFFER_MS = 5 * 60_000;
const OFFER_KEY = 'belt-offer';
/** An order about a fight: its agent is not told of jams. */
export const FIGHT = /\b(attack|fight|kill|defen[cd]|nests?|clear_nest|biters?|enem(y|ies)|spawners?)/i;

type TellBoard = Pick<Board, 'claimFuel' | 'message' | 'events'>;
/** Where more of the same items lies further up on the line: undefined when none was seen. */
const furtherUp = (j: Jam) => j.more?.length
  ? `${j.more.slice(0, 3).map((m) => (m.from.x === m.to.x && m.from.y === m.to.y ? '' : `${m.from.x}, ${m.from.y} to `) + `${m.to.x}, ${m.to.y}`).join(' and ')}${j.more.length > 3 ? ` and ${j.more.length - 3} more places` : ''}`
  : undefined;
/** What is put up where a lane is packed for good, in short: clear_belt would only make room for more of the same. */
const drainShort = (j: Jam) => packJam(j) ? `Clearing does not last, it is ${j.drain!.tiles} tiles or more: ${packDrain(j)}` : `Clearing does not last, it is ${j.drain!.tiles} tiles or more: put an inserter with a filter for ${j.foreign.join(', ')} and a chest ${atEnd(j) ? 'at the end of the belt' : `beside the belt at ${j.drain!.at.x}, ${j.drain!.at.y}`}, and ${openOnes(j).length ? `a filter on what lets it in: ${sourceText(j.sources)}` : j.sources.length ? `stop ${sourceText(j.sources)}` : 'a filter on the inserter that lets it in (not seen)'}`;
/** Packs of another research: the drain at the end of the belt, or beside it for a long stretch; what brings them stays. */
const packDrain = (j: Jam) => `put an inserter with a filter for ${j.foreign.join(', ')} and a chest ${j.drain && !atEnd(j) ? `beside the belt at ${j.drain.at.x}, ${j.drain.at.y}` : 'at the end of the belt'}; another research needs these packs again, so do not stop what brings them`;
/** For a short stretch of such packs, after the clear_belt call. */
const packCure = (j: Jam) => (j.partial ? 'Another research needs these packs again, so do not stop what brings them.' : `The lasting cure is a drain: ${packDrain(j)}.`);
const atEnd = (j: Jam) => j.drain!.at.x === j.at.x && j.drain!.at.y === j.at.y;
const drainPlace = (j: Jam) => (atEnd(j) ? `at the end of the belt (a free tile ahead of its last tile ${where(j)}, or beside it)` : `beside the belt at ${j.drain!.at.x}, ${j.drain!.at.y}`);
/** Every foreign item is taken by a machine on the line: there is no source to stop. */
const allShared = (j: Jam) => !!j.shared && j.shared.items.length === j.foreign.length;
/** What helps when the lane is shared, and what stays. */
function sharedText(j: Jam): string {
  const { items, machines, sources } = j.shared!, names = items.join(', '), lacked = missing(j) || 'what it lacks';
  const feed = machines === 1 ? '1 machine' : `${machines} machines`;
  const stay = sources.length ? `${sourceText(sources)} ${sources.length === 1 ? 'feeds' : 'feed'} ${feed} and ${sources.length === 1 ? 'stays' : 'stay'}: do not pick up, turn or filter ${sources.length === 1 ? 'it' : 'them'}` : `What brings ${names} feeds ${feed} and stays: do not stop it`;
  return `The lane is shared: ${feed} on this line ${machines === 1 ? 'takes' : 'take'} ${names}. The machine at the end waits for ${lacked}: give ${lacked} a lane or a belt of its own, or put a filter splitter at the end. ${stay[0]!.toUpperCase()}${stay.slice(1)}.`;
}
/** The items whose source is to be stopped: not those machines on the line take. */
const stoppable = (j: Jam) => j.foreign.filter((i) => !j.shared?.items.includes(i)).join(', ');
/** After the items and who waits in the board line. */
function cause(j: Jam): string {
  if (allShared(j)) return `. ${sharedText(j)}`;
  if (j.drain) return `. ${drainShort(j)}.`;
  if (packJam(j)) return `. ${packCure(j)}`;
  if (!j.shared) return `; likely from ${sourceText(j.sources)}.`;
  return `; ${stoppable(j)} likely from ${sourceText(j.sources)}. ${sharedText(j)}`;
}
/** The inserters without a filter that let it in: the one that fills the chest first, or the chest fills up with it. */
const openOnes = (j: Jam) => j.sources.flatMap((s) => [...(s.fed ?? []), s]).filter((s) => /inserter/.test(s.name) && s.filtered !== true);
/** What the waiting machines are short of. */
const missing = (j: Jam) => [...new Set(j.waiting.flatMap((t) => t.lacks ?? []))].filter((i) => !j.foreign.includes(i)).join(', ');
const blocked = (j: Jam) => `Belt blocked at ${where(j)}:`;
/** Says a jam not said lately, by any agent or before a restart (the board's events keep every line). */
async function tell(board: TellBoard, agent: string, jams: Jam[], tick: number, now: number): Promise<void> {
  const sent = board.events('message');
  const jam = jams.find((j) => !sent.some((m) => String(m.text).startsWith(blocked(j)) && now - m.at < SAY_MS));
  if (!jam || !(await board.claimFuel(agent, [CLAIM_KEY], CLAIM_MS)).length) return;
  const waits = [...new Set(jam.waiting.map((t) => t.name))].join(' and ');
  await board.message(agent, 'all', `${blocked(jam)} ${jam.foreign.join(', ')} stands there, ${waits} waits${cause(jam)}${!jam.drain && !allShared(jam) && furtherUp(jam) ? ` More of it further up on the line: ${furtherUp(jam)}.` : ''}`, tick, true);
}

/** What the board says of the jobs at a place: how many are spent, when the last one failed, whether it is gone now and whether it came back.
 *  Only an absence of AGAIN_MS starts the count afresh. */
function history(board: Pick<Board, 'events'>, at: string, now: number) {
  let tries = 0, failedAt: number | undefined, goneAt: number | undefined, came = false;
  const start = `Belt jam at ${at}: `;
  const after = (ms: number) => { if (goneAt !== undefined && ms - goneAt >= AGAIN_MS) { tries = 0; came = false; } };
  for (const m of board.events('message')) {
    const text = String(m.text);
    if (!text.startsWith(start)) continue;
    const said = text.slice(start.length);
    if (said.startsWith('offered ')) continue;
    if (said === 'gone.') { goneAt ??= m.at; failedAt = undefined; came = true; continue; }
    after(m.at);
    goneAt = undefined;
    if (said === 'back.') continue;
    if (said.includes(' clears it')) tries++;
    failedAt = m.at;
  }
  after(now);
  return { tries, resting: failedAt !== undefined && now - failedAt < AGAIN_MS, back: came && tries > 0, gone: goneAt !== undefined };
}

/** Keeps the board true about tried jams: a near look that finds none at the place says it is gone, any look that finds one again says back. */
async function note(board: TellBoard, agent: string, jams: Jam[], me: { x: number; y: number }, tick: number, now: number): Promise<void> {
  const places = new Set(board.events('message').flatMap((m) => String(m.text).match(/^Belt jam at (-?[\d.]+, -?[\d.]+): /)?.[1] ?? []));
  for (const at of places) {
    const h = history(board, at, now), there = jams.some((j) => where(j) === at), [x, y] = at.split(', ').map(Number);
    const change = there ? (h.gone ? 'back' : undefined) : !h.gone && h.tries > 0 && Math.hypot(x! - me.x, y! - me.y) <= NEAR_TILES ? 'gone' : undefined;
    if (change) await board.message(agent, 'all', `Belt jam at ${at}: ${change}.`, tick, true);
  }
}

const reportOf = (board: Pick<Board, 'events'>, j: Jam) => board.events('message').filter((m) => String(m.text).startsWith(blocked(j))).at(-1);

/** For an agent under an order that is no fight, which takes no jam job: one line for its next step about a jam nobody else took
 *  for OFFER_MS, nearer agents first. No turn is taken from the order; a place is offered at most once in SAY_MS. */
export function beltOffer(o: BeltJobOptions): () => Promise<string | undefined> {
  const trouble = o.trouble ?? recentTrouble, now = o.now ?? Date.now;
  let looked = -Infinity;
  return async () => {
    if (trouble() || now() - looked < LOOK_MS) return undefined;
    const orders = await o.board.orders(o.agent);
    if (!orders.length || orders.some((p) => FIGHT.test(p.text)) || underAttack(await o.hands.combat())) return undefined;
    looked = now();
    const me = (await o.hands.self()).position;
    const far = (j: Jam) => Math.hypot(j.at.x - me.x, j.at.y - me.y);
    const jams = judge(await o.hands.ends()).sort((a, b) => far(a) - far(b));
    const tick = await o.tick();
    await note(o.board, o.agent, jams, me, tick, now());
    if (!jams.length) return undefined;
    await tell(o.board, o.agent, jams, tick, now());
    for (const j of jams) {
      const report = reportOf(o.board, j), h = history(o.board, where(j), now());
      if (!report || now() - report.at < OFFER_MS + far(j) * MS_PER_TILE || h.tries >= TRIES || h.resting) continue;
      const start = `Belt jam at ${where(j)}: offered `;
      if (o.board.events('message').some((m) => String(m.text).startsWith(start) && now() - m.at < SAY_MS)) continue;
      if (!(await o.board.claimFuel(o.agent, [OFFER_KEY], LOOK_MS)).length) return undefined;
      await o.board.message(o.agent, 'all', `${start}to ${o.agent}.`, tick, true);
      await o.board.claimFuel(o.agent, [OFFER_KEY], 0);
      return `Belt blocked at ${where(j)} and nobody is free: ${j.foreign.join(', ')} stands there. Your order stays first; when it allows, ${allShared(j) ? `see to it. ${sharedText(j)}` : j.drain ? `cure it. ${drainShort(j)}.` : `${clearCall(j)}.${furtherUp(j) ? ` ${clearMore(j)}` : ''}${packJam(j) ? ` ${packCure(j)}` : ''}${j.shared ? ` ${sharedText(j)}` : ''}`}`;
    }
    return undefined;
  };
}

const clearCall = (j: Jam) => `call clear_belt with from_x ${j.from.x}, from_y ${j.from.y}, to_x ${j.at.x}, to_y ${j.at.y}`;
const clearMore = (j: Jam) => `More of it lies further up on this line: ${furtherUp(j)}. Clear those tiles with clear_belt too, before the end and while the belt still stands, or it jams again in minutes; leave what a machine up there uses.`;

export function jobText(j: Jam, back: boolean): string {
  const names = j.foreign.join(', '), waits = [...new Set(j.waiting.map((t) => `${t.name} at ${t.x}, ${t.y}`))].join(' and ');
  const last = 'Then call finish_task with status done, or failed with the reason.';
  if (j.drain) {
    return [
      `Cure a belt jam before your goal. You alone have this job: ${names} fills the belt over ${j.drain.tiles} tiles or more, up to ${where(j)}, and ${waits} waits${missing(j) ? ` for ${missing(j)}` : ''}.${back ? ' It jammed here before.' : ''}`,
      'Do not use clear_belt here: so long a stretch fills again. It needs a drain that stays.',
      `The drain: ${drainPlace(j)} place an inserter that takes from the belt and drops into a chest, with set_filter (whitelist) for ${names} only. See that it has power and leave it there.`,
      packJam(j)
        ? 'Do not stop or filter what brings the packs: another research needs them again.'
        : openOnes(j).length
        ? `The source: ${sourceText(j.sources)}. With set_filter let ${openOnes(j).slice(0, 4).map((s) => `the ${s.name} at ${s.x}, ${s.y}`).join(' and ')} pass only what this line needs${missing(j) ? ` (${missing(j)} is missing)` : ''}; begin with one that fills a chest, and take the ${stoppable(j)} out of that chest.`
        : j.sources.length ? `The source: ${sourceText(j.sources)}. Stop it (turn, move or take up what drops ${stoppable(j)}).`
        : `The source was not seen: look upstream for an inserter without a filter that puts ${stoppable(j)} on this line, or fills a chest that feeds it, and give it a filter with set_filter for what the line needs${missing(j) ? ` (${missing(j)} is missing)` : ''}.`,
      last,
    ].join('\n');
  }
  if (allShared(j)) {
    return [
      `See to a belt jam before your goal. You alone have this job: ${names} stands on the belt from ${j.from.x}, ${j.from.y} to ${where(j)}, and ${waits} waits.${back ? ' It jammed here before.' : ''}`,
      sharedText(j),
      'Clearing the belt alone does not last.',
      last,
    ].join('\n');
  }
  const clear = `${clearCall(j)} (the stretch with the wrong items).`;
  return [
    `Clear a belt jam before your goal. You alone have this job: ${names} stands on the belt from ${j.from.x}, ${j.from.y} to ${where(j)}, and ${waits} waits.${back ? ' It jammed here before.' : ''}`,
    packJam(j)
      ? `First ${clear} ${packCure(j)}`
      : j.sources.length
      ? `Fix the source first: ${sourceText(j.sources)} can still put ${stoppable(j)} on this belt. Stop that (turn, move or take up what drops it), or the jam comes back. Then ${clear}`
      : `The source was not seen. First ${clear} Then look upstream for what puts ${stoppable(j)} on it.`,
    ...(furtherUp(j) ? [clearMore(j)] : []),
    ...(j.shared ? [sharedText(j)] : []),
    'Put what came off into a chest that already holds the same item (not one that feeds the belt), else keep it in your bag.',
    last,
  ].join('\n');
}

export type BeltJobOptions = {
  agent: string;
  hands: Pick<BeltHands, 'ends' | 'self' | 'combat'>;
  tick: () => Promise<number>;
  board: TellBoard & Pick<Board, 'orders'>;
  trouble?: () => boolean;
  now?: () => number;
};
export type JamJob = { text: string; done(): Promise<void> };

/** The jam job, when one is due and this agent is the one to take it. No model call and no walking here. */
export function beltJob(o: BeltJobOptions): () => Promise<JamJob | undefined> {
  const trouble = o.trouble ?? recentTrouble, now = o.now ?? Date.now;
  let looked = -Infinity;
  const look = async () => judge(await o.hands.ends());
  return async () => {
    if (trouble() || now() - looked < LOOK_MS) return undefined;
    // an owner's order and an attack stand before any jam
    if ((await o.board.orders(o.agent)).length || underAttack(await o.hands.combat())) return undefined;
    looked = now();
    const me = (await o.hands.self()).position;
    const far = (j: Jam) => Math.hypot(j.at.x - me.x, j.at.y - me.y);
    const jams = (await look()).sort((a, b) => far(a) - far(b));
    const tick = await o.tick();
    await note(o.board, o.agent, jams, me, tick, now());
    if (!jams.length) return undefined;
    await tell(o.board, o.agent, jams, tick, now());
    const combat = await o.hands.combat();
    for (const j of jams) {
      if (underAttack(combat, [j.at])) continue;
      const report = reportOf(o.board, j);
      const h = history(o.board, where(j), now());
      if (!report || now() - report.at < far(j) * MS_PER_TILE || h.tries >= TRIES || h.resting) continue;
      if (!(await o.board.claimFuel(o.agent, [JOB_KEY], JOB_MS)).length) return undefined;
      const say = (rest: string) => o.board.message(o.agent, 'all', `Belt jam at ${where(j)}: ${rest}`, tick, true);
      await say(`${o.agent} clears it (try ${h.tries + 1} of ${TRIES}).`);
      return {
        text: jobText(j, h.back),
        done: async () => {
          try {
            const still = (await look()).some((x) => where(x) === where(j));
            await afterAct(o.board, 'belt job over', () => say(!still ? 'gone.' : h.tries + 1 < TRIES ? `still blocked after try ${h.tries + 1}.` : `still blocked after ${TRIES} tries; it is left.`));
          } finally {
            await o.board.claimFuel(o.agent, [JOB_KEY], 0).catch(() => []); // it lapses by itself
          }
        },
      };
    }
    return undefined;
  };
}

const head = (j: Jam) => `Belt unblocked at ${where(j)}`;

export function beltDuty(o: BeltDutyOptions): (signal?: AbortSignal) => Promise<UpkeepReport | undefined> {
  const trouble = o.trouble ?? recentTrouble, now = o.now ?? Date.now;
  let last = -Infinity;
  const skip = new Map<string, number>(); // place -> tick
  const cleared = new Map<string, number>(); // place -> ms; the board's messages say what teammates cleared
  const report = (line: string, ran: boolean, ok: boolean) => ({ line, ran, ok, reminder: true }) as UpkeepReport;
  const lately = async (j: Jam) => {
    if (now() - (cleared.get(where(j)) ?? -Infinity) < AGAIN_MS) return true;
    const msgs = o.board ? (await o.board.list(o.agent)).messages : [];
    return msgs.some((m) => m.text.startsWith(`${head(j)}:`) && now() - m.at < AGAIN_MS);
  };
  const told = new Set<string>();
  /** Left alone for a while, and on the board once. */
  const stuck = async (j: Jam, tick: number, why: string) => {
    skip.set(where(j), tick + SKIP_TICKS);
    const start = `Belt blocked at ${where(j)}:`, line = `${start} ${why}.`;
    const said = told.has(where(j)) || !!(o.board && (await o.board.list(o.agent)).messages.some((m) => m.text.startsWith(start)));
    told.add(where(j));
    if (!said) await o.board?.message(o.agent, 'all', line, tick, true);
    return report(line, false, false);
  };
  return async (signal) => {
    if (signal?.aborted || trouble()) return undefined;
    try {
      const tick = await o.tick();
      if (tick - last < GAP_TICKS) return undefined;
      if (!(o.clears ?? CLEARS)) {
        last = tick;
        const jams = judge(await o.hands.ends());
        if (o.board) await tell(o.board, o.agent, jams, tick, now());
        return undefined;
      }
      const me = await o.hands.self();
      if (me.opened !== 'none' || me.cursor) return undefined;
      const combat = await o.hands.combat();
      if (underAttack(combat)) return undefined;
      const far = (j: Jam) => Math.hypot(j.at.x - me.position.x, j.at.y - me.position.y);
      const jams = judge(await o.hands.ends()).filter((j) => far(j) <= FAR_TILES && tick >= (skip.get(where(j)) ?? 0) && !underAttack(combat, [j.from, j.at])).sort((a, b) => far(a) - far(b));
      let jam: Jam | undefined = jams[0];
      if (!jam) { last = tick; return undefined; }
      if (o.board && !(await o.board.claimFuel(o.agent, [CLAIM_KEY], CLAIM_MS)).length) return undefined;
      last = tick;
      const names = jam.foreign.join(', '), source = sourceText(jam.sources);
      if (jam.drain || allShared(jam) || await lately(jam)) {
        skip.set(where(jam), tick + SKIP_TICKS);
        const goal = allShared(jam) ? `Give ${missing(jam) || 'what is lacked'} its own way on the belt that ends at ${where(jam)}: ${jam.waiting[0]!.name} waits. ${sharedText(jam)}` : jam.drain || packJam(jam) ? `Cure the jam on the belt that ends at ${where(jam)}: ${jam.waiting[0]!.name} waits. ${jam.drain ? `${drainShort(jam)}.` : packCure(jam)}` : `Stop the source of ${stoppable(jam)} on the belt that ends at ${where(jam)}: it clogged twice in 20 minutes and ${jam.waiting[0]!.name} waits. It comes from ${source}. Change that, then clear_belt from ${jam.from.x}, ${jam.from.y} to ${where(jam)}.`;
        const open = o.board ? (await o.board.allTasks(o.agent)).some((t) => (t.state === 'open' || t.state === 'claimed') && t.goal.includes(`ends at ${where(jam!)}:`)) : false;
        if (!open) await o.board?.post(goal, o.agent);
        return report(`Belt: ${goal}`, false, false);
      }
      const w = await o.hands.walkTo(jam.from, 3, WALK_MS);
      if (!w.ok) return await stuck(jam, tick, `${names} block it and there is no way there (${w.reason})`);
      // looked at again on the spot: it may have been seen to meanwhile
      jam = judge(await o.hands.ends()).find((j) => where(j) === where(jam!));
      if (!jam || signal?.aborted || trouble()) return undefined;
      const r = await o.hands.clear(jam.from, jam.at);
      if (!r.ok) {
        if (r.interrupted) { skip.set(where(jam), tick + SKIP_TICKS); return report(`Belt: could not clear ${names} at ${where(jam)}: ${r.reason}`, false, false); }
        return await stuck(jam, tick, `could not take ${names} off: ${r.reason}`);
      }
      cleared.set(where(jam), now());
      const line = `${head(jam)}: took ${jam.foreign.join(', ')} off (${jam.waiting[0]!.name} was waiting); it comes from ${sourceText(jam.sources)}.`;
      if (o.board) await afterAct(o.board, 'belt unblocked', () => o.board!.message(o.agent, 'all', line, tick, true));
      let put = '';
      if (o.hands.stow && r.gained && Object.keys(r.gained).length) put = await o.hands.stow(r.gained, [...jam.sources, ...(jam.shared?.sources ?? [])], async (p) => !o.board || (await o.board.check(o.agent, [{ x1: p.x, y1: p.y, x2: p.x, y2: p.y }], 'stash_into', { probe: true })).ok).catch((e) => `kept in the bag (${(e as Error).message.slice(0, 80)})`);
      return report(put ? `${line} Then ${put}.` : line, true, true);
    } catch (e) {
      o.failed?.(e);
      return report(`Belt: the belt ends could not be checked (${(e as Error).message.slice(0, 120)}).`, false, false);
    }
  };
}
