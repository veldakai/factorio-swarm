// A raw good that runs dry far from everybody (rig/src/ore-falls.ts), or a product that is no longer made because an input is short
// (rig/src/product-falls.ts): one agent a planet looks at the production window every 3 minutes, no model call. When much less is dug or made than
// in the hour before, the map is opened at the field, or at the machines and up the recipe to the first step that is short; also when one field
// stops while the others still make up for it. One board line says what is wrong and where, and the nearest free agent gets the job; who is under an
// order gets one line. What was said is on the board: it holds over a restart. Drills without ore that somebody can see are the drill duty's (drill-duty.ts); neither takes a field the other has.
import { fallsOf, fieldFalls, GOODS, lookAtFields, rateNow, readMines, type Digger, type Fall, type FieldFall, type FieldHands, type FieldLook } from '../../rig/src/ore-falls.ts';
import { productFall, PRODUCTS, whyFell, type Steps, type Why } from '../../rig/src/product-falls.ts';
import { DRILLS } from '../../rig/src/dry-drills.ts';
import type { Flows, GraphOf } from '../../rig/src/production.ts';
import { readCombat, type Combat } from '../../rig/src/combat.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Player } from '../../rig/src/player.ts';
import { underAttack } from '../../rig/src/routines/repair-area.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { FIGHT, MS_PER_TILE, OFFER_MS } from './belt-duty.ts';
import type { Board } from './board.ts';
import { fieldNamed, JOB_MS, moveCall, type DrillJob } from './drill-duty.ts';
import { recentTrouble } from './self-defence.ts';

/** How often the team looks at the production window for this, on each planet. */
export const WATCH_MS = 3 * 60_000;
/** How often an agent reads the board for a job, and tries again when the window could not be opened. */
export const ASK_MS = 60_000;
/** The same fall is said, and given as a job, again after this. */
export const SAY_MS = 30 * 60_000;
/** An attack this near to a field, or anywhere when all fell at once, is the cause. */
export const ATTACK_TILES = 60;
/** The other duty has a field when it named drills this near to it. */
export const SAME_FIELD = 60;
/** After all fell at once, one good alone is not told of for this long: they do not come back in the same minute. A product whose machines did not
 *  wait is not looked at on the map again for as long. */
export const REST_MS = 10 * 60_000;
/** One field, seen again: its middle moves a little when drills are moved. */
const ONE_FIELD = 40;
const RAW = new Set([...GOODS.items, ...GOODS.fluids]);
const WATCH_KEY = 'ore-watch', JOB_KEY = 'ore-job', ALL = 'everything';

export type FallHands = {
  /** The graphs of the production window; undefined when opening it would disturb the agent. */
  flows(of: GraphOf): Promise<Flows | undefined>;
  /** How the fields of a good stand; only: those of these drills. */
  fields(good: string, only?: Digger[]): Promise<FieldLook[]>;
  /** Why a product fell; undefined: its machines do not wait. */
  why(good: string, steps: Steps): Promise<Why | undefined>;
  /** The fields that stopped since this agent looked last, and those that deliver. */
  mines(): Promise<{ fell: FieldFall[]; runs: (Pos & { good: string })[] }>;
  /** The science packs that the research needs now, as far as it is known. */
  packs(): string[];
  self(): Promise<{ position: Pos }>;
  combat(): Promise<Combat>;
};
export const fallHandsOf = (p: FieldHands & Pick<Player, 'self'>, flows: FallHands['flows'], memory?: Memory, packs: () => string[] = () => []): FallHands => ({
  flows, packs, fields: (good, only) => lookAtFields(p, good, memory, only ? { only } : {}), why: (good, steps) => whyFell(p, good, steps, memory), self: () => p.self(), combat: () => readCombat(p.bridge, p.name),
  mines: async () => {
    const r = memory && await readMines(p);
    return memory && r?.surface === memory.surface ? fieldFalls(r, memory, Date.now()) : { fell: [], runs: [] };
  },
});
type FallBoard = Pick<Board, 'claimFuel' | 'message' | 'events' | 'orders' | 'stocks'>;
export type FallDutyOptions = { agent: string; hands: FallHands; board: FallBoard; tick: () => Promise<number>; trouble?: () => boolean; now?: () => number };

const LINE = /^(?:Ore|Product) fall, ([a-z-]+): (.*)$/, FIELD = /(?:Field|Machines) at (-?[\d.]+), (-?[\d.]+): (\d+) of (\d+) ([a-z0-9-]+) (.*)$/, CAUSE = /Cause: ([a-z-]+)\. (?:Field|Machines) at /, ONE = 'one field stopped, ';
const place = (p: Pos) => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const plain = (s: string) => s.replace(/[-_]/g, ' ');
/** What the line says of a field, by its state; a state that is not here is said by its own name and is no job. */
const SAYS: Record<string, string> = { dry: 'show no ore left', power: 'have no power', full: 'wait with a full output, and its users go short', unseen: 'out of sight', input: 'wait for', fuel: 'have no fuel' };
const fieldLine = (l: FieldLook) => `Field at ${place(l.at)}: ${l.count} of ${l.of} ${l.name} ${SAYS[l.state] ?? (l.state === 'working' ? 'in sight work' : `show ${plain(l.state)}`)}${l.map ? ' on the map' : ''}${l.guess ? ' (nobody knows what they dug)' : ''}.`;
/** The board line of a product: how it hangs on the step that is short, and how that step stands. */
function whyLine(w: Why): string {
  const links = w.chain.flatMap((s, i) => { const next = w.chain[i + 1]; return s.makers && next ? [`${plain(s.good)} waits for ${plain(next.good)} at ${place(s.makers.at)}`] : []; });
  if (links.length > 4) links.splice(1, links.length - 4, '...'); // the board cuts a long line
  const end = w.chain.at(-1)!, user = w.chain.at(-2)?.makers, m = end.makers ?? user;
  const stands = end.field ? fieldLine(end.field) : !m ? '' : `Machines at ${place(m.at)}: ${m.count} of ${m.of} ${m.name} ${SAYS[m.state]}${m.state !== 'input' ? '' : end.makers ? ` ${plain(w.missing ?? 'an input')}${w.from ? `, there is enough at ${place(w.from)} and it does not arrive` : ''}` : ` ${plain(end.good)}, and nothing in sight makes it`}.`;
  return `${links.length ? `${links.join(', ')}. ` : ''}Cause: ${end.good}. ${stands}`;
}

/** cause: the good that is short in the end, itself for a raw one. one: only one field of it stopped. text: of a product, how it hangs together. */
type Report = { at: number; before: number; cause: string; one: boolean; text?: string; field?: { at: Pos; count: number; of: number; name: string; state: string; guess: boolean; rest: string } };
type Story = { report?: Report; /** Who went there for that report and has not said that he is done. */ on?: { agent: string; at: number }; went: boolean; offered: boolean; over: boolean };
/** What the board says of the fall of each good. */
function stories(board: Pick<Board, 'events'>): Map<string, Story> {
  const all = new Map<string, Story>();
  for (const m of board.events('message')) {
    const x = String(m.text).match(LINE);
    if (!x) continue;
    const [, good, text] = x as unknown as [string, string, string], s = all.get(good) ?? { went: false, offered: false, over: false };
    all.set(good, s);
    const f = text.match(FIELD);
    if (/^over/.test(text)) s.over = true;
    else if (/ goes there\.$/.test(text)) { s.on = { agent: text.slice(0, -' goes there.'.length), at: m.at }; s.went = true; }
    else if (/ is done there\.$/.test(text)) delete s.on;
    else if (/^offered to /.test(text)) s.offered = true;
    else Object.assign(s, { over: false, went: false, offered: false, report: { at: m.at, before: Number(text.match(/, (\d+) before/)?.[1] ?? 0), cause: text.match(CAUSE)?.[1] ?? good, one: text.startsWith(ONE), ...(CAUSE.test(text) ? { text } : {}),
      ...(f ? { field: { at: { x: +f[1]!, y: +f[2]! }, count: +f[3]!, of: +f[4]!, name: f[5]!, state: Object.keys(SAYS).find((k) => f[6]!.startsWith(SAYS[k]!)) ?? 'other', guess: /nobody knows/.test(f[6]!), rest: f[6]! } } : {}) } });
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
  const power = (name: string) => `call fix_power with name ${name}, x ${place(f.at).replace(', ', ', y ')}`;
  const belt = GOODS.fluids.includes(good) ? 'follow the pipe to its users: a pump without power, a gap or a full tank holds it up' : 'follow the belt from there to where it stands still: clear_belt takes off what nobody there uses, and what puts it on is stopped first';
  switch (f.state) {
    case 'dry': return `The ground is empty: ${move}.`;
    case 'power': return `They have no power: ${power(f.name)}.`;
    case 'fuel': return `They have no fuel: refuel_round brings a first load, then see why the belt or inserter that feeds them stands still.`;
    case 'input': return `They ${f.rest} Walk there and look (look_around): ${/does not arrive/.test(f.rest) ? `${belt}; an inserter without power or a chest that nobody fills holds it up too` : `find where it came from (a belt, a chest, a train, a platform), bring that back or build what makes it, and bring a first load by hand`}.`;
    case 'full': return `What they dig does not get through: ${belt}.`;
    default: return [`From here nobody sees how they stand. Walk there and look (look_around), then do what fits:`, ...(GOODS.fluids.includes(good) ? [] : [`- no minable resources: ${move};`]), `- no power: ${power(f.name)};`, `- full output while the users go short: ${belt}.`, 'When the users themselves stand and need none, it is no fault: leave it.'].join('\n');
  }
}
const jobText = (good: string, r: Report & { field: NonNullable<Report['field']> }, line: string) => [
  `Bring back the ${plain(good)} before your goal. You alone have this job. ${line}`,
  cure(r.cause, r.field),
  `Look at production (look_production, 1m) at the end: ${plain(good)} was ${r.before} a minute before. Then call finish_task with status done, or failed with the reason.`,
].join('\n');

export function fallDuty(o: FallDutyOptions): { /** The job, when one is due and this agent is the one to take it. No model call and no walking here. */ job(): Promise<DrillJob | undefined>;
  /** Before a step: looks when the team is due to, and gives an agent under an order one line about a fall nobody took for OFFER_MS. */ offer(): Promise<string | undefined>;
  /** The agent is on another surface. */ moved(): void } {
  const trouble = o.trouble ?? recentTrouble, now = o.now ?? Date.now;
  let watched = -Infinity, asked = -Infinity, stepped = -Infinity, trips = 0; // asked: between tasks, stepped: before a step; a step just made keeps no job back
  /** Falls that are none (the users stand, the belt is full), by good: not looked at on the map again for SAY_MS. */
  const quiet = new Map<string, number>();
  const say = async (good: string, rest: string) => { await o.board.message(o.agent, 'all', `${good === ALL || RAW.has(good) ? 'Ore' : 'Product'} fall, ${good}: ${rest}`, await o.tick(), true); };
  const attackSince = async (minutes: number, near?: Pos) => (await o.board.stocks(o.agent, (b) => b.hot.map((h) => ({ ...h }))))
    .find((h) => now() - h.at <= (minutes + 2) * 60_000 && (!near || Math.hypot(h.x - near.x, h.y - near.y) <= ATTACK_TILES));
  const due = (s: Story | undefined) => !s?.report || s.over || now() - s.report.at >= SAY_MS;

  /** One look for the team: says what fell and what came back. */
  async function watch(): Promise<void> {
    if (now() - watched < ASK_MS) return;
    watched = now();
    if (!(await o.board.claimFuel(o.agent, [WATCH_KEY], WATCH_MS)).length) return; // a teammate has this turn
    const trip = trips, products = [...new Set([...PRODUCTS, ...o.hands.packs()])], graph = await o.hands.flows({ items: [...GOODS.items, ...products], fluids: GOODS.fluids });
    if (trip !== trips) return;
    if (!graph) { await o.board.claimFuel(o.agent, [WATCH_KEY], 0); return; } // not now: whoever can looks next
    watched = now() + WATCH_MS - ASK_MS;
    const told = stories(o.board), { falls, together } = fallsOf(Object.fromEntries(Object.entries(graph).filter(([good]) => !products.includes(good))));
    const mines = await o.hands.mines();
    if (trip !== trips) return;
    for (const [good, s] of told) {
      if (!s.report || s.over || falls.some((f) => f.good === good)) continue;
      if (s.report.one) { const at = s.report.field?.at; if (at && mines.runs.some((f) => f.good === good && Math.hypot(f.x - at.x, f.y - at.y) <= ONE_FIELD)) await say(good, 'over, the field delivers.'); continue; }
      if (good === ALL ? !falls.length : graph[good] && rateNow(graph[good]) >= s.report.before / 2) await say(good, good === ALL ? 'over.' : `over, ${Math.round(rateNow(graph[good]))} a minute.`);
    }
    if (together) {
      if (!due(told.get(ALL))) return;
      const names = falls.map((f) => `${plain(f.good)} (${f.before} a minute before)`).join(', '), minutes = falls[0]!.minutes;
      const dark = (await o.hands.fields(falls[0]!.good)).find((l) => l.state === 'power'), hit = dark ? undefined : await attackSince(minutes);
      if (trip !== trips) return;
      await say(ALL, `${names} fell at once, ${minutes} min ago. ${dark ? `A power cut: ${dark.count} of ${dark.of} ${dark.name} at ${place(dark.at)} have no power.` : hit ? `An attack at ${place(hit)} began with it.` : 'It is no matter of one field; the cause was not seen.'}`);
      return;
    }
    const cut = told.get(ALL);
    if (cut?.report && !cut.over && now() - cut.report.at < REST_MS) return; // what is left of a cut that was named
    for (const f of falls) {
      if (!due(told.get(f.good)) || now() < (quiet.get(f.good) ?? 0)) continue;
      const line = await cause(f, falls.some((o) => o !== f && o.minutes >= f.minutes));
      if (trip !== trips) return;
      if (line) await say(f.good, line); else if (line === undefined) quiet.set(f.good, now() + SAY_MS);
    }
    for (const f of mines.fell) {
      if (!due(stories(o.board).get(f.good)) || said(f.good, f.at) || fieldNamed(o.board, f.at, SAME_FIELD, now()) || !graph[f.good]?.used.some((v) => v > 0)) continue;
      const l = (await o.hands.fields(f.good, f.diggers)).find((x) => x.state === 'dry' || x.state === 'power'), made = graph[f.good]!.made;
      if (trip !== trips) return;
      if (l) await say(f.good, `${ONE}${Math.round(rateNow(graph[f.good]))} a minute in all, ${Math.round(made.reduce((n, v) => n + v, 0) / made.length)} before. ${fieldLine(l)}`);
    }
    await watchProducts(products.flatMap((good) => (graph[good] && productFall(good, graph[good].made)) ?? []), trip);
  }

  /** Whether a line of the last SAY_MS already named that good as short at that place. */
  const said = (cause: string, at: Pos) => [...stories(o.board).values()].some((s) => s.report && !s.over && s.report.cause === cause && now() - s.report.at < SAY_MS && s.report.field && Math.hypot(s.report.field.at.x - at.x, s.report.field.at.y - at.y) <= SAME_FIELD);

  /** Products that fell: one line for all that hang on the same step. */
  async function watchProducts(falls: Fall[], trip: number): Promise<void> {
    const steps: Steps = new Map(), lines = new Map<string, { f: Fall; line: string; also: string[] }>();
    for (const f of falls.sort((a, b) => b.minutes - a.minutes)) {
      if (!due(stories(o.board).get(f.good)) || now() < (quiet.get(f.good) ?? 0)) continue;
      const w = await o.hands.why(f.good, steps);
      if (trip !== trips) return;
      if (!w) { quiet.set(f.good, now() + REST_MS); continue; }
      const line = whyLine(w), at = line.match(FIELD), cause = w.chain.at(-1)!.good, key = `${cause} ${at?.[1]} ${at?.[2]}`, same = lines.get(key);
      if (at && said(cause, { x: +at[1]!, y: +at[2]! })) quiet.set(f.good, now() + SAY_MS);
      else if (same) { same.also.push(f.good); quiet.set(f.good, now() + SAY_MS); }
      else lines.set(key, { f, line, also: [] });
    }
    for (const { f, line, also } of lines.values()) await say(f.good, `${f.now} a minute, ${f.before} before, for ${f.minutes} min${also.length ? `; ${also.map(plain).join(', ')} fell with it` : ''}. ${line}`);
  }

  /** The board line of a fall; undefined: it is none, empty: nothing to say this time. later: another good fell before it. */
  async function cause(f: Fall, later: boolean): Promise<string | undefined> {
    const looks = await o.hands.fields(f.good);
    if (!looks.length) return undefined; // nothing digs it here: by hand, or made
    const stands = looks.filter((l) => SAYS[l.state] === undefined ? l.state !== 'working' && !l.guess : l.state === 'dry' || (l.state === 'power' && !l.guess)).sort((a, b) => b.count - a.count)[0];
    const unseen = looks.find((l) => l.state === 'unseen'), full = looks.find((l) => l.state === 'full' && !l.guess);
    // the users stopped first and drills wait with a full output: nobody needs more, whatever stands empty beside them
    // or they stand for want of the good that fell before it (calcite, when the coal it is used with is gone)
    if (full && (later || f.usedMinutes > f.minutes) && stands?.state !== 'power') return undefined;
    const rate = `${f.now} a minute, ${f.before} before, for ${f.minutes} min.`;
    if (stands) return `${rate} ${fieldLine(stands)}`;
    if (f.rising && !unseen) return ''; // it came back by itself
    const l = full ?? unseen ?? looks[0]!, hit = await attackSince(f.minutes, l.at);
    if (hit) return `${rate} An attack at ${place(hit)} began with it, near the field at ${place(l.at)}.`;
    // a full belt: the users stopped with it and need none. Only when they went on for a while does something hold it up on the way.
    if (full) return f.minutes > f.usedMinutes ? `${rate} ${fieldLine(full)}` : undefined;
    return unseen && f.usedMinutes > f.minutes + 1 ? undefined : `${rate} ${fieldLine(l)}`;
  }

  /** The falls this agent may take now, the nearest first. */
  const open = async (wait: number) => {
    const me = (await o.hands.self()).position, near = (a: Pos) => Math.hypot(a.x - me.x, a.y - me.y);
    return [...stories(o.board)].flatMap(([good, s]) => {
      const f = s.report?.field;
      if (!f || f.state === 'other' || s.over || s.went || (s.on && now() - s.on.at < JOB_MS)) return [];
      const age = now() - s.report!.at;
      if (age < wait + near(f.at) * MS_PER_TILE || age > SAY_MS + WATCH_MS || (/dry|unseen/.test(f.state) && fieldNamed(o.board, f.at, SAME_FIELD, now()))) return [];
      const name = `${plain(good)[0]!.toUpperCase()}${plain(good).slice(1)}`, rest = `Field at ${place(f.at)}: ${f.count} of ${f.of} ${f.name} ${f.rest}`;
      return [{ good, s, report: { ...s.report!, field: f }, line: s.report!.text ? `${name}: ${s.report!.text}` : s.report!.one ? `One field of ${plain(good)} stopped. ${rest}` : `${name} fell far below the ${s.report!.before} a minute before. ${rest}` }];
    }).sort((a, b) => near(a.report.field.at) - near(b.report.field.at));
  };
  return {
    job: async () => {
      if (trouble() || now() - asked < ASK_MS || (await o.board.orders(o.agent)).length || underAttack(await o.hands.combat())) return undefined;
      asked = now();
      await watch();
      const x = (await open(0))[0];
      if (!x || !(await o.board.claimFuel(o.agent, [JOB_KEY], JOB_MS)).length) return undefined;
      const trip = trips;
      await say(x.good, `${o.agent} goes there.`);
      return { text: jobText(x.good, x.report, x.line), done: async () => {
        try { if (trip === trips) await say(x.good, `${o.agent} is done there.`); } finally { await o.board.claimFuel(o.agent, [JOB_KEY], 0); }
      } };
    },
    offer: async () => {
      if (trouble() || now() - stepped < ASK_MS || underAttack(await o.hands.combat())) return undefined;
      stepped = now();
      await watch();
      const orders = await o.board.orders(o.agent);
      if (!orders.length || orders.some((p) => FIGHT.test(p.text))) return undefined;
      const x = (await open(OFFER_MS)).find((y) => !y.s.offered);
      if (!x || !(await o.board.claimFuel(o.agent, [JOB_KEY], ASK_MS)).length) return undefined;
      await say(x.good, `offered to ${o.agent}.`);
      await o.board.claimFuel(o.agent, [JOB_KEY], 0);
      return `${x.line} Nobody is free. Your order stays first; when it allows: ${cure(x.report.cause, x.report.field)}`;
    },
    moved: () => { trips++; quiet.clear(); watched = asked = stepped = -Infinity; },
  };
}
