// What holds research back: a chain from the labs upstream, built from what this agent has seen (production window, hover looks,
// chests). The step that holds is the deepest one that waits while its inputs are there or nothing makes them. It gives one line for
// the state of the team (from the team's record when it has one, science-team.ts: the same for all) and, in a quiet moment, one job for one agent (spaced on the board). How to solve it is the model's part.
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered } from '../../rig/src/senses.ts';
import type { ProductionRow, ProductionView } from '../../rig/src/production.ts';
import type { ResearchView } from '../../rig/src/research.ts';
import type { Board } from './board.ts';
import { madeOn, type Planets } from './planets.ts';
import { allTeamChests, CHEST_TICKS, type Chest } from './chests.ts';
import { PLAIN_CHEST } from './store.ts';
import type { Switch, SwitchRecord } from './research-duty.ts';
import { FLOW_TICKS, flowOf, partsOf, runsOutNext, teamScience, type Running, type TeamFlow } from './science-team.ts';
import { HOME } from '../../rig/src/place.ts';

/** Ingredient names of each item's recipe. */
export type Ingredients = (item: string) => string[];
export type Step = { working: number; waiting: number; full: number; total: number };
export type ScienceFacts = { /** No research is left with the packs there are (research-duty.ts): the further pack that is the step, and why. */ held?: { pack: string; line: string }; machines: Hovered[]; rows?: ProductionRow[]; ingredients: Ingredients; /** The packs of the research that runs, when the research screen showed them. */ research?: string[]; /** The other planet an item is made on (planets.ts): the chain ends there. */ from?: (item: string) => string | undefined };
export type Science = { line: string; /** Set when something holds science back: 'power', 'labs' or an item. */ step?: string; /** The short ingredient the line names behind the step. */ part?: string; /** The pack the line says runs out first. */ ending?: string; /** A look that is still missing: the job begins with it. */ look?: string };

/** A hover look older than this says nothing about a machine now. */
export const SCIENCE_FACT_TICKS = 30 * 3600;
/** This many of an item in chests counts as there for whoever needs it. */
export const STOCKED = 200;
/** A step holds when at least this share of its machines wait. */
export const WAIT_SHARE = 0.2;
/** The research duty looks again every 5 minutes while nothing can start: older than this the note is over. */
export const HELD_FRESH_MS = 11 * 60_000;
/** A line is never longer than this. */
export const LINE_MAX = 160;
/** The job is limited for the team as a whole: agents see different steps, so the limit is not kept by step. */
const TEAM_JOB = 'team';
const DARK = new Set(['no_power', 'low_power']);
const LOOK = 'look at production (P)';
const LAB_LOOK = 'look into a lab first to see which pack is missing';

const PACK = /science-pack$/;
const WAITS = new Set(['item_ingredient_shortage', 'fluid_ingredient_shortage', 'no_ingredients', 'missing_science_packs', 'no_fuel', 'no_power', 'no_minable_resources']);
const FULL = new Set(['full_output', 'waiting_for_space_in_destination']);
const CHEST = new Set(['container', 'logistic-container']);

/** The item a machine makes, by what its hover shows. */
function makes(h: Hovered): string | undefined {
  if (h.type === 'mining-drill') return h.mining_target?.name;
  if (h.type !== 'assembling-machine' && h.type !== 'furnace') return undefined;
  return h.recipe ?? (h.type === 'furnace' ? h.contents?.find((c) => /-plate$/.test(c.name))?.name : undefined);
}
/** The head, then each further part that still fits. */
const fit = (head: string, parts: string[]) => parts.reduce((line, p) => (line.length + p.length + 2 <= LINE_MAX ? `${line}; ${p}` : line), head).slice(0, LINE_MAX);
const count = (list: Hovered[]): Step => ({
  total: list.length, working: list.filter((h) => h.status === 'working').length,
  waiting: list.filter((h) => WAITS.has(h.status ?? '')).length, full: list.filter((h) => FULL.has(h.status ?? '')).length,
});

export function science(f: ScienceFacts): Science | undefined {
  const stock = new Map<string, number>();
  for (const h of f.machines) if (CHEST.has(h.type)) for (const c of h.contents ?? []) stock.set(c.name, (stock.get(c.name) ?? 0) + c.count);
  const byItem = new Map<string, Hovered[]>();
  for (const h of f.machines) { const item = makes(h); if (item) byItem.set(item, [...(byItem.get(item) ?? []), h]); }
  const labs = count(f.machines.filter((h) => h.type === 'lab'));
  const packs = [...new Set([...stock.keys(), ...byItem.keys(), ...(f.rows ?? []).map((r) => r.item)])].filter((i) => PACK.test(i)).sort();
  if (!labs.total && !packs.length) return undefined;

  const step = (item: string) => count(byItem.get(item) ?? []);
  const stocked = (item: string) => { const s = step(item); return (stock.get(item) ?? 0) >= STOCKED || (s.full > 0 && s.full >= s.waiting); };
  const holds = (s: Step) => s.waiting > 0 && s.waiting >= s.total * WAIT_SHARE;
  const idle = (item: string) => !stocked(item) && holds(step(item));
  const unmade = (item: string) => !stocked(item) && !byItem.has(item) && !!f.rows && !(f.rows.find((r) => r.item === item)?.produced);
  const shipped = (item: string) => (idle(item) || unmade(item) ? f.from?.(item) : undefined);
  const waits = (item: string) => idle(item) && !shipped(item);
  const missing = (item: string) => unmade(item) && !shipped(item);

  const rate = (of: 'produced' | 'consumed') => Math.round((f.rows ?? []).filter((r) => PACK.test(r.item)).reduce((n, r) => n + r[of], 0));
  const chestPacks = packs.reduce((n, i) => n + (stock.get(i) ?? 0), 0);
  const work = labs.total ? `${labs.working}/${labs.total} labs work` : 'no lab looked at';
  const facts = [work, f.rows ? `packs ${rate('produced')}/min made, ${rate('consumed')} used` : 'production not looked at', `${chestPacks} in chests`];

  // Power first: without it every other step only seems to wait.
  const labList = f.machines.filter((h) => h.type === 'lab');
  for (const [list, what] of [[labList, 'labs'], [[...labList, ...[...byItem.values()].flat()], 'science machines']] as const) {
    const dark = list.filter((h) => DARK.has(h.status ?? '')).length;
    if (dark && dark >= list.length * WAIT_SHARE) return { step: 'power', line: fit(`science: power holds it back; ${dark} of ${list.length} ${what} have low or no power: check boilers for coal, add engines`, facts) };
  }

  if (f.held) return { step: f.held.pack, line: fit(`science: ${f.held.pack} holds it back; ${f.held.line}`, []) };

  let at = holds(labs) ? 'labs' : packs.find(waits);
  const seen = new Set<string>();
  let inputs: string[] = [];
  while (at) {
    seen.add(at);
    inputs = at === 'labs' ? packs : f.ingredients(at);
    const up: string | undefined = inputs.filter((i) => !seen.has(i) && waits(i)).sort((a, b) => step(b).waiting - step(a).waiting)[0];
    if (!up) break;
    at = up;
  }
  if (!at) return { line: fit('science: nothing seen holds it back', facts) };

  const s = at === 'labs' ? labs : step(at);
  const none = inputs.filter(missing);
  const there = inputs.filter((i) => stocked(i));
  // Which pack the labs lack is certain only two ways: an opened lab holds the others (a hover shows no contents), or one pack
  // of the research is used up while the rest lie unused. No use in the production window alone does not show it.
  const unused = (i: string) => (stock.get(i) ?? 0) >= STOCKED && !f.rows?.find((r) => r.item === i)?.consumed;
  const need = f.research ?? [];
  let lack = need.filter((p) => f.machines.some((h) => h.type === 'lab' && h.status === 'missing_science_packs' && !!h.contents?.length && !h.contents.some((c) => c.name === p)));
  if (!lack.length && f.rows && need.length > 1) {
    const gone = need.filter((p) => { const r = f.rows!.find((x) => x.item === p); return !stock.get(p) && !stocked(p) && (r?.produced ?? 0) <= (r?.consumed ?? 0); });
    if (gone.length === 1 && need.every((p) => p === gone[0] || unused(p))) lack = gone;
  }
  const unfed = at === 'labs' && f.rows ? lack.filter(unused) : [];
  const unknown = at === 'labs' && !lack.length ? LAB_LOOK : '';
  const named = unfed.length ? `feed labs from chests (more inserters, or by hand first): ${unfed.map((i) => `${stock.get(i)} ${i}`).join(', ')}, none used`
    : at === 'labs' && lack.length ? `labs lack ${lack.join(' and ')}: bring it to them` : '';
  const needed = (list: string[]) => (need.length && at === 'labs' ? list.filter((i) => need.includes(i)) : list);
  const nothing = needed(none);
  const found = [named, needed(inputs).filter(shipped).map((i) => `${i} comes from ${shipped(i)}, bring it by ship`).join('; '), nothing.length ? `nothing makes ${nothing.join(' or ')} (none in 10 min): build that` : ''].filter(Boolean);
  const why = (found.length ? [unknown, ...found] : [at !== 'labs' ? `${s.waiting} of ${s.total} of its machines wait for input: bring it to them${f.rows ? ' (belt, inserter)' : ''}`
    : there.length ? `packs wait in stock: build labs or feed the ${s.waiting} idle` : `feed the ${s.waiting} idle labs`, unknown]).filter(Boolean).join('; ');
  const enough = [...new Set([...there, ...f.ingredients(at).filter(stocked)])].filter((i) => !unfed.includes(i));
  const head = `science: ${at} ${at === 'labs' ? 'hold' : 'holds'} it back; ${f.rows ? '' : `production not looked at, ${LOOK} first; `}${why}`;
  return { step: at, ...(f.rows ? {} : { look: LOOK }), line: fit(head, [...(enough.length && at !== 'labs' ? [`enough ${enough.join(', ')}`] : []), ...facts.filter((x) => x !== 'production not looked at')]) };
}

/** The hover looks of this agent that are recent enough to count. */
export function machineFacts(memory: Memory, tick: number): Hovered[] {
  return memory.keys('at').flatMap((k) => {
    const f = memory.recall<Hovered>('at', k, { tick, wall: 0 });
    return f?.value.name && f.ageTicks <= SCIENCE_FACT_TICKS ? [f.value] : [];
  });
}

/** What the line of the whole team is made with: its record, the packs a technology takes, and how many of these items lie in store on Nauvis (undefined: not to be read now). */
export type TeamLook = { record: SwitchRecord; /** The research box at the top right of the screen; null: none runs; undefined: not to be read now. */ current?: () => Promise<{ name: string; progress?: number } | null | undefined>; packs: (tech: string) => Record<string, number> | undefined; stock: (items: string[]) => Promise<Record<string, number> | undefined> };
export type ScienceJob = { text: string; done: () => Promise<void> };
export type ScienceDuty = { line: () => Promise<string | undefined>; /** A pack of the running research is about to end: said once, to the agent who can act. */ notice: () => Promise<string | undefined>; /** What is used up next on this planet, in words. */ runsOut: () => Promise<string | undefined>; job: () => Promise<ScienceJob | undefined>; /** The pack that the line names. */ short: () => Promise<string | undefined> };

type Run = Running & { progress?: number };
const runOf = (c: { name: string; progress?: number }) => ({ name: c.name, ...(c.progress === undefined ? {} : { progress: c.progress }) });

/** A record of the running research older than this is read again from the screen. */
export const RUN_TICKS = 60 * 60;
/** A pack from another planet that lasts less than this is worth a notice there. */
export const WARN_MIN = 20;
/** A notice may come again only after the pack lasted this long in between. */
const CLEAR_MIN = 2 * WARN_MIN;
const NOTICE_TICKS = 60 * 60;
/** Where a planet's pack comes from when no look at a line there says so (a line that is backed up shows nothing made). */
const HOME_OF: Record<string, string> = { 'metallurgic-science-pack': 'vulcanus', 'electromagnetic-science-pack': 'fulgora', 'agricultural-science-pack': 'gleba', 'cryogenic-science-pack': 'aquilo' };

/** With no agent's own poll from the labs' planet for this long, somebody elsewhere is told that the labs stand. */
export const HOME_TICKS = 5 * 3600;
/** A research is nearly done from this share on. */
const NEARLY = 0.8;
/** This many of a pack at hand make a research one to advise, when the pack is not being made. */
const ADVISE_STOCK = 50;
const ADVISED = 3;

/** Science packs seen in the chests that ask for them or feed something. items: only what the store's count leaves out (requester
 * chests). seen: the newest look that showed some of the pack. A chest without this pack says nothing about it. */
export type Feed = { tick: number; items: Record<string, number>; seen?: Record<string, number> };
export function feedOf(chests: Chest[], tick: number): Feed {
  const out = { tick, items: {} as Record<string, number>, seen: {} as Record<string, number> };
  for (const c of chests) {
    const requester = c.name === 'requester-chest';
    if (c.tick > tick || tick - c.tick > CHEST_TICKS || !(requester || c.feeds)) continue;
    for (const [n, k] of Object.entries(c.items)) {
      if (!PACK.test(n) || k < 1) continue;
      out.seen[n] = Math.max(out.seen[n] ?? 0, c.tick);
      // a plain chest is in the store's count already, a provider or buffer chest in the network's
      if (requester && !PLAIN_CHEST.test(c.name)) out.items[n] = (out.items[n] ?? 0) + k;
    }
  }
  return out;
}

/** More of a pack used a minute than this: the labs get it, whatever the looks say. */
export const USE_REST = 1;
/** Only a look this new that shows a pack speaks against what the production window and the store say. */
export const FRESH_TICKS = 3 * 3600;
/** A pack is told as used up only by a look at the production window at most this old: the labs may have started again since. */
export const NOTICE_LOOK_TICKS = 60 * 60;

/** left: in store, labs and the chests that feed them; min: until it is used up without new deliveries (undefined: it does not run
 * out, or nobody knows); none: used up. */
export type PackEnd = { pack: string; left: number; used: number; made: number; min?: number; none: boolean };
/** The packs of the running research, the one that ends first in front. One whose stock was never read is left out. Only for packs of
 * another planet: one made where the labs are lies on belts, so what is in store says nothing about it. */
export function packEnds(packs: string[], flow: TeamFlow, labs: Switch['labs'], tick: number, feed?: Feed): PackEnd[] {
  const looked = Object.values(labs ?? {}).filter((l) => l.tick <= tick && tick - l.tick <= CHEST_TICKS);
  const within = (at: number | undefined, age: number) => at !== undefined && at <= tick && tick - at <= age;
  const inLabs = (pack: string) => looked.reduce((n, l) => n + (l.items[pack] ?? 0), 0);
  return packs.flatMap((pack): PackEnd[] => {
    const stock = flow.stock[pack];
    if (stock === undefined) return [];
    const [made, used] = flow.rows[pack] ?? [0, 0], left = stock + inLabs(pack) + (within(feed?.seen?.[pack], CHEST_TICKS) ? feed!.items[pack] ?? 0 : 0);
    // The use a minute is the best evidence. Without it and without a stock, only a fresh look can still show some.
    const fresh = within(feed?.seen?.[pack], FRESH_TICKS) || looked.some((l) => within(l.tick, FRESH_TICKS) && (l.items[pack] ?? 0) >= 1);
    const none = used <= USE_REST && made < 1 && stock < 1 && !fresh;
    const min = none ? 0 : left >= 1 && used > made ? Math.max(0, left / (used - made) - (tick - flow.tick) / 3600) : undefined;
    return [{ pack, left, used, made, ...(min === undefined ? {} : { min }), none }];
  }).sort((a, b) => (a.min ?? Infinity) - (b.min ?? Infinity));
}
/** No look into a lab stands behind this, so it says only what was counted and asks for one. */
const goneSaid = (pack: string): string => `${pack} seems used up: none in store or made, at most ${USE_REST} used a minute; look into a lab`;
/** By a look at this tick the pack has none left, and the look is too old to say so: the labs may have started again. */
const goneUnsure = (e: PackEnd, look: number, tick: number): boolean => e.min !== undefined && e.min < 1 && tick - look > NOTICE_LOOK_TICKS;
const endsSaid = (e: PackEnd | undefined): string => (e?.min === undefined ? '' : e.none ? `. ${goneSaid(e.pack)}`
  : `. First to run out: ${e.pack}, in ${Math.floor(e.min)} min (${Math.round(e.left)} in store, chests and labs, ${Math.round(e.used * 10) / 10} used a minute) unless a ship brings more`);

export function scienceDuty(o: { agent: string; board: Pick<Board, 'takeScienceJob' | 'endScienceJob'> & Partial<Pick<Board, 'packHold' | 'planets' | 'chests'>>; memory: Memory; tick: () => Promise<number>; ingredients: Ingredients; /** What holds the own makers of a pack, from the last look (supply-duty.ts). */ held?: (pack: string) => string | undefined; /** Opens the production window when that disturbs nothing. */ look?: () => Promise<void>; /** The line all agents share. Absent: each has its own looks only. */ team?: TeamLook }): ScienceDuty {
  const home = (): boolean => (o.memory.surface ?? HOME) === HOME;
  /** The packs and their parts in this planet's store; undefined: not to be read now. */
  const storeStock = (packs: Record<string, number>, from: (item: string) => string | undefined) => {
    const names = Object.keys(packs);
    return o.team!.stock([...names, ...partsOf(names, o.ingredients, from)]).catch(() => undefined);
  };
  /** The team's record, with what this agent saw later than it. */
  const shared = async () => {
    const t = o.team;
    if (!t) return undefined;
    const tick = await o.tick(), hud = o.memory.recall<{ name: string } | null>('research', 'me', { tick, wall: 0 }), p = home() ? o.memory.recall<ProductionView>('production_10m', 'me', { tick, wall: 0 }) : undefined;
    const planets: Planets | undefined = await o.board.planets?.(() => {}).catch(() => undefined), from = (item: string) => madeOn(planets, HOME, item)?.surface;
    // The team's own look at the running research: without it the record only moves when a model asks, and names a finished one.
    const fresh = (at: number) => at <= tick && tick - at < RUN_TICKS;
    const old = !(hud && !hud.invalid && fresh(hud.tick)) && await t.record((r) => !r.run || !fresh(r.run.tick));
    const seen = old ? await t.current?.().catch(() => undefined) : undefined;
    // The chests are the labs' only where they stand; the record carries the count to the others.
    const chests = home() && o.board.chests ? await allTeamChests(o.board as Board, o.agent, o.memory, tick).catch(() => undefined) : undefined;
    const mineFeed = chests && feedOf(chests, tick);
    const had = await t.record((r: Switch & { feed?: Feed }) => {
      if (r.feed && r.feed.tick > tick) delete r.feed;
      if (mineFeed) r.feed = mineFeed; // also when no chest shows a pack any more
      if (r.flow && r.flow.tick > tick) delete r.flow; // of a later save
      if (r.run && r.run.tick > tick) delete r.run;
      if (hud && (!r.run || hud.tick > r.run.tick)) r.run = { ...(hud.value ? runOf(hud.value) : {}), tick: hud.tick };
      if (seen !== undefined && (!r.run || tick > r.run.tick)) r.run = { ...(seen ? runOf(seen) : {}), tick };
      return { flow: r.flow, run: r.run as Run | undefined, labs: r.labs, feed: r.feed, queue: r.queue, topics: r.topics };
    });
    let flow = had.flow;
    const packs = had.run?.name ? t.packs(had.run.name) : undefined;
    if (p && packs && tick - p.tick <= FLOW_TICKS && p.tick > (flow?.tick ?? -Infinity)) {
      const stock = await storeStock(packs, from);
      // never the stock of an older look: it may be long gone, or back
      const mine: TeamFlow = { ...flowOf(p.tick, p.value.rows, stock ?? {}), ...(stock ? {} : { unread: true }) };
      flow = await t.record((r) => (r.flow && r.flow.tick >= mine.tick ? r.flow : (r.flow = mine)));
    } else if (flow && packs && home() && tick - flow.tick <= FLOW_TICKS && Object.keys(packs).some((n) => flow!.stock[n] === undefined)) {
      // the same look of the production window: only the store is read again, and only where the labs are
      const stock = await storeStock(packs, from), at = flow.tick;
      if (stock) flow = await t.record((r) => { if (r.flow?.tick === at) { r.flow.stock = stock; delete r.flow.unread; } return r.flow; });
    }
    return { flow: flow && tick - flow.tick <= FLOW_TICKS ? flow : undefined, tech: had.run?.name, progress: had.run?.progress, packs, from, tick, labs: had.labs, feed: had.feed, queue: had.queue, topics: had.topics };
  };
  const planetOf = (pack: string, from: (item: string) => string | undefined) => from(pack) ?? HOME_OF[pack];
  const teamLine = async () => {
    const s = await shared().catch(() => undefined); // the record is busy: the own looks serve
    const said = s?.flow && s.tech && s.packs ? teamScience({ tech: s.tech, packs: s.packs, flow: s.flow, ingredients: o.ingredients, from: s.from }) : undefined;
    if (!said) return undefined;
    const end = packEnds(Object.keys(s!.packs!).filter((p) => planetOf(p, s!.from)), s!.flow!, s!.labs, s!.tick, s!.feed)[0];
    const tail = end && goneUnsure(end, s!.flow!.tick, s!.tick) ? '' : endsSaid(end);
    return { ...said, line: said.line + tail, ...(tail ? { ending: end!.pack } : {}) };
  };
  let noticedAt = -Infinity;
  /** To whoever may change research when a pack is used up, and to the agent on the planet that makes a pack which soon is. */
  const notice = async (): Promise<string | undefined> => {
    const t = o.team, now = await o.tick();
    if (!t || (now >= noticedAt && now - noticedAt < NOTICE_TICKS)) return undefined;
    noticedAt = now;
    let s = await shared();
    // The team's look is over: nobody else brings a new one while the labs stand. look() does nothing unless hands and screen are free.
    if (s?.tech && s.packs && !s.flow && home() && o.look) { await o.look(); s = await shared(); }
    type Warned = Switch & { warned?: Record<string, number>; homeTick?: number };
    const recent = (at: number, tick: number) => at <= tick && tick - at <= NOTICE_LOOK_TICKS;
    const foreign = (packs: Record<string, number>, from: (item: string) => string | undefined) => Object.keys(packs).filter((p) => planetOf(p, from));
    /** The newest look at the use that is new enough: this agent's one-minute frame, else the team's look. Undefined: nobody looked lately. */
    const lately = (flow: TeamFlow, tick: number): TeamFlow | undefined => {
      const one = home() ? o.memory.recall<ProductionView>('production_1m', 'me', { tick, wall: 0 }) : undefined;
      if (one && one.tick >= flow.tick && recent(one.tick, tick)) return flowOf(one.tick, one.value.rows, flow.stock);
      return recent(flow.tick, tick) ? flow : undefined;
    };
    // A kept look shows a pack used up that nobody was told of, but it is too old to say so: look again, when hands and screen are free.
    if (s?.flow && s.packs && home() && o.look && !lately(s.flow, s.tick)) {
      const warned = await t.record((r: Warned) => ({ ...r.warned }));
      if (packEnds(foreign(s.packs, s.from), s.flow, s.labs, s.tick, s.feed).some((e) => e.none && warned[`stand:${e.pack}`] === undefined)) { await o.look(); s = await shared(); }
    }
    if (!s?.flow || !s.tech || !s.packs) return undefined;
    const { tech, tick, from } = s, here = o.memory.surface ?? HOME;
    const ends = packEnds(foreign(s.packs, from), s.flow, s.labs, tick, s.feed);
    const last = lately(s.flow, tick), latest = last ? packEnds(foreign(s.packs, from), last, s.labs, tick, s.feed) : ends;
    const lookedAt = (last ?? s.flow).tick;
    const said = await t.record((r: Warned) => {
      if (home()) r.homeTick = tick;
      for (const [k, at] of Object.entries(r.warned ?? {})) {
        const pack = k.split(':')[1]!, stand = k.startsWith('stand:'), e = (stand ? latest : ends).find((x) => x.pack === pack);
        // no min and nothing there or made: nobody knows, so what was said stands
        // the labs use it again: it is back, though it may never lie in store
        // a look older than the notice says nothing against it
        if (at > tick) delete r.warned![k];
        else if (stand && lookedAt < at) continue;
        else if ((stand && e && e.used > USE_REST) || (e && (e.min === undefined ? e.left >= 1 || e.made >= 1 : e.min >= CLEAR_MIN))) delete r.warned![k];
      }
      return { warned: { ...r.warned }, homeAt: r.homeTick };
    });
    // One agent is told: one by the labs, and only when none has been heard from there, somebody elsewhere.
    const teller = home() || said.homeAt === undefined || said.homeAt > tick || tick - said.homeAt > HOME_TICKS;
    const { progress } = s, running = s.topics?.find((x) => x.name === tech);
    const atHand = (p: string) => (s.flow!.rows[p]?.[0] ?? 0) >= 1
      || (s.flow!.stock[p] ?? 0) + (s.feed && tick - s.feed.tick <= CHEST_TICKS ? s.feed.items[p] ?? 0 : 0) >= ADVISE_STOCK;
    const others = [...new Set([...(s.queue ?? []), ...(s.topics ?? []).map((x) => x.name)])]
      .filter((n) => { const p = n === tech ? [] : Object.keys(t.packs(n) ?? {}); return p.length > 0 && p.every(atHand); }).slice(0, ADVISED);
    const change = others.length ? `change the research queue to one whose packs are made or in stock (${others.join(', ')})` : '';
    const NONE = 'No other research is known to have all its packs made or in stock';
    /** What the rest of the running research takes of this pack; undefined: not known. */
    const rest = (p: string) => (running && progress !== undefined && s.packs![p] ? Math.ceil(running.units * (1 - progress) * s.packs![p]!) : undefined);
    const nearly = progress !== undefined && progress >= NEARLY ? `${tech} is ${Math.round(progress * 100)}% done` : '';
    const first = async (key: string): Promise<boolean> => t.record((r: Warned) => (r.warned?.[key] === undefined ? ((r.warned ??= {})[key] = tick, true) : false));
    const out: string[] = [];
    for (const e of ends) {
      const on = planetOf(e.pack, from);
      const gone = !!last && !!latest.find((x) => x.pack === e.pack)?.none;
      if (teller && gone && said.warned[`stand:${e.pack}`] === undefined && await first(`stand:${e.pack}`)) {
        const n = rest(e.pack), finish = nearly ? ` ${nearly}: finishing it comes first if the packs are enough${n === undefined ? '' : ` (about ${n} more ${e.pack})`}.` : '';
        const get = on ? `Get it from ${on}` : '';
        const todo = !change ? [get, NONE].filter(Boolean).join('. ') : get ? `${get}, or else ${change}` : change.replace(/^c/, 'C');
        out.push(`Science, first of all: ${goneSaid(e.pack)}. ${tech} needs it.${finish} ${todo}.`);
      }
      if (on === here && !e.none && !gone && e.min !== undefined && e.min < WARN_MIN && !goneUnsure(e, s.flow.tick, tick) && said.warned[`send:${e.pack}`] === undefined) {
        const lies = (await t.stock([e.pack]).catch(() => undefined))?.[e.pack];
        if (lies !== undefined && lies >= 1 && await first(`send:${e.pack}`)) {
          out.push(`Science: the labs on ${HOME} have ${Math.floor(e.min)} min of ${e.pack} left, and ${tech} needs it. ${lies} are known to lie here on ${here}: send it by rocket to ${HOME}${!nearly ? '' : e.left >= (rest(e.pack) ?? Infinity) ? `. ${nearly} and the packs there are enough for the rest: finishing it comes first` : `. ${nearly}: finishing it comes first if the packs are enough`}.`);
        }
      }
    }
    return out.join('\n') || undefined;
  };
  const now = async () => {
    const tick = await o.tick();
    const p = o.memory.recall<ProductionView>('production_10m', 'me', { tick, wall: 0 });
    // The name must be fresh (screen or HUD); the packs of a technology never change, so an old screen look still gives them.
    const screen = o.memory.recall<ResearchView>('technologies', 'me', { tick, wall: 0 });
    const hud = o.memory.recall<{ name: string } | null>('research', 'me', { tick, wall: 0 });
    const running = (hud && !hud.stale ? hud.value?.name : undefined) ?? (screen && !screen.stale ? screen.value.current?.name : undefined);
    const packs = screen?.value.available?.find((t) => t.name === running)?.packs;
    // Said by the research duty; something running on the HUD again ends it.
    const held = running ? undefined : await o.board.packHold?.(HELD_FRESH_MS);
    const planets: Planets | undefined = await o.board.planets?.(() => {}).catch(() => undefined);
    return { from: (item: string) => madeOn(planets, o.memory.surface, item)?.surface, ...(held ? { held } : {}), machines: machineFacts(o.memory, tick), rows: p && !p.stale ? p.value.rows : undefined, ingredients: o.ingredients, ...(packs ? { research: Object.keys(packs) } : {}) };
  };
  /** No power and no research come before any pack; else the line of the team, and without one what the own looks say. */
  const say = async (facts: ScienceFacts): Promise<Science | undefined> => {
    const own = home() ? science(facts) : facts.held ? science({ ...facts, machines: [] }) : undefined;
    return own?.step === 'power' || facts.held ? own : (await teamLine()) ?? own;
  };
  return {
    notice: () => notice().catch(() => undefined), // the record is busy: the next step asks again
    short: async () => { const step = (await say(await now()))?.step; return step && PACK.test(step) ? step : undefined; },
    line: async () => {
      const s = await say(await now()), here = o.memory.surface ?? HOME;
      // On another planet the labs' shortage is not this agent's to act on, unless this planet is the known source of the step, of the
      // short part behind it or of the pack that runs out first.
      if (s?.step && here !== HOME) {
        const planets: Planets | undefined = await o.board.planets?.(() => {}).catch(() => undefined);
        const from = (item: string) => madeOn(planets, HOME, item)?.surface;
        if (![s.step, s.part, s.ending].some((item) => item && planetOf(item, from) === here)) return undefined;
      }
      const makers = s?.step && PACK.test(s.step) ? o.held?.(s.step) : undefined;
      return makers ? `science: ${s!.step}: ${makers}. ${s!.line.replace(/^science: /, '')}` : s?.line;
    },
    runsOut: async () => {
      if (home()) { const s = await shared().catch(() => undefined); if (s?.flow) return runsOutNext(s.flow); }
      const tick = await o.tick(), p = o.memory.recall<ProductionView>('production_10m', 'me', { tick, wall: 0 });
      return p && tick - p.tick <= FLOW_TICKS ? runsOutNext(flowOf(p.tick, p.value.rows, {})) : undefined;
    },
    job: async () => {
      let facts = await now();
      if (!facts.rows && o.look && facts.machines.some((h) => h.type === 'lab')) { await o.look(); facts = await now(); }
      let s = await say(facts);
      if (s && !s.step && home()) s = science(facts); // the packs are there: what this agent saw of the labs
      if (!s?.step || !(await o.board.takeScienceJob(o.agent, TEAM_JOB))) return undefined;
      return {
        text: `Team job, yours alone: ${s.line}. ${s.look ? `First ${s.look}: without it this is a guess. ` : ''}This is judged from your own looks: look at the machines of that step first, then fix it in any sensible way. Do not build more of what is already full. Then call finish_task with status done and one line on what you found.`,
        done: () => o.board.endScienceJob(o.agent),
      };
    },
  };
}
