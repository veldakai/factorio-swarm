// What an agent does when its character dies: notice it from what the player sees (no character, the respawn countdown, a new
// body), wait for the respawn without a model call, settle the view, void the remembered bag, remember where the corpse is, say it
// once in chat. The driver (agent/src/driver.ts) decides what happens to the task and the unit. Reads and typed chat only.
import { contentsText, rememberBody, type DeadBody } from './bodies.ts';
import { deathLine as deathSaid } from './chat-words.ts';
import { HOME } from '../../rig/src/place.ts';
import { knownNests, label, nestNear } from './losses-nests.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Life, Pos } from '../../rig/src/senses.ts';

/** Memory kind and key of the last death. */
export const DEATH_KIND = 'death';
/** Under the same kind (it goes to every surface): the places of the deaths of the last DIED_MS, key 'past'. */
export type Died = Pos & { surface: string; /** Wall clock, ms. */ at: number };
export const DIED_MS = 60 * 60_000, DIED_TILES = 80;
/** A walk of an agent that cannot fight keeps clear of its death places this long (walk-nests.ts). */
export const DIED_WAY_MS = 2 * 60 * 60_000;
const diedList = (memory: Memory, now: number, within = DIED_MS): Died[] => (memory.recall<Died[]>(DEATH_KIND, 'past', { tick: 0, wall: 0 })?.value ?? []).filter((d) => now - d.at < within);
/** The agent's own death places on this surface in the last DIED_WAY_MS. */
export const diedPlaces = (memory: Memory, now = Date.now()): Died[] => diedList(memory, now, DIED_WAY_MS).filter((d) => d.surface === memory.surface);
/** The agent's own deaths on this surface within DIED_TILES of any of these places, in the last DIED_MS. */
export const diedNear = (memory: Memory, places: Pos[], now = Date.now()): Died[] =>
  diedList(memory, now).filter((d) => d.surface === memory.surface && places.some((p) => Math.hypot(d.x - p.x, d.y - p.y) <= DIED_TILES));
/** Memory kind of what a fight saw last (fight-tool.ts noteFoes). */
export const FOES_KIND = 'foes';
/** The longest wait for the respawn (the game's countdown is about 10 s). */
export const RESPAWN_MAX_MS = 120_000;
/** In stay mode, a death whose respawn does not come is waited for in slices of this length (the life read goes on, no model call). */
export const DEATH_SLICE_MS = 30_000;
/** How long after a death the prompts still tell it: 30 game minutes. */
export const DEATH_LINE_TICKS = 30 * 3600;

export type DeathFact = {
  tick: number; at: Pos; /** Where, when not on Nauvis. */ surface?: string; /** Enemies the agent's own last look near the place showed: name to count (empty: none seen). */ enemies: Record<string, number>; /** Seconds from that look to the death. */ enemiesAgeS?: number; cause: string;
  /** Where the corpse with the items lies, when one was seen. */ corpse: Pos | null; /** What the bag held when it was last read before the death. */ holds?: Record<string, number>; /** A known nest or worm the corpse lies in reach of. */ nest?: Pos & { label: string }; /** Seconds from the death to the new character. */ respawnS?: number;
};

/** What the death watch needs from the player. ready() settles the view (nothing held, no window open) as a reload does. bag(): the bag is read
 *  now, for the moment of a death; held(): its last read between two ticks (bodies.ts BagLog). */
export type DeathHands = { life(detail?: boolean): Promise<Life>; ready(timeoutMs?: number): Promise<{ ok: boolean; reason?: string }>; bag?(): Promise<unknown>; held?(after: number, until: number): Record<string, number> | undefined };
export type Recovered = { ok: boolean; /** One sentence for the board and the next prompt. */ reason: string; respawnS: number };
export type DeathWatch = {
  /** One cheap read: the death when this player is dead now, or a new body shows that it died unseen; undefined while all is well. The same death is returned until recovered. */
  probe(): Promise<DeathFact | undefined>;
  /** Waits for the respawn (bounded), settles the view, voids the bag memory, remembers the fact, says it once. */
  recover(d: DeathFact, signal?: AbortSignal, maxWaitMs?: number): Promise<Recovered>;
};

export const BITERS = /biter|spitter|worm/;
const ENEMY = /biter|spitter|worm|spawner|acid|wriggler|strafer|stomper/; // the last three are Gleba's, also as -premature
/** A fight's look this recent names the attacker, however far from the body it was (game ticks). */
const FIGHT_TICKS = 60 * 60;
/** How far from the death place a look still counts as a look at that place (tiles). */
const NEAR_TILES = 25;
/**
 * The enemies the agent's own looks around (remembered facts) showed near a place, from the newest look that showed any, with its age
 * in seconds before nowTick. Nothing is read from the game here: the cause of a death is not readable from the client.
 */
export function seenEnemies(memory: Memory, place: Pos, nowTick: number): { enemies: Record<string, number>; ageS: number } | undefined {
  let best: { enemies: Record<string, number>; tick: number } | undefined;
  const tally = (list: { name: string }[]) => list.reduce<Record<string, number>>((s, e) => ({ ...s, [e.name]: (s[e.name] ?? 0) + 1 }), {});
  const fight = memory.recall<{ entities?: { name: string }[] }>(FOES_KIND, 'fight', { tick: nowTick, wall: 0 });
  if (fight && fight.tick <= nowTick && nowTick - fight.tick <= FIGHT_TICKS) {
    const attackers = (fight.value.entities ?? []).filter((e) => ENEMY.test(e.name) && !/spawner/.test(e.name)); // a nest does not attack
    if (attackers.length) return { enemies: tally(attackers), ageS: Math.round((nowTick - fight.tick) / 60) };
  }
  for (const [kind, k] of ['around', FOES_KIND].flatMap((kind) => memory.keys(kind).map((k) => [kind, k] as const))) {
    const r = memory.recall<{ entities?: { name: string; position: Pos }[] }>(kind, k, { tick: nowTick, wall: 0 });
    if (!r || r.tick > nowTick || nowTick - r.tick > 5 * 3600 || (best && r.tick <= best.tick)) continue; // a look older than 5 game minutes says nothing about now
    const near = (r.value.entities ?? []).filter((e) => ENEMY.test(e.name) && Math.hypot(e.position.x - place.x, e.position.y - place.y) <= NEAR_TILES);
    if (!near.length) continue;
    best = { enemies: tally(near), tick: r.tick };
  }
  return best && { enemies: best.enemies, ageS: Math.round((nowTick - best.tick) / 60) };
}

/** "probably killed by small-biter x4 (seen 12 s before)" from what the agent's own looks showed; without one: "cause unknown". */
export function causeOf(enemies: Record<string, number>, ageS?: number): string {
  const list = Object.entries(enemies).sort((a, b) => b[1] - a[1]);
  if (!list.length) return 'cause unknown';
  const egg = list.some(([n]) => n.endsWith('-premature')) ? '; a premature one hatched from a pentapod egg nearby or in the bag' : '';
  return `probably killed by ${list.map(([n, c]) => `${n} x${c}`).join(', ')}${ageS === undefined ? '' : ` (seen ${ageS} s before)`}${egg}`;
}
const round = (n: number) => Math.round(n * 10) / 10;
const at = (p: Pos) => `${round(p.x)}, ${round(p.y)}`;

/** The one line the model is told after a death (memory fact, prompt). Empty once DEATH_LINE_TICKS have passed. here: the surface the agent is on now; from: where it stands; emptied: its things are no longer in the body; before: its earlier deaths near that place. */
export function deathLine(f: DeathFact | undefined, nowTick: number, here: string = f?.surface ?? HOME, now: { from?: Pos; emptied?: boolean; before?: number } = {}): string {
  if (!f || nowTick - f.tick > DEATH_LINE_TICKS) return '';
  const ago = Math.max(0, Math.round((nowTick - f.tick) / 60));
  const there = f.surface ?? HOME;
  const far = f.corpse && here === there && now.from ? `${Math.round(Math.hypot(now.from.x - f.corpse.x, now.from.y - f.corpse.y))} tiles from you` : '', holds = f.holds && contentsText(f.holds);
  const held = f.corpse && (holds || far) ? ` It ${[holds && `holds ${holds}`, far && `is ${far}`].filter(Boolean).join(' and it ')}.` : '';
  const items = now.emptied ? ' The corpse with your items is empty or gone by now.'
    : f.corpse && here === there && f.nest
    ? ` The corpse with your items lies at ${at(f.corpse)}, in reach of a ${f.nest.label} at ${at(f.nest)}: do not fetch it on foot. Bodies do not vanish in this game: leave it until loaded turrets of ours cover the place or the nest is gone, and get new equipment here.${held}`
    : f.corpse && here !== there
    ? ` The corpse with your items lies at ${at(f.corpse)} on ${there}, and you are on ${here} now: it cannot be reached on foot. Leave it unless you travel to ${there} anyway, and get new equipment here.${held}`
    : f.corpse
    ? ` The corpse with your items lies at ${at(f.corpse)}: fetch it only when the way and the place are open (no nest in reach without loaded turrets of ours), else leave it, bodies do not vanish. When open, call take_from there with name "character-corpse", x ${f.corpse.x}, y ${f.corpse.y}, count 0, exact false, no item and a reason ("recover my own items") to take everything back at once.${held} ${Object.keys(f.enemies).length ? `Your last look near that place showed enemies (${causeOf(f.enemies, f.enemiesAgeS)}); they may still be there, ${ago} s have passed since the death` : `You do not know what killed you, ${ago} s have passed since the death`}: decide if it is safe.`
    : ' No corpse was seen.';
  return `You died at ${at(f.at)}${f.surface ? ` on ${f.surface}` : ''} at tick ${f.tick} (${causeOf(f.enemies, f.enemiesAgeS)}) and came back after ${f.respawnS ?? '?'} s at the spawn point. Your bag was lost: you carry only what the respawn gave. What you remembered of your bag is void; look at your inventory.${items}${now.before ? ` You have died ${now.before + 1} times near that place: do not go back without a better kit or a mate.` : ''}`;
}

/** The chat line, said once per death. */
export function deathChat(f: DeathFact): string {
  return deathSaid(Object.keys(f.enemies).some((n) => BITERS.test(n)), { ...f.at, surface: f.surface });
}

export type DeathWatchOptions = {
  agent: string; hands: DeathHands; memory: Memory; clock: { tick(): Promise<number> };
  /** One line in game chat (typed, no model turn). Without it nothing is said. */
  say?: (line: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>; pollMs?: number; maxWaitMs?: number; now?: () => number;
  /** Tells the team of the bodies remembered now. */ share?: () => Promise<unknown>;
};
/** The bag is read after a tool at most this often. */
const BAG_EVERY_MS = 5000;

export function makeDeathWatch(o: DeathWatchOptions): DeathWatch {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  let body: number | null | undefined; // the character body last seen alive; a different one means a death happened unseen
  let open: DeathFact | undefined; // the death being recovered: returned again until the respawn
  let known = 0; // newest corpse tick already reported, so the same corpse is never a second death

  let bagAt = -Infinity;
  /** The bag as it is now, for the case that the next tool ends in a death. */
  const readBag = async (): Promise<void> => {
    if (!o.hands.bag || now() - bagAt < BAG_EVERY_MS) return;
    bagAt = now();
    try { await o.hands.bag(); } catch { /* the reads of the tools do */ }
  };
  /** What each body that is new since the last death holds, by the last read of the bag in that life. */
  let fallen: DeadBody[] = [];
  const bodiesOf = (l: Life): DeadBody[] => {
    const look = o.memory.recall<{ name: string; count: number }[]>('inventory', 'me', { tick: 0, wall: 0 });
    return l.corpses.flatMap((c, i) => {
      if (c.tick <= known) return [];
      const after = Math.max(known, l.corpses[i + 1]?.tick ?? 0); // newest first
      const items = o.hands.held?.(after, c.tick) ?? (look && look.tick > after && look.tick <= c.tick ? look.value.reduce<Record<string, number>>((s, x) => ({ ...s, [x.name]: (s[x.name] ?? 0) + x.count }), {}) : undefined);
      return items && Object.keys(items).length ? [{ x: c.position.x, y: c.position.y, surface: o.memory.surface, items, tick: c.tick, died: c.tick, by: o.agent }] : [];
    });
  };

  const factOf = (l: Life): DeathFact => {
    fallen = bodiesOf(l);
    const c = l.corpses.find((x) => x.tick > known) ?? (l.alive ? undefined : l.corpses[0]);
    const place = c?.position ?? l.position;
    const tick = c?.tick ?? l.tick;
    const seen = seenEnemies(o.memory, place, tick);
    const enemies = seen?.enemies ?? {}, holds = c && fallen.find((b) => b.tick === c.tick)?.items;
    const nest = c && nestNear(c.position, knownNests(o.memory));
    return { ...(nest ? { nest: { x: nest.x, y: nest.y, label: label(nest) } } : {}), tick, at: place, ...(o.memory.surface === HOME ? {} : { surface: o.memory.surface }), enemies, ...(seen ? { enemiesAgeS: seen.ageS } : {}), cause: causeOf(enemies, seen?.ageS), corpse: c?.position ?? null, ...(holds ? { holds } : {}) };
  };

  return {
    async probe() {
      if (open) return open;
      let l: Life;
      try { l = await o.hands.life(); } catch { return undefined; }
      if (!l.alive) {
        let d: Life = l;
        try { d = await o.hands.life(true); } catch { /* the light read has the place */ }
        open = factOf(d.alive ? l : d);
        return open;
      }
      if (body === undefined) body = l.body;
      if (l.body === body) { await readBag(); return undefined; }
      let d: Life = l;
      try { d = await o.hands.life(true); } catch { /* nothing more known */ }
      body = l.body;
      if (!d.corpses.some((x) => x.tick > known)) return undefined; // a new body without a new corpse: not a death this watch can describe
      open = factOf(d);
      return open;
    },

    async recover(d, signal, maxWaitMs) {
      const t0 = now();
      const bound = maxWaitMs ?? o.maxWaitMs ?? RESPAWN_MAX_MS;
      let l: Life | undefined;
      for (;;) {
        try { l = await o.hands.life(); } catch { l = undefined; }
        if (l?.alive) break;
        if (signal?.aborted) return { ok: false, reason: 'the run is stopping', respawnS: Math.round((now() - t0) / 1000) };
        if (now() - t0 >= bound) return { ok: false, reason: `you died and the respawn did not come within ${Math.round(bound / 1000)} s`, respawnS: Math.round((now() - t0) / 1000) };
        await sleep(o.pollMs ?? 500);
      }
      body = l.body;
      const ready = await o.hands.ready(60_000).catch((e) => ({ ok: false, reason: String((e as Error).message) }));
      const respawnS = Math.max(0, Math.round((now() - t0) / 1000));
      const fact: DeathFact = { ...d, respawnS };
      known = Math.max(known, d.tick);
      open = undefined;
      const clock = { tick: await o.clock.tick().catch(() => d.tick), wall: Date.now() };
      o.memory.forget('inventory', 'me'); // the bag is gone: what was remembered of it is void
      o.memory.remember(DEATH_KIND, 'me', fact, clock);
      o.memory.remember(DEATH_KIND, 'past', [...diedList(o.memory, now(), DIED_WAY_MS), { ...d.at, surface: d.surface ?? HOME, at: now() }].slice(-40), clock);
      for (const b of fallen) rememberBody(o.memory, b);
      if (fallen.length) void o.share?.().catch(() => undefined); // a busy board: the next look at the bodies puts them there
      fallen = [];
      if (o.say) { try { await o.say(deathChat(fact)); } catch { /* the line is only a courtesy */ } }
      return { ok: true, respawnS, reason: `I died at ${at(d.at)} (${d.cause}); my bag was lost, the corpse is ${d.corpse ? `at ${at(d.corpse)}` : 'not seen'}${ready.ok ? '' : `; the view did not settle: ${ready.reason}`}` };
    },
  };
}
