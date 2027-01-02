// A raw good that runs dry far from everybody (rig/src/ore-falls.ts), or a product that is no longer made because an input is short
// (rig/src/product-falls.ts): one agent a planet looks at the production window every 3 minutes, no model call. When much less is dug or made than
// in the hour before, the map is opened at the field, or at the machines and up the recipe to the first step that is short; also when one field
// stops while the others still make up for it. At most STEP_LOOKS looks at the map in one go, the rest before the next step. One board line says what is
// wrong and where, and the nearest free agent gets the job; who is under an order gets one line. Without power there is one line about the power and no
// job here. What was said is on the board: it holds over a restart. A job that ended, or was cut off, without anybody at the place and without the number
// rising is given again, to somebody else first.
// When a slow belt holds an ore back, the line names it (rig/src/slow-belt.ts).
// Drills without ore that somebody can see are the drill duty's (drill-duty.ts); neither takes a field the other has.
import { fallsOf, fieldFalls, fieldSaid, GOODS, judgeField, lookAtFields, rateNow, readMines, type Digger, type Fall, type FieldFall, type FieldHands, type FieldLook, type Gate } from '../../rig/src/ore-falls.ts';
import { isWanted, productFall, productNow, PRODUCTS, whyFell, type Steps, type Why } from '../../rig/src/product-falls.ts';
import { DRILLS, EMPTY, FIELD_GAP } from '../../rig/src/dry-drills.ts';
import { lookAtBrake, type Brake } from '../../rig/src/slow-belt.ts';
import type { Flows, GraphOf } from '../../rig/src/production.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Player } from '../../rig/src/player.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { FIGHT, MS_PER_TILE, OFFER_MS } from './belt-duty.ts';
import type { Board } from './board.ts';
import { afterAct } from './after-act.ts';
import { BACK_MS, fieldNamed, heldBack, HOUR_MS, JOB_MS, moveCall, openOrder, spent, THERE_TILES, TURNS, type DrillJob } from './drill-duty.ts';
import { recentTrouble } from './self-defence.ts';

/** How often the team looks at the production window for this, on each planet. */
export const WATCH_MS = 3 * 60_000;
/** How often an agent reads the board for a job, and tries again when the window could not be opened. */
export const ASK_MS = 60_000;
/** The same fall is said, and given as a job, again after this. */
export const SAY_MS = 30 * 60_000;
/** An attack this near to a field, or anywhere when all fell at once, is the cause. */
export const ATTACK_TILES = 60;
/** An agent with an order that is not reported done takes a job only this near to where it stands. */
export const ORDER_TILES = 60;
/** What two lines or two duties name this near to each other is one field: two of them on one ore can stand 33 tiles apart. */
export const SAME_FIELD = 25;
/** Looks at the map in one go, between two model steps. */
export const STEP_LOOKS = 2;
/** After all fell at once, one good alone is not told of for this long: they do not come back in the same minute. A product that
 *  nobody lacks, and a good that fell for want of power, are not looked at on the map again for as long. */
export const REST_MS = 10 * 60_000;
/** A field that stands is said again after this, while a machine stands for want of the good and no new field delivers; so many times. */
export const AGAIN_MS = 30 * 60_000, AGAIN = 3;
/** A field that was told of is over when it delivered for this long, and is the same field while its centre stays this near (or its named drill is in it). */
export const BACK_FOR_MS = 5 * 60_000, FIELD_SHIFT = 5;
/** When a job nobody was at is given again, and how often (drill-duty.ts). Here also: not when the number rose. */
export { BACK_MS, HOUR_MS, THERE_TILES, TURNS };
/** The number rose when this share of what was lost is back. */
export const RISE = 0.25;
/** At this share of the old rate a product is back. */
const BACK = 0.75;
const RAW = new Set([...GOODS.items, ...GOODS.fluids]);
const WATCH_KEY = 'ore-watch', JOB_KEY = 'ore-job', ALL = 'everything', POWER = 'power';

export type FallHands = {
  /** The graphs of the production window; undefined when opening it would disturb the agent. */
  flows(of: GraphOf): Promise<Flows | undefined>;
  /** How the fields of a good stand; only: those of these drills. Every look at the map here goes through the gate. */
  fields(good: string, gate: Gate, only?: Digger[]): Promise<FieldLook[]>;
  /** Why a product fell; undefined: nobody lacks it. */
  why(good: string, steps: Steps, gate: Gate): Promise<Why | undefined>;
  /** Whether a machine in sight stands for want of the good. */
  wanted(good: string, gate: Gate): Promise<boolean>;
  /** What brakes the line of an ore from the field there to its furnaces: a slow piece of belt, when a faster kind lies in store. */
  brake?(good: string, at: Pos, gate: Gate, trouble: () => Promise<boolean>): Promise<Brake | undefined>;
  /** The fields that stopped, and those seen to deliver. */
  mines(): Promise<{ fell: FieldFall[]; runs: (Pos & { good: string })[]; drills?: { x: number; y: number }[][]; dark: boolean }>;
  /** The team knows of this field now. */
  said(f: FieldFall): Promise<void>;
  /** The science packs that the research needs now, as far as it is known. */
  packs(): string[];
  self(): Promise<{ position: Pos }>;
  combat(): Promise<Combat>;
};
export const fallHandsOf = (p: FieldHands & Pick<Player, 'self'>, flows: FallHands['flows'], memory?: Memory, packs: () => string[] = () => [], stored?: (item: string, at: Pos) => Promise<number | undefined>): FallHands => ({
  flows, packs, ...(stored ? { brake: (good: string, at: Pos, gate: Gate, trouble: () => Promise<boolean>) => lookAtBrake(p, good, at, stored, gate, trouble) } : {}), fields: (good, gate, only) => lookAtFields(p, good, memory, only ? { only } : {}, gate), why: (good, steps, gate) => whyFell(p, good, steps, memory, gate), wanted: (good, gate) => isWanted(p, good, gate), self: () => p.self(), combat: () => readCombat(p.bridge, p.name),
  mines: async () => {
    const r = memory && await readMines(p);
    return memory && r?.surface === memory.surface ? fieldFalls(r, memory, Date.now()) : { fell: [], runs: [], dark: false };
  },
  said: async (f) => { if (memory) fieldSaid(memory, f, { tick: (await p.self()).tick, wall: Date.now() }); },
});
type FallBoard = Pick<Board, 'claimFuel' | 'message' | 'events' | 'orders' | 'proposal' | 'stocks' | 'combat'>;
export type FallDutyOptions = { agent: string; hands: FallHands; board: FallBoard; tick: () => Promise<number>; trouble?: () => boolean; now?: () => number; /** The look for a brake failed: the line goes out without it. */ failed?: (e: unknown) => void };

/** What a line is about: a good, one field of a good, everything at once, the power. */
const LINE = /^(?:(?:Ore|Product) fall, ([a-z-]+(?: field at -?[\d.]+, -?[\d.]+)?)|(Power) down): (.*)$/;
const FIELD = /(?:Field|Machines) at (-?[\d.]+), (-?[\d.]+): (\d+) of (\d+) ([a-z0-9-]+) (.*)$/, CAUSE = /Cause: ([a-z-]+)\. (?:Field|Machines) at /;
const goodOf = (key: string) => key.split(' ')[0]!;
const place = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const plain = (s: string) => s.replace(/[-_]/g, ' ');
/** What the line says of a field, by its state; a state that is not here is said by its own name and is no job. */
const SAYS: Record<string, string> = { dry: 'show no ore left', power: 'have low or no power', full: 'wait with a full output, and its users go short', unseen: 'out of sight', input: 'wait for', fuel: 'have no fuel' };
const fieldLine = (l: FieldLook) => `Field at ${place(l.at)}: ${l.count} of ${l.of} ${l.name} ${SAYS[l.state] ?? (l.state === 'working' ? 'in sight work' : `show ${plain(l.state)}`)}${l.guess ? ' (nobody knows what they dug)' : ''}.`;
const brakeLine = (b: Brake) => `Brake: ${b.full} of ${b.drills} drills wait with a full output, ${b.furnaces} furnace${b.furnaces === 1 ? ' has' : 's have'} no ore; the slowest belt between them is ${b.name} at ${place(b)} (${b.count} of it), ${b.stored} ${b.item} lie in store.${b.cut ? ' Not all of the line was read.' : ''}`;
const BRAKE = /the slowest belt between them is ([a-z-]+) at (-?[\d.]+), (-?[\d.]+) \((\d+) of it\), \d+ ([a-z-]+) lie in store/;
/** The board line of a product: how it hangs on the step that is short, and how that step stands. With a sentence more (on the fuel, or the brake), which
 *  comes last, as few links of the chain are kept as it takes for the line to stay under room characters: the board cuts a long one. */
function whyLine(w: Why, room = Infinity, more = w.fuel): string {
  const links = w.chain.flatMap((s, i) => { const next = w.chain[i + 1]; return s.makers && next ? [`${plain(s.good)} waits for ${plain(next.good)} at ${place(s.makers.at)}`] : []; });
  const end = w.chain.at(-1)!, user = w.chain.at(-2)?.makers, m = end.makers ?? user;
  const stands = end.field ? fieldLine(end.field) : !m ? '' : `Machines at ${place(m.at)}: ${m.count} of ${m.of} ${m.name} ${SAYS[m.state]}${m.state !== 'input' ? '' : end.makers ? ` ${plain(w.missing ?? 'an input')}${w.from ? `, ${w.from.full ? 'there is enough' : 'it is made'} at ${place(w.from)} and ${w.from.full ? 'it does not' : 'too little does'} arrive` : ''}` : ` ${plain(end.good)}, and nothing in sight makes it`}.`;
  for (let keep = 4; ; keep--) {
    const shown = links.length <= keep ? links : keep ? [links[0]!, '...', ...links.slice(links.length - keep + 1)] : [];
    const line = `${shown.length ? `${shown.join(', ')}. ` : ''}Cause: ${end.good}. ${stands}${more ? ` ${more}` : ''}`;
    if (!more || !keep || line.length < room) return line;
  }
}

/** cause: the good that is short in the end, itself for a raw one. text: of a product, how it hangs together. */
type Report = { at: number; /** The rate a minute when it was said; undefined: the line names none of its own. */ now?: number; before: number; cause: string; text?: string; field?: { at: Pos; count: number; of: number; name: string; state: string; guess: boolean; rest: string } };
type Story = { report?: Report; /** How often it was said since it was over, and first when. */ times: number; first: number; /** When it was over. */ ended?: number; /** Who went there for that report and has not said that he is done. */ on?: { agent: string; at: number }; went: boolean; /** Since it was last taken: somebody was at the place, the number rose. */ there: boolean; rises: boolean; /** Everybody who took it, the last one last. */ turns: { agent: string; at: number }[]; offered: boolean; over: boolean };
/** The state that a line tells of. */
const stateOf = (text: string) => Object.keys(SAYS).find((k) => text.startsWith(SAYS[k]!)) ?? 'other';
/** What the board says, by what it is about. */
function stories(board: Pick<Board, 'events'>): Map<string, Story> {
  const all = new Map<string, Story>();
  for (const m of board.events('message')) {
    const x = String(m.text).match(LINE);
    if (!x) continue;
    const key = x[1] ?? POWER, text = x[3]!, s = all.get(key) ?? { times: 0, first: 0, went: false, there: false, rises: false, turns: [], offered: false, over: false };
    all.set(key, s);
    const f = text.match(FIELD);
    if (/^over/.test(text)) { s.over = true; s.ended = m.at; }
    else if (/ goes there\.$/.test(text)) { s.on = { agent: text.slice(0, -' goes there.'.length), at: m.at }; s.turns.push(s.on); s.went = true; s.there = s.rises = s.offered = false; }
    else if (/ is done there\.$| left it undone\.$/.test(text)) delete s.on;
    else if (/ is there\.$/.test(text)) s.there = true;
    else if (/^it rises, /.test(text)) s.rises = true;
    else if (/^offered to /.test(text)) s.offered = true;
    else Object.assign(s, { times: s.over ? 1 : s.times + 1, first: s.over || !s.times ? m.at : s.first, over: false, went: false, there: false, rises: false, offered: false, report: { at: m.at, ...(/^\d+ a minute, /.test(text) ? { now: parseInt(text) } : {}), before: Number(text.match(/, (\d+) (?:before|at best)/)?.[1] ?? 0), cause: text.match(CAUSE)?.[1] ?? goodOf(key), ...(CAUSE.test(text) ? { text } : {}),
      ...(f ? { field: { at: { x: +f[1]!, y: +f[2]! }, count: +f[3]!, of: +f[4]!, name: f[5]!, state: stateOf(f[6]!), guess: /nobody knows/.test(f[6]!), rest: f[6]! } } : {}) } });
  }
  return all;
}

/** Who is at the field of a fall there now, for the drill duty. */
export function fallWorker(board: Pick<Board, 'events'>, at: Pos, now: number): string | undefined {
  for (const s of stories(board).values()) {
    const f = s.report?.field;
    if (s.on && now - s.on.at < JOB_MS && f && Math.hypot(f.at.x - at.x, f.at.y - at.y) <= SAME_FIELD) return s.on.agent;
  }
  return undefined;
}

/** What is to be done there, by the state of the field. */
function cure(good: string, f: NonNullable<Report['field']>): string {
  const move = f.name in DRILLS ? `call ${moveCall({ ore: good, at: f.at })}, first with dry_run true, then with dry_run false until it names nothing under next` : `build a new mine of ${plain(good)} with build_mine on rich ground`;
  const belt = GOODS.fluids.includes(good) ? 'follow the pipe to its users: a pump without power, a gap or a full tank holds it up' : 'follow the belt from there to where it stands still: clear_belt takes off what nobody there uses, and what puts it on is stopped first';
  const slow = f.rest.match(BRAKE);
  if (slow) return `The belt holds it up, not the ore: get ${slow[5]} from the store into your bag, ${slow[4]} for all of it, and call upgrade with ${slow[5]}, name ${slow[1]} and an area round ${slow[2]}, ${slow[3]}, first with dry_run true. Go on along the line towards the furnaces until no ${slow[1]} is left in it.`;
  switch (f.state) {
    case 'dry': return `The ground is empty: ${move}.`;
    case 'fuel': return `They have no fuel: refuel_round brings a first load, then see why the belt or inserter that feeds them stands still.`;
    case 'input': return `They ${f.rest} Walk there and look (look_around): ${/ arrive\.$/.test(f.rest) ? `${belt}; an inserter without power or a chest that nobody fills holds it up too` : `find where it came from (a belt, a chest, a train, a platform), bring that back or build what makes it, and bring a first load by hand`}.`;
    case 'full': return `What they dig does not get through: ${belt}.`;
    default: return [`From here nobody sees how they stand. Walk there and look (look_around), then do what fits:`, ...(GOODS.fluids.includes(good) ? [] : ['- no minable resources: say where with board_message, the job of moving the drills follows once they were seen;']), `- no power: call fix_power with name ${f.name}, x ${place(f.at).replace(', ', ', y ')};`, `- full output while the users go short: ${belt}.`, 'When the users themselves stand and need none, it is no fault: leave it.'].join('\n');
  }
}
const jobText = (good: string, r: Report & { field: NonNullable<Report['field']> }, line: string) => [
  `Bring back the ${plain(good)} before your goal. You alone have this job. ${line}`,
  cure(r.cause, r.field),
  `Look at production (look_production, 1m) at the end: ${plain(good)} was ${r.before} a minute before. Then call finish_task with status done, or failed with the reason.`,
].join('\n');

export function fallDuty(o: FallDutyOptions): { /** The job, when one is due and this agent is the one to take it. waits: its open orders all wait, so it has nothing else to do; with one not reported done the job is within ORDER_TILES. No model call and no walking here. */ job(waits?: boolean): Promise<DrillJob | undefined>;
  /** Before a step: looks when the team is due to, and gives an agent under an order one line about a fall nobody took for OFFER_MS. */ offer(): Promise<string | undefined>;
  /** The agent is on another surface. */ moved(): void } {
  const trouble = o.trouble ?? recentTrouble, now = o.now ?? Date.now;
  let watched = -Infinity, asked = -Infinity, stepped = -Infinity, trips = 0; // asked: between tasks, stepped: before a step; a step just made keeps no job back
  /** Falls that are none (the users stand, the belt is full, nobody lacks it), by good: until when the map is not opened for them again. */
  const quiet = new Map<string, number>();
  const rest = (key: string, ms: number) => { quiet.set(key, now() + ms); };
  /** The job this agent's task is about now, and the places where it is there. */
  let mine: { key: string; places: Pos[]; there: boolean } | undefined, checked = false;
  const say = async (key: string, text: string) => { await o.board.message(o.agent, 'all', `${key === POWER ? 'Power down' : `${key === ALL || RAW.has(goodOf(key)) ? 'Ore' : 'Product'} fall, ${key}`}: ${text}`, await o.tick(), true); };
  const attackSince = async (minutes: number, near?: Pos) => (await o.board.stocks(o.agent, (b) => b.hot.map((h) => ({ ...h }))))
    .find((h) => now() - h.at <= (minutes + 2) * 60_000 && (!near || Math.hypot(h.x - near.x, h.y - near.y) <= ATTACK_TILES));
  /** Says once that this agent is at the place of its job. */
  const arrived = async () => {
    if (!mine || mine.there) return;
    const me = (await o.hands.self()).position;
    if (!mine.places.some((p) => Math.hypot(p.x - me.x, p.y - me.y) <= THERE_TILES)) return;
    await say(mine.key, `${o.agent} is there.`);
    mine.there = true;
  };
  /** A job that this agent had when its process ended, or when it left the planet, is nobody's: it is open again. */
  const letGo = async () => {
    if (checked) return;
    const had = [...stories(o.board)].filter(([, s]) => s.on?.agent === o.agent && now() - s.on.at < JOB_MS);
    for (const [key] of had) await say(key, `${o.agent} left it undone.`);
    if (had.length) await o.board.claimFuel(o.agent, [JOB_KEY], 0);
    checked = true;
  };
  const running = (s: Story | undefined, ms = SAY_MS) => !!s?.report && !s.over && now() - s.report.at < ms;
  const due = (key: string) => !running(stories(o.board).get(key)) && now() >= (quiet.get(key) ?? 0);

  /** One look at the window and what follows from it; it goes on at the next call when the looks at the map were used up. */
  type Task = { at: number; trip: number; graph: Flows; products: string[]; mines: Awaited<ReturnType<FallHands['mines']>>; steps: Steps; seen: Map<string, unknown> };
  let task: Task | undefined;
  /** Since when this process sees a told field deliver, by its line. */
  const delivers = new Map<string, number>();
  const LATER = new Error('the rest before the next step');
  const inTrouble = async () => trouble() || !!underAttack(await o.hands.combat());
  const gateOf = (t: Task): Gate => {
    let looks = 0;
    return async <T>(what: string, look: () => Promise<T>): Promise<T> => {
      if (t.seen.has(what)) return t.seen.get(what) as T;
      if (looks >= STEP_LOOKS || (looks > 0 && await inTrouble())) throw LATER;
      looks++;
      const got = await look();
      t.seen.set(what, got);
      return got;
    };
  };

  /** One look for the team, or the rest of the last one: says what fell and what came back. */
  async function watch(): Promise<void> {
    if (task && now() - task.at > REST_MS) task = undefined; // an attack came between: what was seen is old
    if (!task) {
      if (now() - watched < ASK_MS) return;
      watched = now();
      if (!(await o.board.claimFuel(o.agent, [WATCH_KEY], WATCH_MS)).length) return; // a teammate has this turn
      const trip = trips, products = [...new Set([...PRODUCTS, ...o.hands.packs()])], graph = await o.hands.flows({ items: [...GOODS.items, ...products], fluids: GOODS.fluids });
      if (trip !== trips) return;
      if (!graph) { await o.board.claimFuel(o.agent, [WATCH_KEY], 0); return; } // not now: whoever can looks next
      watched = now() + WATCH_MS - ASK_MS;
      const mines = await o.hands.mines();
      if (trip !== trips) return;
      task = { at: now(), trip, graph, products, mines, steps: new Map(), seen: new Map() };
    }
    const t = task;
    try { await judge(t, gateOf(t)); } catch (e) { if (e === LATER) return; task = undefined; throw e; }
    if (task === t) task = undefined;
  }

  /** Runs again from the start when it was stopped: what was seen is kept in the task, what was said is on the board. */
  async function judge(t: Task, gate: Gate): Promise<void> {
    const { graph, mines, products } = t, gone = () => t.trip !== trips;
    const { falls, together } = fallsOf(Object.fromEntries(Object.entries(graph).filter(([good]) => !products.includes(good))));
    const less = products.flatMap((good) => (graph[good] && productFall(good, graph[good].made)) ?? []).sort((a, b) => b.minutes - a.minutes);
    for (const [key, s] of stories(o.board)) {
      if (!s.report || s.over) continue;
      const f = graph[key], at = s.report.field?.at, { now: low, before } = s.report, rate = f ? (products.includes(key) ? productNow(f.made) : rateNow(f)) : 0;
      if (s.went && !s.there && !s.rises && low !== undefined && rate < before * BACK && rate >= low + (before - low) * RISE) { await say(key, `it rises, ${Math.round(rate)} a minute.`); continue; }
      if (falls.some((x) => x.good === key)) continue;
      if (key === POWER) { if (!mines.dark && !falls.length && !less.length) await say(key, 'over.'); }
      else if (key === ALL) { if (!falls.length) await say(key, 'over.'); }
      else if (key !== goodOf(key)) {
        // this field and no neighbour of its ore
        const all = [...mines.runs.map((x, i) => ({ ...x, diggers: mines.drills?.[i], runs: true })), ...mines.fell.map((x) => ({ ...x.at, good: x.good, diggers: x.diggers, runs: false }))].filter((x) => x.good === goodOf(key));
        if (!ownOf(all, key, at)?.runs) delivers.delete(key);
        else if (now() - (delivers.get(key) ?? delivers.set(key, now()).get(key)!) >= BACK_FOR_MS) await say(key, 'over, the field delivers.');
      }
      else if (f && rate >= before * (products.includes(key) ? BACK : 0.5)) await say(key, `over, ${Math.round(rate)} a minute.`);
    }
    const story = (key: string) => stories(o.board).get(key), since = (at: number | undefined) => at !== undefined && now() - at < REST_MS;
    /** The power is down, or came back a moment ago: what still falls hangs on it. */
    const cut = () => running(story(POWER)) || (!!story(POWER)?.over && since(story(POWER)!.ended));
    const dark = async (l: { at: Pos; name: string; count: number; of: number }, good: string) => {
      rest(good, REST_MS);
      if (!cut()) await say(POWER, `${l.count} of ${l.of} ${l.name} at ${place(l.at)} have low or no power; less ${[...new Set([goodOf(good), ...falls.map((f) => f.good), ...less.map((f) => f.good)])].map(plain).join(', ')} since.`);
    };
    if (together) {
      const l = (await o.hands.fields(falls[0]!.good, gate)).find((x) => x.state === 'power' && !x.guess), hit = l ? undefined : await attackSince(falls[0]!.minutes);
      if (gone()) return;
      if (l) return dark(l, falls[0]!.good);
      if (cut() || !due(ALL)) return;
      return say(ALL, `${falls.map((f) => `${plain(f.good)} (${f.before} a minute before)`).join(', ')} fell at once, ${falls[0]!.minutes} min ago. ${hit ? `An attack at ${place(hit)} began with it.` : 'It is no matter of one field; the cause was not seen.'}`);
    }
    if (running(story(ALL), REST_MS)) return; // what is left of a fall of everything that was named
    for (const f of mines.fell) {
      const own = fieldStory(f), key = own?.[0] ?? `${f.good} field at ${place(f.at)}`, s = own?.[1].over ? undefined : own?.[1], made = graph[f.good]?.made ?? [];
      const ended = own?.[1].over ? own[1].ended! : undefined;
      // over a moment ago: it starts anew only when less is made in all than at that end
      if (ended !== undefined && now() - ended < SAY_MS) { const m = Math.floor((now() - ended) / 60_000); if (rateNow(graph[f.good]) > rateNow({ made: made.slice(m), used: [] }) * 0.95) continue; }
      if (now() < (quiet.get(key) ?? 0) || !graph[f.good]?.used.some((v) => v > 0)) continue;
      if (f.diggers.some((d) => fieldNamed(o.board, d, FIELD_GAP, now()) || (!s && named(f.good, d, FIELD_GAP, 'dry')))) { await o.hands.said(f); continue; }
      if (s && (now() - s.report!.at < AGAIN_MS || s.times > AGAIN || (s.on && now() - s.on.at < JOB_MS))) { await o.hands.said(f); continue; }
      if (s || f.known) {
        if (f.moved) continue;
        const wanted = await o.hands.wanted(f.good, gate);
        if (gone()) return;
        if (!wanted) { rest(key, REST_MS); continue; }
      }
      const l = (await o.hands.fields(f.good, gate, f.diggers))[0];
      if (gone()) return;
      // what was seen empty stays empty: also when nobody sees it at this moment, or only those that work
      const dry: FieldLook | undefined = l?.state === 'dry' ? l : ['unseen', 'working'].includes(l?.state ?? '') && f.empty.length >= f.diggers.length / 2 ? { ...judgeField(f.empty.map((d) => ({ ...d, status: EMPTY }))), of: f.diggers.length } : undefined;
      if (l?.state === 'power') { rest(key, REST_MS); await dark(l, f.good); }
      else if (dry) { await say(key, `${s ? `still so after ${Math.round((now() - s.first) / 60_000)} min` : 'this one stopped'}, ${Math.round(rateNow(graph[f.good]))} a minute in all, ${Math.round(made.reduce((n, v) => n + v, 0) / made.length)} before. ${fieldLine(dry)}`); await o.hands.said(f); }
      else rest(key, REST_MS);
    }
    for (const f of falls) {
      if (!due(f.good)) continue;
      const looks = await o.hands.fields(f.good, gate), l = looks.find((x) => x.state === 'power' && !x.guess);
      if (gone()) return;
      if (l) { await dark(l, f.good); continue; }
      const line = await cause(f, looks, falls.some((x) => x !== f && x.minutes >= f.minutes), cut(), gate);
      if (gone()) return;
      if (line) await say(f.good, line); else if (line === undefined) rest(f.good, cut() ? REST_MS : SAY_MS);
    }
    const lines = new Map<string, { f: Fall; why: Why; also: string[]; more?: string }>();
    for (const f of less) {
      if (!due(f.good)) continue;
      const w = await o.hands.why(f.good, t.steps, gate), end = w?.chain.at(-1);
      if (gone()) return;
      if (!w || !end) { rest(f.good, REST_MS); continue; }
      const stands = end.makers?.state === 'power' ? end.makers : end.field?.state === 'power' ? end.field : undefined;
      if (stands) { await dark(stands, f.good); continue; }
      const line = whyLine(w), at = line.match(FIELD), key = `${end.good} ${at?.[1]} ${at?.[2]}`, same = lines.get(key);
      if (same) same.also.push(f.good);
      else if (!at || !named(end.good, { x: +at[1]!, y: +at[2]! }, SAME_FIELD, stateOf(at[6]!))) {
        const slow = end.makers?.state === 'input' && w.missing && w.from ? await brake(w.missing, w.from, gate) : undefined;
        if (gone()) return;
        lines.set(key, { f, why: w, also: [], ...(slow ? { more: brakeLine(slow) } : {}) });
      } else rest(f.good, SAY_MS);
    }
    for (const { f, why, also, more } of lines.values()) {
      for (const good of also) rest(good, SAY_MS);
      const head = `${f.now} a minute, ${f.before} at best in the last hour${also.length ? `; less ${also.map(plain).join(', ')} too` : ''}. `;
      await say(f.good, head + whyLine(why, 500 - `Product fall, ${f.good}: ${head}`.length, more));
    }
  }

  /** The one of these fields that a line is about: the one with the drill it names, else the nearest to the place of its key within FIELD_SHIFT. */
  const ownOf = <T extends Pos & { diggers?: Pos[] }>(all: T[], key: string, drill: Pos | undefined): T | undefined => {
    const [x, y] = key.split(' field at ')[1]!.split(', ').map(Number), far = (a: Pos) => Math.hypot(a.x - x!, a.y - y!);
    return all.find((f) => f.diggers?.some((d) => d.x === drill?.x && d.y === drill?.y)) ?? all.filter((f) => far(f) <= FIELD_SHIFT).sort((a, b) => far(a) - far(b))[0];
  };
  /** What the board says of this field alone, over or not: a neighbour of its ore is another story. */
  const fieldStory = (f: FieldFall) => [...stories(o.board)].filter(([key, s]) => s.report && key.startsWith(`${f.good} field at `) && ownOf([{ ...f.at, diggers: f.diggers }], key, s.report.field?.at))
    .sort(([, a], [, b]) => Number(a.over) - Number(b.over) || b.report!.at - a.report!.at)[0];
  /** Whether a line that is not over already says so of that good within so many tiles: that the field is empty, or the same state. One that says less
   *  (out of sight, at work) hides nothing that came after it. */
  const named = (cause: string, at: Pos, tiles: number, state: string) => [...stories(o.board).values()].some((s) => running(s) && s.report!.cause === cause && s.report!.field && ['dry', state].includes(s.report!.field.state) && Math.hypot(s.report!.field.at.x - at.x, s.report!.field.at.y - at.y) <= tiles);

  const brake = async (good: string, at: Pos, gate: Gate): Promise<Brake | undefined> => {
    try { return GOODS.items.includes(good) ? await o.hands.brake?.(good, at, gate, inTrouble) : undefined; } catch (e) { if (e === LATER) throw e; o.failed?.(e); return undefined; }
  };
  /** The board line of a fall; undefined: it is none, empty: nothing to say this time. later: another good fell before it. cut: the power is or was down. */
  async function cause(f: Fall, looks: FieldLook[], later: boolean, cut: boolean, gate: Gate): Promise<string | undefined> {
    const stands = looks.filter((l) => (SAYS[l.state] === undefined ? l.state !== 'working' && !l.guess : l.state === 'dry')).sort((a, b) => b.count - a.count)[0];
    const unseen = looks.find((l) => l.state === 'unseen'), full = looks.find((l) => l.state === 'full' && !l.guess);
    // nothing digs it here (by hand, or made). Or the users stopped first and drills wait with a full output: nobody needs more, whatever stands empty
    // beside them; or they stand for want of the good that fell before it (calcite, when the coal it is used with is gone)
    if (!looks.length || (full && (later || f.usedMinutes > f.minutes))) return undefined;
    const rate = `${f.now} a minute, ${f.before} before, for ${f.minutes} min.`;
    if (stands) return named(f.good, stands.at, SAME_FIELD, stateOf(SAYS[stands.state] ?? '')) ? undefined : `${rate} ${fieldLine(stands)}`;
    if (cut || (unseen && named(f.good, unseen.at, SAME_FIELD, 'dry'))) return undefined;
    if (f.rising && !unseen) return ''; // it came back by itself
    const l = full ?? unseen ?? looks[0]!, hit = await attackSince(f.minutes, l.at);
    if (hit) return `${rate} An attack at ${place(hit)} began with it, near the field at ${place(l.at)}.`;
    const slow = ['full', 'working'].includes(l.state) && !l.guess ? await brake(f.good, l.at, gate) : undefined;
    if (slow) return `${rate} ${fieldLine({ ...l, state: 'full', count: slow.full, of: slow.drills })} ${brakeLine(slow)}`;
    // a full belt: the users stopped with it and need none. Only when they went on for a while does something hold it up on the way.
    if (full) return f.minutes > f.usedMinutes ? `${rate} ${fieldLine(full)}` : undefined;
    // nobody sees the field: it may be as full. Only a machine that stands for want of the good says that it is not.
    return !unseen || await o.hands.wanted(f.good, gate) ? `${rate} ${fieldLine(l)}` : undefined;
  }

  /** Every place a job for the field leads to: the field, where the missing thing is made, the slow belt. */
  const placesOf = (f: { at: Pos; rest: string }): Pos[] => [f.at, ...[...f.rest.matchAll(/ (?:made|enough|is [a-z-]+) at (-?[\d.]+), (-?[\d.]+)/g)].map((m) => ({ x: +m[1]!, y: +m[2]! }))];

  /** The falls this agent may take now, the nearest first. */
  const open = async (wait: number) => {
    const me = (await o.hands.self()).position, near = (a: Pos) => Math.hypot(a.x - me.x, a.y - me.y);
    const fighter = o.board.combat()?.by; // also when he takes the team's work meanwhile: an attack calls him away first
    return [...stories(o.board)].flatMap(([key, s]) => {
      const f = s.report?.field, good = goodOf(key);
      if (heldBack(s.turns, o.agent, fighter, now(), s.went)) return [];
      if (!f || ['other', 'power'].includes(f.state) || s.over || (s.went && (s.there || s.rises)) || (s.on && now() - s.on.at < JOB_MS)) return [];
      const age = now() - s.report!.at;
      if (age < wait + near(f.at) * MS_PER_TILE || age > SAY_MS + WATCH_MS || (/dry|unseen/.test(f.state) && fieldNamed(o.board, f.at, SAME_FIELD, now()))) return [];
      const name = `${plain(good)[0]!.toUpperCase()}${plain(good).slice(1)}`, rest = `Field at ${place(f.at)}: ${f.count} of ${f.of} ${f.name} ${f.rest}`;
      return [{ key, good, s, report: { ...s.report!, field: f }, line: s.report!.text ? `${name}: ${s.report!.text}` : key !== good ? `One field of ${plain(good)} stopped. ${rest}` : `${name} fell far below the ${s.report!.before} a minute before. ${rest}` }];
    }).sort((a, b) => near(a.report.field.at) - near(b.report.field.at));
  };
  return {
    job: async (waits = false) => {
      await letGo();
      if (trouble() || (!task && now() - asked < ASK_MS)) return undefined;
      const orders = await o.board.orders(o.agent);
      if (orders.length && (!waits || orders.some((p) => FIGHT.test(p.text))) || underAttack(await o.hands.combat())) return undefined;
      asked = now();
      await watch();
      // with an order not reported done, only a place close by: the walk there and back is what the order would lose
      const me = openOrder(o.board, o.agent, orders) ? (await o.hands.self()).position : undefined;
      const c = await o.hands.combat();
      const x = (await open(0)).find((y) => !spent(y.s.turns, now()) && !underAttack(c, placesOf(y.report.field)) && (!me || Math.hypot(y.report.field.at.x - me.x, y.report.field.at.y - me.y) <= ORDER_TILES));
      if (!x || !(await o.board.claimFuel(o.agent, [JOB_KEY], JOB_MS)).length) return undefined;
      const trip = trips;
      await say(x.key, `${o.agent} goes there.`);
      mine = { key: x.key, places: placesOf(x.report.field), there: false };
      const end = async (how: string) => {
        try {
          if (trip !== trips) return; // on another planet now, whose board page this is not
          await arrived().catch(() => {}); // dead, or nothing to read: then nobody was seen there
          await afterAct(o.board, 'fall job over', () => say(x.key, `${o.agent} ${how}.`));
        } finally { mine = undefined; await o.board.claimFuel(o.agent, [JOB_KEY], 0).catch(() => []); } // it lapses by itself
      };
      return { text: jobText(x.good, x.report, x.line), done: () => end('is done there'), left: () => end('left it undone') };
    },
    offer: async () => {
      await letGo();
      await arrived();
      if (trouble() || (!task && now() - stepped < ASK_MS) || underAttack(await o.hands.combat())) return undefined;
      stepped = now();
      await watch();
      const orders = await o.board.orders(o.agent);
      if (mine || !orders.length || orders.some((p) => FIGHT.test(p.text))) return undefined; // with a job of its own, the claim below would let go of it
      const c = await o.hands.combat();
      const x = (await open(OFFER_MS)).find((y) => !y.s.offered && !underAttack(c, placesOf(y.report.field)));
      if (!x || !(await o.board.claimFuel(o.agent, [JOB_KEY], ASK_MS)).length) return undefined;
      await say(x.key, `offered to ${o.agent}.`);
      await o.board.claimFuel(o.agent, [JOB_KEY], 0);
      return `${x.line} Nobody is free. Your order stays first; when it allows: ${cure(x.report.cause, x.report.field)}`;
    },
    moved: () => { trips++; quiet.clear(); delivers.clear(); task = mine = undefined; checked = false; watched = asked = stepped = -Infinity; },
  };
}
