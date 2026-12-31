// ship_wait: reads the wait conditions of a space platform's flight plan from its open hub window and changes one of them as a player does:
// the number of a condition (item count, fluid, time), a new item-count condition at the end of a stop, a condition removed. While the plan is
// edited an automatic platform is paused, and set back when the plan reads as meant, or after a failed edit as it was before. Measured on 2.1.28
// (docs/routines.md, ship_wait).
import { centre } from '../layout.ts';
import type { Pos } from '../senses.ts';
import { readItems } from '../item-filter.ts';
import type { Player } from '../player.ts';
import { asStop, BACK_LEAST, BACK_MAGAZINES, needOf, readFlight, readParts, readStops, waitFloor, type Condition } from './platform-go.ts';
import { shipOf, type Layout } from './platform-layout.ts';
import { platformView, type ViewHands, type ViewResult } from './platform-view.ts';
import { COMPARE, CONDITION_ROWS, scheduleWindow } from './schedule-window.ts';
import { pickSignal } from './wire.ts';

export const SHIP_WAIT = { name: 'ship_wait', version: 1 } as const;
export const SHIP_WAIT_SECONDS = 75;

export type Sign = keyof typeof COMPARE & ('=' | '≥' | '≤');
/** stop and group count from 1. item: an item or fluid of a condition, 'time' for time passed, 'unfinished' for one not filled in.
 *  value: the count, or for time the seconds. sign: with add the comparison (≥ when omitted), else which one of two on the same item. */
export type WaitEdit = { do: 'set' | 'add' | 'remove'; stop: number; group: number; item: string; sign?: Sign; value?: number };
export type WaitResult = ViewResult & { line?: string; plan?: string[]; before?: string; after?: string; changed?: boolean; note?: string };

const words = (type: string): string => type.replaceAll('_', ' ');
const unfinished = (c: Condition): boolean => (c.type === 'item_count' || c.type === 'circuit' || c.type === 'fluid_count') && !c.item;
export function conditionText(c: Condition): string {
  if (c.type === 'time') return `time ${(c.ticks ?? 0) / 60} s`;
  if (unfinished(c)) return `${words(c.type)} (not filled in)`;
  if (c.item) return `${c.type === 'circuit' ? 'circuit ' : ''}${c.item} ${c.sign} ${c.count ?? 0}`;
  return `${words(c.type)}${c.ticks ? ` ${c.ticks / 60} s` : ''}`;
}
/** The window's or-groups: AND binds before OR, so each OR begins a group. */
export function groupsOf(conditions: Condition[]): Condition[][] {
  const out: Condition[][] = [];
  for (const [i, c] of conditions.entries()) { if (!i || c.mode === 'or') out.push([]); out.at(-1)!.push(c); }
  return out;
}
export const stopText = (planet: string, conditions: Condition[]): string =>
  `${planet}: ${groupsOf(conditions).map((g, i) => `group ${i + 1} [${g.map(conditionText).join(' and ')}]`).join(' or ') || 'no wait condition'}`;

/** What an edit makes of a stop's conditions: at is the condition's place in the list as it was (add: the new one's). */
export function planEdit(conditions: Condition[], e: WaitEdit): { after: Condition[]; at: number } | { fault: string } {
  const groups = groupsOf(conditions), last = groups.length;
  if (e.value !== undefined && (!Number.isInteger(e.value) || e.value < 0 || e.value > 2_000_000_000)) return { fault: '"value" must be a whole number from 0' };
  if (e.do === 'add') {
    if (e.item === 'time' || e.item === 'unfinished') return { fault: 'only an item-count condition can be added' };
    if (e.value === undefined) return { fault: 'give "value", the count' };
    if (e.group !== last && e.group !== last + 1) return { fault: `a new condition goes to the end of the list: group ${last} (the last) or ${last + 1} (a new one). Adding to an earlier group is not possible with this tool` };
    const sign = e.sign ?? '≥';
    if (groups[e.group - 1]?.some((c) => c.type === 'item_count' && c.item === e.item && c.sign === sign)) return { fault: `group ${e.group} has ${e.item} ${sign} already: use set` };
    return { at: conditions.length, after: [...conditions, { type: 'item_count', mode: e.group > last && last ? 'or' : 'and', item: e.item, sign, count: e.value }] };
  }
  const g = groups[e.group - 1];
  if (!g) return { fault: `the stop has ${last} group(s), no group ${e.group}` };
  const first = groups.slice(0, e.group - 1).reduce((n, x) => n + x.length, 0);
  const is = (c: Condition): boolean => (e.item === 'time' ? c.type === 'time' : e.item === 'unfinished' ? unfinished(c) : c.item === e.item && (!e.sign || c.sign === e.sign));
  const found = g.flatMap((c, i) => (is(c) ? [first + i] : []));
  if (found.length !== 1) return { fault: `group ${e.group} has ${found.length || 'no'} condition(s) on ${e.item}${e.sign ? ` ${e.sign}` : ''}${found.length ? ': name the comparator' : `; it reads ${g.map(conditionText).join(' and ')}`}` };
  const at = found[0]!, c = conditions[at]!;
  if (e.do === 'set') {
    if (e.value === undefined) return { fault: 'give "value"' };
    if (c.type !== 'time' && !c.item) return { fault: `${conditionText(c)} has no number to set` };
    return { at, after: conditions.with(at, c.type === 'time' ? { ...c, ticks: e.value * 60 } : { ...c, count: e.value }) };
  }
  if (conditions.length === 1) return { fault: 'it is the only condition of the stop: without one the stop waits for nothing. Add the new one first' };
  const after = conditions.toSpliced(at, 1);
  // The groups stay as they are: the one that becomes first of a group takes over its OR.
  if (at === first && g.length > 1 && after[at]) after[at] = { ...after[at]!, mode: c.mode ?? 'and' };
  return { at, after };
}

/** Equal as the window shows them; the word before the first condition means nothing. */
export const sameConditions = (a: Condition[], b: Condition[]): boolean => a.length === b.length && a.every((x, i) => {
  const y = b[i]!;
  return conditionText(x) === conditionText(y) && x.type === y.type && (!i || (x.mode ?? 'and') === (y.mode ?? 'and'));
});

const FLOOR_ITEMS = [['firearm-magazine', 'magazines'], ['thruster-fuel', 'fluid'], ['thruster-oxidizer', 'fluid']] as const;
/** What a group waits for of this at least; 0 without such a condition. */
const holding = (group: Condition[], item: string, kind: 'magazines' | 'fluid'): number => Math.max(0, ...group
  .filter((c) => c.item === item && (c.sign === '≥' || c.sign === '=') && (kind === 'magazines' ? c.type === 'item_count' : c.type === 'circuit' || c.type === 'fluid_count'))
  .map((c) => c.count ?? 0));
/** Why an edit would let the ship leave this stop with less than platform_go demands for the leg that follows, or ''. Only what the edit
 *  makes worse counts: a plan already under it can still be raised. ship: its layout, null when it is none; the Vulcanus floor holds then too. */
export function floorFault(stops: { planet: string; conditions: Condition[] }[], e: WaitEdit, after: Condition[], ship: Layout | null): string {
  const stop = stops[e.stop - 1]!, was = groupsOf(stop.conditions)[e.group - 1], group = groupsOf(after)[e.group - 1];
  if (e.do === 'remove' && was!.length === 1) return ''; // the whole way out goes
  const plan = stops.map((s) => asStop(s.planet, s.conditions)), floor = !ship && stop.planet === 'vulcanus' && plan.length >= 2
    ? { magazines: BACK_MAGAZINES, fluid: BACK_LEAST }
    : waitFloor(stop.planet, plan, needOf(ship, undefined, true, plan));
  const seesTanks = stops.some((s) => s.conditions.some((c) => c.item === 'thruster-fuel' || c.item === 'thruster-oxidizer'));
  const low = FLOOR_ITEMS.flatMap(([item, kind]) => {
    const least = kind === 'fluid' && !seesTanks ? 0 : floor[kind], now = holding(group!, item, kind);
    const short = Math.max(0, least - now), before = was ? Math.max(0, least - holding(was, item, kind)) : 0;
    return short > before ? [`${item} would ${now ? `fall to ${now}` : 'not be waited for'}, at least ${least} are needed`] : [];
  });
  return low.length ? `stop ${e.stop} (${stop.planet}), group ${e.group} would let the ship leave too early: ${low.join('; ')}. Nothing was changed. Next: ${was ? 'wait for the ship to make magazines and fuel, ship_request magazines' : 'keep the magazine and fuel conditions in every group'}, or ask the lead; or an order with the sentence "This once: go_anyway ..." grants it` : '';
}

type Plan = NonNullable<Awaited<ReturnType<typeof readStops>>>;
type Stops = Plan['stops'];
const planTexts = (p: Plan): string[] => p.stops.map((s, i) => `${i + 1}. ${stopText(s.planet, s.conditions)}`);
/** What a click did to the plan beyond the stop being edited (i, from 0): '' while there are as many stops and the others read as before. */
export function planLoss(was: Plan, now: Plan, i: number): string {
  const same = (a: Stops[number], b: Stops[number] | undefined): boolean => !!b && a.planet === b.planet && sameConditions(a.conditions, b.conditions);
  if (now.stops.length === was.stops.length && was.stops.every((s, n) => (n === i ? s.planet === now.stops[n]!.planet : same(s, now.stops[n])))) return '';
  const left = [...now.stops];
  const gone = was.stops.flatMap((s, n) => {
    if (n === i) return [];
    const k = left.findIndex((x) => same(s, x));
    if (k < 0) return [n];
    left.splice(k, 1);
    return [];
  });
  if (!gone.length && now.stops.length < was.stops.length) gone.push(i);
  const lost = gone.length ? `; lost or changed: ${gone.map((n) => planTexts(was)[n]).join('; ')}` : '';
  return `the plan has ${now.stops.length} stops, before ${was.stops.length}${lost}. It reads now: ${planTexts(now).join('; ') || 'no stops'}`;
}

/** The open hub window as an edit uses it. */
export type WaitWindow = Pick<ReturnType<typeof scheduleWindow>, 'press' | 'row' | 'number'> & {
  read: () => Promise<Plan | null>;
  until: <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number) => Promise<{ held: boolean; value: T }>;
  refuse: (why: string) => never;
  pick: (item: string, press: () => Promise<unknown>, chosen: () => Promise<string | undefined>) => Promise<void>;
};
/** The clicks of one edit. After each one that can change the plan the other stops are read again, and a loss ends the call there.
 *  Every edit pauses an automatic platform first: a half-made condition or number (item >= 0) holds at once. held is true from the
 *  pause click until automatic is read back after the restore; a read of "automatic" after a failed step does not clear it, for the
 *  pause may still take effect. A call that fails sets automatic back too, unless a stop was lost or the plan is half changed
 *  (it may hold at once, and the ship would leave). */
export async function editStop(w: WaitWindow, was: Plan, e: WaitEdit, planned: { at: number; after: Condition[] }, state: { changed: boolean; held: boolean; plan?: string[] }): Promise<void> {
  const { at, after } = planned, i = e.stop - 1, again = 'Next: call again; when it stays so, tell a person';
  const intact = async (): Promise<Plan> => {
    const p = (await w.read()) ?? w.refuse(`the hub window closed during the call. ${again}`);
    const loss = planLoss(was, p, i);
    if (!loss) return p;
    state.plan = planTexts(p);
    return w.refuse(`a click changed more than the condition, so nothing more was clicked: ${loss}. Next: tell a person`);
  };
  const step = async (click: () => Promise<void>): Promise<void> => { await intact(); await click(); await intact(); };
  const now = async (): Promise<Condition[]> => (await intact()).stops[i]!.conditions;
  const taken = async (ok: (c: Condition[]) => boolean, what: string): Promise<void> => {
    if (!(await w.until(now, ok, 1500)).held) w.refuse(`${what}. ${again}`);
  };
  const cond = (k: number, part: 'time' | 'item' | 'compare' | 'number' | 'mode' | 'cross') => step(() => w.press({ stop: i, condition: k, part }));
  const thrust = async (automatic: boolean): Promise<void> => {
    await step(() => { if (!automatic) state.held = true; return w.press(automatic ? 'automatic' : 'paused'); });
    if (!(await w.until(intact, (p) => p.automatic === automatic, 1500)).held) w.refuse(`the switch between automatic and paused thrust did not move. ${again}`);
  };
  let paused = false; // the pause was read back, so a later read of automatic is the restore's
  const restore = async (): Promise<string> => {
    try {
      const c = await now(), untouched = sameConditions(c, was.stops[i]!.conditions);
      if (!untouched && !sameConditions(c, after)) return 'The plan is half changed and may let the ship leave at once, so it was left paused. ';
      await thrust(true);
      if (paused) { state.held = false; if (untouched) state.changed = false; }
    } catch { /* still held: leftPaused says so */ }
    return '';
  };
  try {
    if (was.automatic) { await thrust(false); paused = true; }
    state.changed = true;
    if (e.do === 'set') {
      await cond(at, after[at]!.type === 'time' ? 'time' : 'number');
      await step(() => w.number(e.value!));
    } else if (e.do === 'remove') {
      await cond(at, 'cross');
      await taken((c) => c.length === after.length, 'the condition was not removed');
      const next = after[at];
      if (at && next && ((await now())[at]?.mode ?? 'and') !== (next.mode ?? 'and')) await cond(at, 'mode');
    } else {
      await step(() => w.press({ stop: i, part: 'add' }));
      await step(() => w.row('conditions', CONDITION_ROWS.item, CONDITION_ROWS.all));
      await taken((c) => c.length === after.length, 'the wait condition was not added');
      const want = after[at]!;
      if (at && want.mode === 'or') { await cond(at, 'mode'); await taken((c) => c[at]?.mode === 'or', 'the switch between and and or did not move'); }
      await w.pick(want.item!, () => cond(at, 'item'), async () => (await now())[at]?.item);
      for (let n = 0; n < 2; n++) { // the choice was lost once on a fast lab server
        await cond(at, 'compare');
        await step(() => w.row('compare', COMPARE[want.sign as Sign], COMPARE.all));
        if ((await w.until(now, (c) => c[at]?.sign === want.sign, 1000)).held) break;
      }
      if ((await now())[at]?.count !== want.count) { await cond(at, 'number'); await step(() => w.number(want.count!)); }
    }
    await taken((c) => sameConditions(c, after), 'the plan did not take the change');
    if (was.automatic) { await thrust(true); state.held = false; }
  } catch (err) {
    // A click that deleted something may show only as the next button missing: read once more, without clicking.
    const p = await w.read().catch(() => null), loss = p ? planLoss(was, p, i) : '';
    if (p && loss) {
      state.plan = planTexts(p);
      if (!(err as Error).message.includes(loss)) (err as Error).message = `${loss}. ${(err as Error).message}`;
    }
    if (state.held) (err as Error).message = (await restore()) + (err as Error).message;
    throw err;
  }
}

/** A result of a call that left the platform paused says so first, in reason and line. */
export function leftPaused(res: WaitResult, held: boolean): WaitResult {
  if (!held) return res;
  const left = `LEFT PAUSED: ${res.platform} was on automatic, this call paused it and did not see it set back. Check the plan (action look), then set it to automatic (platform_go or a person).`;
  const { ok: _ok, reason, line: _line, ...rest } = res;
  return { ok: false, reason: `${left} ${reason ?? ''}`.trim(), line: left, ...rest };
}

export type WaitHands = ViewHands & Pick<Player, 'wheel' | 'type' | 'until'>;
export async function shipWait(h: WaitHands, o: { platform?: string; edit?: WaitEdit; dryRun?: boolean; /** Refuse an edit that takes a stop under platform_go's numbers (the agents' tool). */ keepFloor?: boolean }): Promise<WaitResult> {
  const res: WaitResult = { ok: false };
  const remote = platformView(h, res), { refuse, until, tree } = remote;
  const again = 'Next: call again; when it stays so, tell a person';
  const { press, open, row, number } = scheduleWindow(h, remote, again);
  const e = o.edit, state: Parameters<typeof editStop>[4] = { changed: false, held: false };
  await remote.run(async () => {
    await remote.guard();
    const { hub, platform } = await remote.enter(o.platform);
    if (e && e.item !== 'time' && e.item !== 'unfinished' && e.do === 'add' && (await readItems(h, '-', [e.item])).unknown.length) refuse(`no such item: ${e.item}; nothing was changed`);
    const thrusters = e && o.keepFloor ? (await readParts(h)).parts.filter((p) => p.name === 'thruster') : [];
    await h.click(await remote.pointOf(hub as Pos));
    if (!(await until(() => readStops(h), (x) => !!x, 2000)).held) refuse(`the hub window did not open. ${again}`);
    const read = async (): Promise<Plan | null> => {
      const p = await readStops(h);
      return !p || p.name === platform.name ? p : refuse(`the hub window that opened is of ${p.name}, not of ${platform.name}: changed nothing there. Next: call again`);
    };
    const was = (await read()) ?? refuse(`the hub window closed during the call. ${again}`);
    res.plan = planTexts(was);
    res.line = `the plan of ${platform.name}, stop ${was.current} is next, thrust ${was.automatic ? 'automatic' : 'paused'}${was.interrupts ? `, ${was.interrupts} interrupts not shown` : ''}`;
    if (!e) { res.ok = true; return; }
    const i = e.stop - 1, stop = was.stops[i] ?? refuse(`the plan has ${was.stops.length} stops, no stop ${e.stop}; nothing was changed`);
    const edit = planEdit(stop.conditions, e);
    if ('fault' in edit) return refuse(`${edit.fault}; nothing was changed`);
    res.before = stopText(stop.planet, stop.conditions);
    res.after = stopText(stop.planet, edit.after);
    const early = o.keepFloor ? floorFault(was.stops, e, edit.after, shipOf(thrusters, hub as Pos)) : '';
    if (early) refuse(early);
    if (o.dryRun || sameConditions(stop.conditions, edit.after)) { res.ok = true; res.changed = false; res.note = o.dryRun ? 'dry run: nothing was clicked in the plan' : 'it reads so already'; return; }

    const underWay = was.automatic && (await readFlight(h))?.at === null, t0 = Date.now();
    await editStop({ press, row, number, read, until, refuse, pick: (item, press, chosen) => pickSignal(h, item, { press, chosen, refuse, tree, open }) }, was, e, edit, state);
    if (underWay) res.note = `the ship was under way: paused for the edit for about ${Math.round((Date.now() - t0) / 1000)} s, it lost speed`;
    res.ok = true;
  }, SHIP_WAIT_SECONDS);

  if (state.changed) res.changed = true;
  if (state.plan) res.plan = state.plan;
  if (!res.ok && res.changed) res.note = 'the change did not finish: look again (action look). A condition may be left not filled in; remove it with item "unfinished"';
  if (!res.ok && !res.next) res.next = 'action look shows the plan as it is';
  return leftPaused(res, state.held);
}
