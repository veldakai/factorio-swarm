// The data side of the stream team tile: what each agent is doing, in plain words, paced so text does not flicker.
// Pure functions only (no network): obs/tile-server.ts feeds them from Loki and Prometheus, obs/tile-page.ts draws the result.
// Pacing is done here, in the data: pace() replays a series of candidate texts and says what a viewer sees at a given time.
import fs from 'node:fs';
import { GENERAL_ORDER, JOB_WORDS, isJob, jobOf, orderPhrase, type Job } from './tile-jobs.ts';

/** One log line of an agent, reduced to what the tile needs. Free text a human wrote never enters this type. */
export type Ev = {
  t: number; agent: string; run: string;
  kind: 'task' | 'tool' | 'outcome' | 'claim' | 'board';
  /** task: the goal title; outcome: the log line; claim: goal id; board: the board event kind */
  text: string;
  tool?: string; args?: Record<string, unknown>;
  status?: string; with?: string; act?: string; entity?: string;
  /** task: what kind of work it is; the text is then the goal's title or the phrase for the order. */
  job?: Job;
};
/** An order of the owner's side on the team board: posted or changed (phrase: orderPhrase of its text) or over (no phrase; done: reported as done). agent empty: every agent. */
export type OrderEv = { t: number; agent: string; id: string; phrase?: string; done?: boolean };

/** Pacing, in ms. Now changes only after a goal held 10 s and not within 10 s of its last change; the activity at most every 6 s; the footer keeps an event 20 s. */
export const PACE = {
  goal: { hold: 10_000, minDwell: 10_000 },
  activity: { hold: 1_000, minDwell: 6_000 },
  footer: { hold: 0, minDwell: 20_000, ttl: 120_000 },
} as const;
/** No event for this long: the agent is shown as stopped. A run's first seconds, before its first goal, show as starting. */
export const STOPPED_AFTER_MS = 150_000;
export const STARTING_MS = 30_000;

export type Cand = { t: number; v: string | undefined };
export type PaceOpts = { hold: number; minDwell: number; ttl?: number };
export type Paced = { value: string | undefined; since: number | undefined; changes: { at: number; value: string }[] };

/**
 * What a viewer sees at time now, given candidates in time order. A candidate is shown once it has been the latest for
 * hold ms and the shown text is at least minDwell old; a candidate replaced before that is never shown (a goal that
 * flips back within hold is invisible). The first candidate shows at once. With ttl the value disappears ttl after its candidate.
 */
export function pace(series: Cand[], now: number, o: PaceOpts): Paced {
  const s: { t: number; v: string }[] = [];
  for (const c of series.filter((x) => x.t <= now).sort((a, b) => a.t - b.t)) if (c.v !== undefined && c.v !== s.at(-1)?.v) s.push({ t: c.t, v: c.v });
  const changes: { at: number; value: string }[] = [];
  let shown: string | undefined, shownAt = -Infinity, srcT = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c.v === shown) { srcT = c.t; continue; }
    const at = shown === undefined ? c.t : Math.max(c.t + o.hold, shownAt + o.minDwell);
    if (at >= (s[i + 1]?.t ?? Infinity)) continue; // replaced first: never shown
    if (at > now) break; // not due yet
    shown = c.v; shownAt = at; srcT = c.t;
    changes.push({ at, value: c.v });
  }
  if (shown !== undefined && o.ttl !== undefined && now - srcT > o.ttl) return { value: undefined, since: undefined, changes };
  return { value: shown, since: shown === undefined ? undefined : shownAt, changes };
}

// ---- words -------------------------------------------------------------------------------------------------------

const nice = (s: unknown) => String(s ?? '').replace(/[-_]/g, ' ').trim();
const article = (n: string) => (/^[aeiou]/i.test(n) ? 'an ' : 'a ') + n;
const MASS = /(ore|coal|wood|stone|water|oil)$/;
const plural = (n: string) => (MASS.test(n) || /s$/.test(n) ? n : n + 's');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The place a goal is about, in words ("the coal patch"), or undefined. */
export function placeOf(goal: string): string | undefined {
  const g = goal.toLowerCase();
  if (/iron/.test(g)) return 'the iron patch';
  if (/copper/.test(g)) return 'the copper patch';
  if (/coal/.test(g)) return 'the coal patch';
  if (/stone|brick/.test(g)) return 'the stone patch';
  if (/lab|research/.test(g)) return 'the lab site';
  if (/furnace/.test(g)) return 'the furnaces';
  return undefined;
}

export type Ctx = { goal: string; /** other agents on the stage, to name the partner of a request */ others: string[] };

/**
 * The tool-to-activity table: a short present-tense phrase for what the agent is doing, or undefined for a tool that
 * says nothing new (closing a window), which leaves the activity as it was.
 */
export function activityOf(tool: string, a: Record<string, unknown>, ctx: Ctx): string | undefined {
  const name = nice(a.name), item = nice(a.item);
  const at = name ? ' ' + article(name) : '';
  switch (tool) {
    case 'walk_to': { const p = placeOf(ctx.goal); return p ? `walking to ${p}` : 'walking across the map'; }
    case 'gather': return a.resource === 'wood' ? 'chopping trees' : `hand-mining ${nice(a.resource) || 'resources'}`;
    case 'mine': return `hand-mining ${name || 'ore'}`;
    case 'craft': { const r = nice(a.recipe) || 'something', n = num(a.count) ?? 1; return n > 1 ? `crafting ${n} ${plural(r)}` : `crafting ${article(r)}`; }
    case 'place': return `placing ${item ? article(item) : 'a machine'}`;
    case 'insert_into': return /^(coal|wood)$/.test(str(a.item)) ? `fuelling${at || ' a machine'}` : /ore$/.test(str(a.item)) ? `loading ${item}${at ? ' into' + at : ''}` : `putting ${item ? (num(a.count) === 1 ? article(item) : plural(item)) : 'items'} into${at || ' a machine'}`;
    case 'put_in_slot': return a.role === 'fuel' ? `fuelling${at || ' a machine'}` : `loading${at || ' a machine'}`;
    case 'take_from': return `collecting ${item ? plural(item) : 'items'} from${at || ' a machine'}`;
    case 'pick_from_slot': return `taking items from${at || ' a machine'}`;
    case 'pick_item': return `grabbing ${item || 'an item'}`;
    case 'pick_up_entity': return `picking up${at || ' a machine'}`;
    case 'open_entity': case 'look_at': case 'read_opened': return name ? `checking${at}` : undefined;
    case 'look_around': case 'glance': return 'looking around';
    case 'look_map': case 'open_map': return 'studying the map';
    case 'look_patch_richness': return 'checking how rich the ore is';
    case 'look_inventory': case 'look_crafting': return 'checking the bag';
    case 'look_research': case 'look_technologies': return 'reading the tech tree';
    case 'start_research': { const list = Array.isArray(a.names) ? a.names.map(nice).filter(Boolean).join(', ') : name; return `starting research${list ? ' on ' + list : ''}`; } // name: old records
    case 'wait': { const g = ctx.goal.toLowerCase(); return /plate/.test(g) ? 'waiting for plates' : /furnace/.test(g) ? 'waiting for the furnaces' : /drill/.test(g) ? 'waiting for the drills' : 'waiting for the machines'; }
    case 'wait_until': return 'waiting for the machines';
    case 'fight': return 'fighting biters';
    case 'turret_ammo': return 'topping up the turrets';
    case 'gear_up': return 'putting on armour';
    case 'rebuild_losses': return 'rebuilding what was destroyed';
    case 'repair_area': return 'repairing damaged buildings';
    case 'build_ghosts': return 'building what is planned';
    case 'build_plan': case 'base_layout': return 'laying out new buildings';
    case 'mall_cell': return 'building a cell of the robot mall';
    case 'build_assemblers': return 'setting up assembling machines';
    case 'build_mine': return 'setting up a mine';
    case 'build_smelter': return 'setting up a smelter';
    case 'setup_power': return 'setting up power';
    case 'place_inserter': return 'placing an inserter';
    case 'clear_nest': return 'attacking a biter nest';
    case 'clear_belt': return 'clearing a belt';
    case 'launch_rocket': return 'launching a rocket';
    case 'orbital_drop': return 'dropping goods from orbit';
    case 'platform_build': return 'building the space platform';
    case 'platform_go': return 'sending the space platform on its way';
    case 'look_by_hand': return 'checking what needs filling';
    case 'lay_belt': case 'route_belt': return 'laying a belt';
    case 'route_pipe': return 'laying a pipe';
    case 'fix_power': return 'mending the power line';
    case 'rotate': return `turning${at || ' a machine'}`;
    case 'drive_to': return 'driving across the map';
    case 'look_threats': return 'watching for biters';
    case 'look_production': return 'reading the production figures';
    case 'chat': return 'talking in the chat';
    case 'refuel_round': return 'fuelling the machines';
    case 'feed_lab': return 'feeding the labs';
    case 'finish_task': return 'reporting back';
    case 'board_message': return 'talking with the team';
    case 'board_list': return 'reading the team board';
    case 'board_claim_area': return 'claiming a building area';
    case 'board_claim_task': return 'taking a task from the board';
    case 'board_release': return 'freeing a claim';
    case 'board_done': return 'closing a task';
    case 'board_request_met': return "answering a teammate's request";
    case 'board_request': {
      const m = /(\d+)\s+([a-z][a-z -]{2,24}?)(?=\s+(?:in|to|at|into|from)\b|[,.;:)]|$)/i.exec(str(a.text));
      const who = ctx.others.length === 1 ? ctx.others[0] : 'a teammate';
      return m ? `asking ${who} for ${m[1]} ${m[2].toLowerCase().trim()}` : `asking ${who} for help`;
    }
    case 'board_share': case 'board_plan': case 'board_plan_edit': case 'board_plan_remove': return 'sharing a plan';
    default: return undefined; // close_gui, close_map, nope and tools not known yet: keep what is shown
  }
}

// ---- roles ---------------------------------------------------------------------------------------------------------

/** Two or three words per charter group id; a group not listed gets the words before its colon. */
export const ROLE_OF_GROUP: Record<string, string> = {
  'iron-line': 'iron and smelting', 'coal-supply': 'coal supply', 'copper-line': 'copper and smelting', running: 'keeping machines running',
  'coal-reserve': 'coal reserve', materials: 'plates and bricks', 'first-research': 'lab and research', 'power-later': 'power',
};
export type Charter = { goals: { id: string; title: string; children?: Charter['goals'] }[] };
export type RoleIndex = Map<string, string>;

/** Leaf and group title to the role of the top-level group it sits in. */
export function roleIndex(c: Charter | undefined): RoleIndex {
  const m: RoleIndex = new Map();
  const walk = (g: Charter['goals'][number], role: string) => { m.set(g.title, role); for (const k of g.children ?? []) walk(k, role); };
  const words = (g: Charter['goals'][number]) => ROLE_OF_GROUP[g.id] ?? g.title.split(':')[0].toLowerCase().split(/\s+/).slice(0, 3).join(' ');
  for (const root of c?.goals ?? []) {
    if (ROLE_OF_GROUP[root.id] || !root.children?.length) walk(root, words(root));
    else for (const top of root.children) walk(top, words(top));
  }
  return m;
}

export const loadCharter = (file: string): Charter | undefined => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Charter; } catch { return undefined; } };

const KEYWORD_ROLES: [RegExp, string][] = [[/turret|magazine|piercing|defence|biter|wall|\bguns?\b/, 'defence'], [/vulcanus/, 'Vulcanus base'], [/platform|rocket|silo/, 'rockets and space'], [/refiner|plastic|chemi|acid|\boil\b/, 'oil and chemistry'], [/iron|metal|steel/, 'iron and smelting'], [/copper/, 'copper and smelting'], [/coal/, 'coal supply'], [/stone|brick/, 'stone and bricks'],
  [/lab|research|automation/, 'lab and research'], [/power|boiler|steam|pole|pump/, 'power'], [/fuel|working|reserve|holds/, 'keeping machines running']];

/** The role for a goal title: the charter group, else a keyword, else all-round. */
export function roleOf(goal: string, index: RoleIndex): string {
  if (/^You have no part of your own/.test(goal)) return 'helper';
  const job = Object.values(JOB_WORDS).find((j) => j.now === goal);
  if (job) return job.role;
  const hit = index.get(goal);
  if (hit) return hit;
  const g = goal.toLowerCase().replace(/^working on /, '');
  return KEYWORD_ROLES.find(([re]) => re.test(g))?.[1] ?? 'all-round builder';
}

/** The goal as shown: a long charter text or a help task becomes one plain sentence. */
export function nowOf(goal: string): string {
  const help = /^You have no part of your own.*?works "[\w-]+: ([^"]*?)(?:"|$|\s\()/.exec(goal);
  if (help) return `Helping with: ${help[1].replace(/:.*$/, '').trim()}`.slice(0, 90);
  if (/^Charter [\w-]+ v\d+/.test(goal)) return 'Building the whole base';
  return goal.replace(/\s+/g, ' ').slice(0, 110);
}

// ---- events -> cards -----------------------------------------------------------------------------------------------

export type Card = {
  agent: string; role: string; now: string; activity: string;
  state: 'playing' | 'starting' | 'stopped';
  done: number | undefined; total: number | undefined;
};
export type Tile = { at: number; cards: Card[]; footer: string };

export type Progress = Record<string, { done: number; total: number }>;

const lc1 = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The footer candidates of all agents: goals completed, requests met, help given. */
export function footerEvents(evs: Ev[], titleOfGoalId: (id: string) => string | undefined, orders: OrderEv[] = []): Cand[] {
  const out: Cand[] = [];
  const said = new Map<string, string>(); // what an order was about, for the line when it is reported done
  for (const o of orders) if (o.phrase) said.set(o.id, o.phrase); else if (o.done && o.agent && said.has(o.id)) out.push({ t: o.t, v: `${o.agent} finished: ${said.get(o.id)}` });
  const goal = new Map<string, string>(); // the goal each agent works on now: a finished task is that goal
  for (const e of evs) {
    if (e.kind === 'task') { if (!e.job || e.job === 'goal') goal.set(e.agent, e.text); else goal.delete(e.agent); } // only a goal is done when its task is
    else if (e.kind === 'outcome' && /^task done /.test(e.text) && goal.has(e.agent)) out.push({ t: e.t, v: `${e.agent} finished: ${nowOf(goal.get(e.agent)!)}` });
    else if (e.kind === 'claim' && e.status === 'done') out.push({ t: e.t, v: `${e.agent} finished: ${titleOfGoalId(e.text) ?? nice(e.text)}` });
    else if (e.kind === 'board' && e.text === 'request_met') out.push({ t: e.t, v: e.with ? `${e.agent} met ${e.with}'s request` : `${e.agent} met a request` });
    else if (e.kind === 'board' && e.text === 'touch' && e.with && e.with !== e.agent && e.act === 'insert_into') out.push({ t: e.t, v: `${e.agent} helped ${e.with}'s ${nice(e.entity) || 'machine'}` });  }
  return out.sort((a, b) => a.t - b.t);
}

export type BuildOpts = { agents?: string[]; /** Orders on the team board, from any time before now. */ orders?: OrderEv[]; progress?: Progress; index?: RoleIndex; titleOfGoalId?: (id: string) => string | undefined };

/** Tools that say what an agent without a known task is on. */
const TOOL_JOB: Record<string, Job> = { rebuild_losses: 'rebuild', repair_area: 'rebuild', fix_power: 'gap', turret_ammo: 'turrets', refuel_round: 'upkeep' };
/** What such a tool showed is said this long, then only that the agent works on the base. */
const SEEN_MS = 180_000;
/** Looking and waiting do not end a fight on the tile. */
const NEUTRAL = /^(?:look|glance|read|open|close|wait|fight|nope|chat|board)/;
export const FIGHT_MS = 60_000;
/** A task ended and none began for this long: the agent waits. */
export const IDLE_AFTER_MS = 20_000;

/**
 * What the agent is on over time, before pacing. In this order: a fight; the task it said it began (job); the oldest order on the board that is
 * still open for it; what its tools show. Agents that do not name their tasks yet are covered by the last two.
 */
export function nowSeries(mine: Ev[], agent: string, orders: OrderEv[] = []): Cand[] {
  const out: Cand[] = [], open = new Map<string, string>();
  let task: string | undefined, seen: { v: string; until: number } | undefined, fight = -Infinity, named = false, idle: number | undefined;
  const say = (t: number) => { const v = t - fight < FIGHT_MS ? JOB_WORDS.fight.now : task ?? [...open.values()][0] ?? seen?.v; if (v !== undefined && v !== out.at(-1)?.v) out.push({ t, v }); };
  type Step = { t: number; ev?: Ev; order?: OrderEv };
  const steps: Step[] = [...orders.filter((o) => !o.agent || o.agent === agent).map((order) => ({ t: order.t, order })), ...mine.map((ev) => ({ t: ev.t, ev }))].sort((a, b) => a.t - b.t);
  const due = (t: number) => { // what the clock alone changes before t
    for (;;) {
      const at = Math.min(idle ?? Infinity, seen?.until ?? Infinity, fight + FIGHT_MS === -Infinity ? Infinity : fight + FIGHT_MS);
      if (at === Infinity || at > t) return;
      if (idle === at) { idle = undefined; task = JOB_WORDS.wait.now; }
      if (seen?.until === at) seen = { v: JOB_WORDS.base.now, until: Infinity };
      if (fight + FIGHT_MS === at) fight = -Infinity;
      say(at);
    }
  };
  for (const { t, ev, order } of steps) {
    due(t);
    if (order) { if (order.phrase) open.set(order.id, order.phrase); else open.delete(order.id); }
    else if (ev!.kind === 'task') { task = ev!.text; named = ev!.job !== undefined; idle = undefined; }
    else if (ev!.kind === 'outcome') {
      if (named && !/^charter /.test(ev!.text)) idle = t + IDLE_AFTER_MS;
      else if (task) { seen = { v: task, until: Infinity }; task = undefined; } // its next task may go unnamed: an open order comes first then
    }
    else if (ev!.kind === 'tool') {
      if (ev!.tool === 'fight' && ev!.status !== 'failed') fight = t;
      else if (!NEUTRAL.test(ev!.tool ?? '')) fight = -Infinity;
      const job = TOOL_JOB[ev!.tool ?? ''];
      if (job) seen = { v: JOB_WORDS[job as keyof typeof JOB_WORDS].now, until: t + SEEN_MS };
    }
    say(t);
  }
  due(Number.MAX_SAFE_INTEGER);
  return out;
}

/** The tile at time now, from the events of the last while (any order). Deterministic: the same events and now give the same tile. */
export function buildTile(events: Ev[], now: number, o: BuildOpts = {}): Tile {
  const evs = events.filter((e) => e.t <= now).sort((a, b) => a.t - b.t);
  const names = o.agents ?? [...new Set(evs.map((e) => e.agent))].sort();
  const index = o.index ?? new Map();
  const cards: Card[] = names.map((agent) => {
    const mine = evs.filter((e) => e.agent === agent);
    const goals = nowSeries(mine, agent, o.orders); const acts: Cand[] = [];
    let goal = '';
    for (const e of mine) {
      if (e.kind === 'task') goal = e.text;
      else if (e.kind === 'tool') acts.push({ t: e.t, v: activityOf(e.tool ?? '', e.args ?? {}, { goal, others: names.filter((n) => n !== agent) }) });
    }
    const shownGoal = pace(goals, now, PACE.goal).value ?? '';
    // an unchanged activity candidate (undefined) must not erase what is shown: drop them
    const act = pace(acts.filter((c) => c.v !== undefined), now, PACE.activity).value;
    const last = mine.at(-1);
    const age = last ? now - last.t : Infinity;
    const ended = last?.kind === 'outcome' && /^charter /.test(last.text);
    const first = mine[0];
    const state: Card['state'] = !last || ended || age > STOPPED_AFTER_MS ? 'stopped' : !goals.length && now - first.t < STARTING_MS ? 'starting' : 'playing';
    const p = o.progress?.[agent];
    const plain = state === 'starting' ? { role: 'getting ready', now: 'Waiting for the first goal' } : JOB_WORDS.base; // plays, and nothing says on what
    return { agent, role: shownGoal ? roleOf(shownGoal, index) : plain.role, now: shownGoal ? nowOf(shownGoal) : plain.now,
      activity: state === 'stopped' ? (ended ? 'run finished' : 'not playing right now') : state === 'starting' ? 'starting up' : act ?? 'getting started', state, done: p?.done, total: p?.total };
  });
  const foot = pace(footerEvents(evs, o.titleOfGoalId ?? (() => undefined), o.orders), now, PACE.footer).value ?? '';
  return { at: now, cards, footer: foot };
}

/** How often each line changed between from and to (per minute), by replaying the events, for the measured claim in the docs. */
export function changeRates(events: Ev[], from: number, to: number, o: BuildOpts = {}): Record<string, { now: number; activity: number; footer: number }> {
  const names = o.agents ?? [...new Set(events.map((e) => e.agent))].sort();
  const mins = (to - from) / 60_000;
  const out: Record<string, { now: number; activity: number; footer: number }> = {};
  const evs = events.filter((e) => e.t <= to).sort((a, b) => a.t - b.t);
  const foot = pace(footerEvents(evs, o.titleOfGoalId ?? (() => undefined), o.orders), to, PACE.footer).changes.filter((c) => c.at >= from).length / mins;
  for (const agent of names) {
    const mine = evs.filter((e) => e.agent === agent);
    const goals = nowSeries(mine, agent, o.orders); const acts: Cand[] = []; let goal = '';
    for (const e of mine) {
      if (e.kind === 'task') goal = e.text;
      else if (e.kind === 'tool') acts.push({ t: e.t, v: activityOf(e.tool ?? '', e.args ?? {}, { goal, others: names.filter((n) => n !== agent) }) });
    }
    const c = (s: Cand[], p: PaceOpts) => pace(s, to, p).changes.filter((x) => x.at >= from).length / mins;
    out[agent] = { now: c(goals, PACE.goal), activity: c(acts.filter((x) => x.v !== undefined), PACE.activity), footer: foot };
  }
  return out;
}

/** goal id to title, for the footer: every node of the charter. */
export function titlesById(c: Charter | undefined): (id: string) => string | undefined {
  const m = new Map<string, string>();
  const walk = (gs: Charter['goals']) => { for (const g of gs) { m.set(g.id, g.title); if (g.children) walk(g.children); } };
  walk(c?.goals ?? []);
  return (id) => m.get(id);
}

/** A Loki query_range result (streams with their labels and structured metadata) to events. Lines it does not know are dropped. */
export type LokiStream = { stream: Record<string, string>; values: [string, string][] };
/** What a task line shows. The line of an agent that does not name its job may hold the raw prompt: then only the kind of the task is said. */
function taskOf(title: string, job: string | undefined): { text: string; job?: Job } {
  if (job && isJob(job)) return { job, text: job === 'order' || job === 'goal' ? title : JOB_WORDS[job].now };
  if (/^You have no part of your own.*?works "/.test(title) || !/^(?:You |Your |A new order|Rebuild first|Turrets come|Close a gap|Clear a belt|JOB |Team job)/.test(title)) return { text: title };
  const j = jobOf(title);
  return { text: j.job === 'goal' ? j.title! : j.job === 'order' ? GENERAL_ORDER : JOB_WORDS[j.job].now };
}

/** The orders of the owner's side in the events file of a team board (agent/src/board.ts), one JSON line each. Only their phrases leave this function.
 * standing: the orders on the board now. The board drops its oldest orders without an event when it is full: one that never ended and does not stand is left out. */
export function parseOrders(lines: Iterable<string>, until = Infinity, standing?: Set<string>): OrderEv[] {
  const out: OrderEv[] = [], to = new Map<string, string>(), ended = new Set<string>();
  for (const line of lines) {
    if (!/"kind":"(?:plan_|order_reported)/.test(line)) continue;
    let e: Record<string, unknown>;
    try { e = JSON.parse(line) as Record<string, unknown>; } catch { continue; } // the last line may be half written
    const id = str(e.plan), t = num(e.at);
    if (!id || t === undefined) continue;
    if (e.kind === 'plan_removed' || e.kind === 'order_reported') ended.add(id);
    if (t > until) continue;
    if (e.kind === 'plan_posted' || e.kind === 'plan_edited') {
      const now = to.has(id) || str(e.agent).startsWith('human:') ? /^NOW(?: +([\w-]+))? *:/.exec(str(e.text)) : null;
      if (now) { to.set(id, now[1] ?? ''); out.push({ t, id, agent: now[1] ?? '', phrase: orderPhrase(str(e.text)) }); }
      else if (to.has(id)) out.push({ t, id, agent: to.get(id)! });
    } else if (to.has(id)) out.push({ t, id, agent: e.kind === 'order_reported' ? str(e.agent) : to.get(id)!, ...(e.kind === 'order_reported' && e.status === 'done' ? { done: true } : {}) });
  }
  return standing ? out.filter((o) => ended.has(o.id) || standing.has(o.id)) : out;
}

export function parseLoki(result: LokiStream[]): Ev[] {
  const out: Ev[] = [];
  for (const s of result) {
    const l = s.stream, agent = l.swarm_agent, kind = l.swarm_kind;
    if (!agent) continue;
    for (const [ns, line] of s.values) {
      const t = Number(BigInt(ns) / 1_000_000n);
      const base = { t, agent, run: l.swarm_run ?? '' };
      if (kind === 'task') {
        const title = (l.swarm_goal || /^task goal: (.*?)(?: \| done when .*)?$/.exec(line)?.[1] || '').trim();
        if (title) out.push({ ...base, kind: 'task', ...taskOf(title, l.swarm_job) });
      } else if (kind === 'tool') {
        let args: Record<string, unknown> = {};
        try { const a = JSON.parse(l.swarm_tool_arguments ?? '{}'); if (a && typeof a === 'object') args = a; } catch { /* cut at 500 characters: no args */ }
        out.push({ ...base, kind: 'tool', text: line, tool: l.gen_ai_tool_name ?? '', args, ...(l.swarm_tool_ok === 'false' ? { status: 'failed' } : {}) });
      } else if (kind === 'turret_ammo') out.push({ ...base, kind: 'tool', text: '', tool: 'turret_ammo', args: {} });
      else if (kind === 'outcome') out.push({ ...base, kind: 'outcome', text: line });
      else if (kind === 'claim') out.push({ ...base, kind: 'claim', text: /^claim (\S+)/.exec(line)?.[1] ?? '', status: l.swarm_claim_status ?? '' });
      else if (kind === 'board') out.push({ ...base, kind: 'board', text: l.swarm_board_kind ?? '', ...(l.swarm_board_with ? { with: l.swarm_board_with } : {}), ...(l.swarm_board_act ? { act: l.swarm_board_act } : {}),
        ...(l.swarm_board_entity ? { entity: l.swarm_board_entity } : {}) });
    }
  }
  return out;
}
