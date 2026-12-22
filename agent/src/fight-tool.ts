// The fight tool, and the notice of an attack: one line for the next prompt when an attack alert is new. With a board one agent is
// called to it (board.answerAttack); the others get a short line naming who answers, and are called only when it needs them.
import type { Alert, Combat } from '../../rig/src/combat.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { fight, FIGHT, MAX_FIGHT_SECONDS, type FightHands } from '../../rig/src/routines/fight.ts';
import type { StopReason } from '../../rig/src/cancel.ts';
import { ATTACK_TILES, type AttackVerdict, type Board, type CallAll } from './board.ts';
import { powerHands } from './hands-guard.ts';
import { hasDied, type Tool, type ToolResult } from './tools.ts';

/** An alert older than this is not news. */
export const NEW_ALERT_TICKS = 30 * 60;
/** One attack: alerts this near to one already told, this soon after. */
export const SAME_TILES = ATTACK_TILES;
export const SAME_TICKS = 60 * 60;
const READ_EVERY_MS = 3000;
/** called false: only told who answers, so a later call for the place is still news. */
type Told = { x: number; y: number; tick: number; called?: boolean };
const KIND = 'attack';
const told = (m: Memory, tick: number): Told[] => (m.recall<Told[]>(KIND, 'told', { tick, wall: 0 })?.value ?? []).filter((t) => tick - t.tick < SAME_TICKS && tick >= t.tick);
const tell = (m: Memory, x: number, y: number, tick: number, called = true): void => m.remember(KIND, 'told', [...told(m, tick), { x, y, tick, called }], { tick, wall: Date.now() });
/** The fight tool notes where it fights; the watch passes it on to the board. */
type Fighting = { x: number; y: number; tick: number };
const fighting = (m: Memory, tick: number): Fighting | undefined => m.recall<Fighting>(KIND, 'fighting', { tick, wall: 0 })?.value;

/** The newest attack alert that is new and not told yet. */
const WHY: Record<CallAll, (by: string) => string> = {
  destroyed: () => 'A building was destroyed, so everyone is called',
  died: (by) => `${by} was answering and died`,
  'no answer': (by) => `${by} was to answer and has not got there`,
  'asked for help': (by) => `${by} asked for help`,
};

/** me and v: with a board and teammates; without them the line is the one for a player alone. */
export function attackText(a: Alert, c: Pick<Combat, 'tick' | 'enemies'>, me?: string, v?: AttackVerdict): string {
  const at = `${Math.round(a.x)}, ${Math.round(a.y)}`;
  if (v && !v.call) return `Attack at ${at}: ${v.by} answers it. Keep on with your work; you are called if it needs you, and no chat line is wanted.`;
  const what = a.type === 'turret_fire' ? `${a.name} firing` : a.type === 'entity_destroyed' ? `${a.name} destroyed` : `${a.name} hit`;
  const seen = c.enemies.filter((e) => e.kind !== 'unit-spawner' && e.kind !== 'turret').map((e) => `${e.count} ${e.name}`).join(', ');
  const todo = !v || (!v.all && !v.others) ? 'Go and fight (fight tool), or say who does.'
    : v.all ? `${WHY[v.all](v.by === me ? 'You' : v.by)}: go and fight (fight tool).`
    : 'You are the nearest and answer it for the team: go and fight (fight tool). If you need the others, send board_message with the word help.';
  return `ATTACK at ${at}: ${what} ${Math.max(0, Math.round((c.tick - a.tick) / 60))} s ago${seen ? `, ${seen} seen` : ''}. ${todo}`;
}

export type AttackWatch = {
  /** True while a call to an attack waits to be told. */
  pending(): Promise<boolean>;
  /** True once per attack this agent is called to: ends a wait, not every wait after it. */
  wake(): Promise<boolean>;
  /** The line, once per attack: the call, or who answers. */
  line(): Promise<string | undefined>;
};
/** The shared board of a team, and this agent's name on it. */
export type AttackTeam = { board: Board; agent: string };
type News = { a: Alert; v?: AttackVerdict };

/** read is asked at most every 3 s, and only when somebody asks here. A failed read is no news; a failed board calls this agent. */
export function attackWatch(read: () => Promise<Combat>, memory: Memory, now: () => number = Date.now, team?: AttackTeam): AttackWatch {
  let at = -Infinity, c: Combat | undefined, woken = -1, verdicts = new Map<Alert, AttackVerdict>();
  const open = (a: Alert, before: Told[]) => !before.some((t) => t.called !== false && Math.hypot(t.x - a.x, t.y - a.y) <= SAME_TILES);
  const ask = async (now: Combat, t: AttackTeam): Promise<Map<Alert, AttackVerdict>> => {
    const out = new Map<Alert, AttackVerdict>(), before = told(memory, now.tick);
    const me = { ...now.position, alive: now.health !== null };
    const f = fighting(memory, now.tick);
    try {
      if (f && now.tick - f.tick < SAME_TICKS) await t.board.answering(t.agent, f);
      for (const a of now.alerts) if (now.tick - a.tick <= NEW_ALERT_TICKS && open(a, before)) out.set(a, await t.board.answerAttack(t.agent, a, a.type, me));
    } catch { /* no board this moment: as one alone */ }
    return out;
  };
  const news = async (): Promise<News | undefined> => {
    if (now() - at >= READ_EVERY_MS) {
      at = now();
      c = await read().catch(() => undefined);
      verdicts = c && team ? await ask(c, team) : new Map();
    }
    if (!c) return undefined;
    const before = told(memory, c.tick);
    let quiet: News | undefined;
    for (const a of c.alerts) {
      if (c.tick - a.tick > NEW_ALERT_TICKS || !open(a, before)) continue;
      const v = verdicts.get(a);
      if (!v || v.call) return { a, ...(v ? { v } : {}) };
      if (!quiet && !before.some((t) => Math.hypot(t.x - a.x, t.y - a.y) <= SAME_TILES)) quiet = { a, v };
    }
    return quiet;
  };
  const called = (n: News | undefined): n is News => !!n && n.v?.call !== false;
  return {
    pending: async () => called(await news()),
    async wake() {
      const n = await news();
      if (!called(n) || n.a.type === 'turret_fire' || n.a.tick <= woken) return false; // turrets at work: told in the next step, nothing is broken off
      woken = c!.tick;
      return true;
    },
    async line() {
      const n = await news();
      if (!n) return undefined;
      tell(memory, n.a.x, n.a.y, c!.tick, called(n));
      return attackText(n.a, c!, team?.agent, n.v);
    },
  };
}

/** The tool; interrupted tells when a chat line is waiting. */
export const fightTool = (interrupted?: () => Promise<boolean>): Tool => ({
  name: 'fight',
  description:
    'Defend a place against biters: walks towards x, y and shoots the nearest enemy (holding the shoot key, as a player does) while enemies are on screen, ' +
    'closing in when they are out of range and stepping back when hurt (towards your turrets); gives up under a quarter of your health. Use it at once when an ATTACK line or a player reports one. ' +
    `Needs a gun with firearm-magazine in its ammunition slot (4 iron plates each, craft by hand; take 5 or more). Ends when no enemy is on screen for 3 s, after max_seconds (at most ${MAX_FIGHT_SECONDS}), or out of ammunition; a chat line stops it too. ` +
    'Returns ok, enemies_seen, enemies_left, health, magazines_left and what was destroyed.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'max_seconds'], // required: the registry has no optional parameters left
    properties: {
      x: { type: 'number', description: 'World x of the attacked place.' }, y: { type: 'number', description: 'World y of it.' },
      max_seconds: { type: 'integer', description: `Upper limit in seconds, 10 to ${MAX_FIGHT_SECONDS}; 60 is usual.` },
    },
  },
  routine: { name: FIGHT.name, version: FIGHT.version },
  effect: 'global', // walks and spends ammunition; nothing is built or taken
  deadlineSeconds: (i) => Math.min(Math.max(Number(i.max_seconds) || 60, 10), MAX_FIGHT_SECONDS) + 30,
  watch: (h) => {
    const died = hasDied(h);
    return async (): Promise<StopReason | undefined> => {
      if (interrupted && (await interrupted().catch(() => false))) return 'chat';
      return (await died?.()) ? 'died' : undefined;
    };
  },
  async run(h, i, ctx) {
    const target = { x: Number(i.x), y: Number(i.y) };
    try { // said at the start: the fight may last longer than the board waits for an answer
      const tick = (await h.self()).tick;
      h.looks.memory.remember(KIND, 'fighting', { ...target, tick }, { tick, wall: Date.now() });
    } catch { /* only a note */ }
    // powerHands: the full set of hands (the guard has no narrower one for a routine that only walks and shoots).
    const r = await fight(powerHands(h) as unknown as FightHands, {
      target, maxSeconds: Math.max(Number(i.max_seconds) || 60, 10), ...(ctx ? { signal: ctx.signal } : {}),
    });
    try { // what was remembered around the fight may be untrue now; a fight that ended well is no news any more
      for (const k of ['around', 'at', 'inventory']) h.looks.changed(k);
      if (r.ok) tell(h.looks.memory, target.x, target.y, (await h.self()).tick);
    } catch { /* only notes */ }
    return r as unknown as ToolResult;
  },
});
