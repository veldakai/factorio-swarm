// wire: a red or green circuit wire between two own things, and the enable/disable condition of one of them, by mouse and
// keyboard as a player does it: the wire shortcut into the hand, a click on each end; the condition in the thing's own window.
// Reads only what the wires, the window and the hover panel show. In reach by hand, else from the map (ground-view.ts).
import { cleanup, rest } from '../cancel.ts';
import { centre, descendants, readTree, scheduleNumber, signalPicker, type Tree, type Widget } from '../layout.ts';
import { guessCell, inOrder, readItems } from '../item-filter.ts';
import { KEYS, MOUSE } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import { query, type Pos } from '../senses.ts';
import { fromHere, GROUND_SETTLE_MS, withHands, type GroundHands, type MapLook } from './ground-view.ts';
import { platformView, wait, type ViewResult } from './platform-view.ts';
import type { StopReason } from '../cancel.ts';
import { readLogistic, readSignal, readWire, type SignalRow, type WireState } from './wire-sense.ts';
import type { Player } from '../player.ts';

export type Color = 'red' | 'green';
export type Thing = { name: string; position: Pos };
export type Comparator = '<' | '>' | '=' | '>=' | '<=' | '!=';
export type Condition = { item: string; comparator: Comparator; count: number };
export type WireOptions = { from: Thing; to: Thing; color?: Color; remove?: boolean; condition?: Condition; dryRun?: boolean;
  /** The condition against the logistic network instead: no wire, `to` is not looked at; remove takes the condition off. */ logistic?: boolean;
  /** A space platform of ours to wire on, from the ground through its remote view; none: where the character stands. */ platform?: string };
export type WireResult = {
  ok: boolean; reason?: string; next?: string;
  wire?: 'added' | 'was there' | 'removed' | 'was not there' | 'there' | 'not there';
  platform?: string; interrupted?: StopReason;
  condition?: string; /** The condition that stood there before the call. */ was?: string; signal?: number; works?: string; distance?: number; reach?: number; wires?: unknown; note?: string;
};
export type WireHands = GroundHands & Pick<Player, 'bridge' | 'name' | 'window' | 'view' | 'toScreen' | 'moveMouse' | 'click' | 'tap' | 'seq' | 'type' | 'until' | 'openEntity' | 'closeGui' | 'clearCursor'>;

/** The rows of the comparisons in the window, in its order, with the words of the game. */
const COMPARE: Comparator[] = ['>', '<', '=', '>=', '<=', '!='];
const SHOWN: Record<Comparator, string> = { '>': '>', '<': '<', '=': '=', '>=': '≥', '<=': '≤', '!=': '≠' };
/** Tries to hit the item's cell in the selection window. */
const PICKS = 10;

/** The shortcut of each wire (Alt+R, Alt+G) and the tool it puts into the hand. */
export const WIRE_KEYS: Record<Color, string> = { red: KEYS.rotate, green: 'G' };
export const takeWire = (h: Pick<Player, 'seq'>, color: Color): Promise<unknown> => h.seq([
  { op: 'key', key: KEYS['show-info'], down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: WIRE_KEYS[color], down: true }, { op: 'wait', ms: 40 },
  { op: 'key', key: WIRE_KEYS[color], down: false }, { op: 'key', key: KEYS['show-info'], down: false },
]);

/** Chooses an item in the game's signal selection window. press opens it for one try, chosen reads what was taken. */
export async function pickSignal(h: Parameters<typeof readItems>[0] & Pick<Player, 'click' | 'type'>, item: string, o: {
  press: () => Promise<unknown>; chosen: () => Promise<string | undefined>; refuse: (why: string) => never;
  tree: () => Promise<Tree | null>; open: <T>(find: (t: Tree) => T | null, what: string) => Promise<T>;
}): Promise<void> {
  const { open, tree, refuse } = o;
  const text = shownName(item), { list: found, groups } = await readItems(h, text, []);
  const order = inOrder(found), place = (n: string) => order.findIndex((r) => r.n === n);
  const cell = guessCell(found, groups, item) ?? refuse(`the selection window has no ${item}`);
  // The search also lists recipe signals of the same words between the items, where the guess (items only) does not count them.
  const tried = new Set<string>();
  let dir = 1; // recipes push the item back
  for (let n = 0; n < PICKS; n++) {
    const before = await o.chosen();
    await o.press();
    const first = await open(signalPicker, 'the selection window');
    const all = first.cells.length; // recipes of the same words are listed too, so there may be more cells than items
    if (!first.field) await h.click(centre(first.search));
    await open((t) => (signalPicker(t)?.field ? true : null), 'the search box');
    await wait(250); // the box takes the keyboard a frame after it shows
    await h.type(text);
    await wait(300);
    let s = await open((t) => { const x = signalPicker(t); return x && (x.cells.length <= found.length || x.cells.length < all) ? x : null; }, 'the search in the selection window');
    if (!s.cells.length) refuse(`${item} is not in the selection window: not unlocked yet`);
    if (s.tabs.length > 1) {
      await h.click(centre(s.tabs[Math.max(0, Math.min(cell.tab, s.tabs.length - 1))]));
      await wait(200);
      s = await open((t) => { const x = signalPicker(t); return x?.cells.length ? x : null; }, 'the tab of the selection window');
    }
    const at = Math.max(0, Math.min(cell.cell, s.cells.length - 1));
    await h.click(centre(s.cells[at]));
    await wait(150);
    const t = await tree(), confirm = t && signalPicker(t)?.confirm;
    if (confirm) await h.click(centre(confirm));
    const end = Date.now() + 1000;
    let got = await o.chosen();
    while ((!got || got === before) && got !== item && Date.now() < end) { await wait(60); got = await o.chosen(); }
    if (got === item) return;
    if (!got) continue;
    const g = order[place(got)], mine = order[place(item)];
    if (g && g.g !== mine.g) { cell.tab += g.go < mine.go ? 1 : -1; continue; }
    // Unchanged: it says nothing about where the item is. Not an item (a recipe): go on the same way.
    if (g && got !== before) dir = place(got) < place(item) ? 1 : -1;
    tried.add(`${cell.tab}:${at}`);
    const free = (d: number) => { for (let i = at + d; i >= 0 && i < s.cells.length; i += d) if (!tried.has(`${cell.tab}:${i}`)) return i; return undefined; };
    cell.cell = free(dir) ?? free(-dir) ?? at;
  }
  refuse(`${item} could not be chosen in the selection window`);
}

/** Cells tried in one tab, and the tabs tried round the guessed one. */
const CELLS = 6, TABS = [0, 1, -1, 2, -2];
/** Chooses a fluid or virtual signal: the search, the tab of its group, then cell by cell until the window holds it. */
export async function pickOther(h: Pick<Player, 'click' | 'type'>, s: SignalRow, o: Parameters<typeof pickSignal>[2]): Promise<void> {
  const { open, tree, refuse } = o;
  for (const step of TABS) {
    for (let n = 0; n < CELLS; n++) {
      const before = await o.chosen();
      await o.press();
      const first = await open(signalPicker, 'the selection window');
      if (!first.field) await h.click(centre(first.search));
      else {
        // The window of the try before still stands, with its text: a right click empties the box.
        await h.click(centre(first.field), MOUSE.right);
        await wait(100);
        await h.click(centre(first.field));
      }
      await open((t) => (signalPicker(t)?.field ? true : null), 'the search box');
      await wait(250);
      await h.type(s.text);
      await wait(300);
      let x = await open(signalPicker, 'the search in the selection window');
      const tab = s.tab + step;
      if (tab >= 0 && tab < x.tabs.length) {
        await h.click(centre(x.tabs[tab]));
        await wait(200);
        x = await open(signalPicker, 'the tab of the selection window');
      }
      if (n >= x.cells.length) break;
      await h.click(centre(x.cells[n]));
      await wait(150);
      const t = await tree(), confirm = t && signalPicker(t)?.confirm;
      if (confirm) await h.click(centre(confirm));
      const end = Date.now() + 1000;
      let got = await o.chosen();
      while (got === before && got !== s.id && Date.now() < end) { await wait(60); got = await o.chosen(); }
      if (got === s.id) return;
    }
  }
  refuse(`${s.id} could not be chosen in the selection window`);
}

/** The logistic panel of an open window: its tick, the signal, the comparison and the number. */
export function logisticCondition(t: Tree): { tick: Widget; signal: Widget; compare: Widget; number: Widget } | null {
  const panel = t.widgets.find((x) => /LogisticControlGui$/.test(x.cls) && x.clip);
  if (!panel) return null;
  const all = descendants(t, panel.i).filter((x) => x.clip), one = (cls: string) => all.find((x) => x.cls === cls);
  const tick = one('agui::CheckBox') ?? one('ControlCheckBox'), signal = one('ChooseButton'), compare = one('agui::DropDown'), number = one('ChooseSignalOrNumberButton');
  return tick && signal && compare && number ? { tick, signal, compare, number } : null;
}
/** The button in the title bar that opens the logistic panel: the one next to the close button. */
export function logisticButton(t: Tree): Widget | null {
  const close = t.widgets.findLast((x) => x.cls === 'CloseButton' && x.clip);
  return (close && t.widgets.filter((x) => x.cls === 'IconButton' && x.parent === close.parent && x.clip).at(-1)) ?? null;
}

/** The enable/disable part of an open window's circuit connection: its box, the signal, the comparison and the number. */
export function circuitCondition(t: Tree): { tick: Widget; signal: Widget; compare: Widget; number: Widget } | null {
  const c = t.widgets.find((x) => x.cls === 'ControlCircuitCondition' && x.clip);
  if (!c) return null;
  const tick = t.widgets.filter((x) => x.cls === 'ControlCheckBox' && x.parent === c.parent && x.i < c.i && x.clip).at(-1);
  const all = descendants(t, c.i), one = (cls: string) => all.find((x) => x.cls === cls && x.clip);
  const signal = one('ChooseButton'), compare = one('agui::DropDown'), number = one('ChooseSignalOrNumberButton');
  return tick && signal && compare && number ? { tick, signal, compare, number } : null;
}
/** "Read contents" in the open window of a platform hub: the first tick of the circuit panel's output block, the one with the most ticks. */
export function readContentsBox(t: Tree): Widget | null {
  const ticks = t.widgets.filter((x) => x.cls === 'ControlCheckBox' && x.clip);
  const block = (p: number) => ticks.filter((x) => x.parent === p);
  const most = ticks.map((x) => block(x.parent)).sort((a, b) => b.length - a.length)[0];
  return most && most.length > 2 ? most[0] : null;
}

/** The rows of an open drop-down list. */
export const dropRows = (t: Tree): Widget[] | null => {
  // The drop-down's list is drawn last; the remote view's list of surfaces is a ListBox too.
  const list = t.widgets.findLast((x) => x.cls === 'agui::ListBox' && x.clip);
  return list ? descendants(t, list.i).filter((x) => x.cls === 'agui::TextButton') : null;
};

/** An expected problem with the wire or the window: its message is the answer. */
class No extends Error {}
const no = (why: string): never => { throw new No(why); };
export const WIRE_HAND = `local P = game.get_player(A.player)
local c, e = P.cursor_stack, P.selected
return helpers.table_to_json{hand = c and c.valid_for_read and c.name or '', x = e and e.position.x or 0, y = e and e.position.y or 0, alt = P.game_view_settings.show_entity_info}`;

const HUB = 'space-platform-hub';

/** A click on each end with the wire in the hand: draws the wire, or takes the one away that is there. Nothing stays in the hand. */
async function touch(h: WireHands, ends: Pos[], color: Color): Promise<void> {
  const hand = (): Promise<{ hand: string; x: number; y: number; alt: boolean }> => query(h.bridge, WIRE_HAND, { player: h.name });
  const held = `${color}-wire`, { alt } = await hand();
  try {
    await takeWire(h, color);
    if (!(await h.until(hand, (x) => x.hand === held, 1500)).held) no('the wire did not come into the hand: is circuit-network researched?');
    for (const p of ends) {
      const at = h.toScreen(p, await h.view());
      await h.moveMouse(at);
      if (!(await h.until(hand, (x) => Math.hypot(x.x - p.x, x.y - p.y) < 0.1, 1500)).held) no(`the mouse finds nothing to wire at ${p.x}, ${p.y}`);
      await h.click(at);
      await rest(200); // not wait: it throws after a stop, and the cleanup takes a wire away with these clicks
    }
  } finally {
    await cleanup(async () => {
      // The first press ends a wire begun at one end, the second puts the tool away; the hand reads as before for a moment.
      for (let n = 0; n < 3 && (await hand()).hand === held; n++) {
        await h.tap('clear-cursor');
        await h.until(hand, (x) => x.hand !== held, 1000);
      }
      if ((await hand()).alt !== alt) await h.tap('show-info');
    }, 4000);
  }
}

const words = (c: NonNullable<WireState['condition']>): string => `${c.on ? 'works while' : 'off:'} ${c.item ?? '(no signal)'} ${SHOWN[c.comparator as Comparator] ?? c.comparator} ${c.second ?? c.count}`;
const has = (s: WireState, c: Condition): boolean => !!s.condition?.on && !s.condition.second && s.condition.item === c.item && (s.condition.comparator === SHOWN[c.comparator] || s.condition.comparator === c.comparator) && s.condition.count === c.count;
const wiredAtAll = (s: WireState): boolean => !!(s.from?.wires.red.length || s.from?.wires.green.length);
/** A condition somebody set (the game's empty default is none). */
const stands = (s: WireState): string | undefined => (s.condition && (s.condition.on || s.condition.item || s.condition.second) ? words(s.condition) : undefined);
/** What a condition that is on does when no wire is left: every signal reads 0. Unknown without a signal. */
function alone(c: NonNullable<WireState['condition']>): string {
  if (!c.item) return '';
  const all: Record<string, boolean> = { 'virtual:signal-everything': true, 'virtual:signal-anything': false };
  const n = c.second ? 0 : c.count;
  const holds: Record<string, boolean> = { '<': 0 < n, '>': 0 > n, '=': n === 0, '≥': 0 >= n, '>=': 0 >= n, '≤': 0 <= n, '<=': 0 <= n, '≠': n !== 0, '!=': n !== 0 };
  return (all[c.item] ?? holds[c.comparator]) ? 'now runs without limit' : 'now never runs';
}
const tankAndHub = (a: string, b: string): boolean => [a, b].sort().join() === 'space-platform-hub,storage-tank';

function report(s: WireState, to: Thing, wire: NonNullable<WireResult['wire']>): WireResult {
  return {
    ok: true, wire,
    ...(s.condition?.on ? { condition: words(s.condition), ...(s.condition.item ? { signal: s.signal ?? 0 } : {}) } : {}),
    works: s.status === 'disabled_by_control_behavior' ? 'waits: its condition does not hold' : s.status,
    distance: s.distance, reach: s.longest,
    ...(s.sends === false && s.wired ? { note: `${to.name} does not send its contents to the wire: tick that in its window` }
      : s.condition?.on && !wiredAtAll(s) ? { note: `the condition is still on with no wire, it reads 0${alone(s.condition) ? `: the thing ${alone(s.condition)}` : ''}` } : {}),
  };
}

type Panel = (t: Tree) => { tick: Widget; signal: Widget; compare: Widget; number: Widget } | null;
/** Sets the condition in one panel of the open window of from: the circuit's enable/disable or the logistic one. read gives what it holds. */
async function setCondition(h: WireHands, panel: Panel, what: string, read: () => Promise<WireState>, c: Condition, signal: SignalRow): Promise<void> {
  const tree = (): Promise<Tree | null> => readTree(h.bridge, h.window.pxPerPt);
  const open = async <T>(find: (t: Tree) => T | null, what: string): Promise<T> =>
    (await h.until(async () => { const t = await tree(); return t && find(t); }, (x) => x !== null, 2000)).value ?? no(`${what} did not show`);
  const takes = async (ok: (s: WireState) => boolean, what: string): Promise<void> => { if (!(await h.until(read, ok, 2000)).held) no(`${what} was not taken`); };
  const part = () => open(panel, what);
  if (!(await read()).condition?.on) {
    await h.click(centre((await part()).tick.rect));
    await takes((s) => !!s.condition?.on, 'the tick of the condition');
  }
  if ((await read()).condition?.item !== c.item) {
    const how = {
      press: async () => h.click(centre((await part()).signal.rect)), chosen: async () => (await read()).condition?.item,
      refuse: no, tree, open,
    };
    await (signal.kind === 'item' ? pickSignal(h, c.item, how) : pickOther(h, signal, how));
  }
  const now = (await read()).condition!;
  if (now.comparator !== SHOWN[c.comparator] && now.comparator !== c.comparator) {
    await h.click(centre((await part()).compare.rect));
    const rows = await open((t) => { const r = dropRows(t); return r?.length === COMPARE.length ? r : null; }, 'the list of comparisons');
    await h.click(centre(rows[COMPARE.indexOf(c.comparator)].rect));
    await takes((s) => s.condition?.comparator === SHOWN[c.comparator] || s.condition?.comparator === c.comparator, 'the comparison');
  }
  const last = (await read()).condition!;
  if (last.second || last.count !== c.count) {
    await h.click(centre((await part()).number.rect));
    const box = await open(scheduleNumber, 'the number box');
    await h.click(centre(box.field), MOUSE.right); // empties it
    await wait(100);
    await h.click(centre(box.field));
    await wait(100);
    await h.type(String(c.count));
    await wait(150);
    await h.click(centre(box.ok));
  }
  await takes((s) => has(s, c), `the condition ${c.item} ${c.comparator} ${c.count}`);
}

/** The logistic condition of from, set or taken off in its window. No wire is touched. */
async function logisticWork(h: WireHands, o: WireOptions): Promise<WireResult> {
  const opened = await h.openEntity(o.from);
  if (!opened.ok) return { ok: false, reason: (opened as { reason: string }).reason };
  const read = () => readLogistic(h, o.from);
  const tree = () => readTree(h.bridge, h.window.pxPerPt);
  let was: string | undefined;
  try {
    const first = await read();
    if (!first.switchable) no(`${o.from.name} has no logistic condition`);
    was = stands(first);
    const told = (s: WireState, note?: string): WireResult => ({ ok: true, ...(s.condition?.on ? { condition: words(s.condition) } : {}), ...(was ? { was } : {}),
      works: s.status === 'disabled_by_control_behavior' ? 'waits: its condition does not hold' : s.status, ...(note ? { note } : {}) });
    if (o.dryRun || (!o.condition && !o.remove)) return { ...told(first), ...(first.condition ? { condition: words(first.condition) } : {}) };
    if (o.remove && !first.condition?.on) return told(first, 'no logistic condition was on');
    const signal = o.condition ? await readSignal(h, o.condition.item) : undefined;
    if (o.condition && !signal) no(`no such item, fluid or signal: ${o.condition.item}`);
    const c = o.condition && { ...o.condition, item: signal!.id };
    if (c && has(first, c)) return told(first);
    if (!(await h.until(async () => { const t = await tree(); return t && logisticCondition(t); }, (x) => x !== null, 500)).held) {
      const t = await tree(), button = t && logisticButton(t);
      await h.click(centre((button ?? no(`the window of ${o.from.name} has no logistic button`)).rect));
    }
    if (c) await setCondition(h, logisticCondition, `a logistic condition in the window of ${o.from.name}`, read, c, signal!);
    else {
      const p = (await h.until(async () => { const t = await tree(); return t && logisticCondition(t); }, (x) => x !== null, 2000)).value ?? no('the logistic panel did not show');
      await h.click(centre(p.tick.rect));
      if (!(await h.until(read, (s) => !s.condition?.on, 2000)).held) no('the tick of the logistic condition did not go off');
    }
    await wait(150);
    const end = await read();
    return told(end, was && c ? `replaced the condition that stood there: ${was}` : undefined);
  } catch (e) {
    if (!(e instanceof No)) throw e;
    const left = stands(await read()); // a half-set condition can stop the machine: say what is there now
    return { ok: false, reason: `${e.message}${left && left !== was ? `; ${o.from.name} now has the logistic condition: ${left}` : ''}${was ? `; before the call it was: ${was}` : ''}` };
  } finally {
    await cleanup(async () => { await h.closeGui(); }, 4000);
  }
}

/** Ticks "read contents" in the hub's window (it is on unless somebody took it off); the window is opened and closed here. */
async function tickContents(h: WireHands, from: Thing, to: Thing, color: Color): Promise<void> {
  const opened = await h.openEntity(to);
  if (!opened.ok) no((opened as { reason: string }).reason);
  const box = await h.until(async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t && readContentsBox(t); }, (x) => x !== null, 2000);
  await h.click(centre((box.value ?? no('"read contents" did not show in the window of the hub')).rect));
  if (!(await h.until(() => readWire(h, from, to, color), (s) => s.sends === true, 2000)).held) no('the tick of "read contents" on the hub was not taken');
  const c = await h.closeGui();
  if (!c.ok) no(c.reason!);
}

/** The gesture itself, with hands that open windows where the things are: beside them, or on the map. */
async function work(h: WireHands, o: WireOptions): Promise<WireResult> {
  if (o.logistic) return logisticWork(h, o);
  const color = o.color ?? 'red';
  // Both windows are looked into first: it shows that each end is in reach, and it is the look behind the answer.
  for (const e of [o.to, o.from]) {
    const r = await h.openEntity(e);
    if (!r.ok) return { ok: false, reason: (r as { reason: string }).reason };
    const c = await h.closeGui();
    if (!c.ok) return { ok: false, reason: c.reason };
  }
  const read = () => readWire(h, o.from, o.to, color);
  const signal = o.condition ? await readSignal(h, o.condition.item) : undefined;
  if (o.condition && !signal) return { ok: false, reason: `no such item, fluid or signal: ${o.condition.item}` };
  if (signal) o = { ...o, condition: { ...o.condition!, item: signal.id } };
  let s = await read();
  if (!s.from || !s.to) return { ok: false, reason: `there is no own ${!s.from ? o.from.name : o.to.name} at the place given` };
  const was = stands(s), differs = !!was && !!o.condition && !has(s, o.condition);
  const bare = o.condition && !s.switchable ? `${o.from.name} has no enable/disable condition (a chest sends its contents by itself): give item "" and count 0, or set the condition on an inserter or machine` : undefined;
  /** The answer with the condition that stood before, and word of it when this call changes it. */
  const told = (r: WireResult, word?: string): WireResult => ({ ...r, ...(was ? { was } : {}), ...(word ? { note: r.note ? `${word}; ${r.note}` : word } : {}) });
  const stand: Color = color === 'red' ? 'green' : 'red';
  // A second wire beside it would put the same contents on the signal twice (400 is reached at 200).
  const twice = !o.remove && !s.wired && s.other ? `a ${stand} wire already joins ${o.from.name} and ${o.to.name}: a ${color} one beside it would count ${o.to.name} twice, so none is added. ${s.switchable
    ? `Only the condition has to be set: call wire again with color "${stand}", remove false and the item, comparator and count` : 'Nothing has to be added'}` : undefined;
  if (o.dryRun) {
    const word = bare ?? twice ?? (differs ? `a condition stands already: ${was}; the call without dry_run replaces it` : undefined);
    return told({ ...report(s, o.to, s.wired ? 'there' : 'not there'), ...(s.condition ? { condition: words(s.condition) } : {}), wires: { from: s.from.wires, to: s.to.wires } }, word);
  }
  if (bare) return { ok: false, reason: bare };
  if (twice) return told({ ok: false, reason: twice });
  if (o.remove && s.wired && tankAndHub(s.from.type, s.to.type)) return { ok: false, reason: 'this wire joins a tank to the hub: platform_go needs it, so it is not taken away' };
  const want = !o.remove, ends = [{ x: s.from.x, y: s.from.y }, { x: s.to.x, y: s.to.y }];
  const change = s.wired !== want;
  if (change && want && !s.reach) return { ok: false, reason: `out of wire reach: ${s.distance} tiles apart, a wire spans ${s.longest}` };
  let added = false, ticked = false, failed: unknown;
  try {
    if (change) {
      // Set before the clicks: a stop between them and the read must take the wire away too.
      added = want;
      await touch(h, ends, color);
      if (!(await h.until(read, (x) => x.wired === want, 2000)).held) no(want ? 'the wire did not appear' : 'the wire is still there');
    }
    // A hub that does not send its contents would leave every condition reading 0. A tank's wire feeds the hub, so it needs no tick.
    // The hub may be either end; the read tells `sends` of its second thing.
    const [other, hub] = s.to.type === HUB ? [o.from, o.to] : [o.to, o.from];
    const types = [s.from.type, s.to.type];
    if (!o.remove && types.includes(HUB) && !types.includes('storage-tank') && (await readWire(h, other, hub, color)).sends === false) {
      await tickContents(h, other, hub, color);
      ticked = true;
    }
    if (o.condition) {
      if (!has(await read(), o.condition)) {
        const opened = await h.openEntity(o.from);
        if (!opened.ok) no((opened as { reason: string }).reason);
        await setCondition(h, circuitCondition, `an enable/disable condition in the window of ${o.from.name}`, read, o.condition, signal!);
      }
      const c = await h.closeGui();
      if (!c.ok) no(c.reason!);
    }
    await wait(150); // the status follows a few ticks later
    s = await read();
    const said = [differs ? `replaced the condition that stood there: ${was}` : '', ticked ? '"read contents" was off on the hub and is ticked now' : ''].filter(Boolean).join('; ');
    return told(report(s, o.to, change ? (want ? 'added' : 'removed') : want ? 'was there' : 'was not there'), said || undefined);
  } catch (e) {
    failed = e;
    let left = '';
    await cleanup(async () => {
      await h.closeGui();
      if (added && (await read()).wired) await touch(h, ends, color);
      const end = await read();
      if (added && end.wired) left = '; the wire of this call is still there';
      else if (added) left = '; no wire was left';
      if (end.condition?.on) left += `; ${o.from.name} now: ${words(end.condition)}`;
      if (o.condition && !has(end, o.condition)) left += '; the condition asked for is not set';
      if (was) left += `; before the call it was: ${was}`;
    }, 6000);
    if (!(failed instanceof No)) { if (left) (failed as Error).message += left; throw failed; }
    return told({ ok: false, reason: `${(failed as Error).message}${left}` });
  }
}

/** How long a call on a platform may last. */
const PLATFORM_SECONDS = 90;

/** The same gesture in the remote view of a platform: its windows are opened by a click there, after the thing is under the mouse. */
async function onPlatform(h: WireHands, o: WireOptions): Promise<WireResult> {
  const res: ViewResult = { ok: false }, view = platformView(h, res);
  let got: WireResult | undefined;
  /** What the work threw, with its word of what it left behind: an alarm replaces it with its own reason. */
  let broke = '';
  const closeGui = async () => (await view.shut() ? { ok: true as const } : { ok: false as const, reason: 'the window did not close' });
  // Also used to put things back after a stop: only waits that go on in a cleanup.
  const openEntity = async (t: Thing) => {
    const bad = (reason: string) => ({ ok: false as const, reason });
    if (!await view.shut()) return bad('a window in the remote view did not close');
    const at = await view.pointOf(t.position);
    await h.moveMouse(at);
    // One hub to a platform: any place of it will do.
    const here = (name: string | null | undefined, p: Pos | undefined) => name === t.name && !!p && (t.name === HUB || Math.hypot(p.x - t.position.x, p.y - t.position.y) < 0.2);
    if (!(await h.until(view.screen, (s) => here(s.selected, s.at), 800)).held) return bad(`the mouse finds no ${t.name} at ${t.position.x}, ${t.position.y} on the platform: look there with platform_build, dry_run true`);
    await h.click(at);
    const w = (await h.until(() => h.opened(), (x) => x !== null, 1500)).value;
    return w && here(w.name, w.position) ? { ok: true as const, opened: w } : bad(w ? `the window of ${w.name} opened instead of ${t.name}` : `the window of ${t.name} did not open`);
  };
  // From the character's own screen: a window or a thing in the hand would take the clicks meant for the platform.
  for (const step of [() => h.closeGui(), () => h.closeMap(), () => h.clearCursor()]) { const s = await step(); if (!s.ok) return { ok: false, reason: s.reason }; }
  await view.run(async () => {
    await view.enter(o.platform);
    try {
      got = await work(withHands(h, { openEntity, closeGui } as Partial<Record<keyof WireHands, unknown>>), o);
    } catch (e) {
      broke = (e as Error).message;
      throw e;
    }
  }, PLATFORM_SECONDS, GROUND_SETTLE_MS);
  const more = { ...(res.platform ? { platform: res.platform } : {}), ...(res.next ? { next: res.next } : {}), ...(res.interrupted ? { interrupted: res.interrupted } : {}) };
  return got ? { ...got, ...(!got.ok && res.interrupted ? { reason: `${res.reason}; ${got.reason}` } : {}), ...more } : { ok: false, reason: res.interrupted === 'alarm' && broke ? `${res.reason}; ${broke}` : res.reason, ...more };
}

/** Wires two things, or takes the wire away, and sets the condition of from. On the ground: in reach by hand, else from the map. */
export const wireThings = (h: WireHands, looks: MapLook | undefined, o: WireOptions): Promise<WireResult> =>
  (o.platform ? onPlatform(h, o) : fromHere(h, looks, o.from, (x) => work(x, o)));
