// A craft, a build or a nest tool that lacks goods says which chests and which bodies of dead players held them: the agent's own looks (also
// old ones, with their age), and those of teammates the board records. run.ts puts it round every tool of a task.
import { readyText, scrapOn, type InChests } from '../../rig/src/craft-why.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { BODY } from '../../rig/src/machines.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { HOME } from '../../rig/src/place.ts';
import type { Life, Pos } from '../../rig/src/senses.ts';
import type { Board } from './board.ts';
import { bodiesHolding, dropGone, mergeBodies, noteTaken, ownBodies, teamBodies } from './bodies.ts';
import { allTeamChests, mergeChests, ownChests, type Chest } from './chests.ts';
import { knownNests, TeamNests } from './losses-nests.ts';
import { ago } from './seen-lying.ts';
import { lastStore, netsAt } from './store.ts';
import { ToolRegistry, type ToolResult } from './tools.ts';

const SHOWN = 3;
/** The hint takes at most this long: a stopped tool has 2 s to end, and the board's lock can take 10 s. */
export const HINT_MS = 300;
/** Repair packs looked for when a repair had none. */
const PACKS = 5;
/** It names the chests itself. */
const NAMES_THEM = new Set(['rebuild_losses']);

/** "40 more gun-turret (you have 0, ...)", as clear_nest and tank_nest word it; "a or b" is either. */
function lackingWords(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [, n, a, b] of text.matchAll(/(\d+) more ([a-z0-9-]+)(?: or ([a-z0-9-]+))?/g)) for (const i of [a, b]) if (i && i !== 'magazines') out[i] = Math.max(out[i] ?? 0, Number(n));
  if (/(^|; )a tank within /.test(text)) out.tank = 1;
  return out;
}

/** What a tool's answer says the bag is short of, by item. */
export function lackingIn(input: Record<string, unknown>, r: ToolResult): Record<string, number> {
  const m = (r.missing ?? r.short_of) as Record<string, unknown> | undefined;
  if (m && typeof m === 'object') {
    if (typeof m.item === 'string') return { [m.item]: Math.max(1, Number(m.need) - Number(m.have) || 1) }; // upgrade
    const out = Object.entries(m).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0);
    if (out.length) return Object.fromEntries(out);
  }
  if (Array.isArray(r.lacking)) return /^do not/.test(String(r.advice)) ? {} : lackingWords(r.lacking.join('; '));
  if (r.ok) return {};
  if (/^no repair pack and no/.test(String(r.reason))) return { 'repair-pack': PACKS };
  const lack = /\b(?:lacking|you lack): (.*)/s.exec(String(r.reason));
  if (lack) return lackingWords(lack[1]!);
  const said = /^missing ([a-z0-9-]+): have (\d+), need (?:at least )?(\d+)/.exec(String(r.reason));
  if (said) return { [said[1]!]: Math.max(1, Number(said[3]) - Number(said[2])) };
  return r.reason === 'not in inventory' && typeof input.item === 'string' ? { [input.item]: Math.max(1, Number(input.count) || 1) } : {};
}

/** Up to three chests, those with the most of what is lacking first, each with its place, what it held and how old the look is; "" when none is known. A chest that feeds a machine is left out. */
export function chestsHolding(list: Chest[], lacking: Record<string, number>, from: Pos, tick: number): string {
  return chestsText(chestsNamed(list, lacking, from), lacking, tick);
}

/** The chests chestsHolding names. */
function chestsNamed(list: Chest[], lacking: Record<string, number>, from: Pos): Chest[] {
  const open = { ...lacking }, left = list.filter((c) => !c.feeds && Object.keys(lacking).some((i) => c.items[i])), out: Chest[] = [];
  const covers = (c: Chest) => Object.entries(open).reduce((n, [i, k]) => n + Math.min(c.items[i] ?? 0, k) / lacking[i]!, 0);
  const far = (c: Chest) => Math.hypot(c.x - from.x, c.y - from.y);
  while (out.length < SHOWN && left.length) {
    const best = left.reduce((a, b) => (covers(b) - covers(a) || far(a) - far(b)) > 0 ? b : a);
    if (!covers(best)) break; // the ones named hold enough
    left.splice(left.indexOf(best), 1);
    out.push(best);
    for (const i of Object.keys(open)) open[i] = Math.max(0, open[i]! - (best.items[i] ?? 0));
  }
  return out;
}

function chestsText(out: Chest[], lacking: Record<string, number>, tick: number): string {
  return out.map((c) => `${c.name} at ${c.x}, ${c.y}: ${Object.keys(lacking).filter((i) => c.items[i]).map((i) => `${c.items[i]} ${i}`).join(' and ')} (seen ${ago((tick - c.tick) * 1000 / 60)})`).join('; ');
}

/** A look at the robots' store older than this (10 minutes) says nothing about it now. */
export const STORE_OLD_TICKS = 10 * 3600;

/** What the last look at the robots' store says of the lacking items: what it holds, where to stand for it, or why it is not known. */
export function storeKnown(memory: Memory, lacking: string[], from: Pos, tick: number): { store: Record<string, number>; where?: string; note?: string } {
  const last = lastStore(memory, tick);
  if (!last) return { store: {}, note: "the robots' store was not read here yet: look_robots shows it" };
  const logistic = last.v.networks.filter((n) => n.logistic.all > 0);
  if (tick - last.tick > STORE_OLD_TICKS) return { store: {}, note: `the robots' store was last read ${ago((tick - last.tick) * 1000 / 60)}: look_robots shows it now` };
  const count = (n: (typeof logistic)[number], item: string) => n.items.reduce((s, i) => s + (i.name === item ? i.count : 0), 0);
  // one network: a request is served by the one the agent stands in; else the one that holds the most kinds
  const kinds = (n: (typeof logistic)[number]) => lacking.filter((i) => count(n, i) > 0).length;
  const near = netsAt(last.v, [from]).filter(kinds), net = [...(near.length ? near : logistic)].sort((a, b) => kinds(b) - kinds(a))[0];
  if (!net) return { store: {} };
  const port = near.length ? undefined : last.v.ports.find((p) => p.network === net.id)?.position;
  return { store: Object.fromEntries(lacking.map((i) => [i, count(net, i)]).filter(([, n]) => (n as number) > 0)), ...(port ? { where: `stand in that network, roboport at ${port.x}, ${port.y}` } : {}) };
}

/** The craft's refusal with what lies ready first; undefined: the tool's own answer stands. */
function readyCraft(i: Record<string, unknown>, r: ToolResult, memory: Memory, list: Chest[], from: Pos, tick: number, bag: { name: string; count: number }[]): string | undefined {
  const said = String(r.reason), missing = r.missing as Record<string, number> | undefined;
  // robots are on their way already (bag-duty.ts said so): that answer stands
  if (r.ok || typeof r.craftable !== 'number' || !missing || /robots (are bringing|brought|would bring)/i.test(said)) return undefined;
  const { recipes } = loadGameData(), have = new Map<string, number>();
  for (const s of bag) have.set(s.name, (have.get(s.name) ?? 0) + s.count);
  const chests = (lacking: Record<string, number>): InChests => {
    const holds: Record<string, number> = {};
    const named = chestsNamed(list, lacking, from); // only what a named chest holds counts as ready
    for (const c of named) for (const k of Object.keys(lacking)) holds[k] = Math.min(lacking[k]!, (holds[k] ?? 0) + (c.items[k] ?? 0));
    return { text: chestsText(named, lacking, tick), holds };
  };
  const known = storeKnown(memory, Object.keys(missing), from, tick);
  // bag-duty.ts just read what robots bring here: without anything from the last look at the store, that hint stands
  if (/\bRobots bring /.test(said) && !Object.keys(known.store).length) return undefined;
  const text = readyText({ recipes, recipe: String(i.recipe), count: Number(i.count) || 1, craftable: r.craftable, bag: have, missing, chests, scrap: scrapOn(recipes, memory.surface), ...known });
  return text && `${text}${r.repeat ? '. Do not repeat this craft before you have fetched them' : ''}`;
}

/** What bodies are asked with: the hands' life read, when there is one, tells which own bodies the map still marks. */
type Alive = { life?: (detail?: boolean) => Promise<Life> };
type Standing = { position: Pos; tick: number; render_mode?: string };
type InTime = <T>(p: Promise<T>) => Promise<T | undefined>;
/** The bodies of dead players that hold what is lacking, on any planet, in one text; "" when none is known. */
export const bodyPlaces = async (h: unknown, memory: Memory, me: Standing, lacking: Record<string, number>, team?: { board: Board; agent: string }, inTime?: InTime): Promise<string> => (await bodiesWith(h, memory, me, () => lacking, team, { ...(inTime ? { inTime } : {}) })).text;
/**
 * The same with whether they hold enough (bodies.ts bodiesHolding). wanted gets the names of what lies in bodies. safe: only those on this planet
 * without a warning. inTime bounds each wait: without the board the own ones do, without the life read none is taken for gone.
 */
export async function bodiesWith(h: unknown, memory: Memory, me: Standing, wanted: (names: string[]) => Record<string, number>, team?: { board: Board; agent: string }, { inTime = (p) => p.catch(() => undefined), safe = false }: { inTime?: InTime; safe?: boolean } = {}): Promise<{ text: string; enough: boolean }> {
  const shared = team && await inTime(teamBodies(team.board, team.agent, memory, me.tick));
  let list = mergeBodies(shared ?? [], ownBodies(memory), me.tick);
  const lacking = wanted(list.flatMap((b) => Object.keys(b.items)));
  if (!list.some((b) => !b.gone && Object.keys(lacking).some((i) => b.items[i]))) return { text: '', enough: false };
  const agent = team?.agent ?? ownBodies(memory).find((b) => b.by)?.by, p = h as Alive; // without a team only the own ones have a name
  // The map marks a player's own bodies on the planet it shows; with another place on the screen that says nothing.
  const life = agent && me.render_mode === 'game' && typeof p.life === 'function' ? await inTime(p.life(true)) : undefined;
  if (life?.alive) list = dropGone(memory, list, agent!, life.corpses, me.tick);
  const nests = (surface: string) => (surface === memory.surface ? knownNests(memory) : team?.board.dir ? new TeamNests(team.board.dir, surface).list() : []);
  return bodiesHolding(list, { lacking, from: me.position, here: memory.surface ?? HOME, tick: me.tick, ...(agent ? { agent } : {}), nests, safe });
}

/** After these the agent may know a body better than before. */
const AT_BODIES = new Set(['take_from', 'mine', 'look_at', 'look_around']);

/** The same tools; an answer that names goods the bag lacks also names the chests and bodies that held them: in the reason of a failure, else in in_chests and in_bodies. */
export function namesChests(reg: ToolRegistry, team?: { board: Board; agent: string }): ToolRegistry {
  const out = new ToolRegistry();
  let told = ''; // the bodies as last put on the board
  /** What was taken from a body, and what a look showed in one, is known to the team at once. */
  const learn = async (h: Parameters<NonNullable<ReturnType<ToolRegistry['get']>>['run']>[0], name: string, i: Record<string, unknown>, r: ToolResult, inTime: <T>(p: Promise<T>) => Promise<T | undefined>): Promise<void> => {
    const memory = h.looks?.memory as Memory | undefined;
    if (!memory?.keys) return;
    const taken = i.name === BODY && (name === 'take_from' || name === 'mine'), now = () => JSON.stringify(ownBodies(memory).map((b) => [b.x, b.y, b.surface, b.tick]));
    if (!taken && now() === told) return;
    const me = await inTime(h.self());
    if (!me) return;
    if (taken) {
      const known = team && await inTime(team.board.bodies(team.agent, (l) => l));
      noteTaken(memory, mergeBodies(known ?? [], ownBodies(memory), me.tick), { x: Number(i.x), y: Number(i.y) }, i.item as string | undefined, r, me.tick);
    }
    if (!team || await inTime(teamBodies(team.board, team.agent, memory, me.tick))) told = now();
  };
  for (const { name } of reg.specs()) {
    const tool = reg.get(name)!;
    out.add(NAMES_THEM.has(name) ? tool : { ...tool, async run(h, i, ctx): Promise<ToolResult> {
      const r = await tool.run(h, i, ctx), lacking = lackingIn(i, r), bodies = AT_BODIES.has(name);
      if (!bodies && !Object.keys(lacking).length) return r;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), HINT_MS); });
      /** What it gives, or nothing when it fails or the time is over (then it ends unheard). */
      const inTime = <T>(p: Promise<T>): Promise<T | undefined> => Promise.race([p.catch(() => undefined), late]);
      try {
        if (bodies) await learn(h, name, i, r, inTime).catch(() => undefined);
        if (!Object.keys(lacking).length) return r;
        const memory = h.looks.memory as Memory, me = await inTime(h.self());
        if (!me) return r;
        const { tick, position } = me;
        // A busy board, or a call that was stopped: the own looks do.
        const shared = team && !ctx?.signal.aborted ? await inTime(allTeamChests(team.board, team.agent, memory, tick)) : undefined;
        const chests = mergeChests(shared ?? [], ownChests(memory, true), tick, Infinity);
        let ready: string | undefined;
        try { if (name === 'craft') ready = readyCraft(i, r, memory, chests, position, tick, me.inventory); } catch { /* no game data: the plain answer */ }
        const at = ready ? '' : chestsHolding(chests, lacking, position, tick);
        const lie = await bodyPlaces(h, memory, me, lacking, ctx?.signal.aborted ? undefined : team, inTime).catch(() => '');
        if (!ready && !at && !lie) return r;
        if (r.ok) return { ...r, ...(at ? { in_chests: at } : {}), ...(lie ? { in_bodies: lie } : {}) };
        return { ...r, reason: [ready ?? r.reason, at && `In chests: ${at}. Fetch it with take_from`, lie && `In bodies of dead players (take_from ${BODY}): ${lie}`].filter(Boolean).join('. ') };
      } catch { return r; } finally { clearTimeout(timer); } // the tool's own answer stands
    } });
  }
  return out;
}
