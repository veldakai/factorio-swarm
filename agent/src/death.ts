// What an agent does when its character dies: notice it from what the player sees (no character, the respawn countdown, a new
// body), wait for the respawn without a model call, settle the view, void the remembered bag, remember where the corpse is, say it
// once in chat. The driver (agent/src/driver.ts) decides what happens to the task and the unit. Reads and typed chat only.
import type { Memory } from '../../rig/src/memory.ts';
import type { Life, Pos } from '../../rig/src/senses.ts';

/** Memory kind and key of the last death. */
export const DEATH_KIND = 'death';
/** The longest wait for the respawn (the game's countdown is about 10 s). */
export const RESPAWN_MAX_MS = 120_000;
/** How long after a death the prompts still tell it: 30 game minutes. */
export const DEATH_LINE_TICKS = 30 * 3600;

export type DeathFact = {
  tick: number; at: Pos; /** Enemies within 25 tiles of the place: name to count. */ enemies: Record<string, number>; cause: string;
  /** Where the corpse with the items lies, when one was seen. */ corpse: Pos | null; /** Seconds from the death to the new character. */ respawnS?: number;
};

/** What the death watch needs from the player. ready() settles the view (nothing held, no window open) as a reload does. */
export type DeathHands = { life(detail?: boolean): Promise<Life>; ready(timeoutMs?: number): Promise<{ ok: boolean; reason?: string }> };
export type Recovered = { ok: boolean; /** One sentence for the board and the next prompt. */ reason: string; respawnS: number };
export type DeathWatch = {
  /** One cheap read: the death when this player is dead now, or a new body shows that it died unseen; undefined while all is well. The same death is returned until recovered. */
  probe(): Promise<DeathFact | undefined>;
  /** Waits for the respawn (bounded), settles the view, voids the bag memory, remembers the fact, says it once. */
  recover(d: DeathFact, signal?: AbortSignal): Promise<Recovered>;
};

const BITERS = /biter|spitter|worm/;
/** "killed by small-biter x4" from the enemies seen near the place; the death message itself is not readable from the client. */
export function causeOf(enemies: Record<string, number>): string {
  const list = Object.entries(enemies).sort((a, b) => b[1] - a[1]);
  if (!list.length) return 'no enemy seen near the place';
  return `probably killed by ${list.map(([n, c]) => `${n} x${c}`).join(', ')}`;
}
const round = (n: number) => Math.round(n * 10) / 10;
const at = (p: Pos) => `${round(p.x)}, ${round(p.y)}`;

/** The one line the model is told after a death (memory fact, prompt). Empty once DEATH_LINE_TICKS have passed. */
export function deathLine(f: DeathFact | undefined, nowTick: number): string {
  if (!f || nowTick - f.tick > DEATH_LINE_TICKS) return '';
  const ago = Math.max(0, Math.round((nowTick - f.tick) / 60));
  const items = f.corpse
    ? ` The corpse with your items lies at ${at(f.corpse)}: walk there and call mine with name "character-corpse", x ${f.corpse.x}, y ${f.corpse.y} and a reason ("recover my own items") to take them back. Enemies were near that place ${ago} s ago (${causeOf(f.enemies)}); decide if it is safe.`
    : ' No corpse was seen.';
  return `You died at ${at(f.at)} at tick ${f.tick} (${causeOf(f.enemies)}) and came back after ${f.respawnS ?? '?'} s at the spawn point. Your bag was lost: you carry only what the respawn gave. What you remembered of your bag is void; look at your inventory.${items}`;
}

/** The chat line, said once per death. */
export function deathChat(agent: string, f: DeathFact): string {
  const by = Object.keys(f.enemies).some((n) => BITERS.test(n)) ? 'killed by biters' : 'killed';
  return `${agent}: I was ${by} at ${at(f.at)}; back in a moment.`;
}

export type DeathWatchOptions = {
  agent: string; hands: DeathHands; memory: Memory; clock: { tick(): Promise<number> };
  /** One line in game chat (typed, no model turn). Without it nothing is said. */
  say?: (line: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>; pollMs?: number; maxWaitMs?: number; now?: () => number;
};

export function makeDeathWatch(o: DeathWatchOptions): DeathWatch {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  let body: number | null | undefined; // the character body last seen alive; a different one means a death happened unseen
  let open: DeathFact | undefined; // the death being recovered: returned again until the respawn
  let known = 0; // newest corpse tick already reported, so the same corpse is never a second death

  const factOf = (l: Life): DeathFact => {
    const c = l.corpses.find((x) => x.tick > known) ?? (l.alive ? undefined : l.corpses[0]);
    const place = c?.position ?? l.position;
    const enemies = l.enemies;
    return { tick: c?.tick ?? l.tick, at: place, enemies, cause: causeOf(enemies), corpse: c?.position ?? null };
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
      if (body === undefined) { body = l.body; return undefined; }
      if (l.body === body) return undefined;
      let d: Life = l;
      try { d = await o.hands.life(true); } catch { /* nothing more known */ }
      body = l.body;
      if (!d.corpses.some((x) => x.tick > known)) return undefined; // a new body without a new corpse: not a death this watch can describe
      open = factOf(d);
      return open;
    },

    async recover(d, signal) {
      const t0 = now();
      let l: Life | undefined;
      for (;;) {
        try { l = await o.hands.life(); } catch { l = undefined; }
        if (l?.alive) break;
        if (signal?.aborted) return { ok: false, reason: 'the run is stopping', respawnS: Math.round((now() - t0) / 1000) };
        if (now() - t0 >= (o.maxWaitMs ?? RESPAWN_MAX_MS)) return { ok: false, reason: `you died and the respawn did not come within ${Math.round((o.maxWaitMs ?? RESPAWN_MAX_MS) / 1000)} s`, respawnS: Math.round((now() - t0) / 1000) };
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
      if (o.say) { try { await o.say(deathChat(o.agent, fact)); } catch { /* the line is only a courtesy */ } }
      return { ok: true, respawnS, reason: `I died at ${at(d.at)} (${d.cause}); my bag was lost, the corpse is ${d.corpse ? `at ${at(d.corpse)}` : 'not seen'}${ready.ok ? '' : `; the view did not settle: ${ready.reason}`}` };
    },
  };
}
