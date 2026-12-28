// ship_wait: reads the wait conditions of a space platform's flight plan from its open hub window and changes one of them as a player does:
// the number of a condition (item count, fluid, time), a new item-count condition at the end of a stop, a condition removed. The switch
// between automatic and paused thrust is not touched. Measured on 2.1.28 (docs/routines.md, ship_wait).
import { centre } from '../layout.ts';
import type { Pos } from '../senses.ts';
import { readItems } from '../item-filter.ts';
import type { Player } from '../player.ts';
import { readFlight, readStops, type Condition } from './platform-go.ts';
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

export type WaitHands = ViewHands & Pick<Player, 'wheel' | 'type' | 'until'>;
export async function shipWait(h: WaitHands, o: { platform?: string; edit?: WaitEdit; dryRun?: boolean }): Promise<WaitResult> {
  const res: WaitResult = { ok: false };
  const remote = platformView(h, res), { refuse, until, tree } = remote;
  const again = 'Next: call again; when it stays so, tell a person';
  const { press, open, row, number } = scheduleWindow(h, remote, again);
  const e = o.edit;
  await remote.run(async () => {
    await remote.guard();
    const { hub, platform } = await remote.enter(o.platform);
    if (e && e.item !== 'time' && e.item !== 'unfinished' && e.do === 'add' && (await readItems(h, '-', [e.item])).unknown.length) refuse(`no such item: ${e.item}; nothing was changed`);
    await h.click(await remote.pointOf(hub as Pos));
    if (!(await until(() => readStops(h), (x) => !!x, 2000)).held) refuse(`the hub window did not open. ${again}`);
    const plan = async () => {
      const p = (await readStops(h)) ?? refuse(`the hub window closed during the call. ${again}`);
      return p.name === platform.name ? p : refuse(`the hub window that opened is of ${p.name}, not of ${platform.name}: changed nothing there. Next: call again`);
    };
    const was = await plan();
    const texts = (p: typeof was): string[] => p.stops.map((s, i) => `${i + 1}. ${stopText(s.planet, s.conditions)}`);
    res.plan = texts(was);
    res.line = `the plan of ${platform.name}, stop ${was.current} is next, thrust ${was.automatic ? 'automatic' : 'paused'}${was.interrupts ? `, ${was.interrupts} interrupts not shown` : ''}`;
    if (!e) { res.ok = true; return; }
    const i = e.stop - 1, stop = was.stops[i] ?? refuse(`the plan has ${was.stops.length} stops, no stop ${e.stop}; nothing was changed`);
    const edit = planEdit(stop.conditions, e);
    if ('fault' in edit) return refuse(`${edit.fault}; nothing was changed`);
    const { at, after } = edit;
    res.before = stopText(stop.planet, stop.conditions);
    res.after = stopText(stop.planet, after);
    if (o.dryRun || sameConditions(stop.conditions, after)) { res.ok = true; res.changed = false; res.note = o.dryRun ? 'dry run: nothing was clicked in the plan' : 'it reads so already'; return; }

    const now = async (): Promise<Condition[]> => (await plan()).stops[i]?.conditions ?? [];
    const taken = async (ok: (c: Condition[]) => boolean, what: string): Promise<void> => {
      if (!(await until(now, ok, 1500)).held) refuse(`${what}. ${again}`);
    };
    const cond = (k: number, part: 'time' | 'item' | 'compare' | 'number' | 'mode' | 'cross') => press({ stop: i, condition: k, part });
    res.changed = true;
    if (e.do === 'set') {
      const time = after[at]!.type === 'time';
      await cond(at, time ? 'time' : 'number');
      await number(e.value!);
    } else if (e.do === 'remove') {
      await cond(at, 'cross');
      await taken((c) => c.length === after.length, 'the condition was not removed');
      const next = after[at];
      if (at && next && ((await now())[at]?.mode ?? 'and') !== (next.mode ?? 'and')) await cond(at, 'mode');
    } else {
      await press({ stop: i, part: 'add' });
      await row('conditions', CONDITION_ROWS.item, CONDITION_ROWS.all);
      await taken((c) => c.length === after.length, 'the wait condition was not added');
      const want = after[at]!;
      if (at && want.mode === 'or') { await cond(at, 'mode'); await taken((c) => c[at]?.mode === 'or', 'the switch between and and or did not move'); }
      await pickSignal(h, want.item!, { press: () => cond(at, 'item'), chosen: async () => (await now())[at]?.item, refuse, tree, open });
      for (let n = 0; n < 2; n++) { // the choice was lost once on a fast lab server
        await cond(at, 'compare');
        await row('compare', COMPARE[want.sign as Sign], COMPARE.all);
        if ((await until(now, (c) => c[at]?.sign === want.sign, 1000)).held) break;
      }
      if ((await now())[at]?.count !== want.count) { await cond(at, 'number'); await number(want.count!); }
    }
    await taken((c) => sameConditions(c, after), 'the plan did not take the change');
    const end = await plan(), kept = (s: typeof was.stops[number], n: number): boolean => n === i || (s.planet === end.stops[n]?.planet && sameConditions(s.conditions, end.stops[n]!.conditions));
    if (end.stops.length !== was.stops.length || !was.stops.every(kept)) refuse(`another stop changed: ${texts(end).join('; ')}. Next: tell a person`);
    res.ok = true;
  }, SHIP_WAIT_SECONDS);

  if (!res.ok && res.changed) res.note = 'the change did not finish: look again (action look). A condition may be left not filled in; remove it with item "unfinished"';
  if (!res.ok && !res.next) res.next = 'action look shows the plan as it is';
  return res;
}
