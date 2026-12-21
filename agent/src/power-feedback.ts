// Why a machine has no power, said the way a player sees it: the flashing no-power icon, the blue supply squares of a pole, the
// ghost that is red or green. Used by place, place_inserter and look_at (the first field "power") and by wait_until (it ends at once).
// The state comes from the hovered machine alone (Hovered.electric: electric_network_id and the energy buffer, plus its status; all
// read-only: the network's production is on the pole's own window, not on the machine); the poles are the ones on screen (the look around the character); the free tile comes from the placement probe.
import type { Hands } from './tools.ts';
import { buildHands } from './hands-guard.ts';
import { canPlace, protos } from '../../rig/src/build.ts';
import { boxGap, reservedTiles, suggestPole, type PoleKind, type StandingPole } from '../../rig/src/pole-geometry.ts';
import type { Box, Hovered, Pos } from '../../rig/src/senses.ts';

const POLES = ['small-electric-pole', 'medium-electric-pole', 'big-electric-pole', 'substation'];
const PLANT = ['boiler', 'steam-engine'];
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
    if (st === 'unconnected') return { why: 'has no power: it is not connected to an electric network (no pole supplies it)', electric: 'unconnected' };
    if (st === 'dry') return { why: 'has no power: it is connected, but the network has no power: check the boiler fuel and the steam engine', electric: 'dry' };
    if (st === 'unknown') return { why: 'shows no_power: check the poles that supply it and the boiler fuel' };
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
};
const realIo = (h: Hands): PoleIo => {
  const bh = buildHands(h);
  return {
    protos: (names) => protos(bh.bridge, names),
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
  const fixHint = `Place a ${kind.name} within ${kind.supply} tiles of this machine and chain poles (at most ${kind.wire} tiles apart) from the steam engine.`;
  if (!standing.length) {
    const m = remembered(h, [...POLES, ...PLANT], here)[0];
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

async function dryText(h: Hands, v: Hovered, first: string): Promise<string> {
  const scr = await onScreen(h);
  const seen = scr.ok ? scr.value.list.filter((e) => e.name === 'boiler').sort((a, b) => far(a.position, v.position) - far(b.position, v.position))[0] : undefined;
  const b = seen ?? remembered(h, ['boiler'], v.position)[0];
  return `${first}: it is connected, but the network has no power: ${b ? `check the boiler fuel at ${at2(b.position)} and the steam engine` : 'no boiler is on screen or remembered: find your boiler and steam engine, then check the boiler fuel and the water'}.`;
}

/** The line for a machine that has no power, or undefined when it has some (or does not need any). first: "placed, but it has no power" after building, "no power" on a look. Never throws. */
export async function powerLine(h: Hands, v: Hovered, placed: boolean, io?: PoleIo): Promise<string | undefined> {
  const st = electricState(v);
  if (st !== 'unconnected' && st !== 'dry') return undefined;
  const first = placed ? 'placed, but it has no power' : 'no power';
  try {
    return st === 'dry' ? await dryText(h, v, first) : await unconnectedText(h, v, first, io ?? realIo(h));
  } catch {
    return st === 'dry' ? `${first}: it is connected, but the network has no power: check the boiler fuel.` : `${first}: it is outside every pole's supply area: place a pole within ${SMALL_POLE.supply} tiles of it.`;
  }
}

/** The result with the power line as its first field, after ok. */
export function withPower<T extends { ok: true }>(r: T, line: string | undefined): T {
  if (!line) return r;
  const { ok, ...rest } = r;
  return { ok, power: line, ...rest } as unknown as T;
}
