// Why a machine has no power, said the way a player sees it: the flashing no-power icon, the blue supply squares of a pole, the
// ghost that is red or green. Used by place, place_inserter and look_at (the first field "power") and by wait_until (it ends at once).
// The state comes from the hovered machine alone (Hovered.electric: electric_network_id and the energy buffer, plus its status; all
// read-only: the network's production is on the pole's own window, not on the machine); the poles are the ones on screen (the look around the character); the free tile comes from the placement probe.
import type { Hands } from './tools.ts';
import { buildHands } from './hands-guard.ts';
import { canPlace, protos } from '../../rig/src/build.ts';
import { coveringPole, feedKind, powerFeeds, type PowerFeed } from '../../rig/src/power-feed.ts';
import { Cancelled } from '../../rig/src/cancel.ts';
import { boxGap, reservedTiles, suggestPole, type PoleKind, type StandingPole } from '../../rig/src/pole-geometry.ts';
import type { Box, Hovered, Pos } from '../../rig/src/senses.ts';

const POLES = ['small-electric-pole', 'medium-electric-pole', 'big-electric-pole', 'substation'];
const PLANT = ['boiler', 'steam-engine'];
/** What powers a network without a steam plant. */
const SOURCES = ['solar-panel', 'accumulator', 'lightning-rod', 'lightning-collector', 'fusion-generator', 'burner-generator'];
const SMALL_POLE: PoleKind = { name: 'small-electric-pole', supply: 2.5, wire: 7.5 }; // used only when the prototype cannot be read
const round1 = (n: number) => Math.round(n * 10) / 10;
const at2 = (p: Pos) => `${round1(p.x)}, ${round1(p.y)}`;
const far = (a: Pos, b: Pos) => round1(Math.hypot(a.x - b.x, a.y - b.y));

export type ElectricState = 'unconnected' | 'dry' | 'fine' | 'unknown';
/** unconnected: no pole's supply square covers it. dry: connected, but its status is no_power or its energy buffer is empty (and it is not working). unknown: not a machine that draws power, or not read. */
export function electricState(v: Hovered): ElectricState {
  const e = v.electric;
  if (!e) return 'unknown';
  if (!e.connected) return 'unconnected';
  return v.status === 'no_power' || (e.charge === 0 && v.status !== 'working') ? 'dry' : 'fine';
}

/** Why a machine cannot reach a wanted status now, from its hover alone; undefined when nothing visible stops it. */
/** soft: the wait's own filler steps (refuel, collect) may fix it, so it ends a wait only after a round of them. */
export type Blocker = { why: string; electric?: 'unconnected' | 'dry'; soft?: boolean };
export function blockerOf(v: Hovered, wanting: string | undefined): Blocker | undefined {
  const s = v.status;
  if (!s || s === wanting) return undefined;
  const st = electricState(v);
  if (s === 'no_power') {
    if (st === 'unconnected') return { why: 'has no power: it is not connected to an electric network (no pole supplies it): call fix_power on it', electric: 'unconnected' };
    if (st === 'dry') return { why: 'has no power: it is connected, but the network has no power: call fix_power on it', electric: 'dry' };
    if (st === 'unknown') return { why: 'shows no_power: call fix_power on it' };
    return undefined;
  }
  if (s === 'no_fuel') return { why: 'has no fuel: put coal in it (insert_into)', soft: true };
  if (s === 'no_recipe') return { why: 'has no recipe set: choose one with set_recipe' };
  if (s === 'full_output' && !/furnace$/.test(v.name)) return { why: 'has a full output: take the products out (take_from) or put an inserter and a chest after it', soft: true };
  return undefined;
}

type Seen<T> = { ok: true; value: T } | { ok: false };
const NONE = { tick: 0, wall: 0 };

/** Remembered placed or looked-at things of these names, nearest to `p` first. */
function remembered(h: Hands, names: string[], p: Pos): { name: string; position: Pos }[] {
  const out: { name: string; position: Pos }[] = [];
  for (const kind of ['placed', 'at']) for (const k of h.looks.memory.keys(kind)) {
    const v = h.looks.memory.recall<{ name?: string; position?: Pos }>(kind, k, NONE)?.value;
    if (v?.name && v.position && names.includes(v.name) && !out.some((o) => o.name === v.name && Math.hypot(o.position.x - v.position!.x, o.position.y - v.position!.y) < 0.5)) out.push({ name: v.name, position: v.position });
  }
  return out.sort((a, b) => far(a.position, p) - far(b.position, p));
}

/** Entities of the look around the character (what is on screen). */
async function onScreen(h: Hands): Promise<Seen<{ rect: Box; list: { name: string; type: string; position: Pos; box: Box; direction: number }[] }>> {
  const a = await h.looks.around({ refresh: true });
  return a.ok ? { ok: true, value: { rect: a.value.rect, list: a.value.entities } } : { ok: false };
}

/** The two reads that need the bridge, so a test can hand in others: prototype facts of poles, and which tiles the game lets a pole stand on. */
export type PoleIo = {
  protos(names: string[]): Promise<Awaited<ReturnType<typeof protos>>>;
  free(pole: string, spots: Pos[]): Promise<boolean[]>;
  /** What feeds the machine's network (power-feed.ts), read now and not kept; only asked with its pole's window just opened. */
  feed?(machine: { name: string; position: Pos }): Promise<PowerFeed | null>;
};
const realIo = (h: Hands): PoleIo => {
  const bh = buildHands(h);
  return {
    protos: (names) => protos(bh.bridge, names),
    feed: async (m) => (await powerFeeds(bh.bridge, bh.name, [m]))[0] ?? null,
    free: async (pole, spots) => (await canPlace(bh.bridge, bh.name, spots.map((s) => ({ name: pole, position: s, direction: 'north' as const })))).map((x) => x.ok),
  };
};

async function unconnectedText(h: Hands, v: Hovered, first: string, io: PoleIo): Promise<string> {
  const here = v.position;
  const head = `${first}: it is outside every pole's supply area.`;
  const scr = await onScreen(h);
  const pro = await io.protos([...new Set([...POLES, v.name])]).catch(() => ({}) as Awaited<ReturnType<typeof protos>>);
  const kind: PoleKind = pro['small-electric-pole']?.supplyArea ? { name: 'small-electric-pole', supply: pro['small-electric-pole'].supplyArea!, wire: pro['small-electric-pole'].wireReach ?? SMALL_POLE.wire } : SMALL_POLE;
  const standing: StandingPole[] = [];
  let box: Box = { left_top: { x: here.x - 0.5, y: here.y - 0.5 }, right_bottom: { x: here.x + 0.5, y: here.y + 0.5 } };
  if (scr.ok) {
    for (const e of scr.value.list) {
      if (e.type === 'electric-pole' && pro[e.name]?.supplyArea) standing.push({ name: e.name, position: e.position, supply: pro[e.name].supplyArea!, wire: pro[e.name].wireReach ?? 0 });
      if (e.name === v.name && Math.hypot(e.position.x - here.x, e.position.y - here.y) < 0.5) box = e.box;
    }
  }
  const fixHint = `Place a ${kind.name} within ${kind.supply} tiles of this machine and chain poles (at most ${kind.wire} tiles apart) from a powered pole.`;
  if (!standing.length) {
    const m = remembered(h, [...POLES, ...PLANT, ...SOURCES], here)[0];
    return `${head} No pole is on screen.${m ? ` The nearest one you remember: ${m.name} at ${at2(m.position)}, ${far(m.position, here)} tiles away.` : ' You remember no pole or engine.'} ${fixHint}`;
  }
  const r = await suggestPole({
    box, poles: standing, kind, within: scr.ok ? scr.value.rect : undefined,
    avoid: scr.ok ? reservedTiles(scr.value.list) : undefined,
    free: (spots) => io.free(kind.name, spots),
  }).catch(() => undefined);
  if (r?.ok) {
    return `${head} Nearest pole: ${r.from.name} at ${at2(r.from.position)}, ${far(r.from.position, here)} tiles away (it supplies ${r.from.supply} tiles around itself). `
      + `Place a ${kind.name} at about ${at2(r.spot)} (within ${Math.min(r.from.wire, kind.wire)} tiles of that pole and within ${kind.supply} tiles of this machine).`;
  }
  const n = r?.nearest ?? standing.sort((a, b) => boxGap(a.position, box) - boxGap(b.position, box))[0];
  return `${head} Nearest pole: ${n.name} at ${at2(n.position)}, ${far(n.position, here)} tiles away (it supplies ${n.supply} tiles around itself). `
    + `No free tile on screen is both within ${Math.min(n.wire, kind.wire)} tiles of it and within ${kind.supply} tiles of this machine: place poles in a chain from it toward the machine (at most ${Math.min(n.wire, kind.wire)} tiles apart), the last one within ${kind.supply} tiles of this machine.`;
}

type BoilerKnown = { position: Pos; status?: string; coal?: number; ageSeconds?: number };
const ageOf = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);
const lastLook = (k: BoilerKnown) => (k.status ? `last seen ${k.status}${k.coal !== undefined ? ` with ${k.coal} coal` : ''}, ${ageOf(k.ageSeconds ?? 0)} ago` : 'never looked at');
/** Boilers the agent knows (on screen, hovered before, placed) with the status of the last hover. */
function knownBoilers(h: Hands, onscreen: Pos[], tick: number, from: Pos): BoilerKnown[] {
  const list: BoilerKnown[] = [];
  const add = (position: Pos) => { if (!list.some((k) => far(k.position, position) < 0.5)) list.push({ position }); };
  for (const key of h.looks.memory.keys('at')) {
    const f = h.looks.memory.recall<Hovered>('at', key, { tick, wall: 0 });
    const v = f?.value;
    if (!f || v?.name !== 'boiler' || !v.position) continue;
    const same = list.find((k) => far(k.position, v.position) < 0.5);
    if (same && same.ageSeconds !== undefined && same.ageSeconds <= f.ageTicks / 60) continue;
    const k: BoilerKnown = { position: v.position, ...(v.status ? { status: v.status } : {}), ...(v.fuel ? { coal: v.fuel.reduce((s, i) => s + i.count, 0) } : {}), ageSeconds: f.ageTicks / 60 };
    if (same) Object.assign(same, k); else list.push(k);
  }
  for (const p of onscreen) add(p);
  for (const m of remembered(h, ['boiler'], from)) add(m.position);
  return list.sort((a, b) => far(a.position, from) - far(b.position, from));
}

async function dryText(h: Hands, v: Hovered, first: string, feed: PowerFeed | null): Promise<string> {
  const scr = await onScreen(h);
  const tick = await h.self().then((s) => s.tick).catch(() => 0);
  const all = knownBoilers(h, scr.ok ? scr.value.list.filter((e) => e.name === 'boiler').map((e) => e.position) : [], tick, v.position);
  const head = `${first}: it is connected, but the network has no power`;
  if (feedKind(feed) === 'other') {
    return `${head}: its pole's electricity window lists ${Object.keys(feed!.producers).join(', ')} and no steam engine: at night that takes charged accumulators, on this line or on one joined to it.`;
  }
  if (!all.length) return `${head}: no source of power is on screen or remembered.`;
  const noWater = all.filter((k) => k.status === 'no_input_fluid');
  const rest = all.filter((k) => k.status !== 'no_input_fluid');
  const dead = noWater.map((k) => `the boiler at ${at2(k.position)} has no water: it is not connected to the pump: it does nothing`).join('; ');
  const working = rest.filter((k) => k.status === 'working' || (k.coal ?? 0) > 0 && k.status !== 'no_fuel');
  const pre = dead ? `${dead}; ` : '';
  const one = (k: BoilerKnown) => `the boiler at ${at2(k.position)} had ${k.coal} coal ${ageOf(k.ageSeconds ?? 0)} ago${k.status ? ` and was ${k.status}` : ''}`;
  if (working.length === 1 && rest.length === 1 && working[0].coal !== undefined) {
    return `${head}: ${pre}${one(working[0])}: the machine may be outside the pole network or the engine is saturated; look again to find out.`;
  }
  if (rest.length === 1 && !rest[0].status) return `${head}: ${pre}check the boiler fuel at ${at2(rest[0].position)} and the steam engine.`;
  if (rest.length === 1) {
    const k = rest[0];
    return `${head}: ${pre}the plant's boiler is at ${at2(k.position)} (${lastLook(k)}): check its fuel and the steam engine.`;
  }
  if (!rest.length) return `${head}: ${pre}no other boiler is known: connect the boiler to the pump, or find the plant's boiler.`;
  return `${head}: ${pre}you know ${rest.length} boilers and cannot tell which feeds the engine: ${rest.map((k) => `${at2(k.position)} (${lastLook(k)})`).join('; ')}. Look at each.`;
}

/**
 * What the electricity window of the pole over the machine lists: the pole is clicked first (looks.power), then read. No such pole on
 * screen, no window or a failed read is no fact: the text then speaks of boilers as before.
 */
const feedOf = async (h: Hands, v: Hovered, io: PoleIo | undefined): Promise<PowerFeed | null> => {
  try {
    const r = io ?? realIo(h);
    const scr = await onScreen(h);
    if (!scr.ok) return null;
    const pole = coveringPole(scr.value.list, await r.protos(POLES), v);
    if (!pole) return null;
    if ((await h.self()).cursor && !(await h.clearCursor()).ok) return null; // a click with something in the hand opens no window
    if (!(await h.looks.power(pole))) return null;
    return (await r.feed?.(v)) ?? null;
  } catch (e) {
    if (e instanceof Cancelled) throw e;
    return null;
  }
};

/** How every such line ends: the one call that finds the cause and mends it. */
const FIX = ' Call fix_power on this machine.';

/** The line for a machine that has no power, or undefined when it has some (or does not need any). first: "placed, but it has no power" after building, "no power" on a look. Never throws. */
export async function powerLine(h: Hands, v: Hovered, placed: boolean, io?: PoleIo): Promise<string | undefined> {
  const st = electricState(v);
  if (st !== 'unconnected' && st !== 'dry') return undefined;
  const first = placed ? 'placed, but it has no power' : 'no power';
  try {
    return (st === 'dry' ? await dryText(h, v, first, await feedOf(h, v, io)) : await unconnectedText(h, v, first, io ?? realIo(h))) + FIX;
  } catch {
    return (st === 'dry' ? `${first}: it is connected, but the network has no power.` : `${first}: it is outside every pole's supply area.`) + FIX;
  }
}

/** The result with the power line as its first field, after ok. */
export function withPower<T extends { ok: true }>(r: T, line: string | undefined): T {
  if (!line) return r;
  const { ok, ...rest } = r;
  return { ok, power: line, ...rest } as unknown as T;
}
