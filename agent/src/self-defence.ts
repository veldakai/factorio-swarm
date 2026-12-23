// Self-defence: plain code, no model call. Whatever the agent is doing (a tool, a fuel round, waiting for the model), biters that come close or
// bite end it and the body shoots back at once. The model is told afterwards in one line, before its next step.
import type { Combat, Enemy } from '../../rig/src/combat.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { rest, stoppable, type StopHands } from '../../rig/src/cancel.ts';
import { acidAt, cover, reaching, wayOut, wormText, type Worm } from '../../rig/src/danger.ts';
import { fallBackText, isWorm, noteSeen, noteWorms } from '../../rig/src/refuge.ts';
import type { Screen } from '../../rig/src/routines/clear-nest.ts';
import { retreatPoint, unarmed, type FightResult } from '../../rig/src/routines/fight.ts';

/** An enemy that moves and is this near is an attack, bitten or not. */
export const NEAR_TILES = 12;
export const ASK_EVERY_MS = 600;
export const FIGHT_SECONDS = 45;
/** After a fight that did not end well the body is left to the work (or the model) for this long. */
const PAUSE_MS = 5000;
/** Self-defence shoots what comes this near to where it began; it does not run after anything. */
export const LEASH_TILES = 20;
/** Without a loaded gun nothing can be done here: the model hears it at most this often. */
const UNARMED_MS = 30_000;
/** A nest that hurts is not fought with a pistol: this far away from it (a worm: out of its reach). */
const NEST_STEP = 20;
/** Health lost this recently with nothing on the screen: what hurts may be just off it (a spitter reaches 13 tiles). */
const UNSEEN_MS = 2000;
export const LOOK_EVERY_MS = 10_000;
/** With nothing to see even zoomed out, the body steps this far from the spot, once while the damage goes on. */
export const UNSEEN_STEP = 8;
const SIDES = [{ x: -1, y: 0 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }];
export const LOW_MAGAZINES = 5;
/** In peace the model hears that ammunition is low this often. */
const LOW_SAID_MS = 600_000;

/** For this long after an enemy that moves was within LEASH_TILES, or a fight, nothing optional is started (the gear duty). */
export const QUIET_MS = 30_000;
let troubleAt = -Infinity; // of the process, which plays one agent
const trouble = () => { troubleAt = Date.now(); };
export const recentTrouble = (now = Date.now()): boolean => now - troubleAt < QUIET_MS;

export type Defence = {
  /** Asked by a running call: true ends it, because the body must defend itself now. */
  alarm(): Promise<boolean>;
  /** Fights when there is an alarm; nothing else. */
  defend(): Promise<void>;
  /** Keeps watch while nothing else uses the hands (the model is thinking). The returned function ends it, after a fight in progress. */
  whileIdle(): () => Promise<void>;
  /** What happened since the last call, for the model. */
  lines(): string | undefined;
};
/** A step out of harm: the straight way round what is near, never a search of the map for a long way. */
export const flightStep = (hands: { walkTo(to: Pos, tolerance: number, timeoutMs: number, detours: number, round: boolean): Promise<unknown> }) =>
  (to: Pos) => hands.walkTo(to, 2, 8000, 4, false);

export type DefenceOptions = {
  read: () => Promise<Combat>;
  fight: (target: Pos, seconds: number, signal: AbortSignal) => Promise<FightResult>;
  stepAway: (to: Pos) => Promise<unknown>;
  hands: StopHands;
  /** One look with the screen zoomed out (fight.ts farLook), for damage from something off the screen. */
  farLook?: () => Promise<Combat>;
  now?: () => number;
  /** Worms and acid on screen, looked at when health falls with nothing to shoot at. */
  screen?: () => Promise<Screen>;
  /** Whose memory of worms and turrets (the bridge); default: its own. */
  owner?: () => object;
  /** Fetches ammunition first when the fight can wait (stocks.ts decides: low, near, not at close range). The line says what was done. */
  rearm?: (signal: AbortSignal) => Promise<string | undefined>;
  /** For the trace. */
  onFight?: (attributes: Record<string, string | number | boolean>) => void;
};

const moves = (e: Enemy) => e.kind !== 'turret' && e.kind !== 'unit-spawner';
const at = (p: Pos) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
/** What attacks this body: the nearest enemy that moves within NEAR_TILES, or, when health is falling, whatever enemy is nearest. */
export function attacker(c: Combat, hurt: boolean): Enemy | undefined {
  if (c.health === null) return undefined;
  const mover = c.enemies.find(moves);
  if (mover && (hurt || mover.distance <= NEAR_TILES)) return mover;
  return hurt ? c.enemies[0] : undefined;
}

export function selfDefence(o: DefenceOptions): Defence {
  const now = o.now ?? Date.now;
  let readAt = -Infinity, last: Combat | undefined, hurt = false, notBefore = -Infinity, busy = false, lowSaid = -Infinity;
  const said: string[] = [];
  /** Where to step when acid or a worm hurts and nothing is there to shoot. */
  let out: { to: Pos; worm?: Worm } | undefined;
  const own = {};
  let lostAt = -Infinity, lossAt = -Infinity, lookedAt = -Infinity, stepped = false, steps = 0;
  /** Hurt a moment ago, nothing on the screen, and no far look for a while. */
  const unseen = () => !!o.farLook && !out && last?.health != null && !last.enemies.length && now() - lostAt <= UNSEEN_MS && now() - lookedAt >= LOOK_EVERY_MS;
  const look = async () => {
    if (now() - readAt < ASK_EVERY_MS) return;
    readAt = now();
    const c = await o.read().catch(() => undefined);
    hurt = c?.health != null && last?.health != null && c.health < last.health - 1;
    last = c ?? last;
    if (hurt) {
      if (now() - lossAt > LOOK_EVERY_MS) stepped = false; // it had stopped: this is something new
      lostAt = lossAt = now();
    }
    out = undefined;
    if (o.screen && c && hurt && !attacker(c, hurt)) {
      const s = await o.screen().catch(() => undefined);
      if (s) {
        const memo = o.owner?.() ?? own, worms = noteWorms(memo, s.nests.filter((n) => n.worm), s.box), worm = reaching(c.position, worms), from = worm ?? acidAt(c.position, s.acid);
        if (from) out = { to: wayOut(c, from, worm, cover(noteSeen(memo, c), c.position, worms)), ...(worm ? { worm } : {}) };
      }
    }
    if (c && c.health !== null && (hurt || c.enemies.some((e) => moves(e) && e.distance <= LEASH_TILES))) trouble();
    if (c && c.health !== null && !attacker(c, hurt) && c.magazines + c.spare < LOW_MAGAZINES && now() - lowSaid >= LOW_SAID_MS) {
      lowSaid = now();
      said.push(`You carry only ${c.magazines + c.spare} magazines: take some from a team stock, else craft 10 firearm-magazine soon (4 iron plates each), before biters come.`);
    }
  };
  const alarm = async (): Promise<boolean> => {
    if (busy || now() < notBefore) return false;
    await look();
    return !!last && (!!attacker(last, hurt) || !!out || unseen());
  };
  const defend = async (): Promise<void> => {
    if (!(await alarm())) return;
    if (out && !attacker(last!, hurt)) {
      const { to, worm } = out;
      busy = true;
      try {
        await stoppable(() => o.stepAway(to), { hands: o.hands, limitMs: 10_000 });
        said.push(`You were being hurt where you stood and stepped out of it (done for you). ${worm ? wormText(worm) : 'Acid lies there.'}`);
        o.onFight?.({ ok: true, reason: 'left a worm or acid', enemy: worm?.name ?? 'acid' });
      } finally { busy = false; readAt = -Infinity; last = undefined; hurt = false; out = undefined; lostAt = -Infinity; }
      return;
    }
    if (!attacker(last!, hurt) && unseen()) {
      busy = true;
      lookedAt = now();
      try {
        const spot = last!.position, far = await stoppable(() => o.farLook!(), { hands: o.hands, limitMs: 10_000 });
        const failed = far.value ? undefined : (far.error as Error | undefined)?.message ?? 'it did not settle';
        if (far.value && attacker(far.value, true)) { last = far.value; hurt = true; }
        else {
          const step = !stepped, side = SIDES[steps % SIDES.length]!;
          if (step) {
            stepped = true; steps++;
            await stoppable(() => o.stepAway({ x: spot.x + side.x * UNSEEN_STEP, y: spot.y + side.y * UNSEEN_STEP }), { hands: o.hands, limitMs: 10_000 });
          }
          said.push(`Something you could not see hurt you at ${at(spot)}: ${failed ? `the look with the screen zoomed out failed (${failed})` : 'nothing to shoot even with the screen zoomed out'}${step ? `, so you stepped ${UNSEEN_STEP} tiles away (done for you)` : ''}.`);
          o.onFight?.({ ok: !failed, reason: failed ?? (step ? 'unseen damage: stepped away' : 'unseen damage: nothing seen'), enemy: 'unseen' });
          readAt = -Infinity; last = undefined; hurt = false; lostAt = -Infinity;
          return;
        }
      } finally { busy = false; }
    }
    if (o.rearm && !hurt) {
      busy = true;
      try {
        const got = (await stoppable((signal) => o.rearm!(signal), { hands: o.hands, limitMs: 17_000 })).value;
        if (got) { said.push(got); readAt = -Infinity; }
      } finally { busy = false; }
      if (!(await alarm())) return;
    }
    const c = last!, foe = attacker(c, hurt)!, count = c.enemies.filter(moves).reduce((n, e) => n + e.count, 0);
    busy = true;
    try {
      const why = unarmed(c);
      if (why) {
        notBefore = now() + UNARMED_MS;
        said.push(`ATTACKED at ${at(c.position)} by ${count || foe.count} ${foe.name}, health ${Math.round(c.health ?? 0)} of ${c.maxHealth}, and you cannot shoot: ${why}. Craft magazines now, or get behind turrets or a teammate, and say so in chat.`);
        o.onFight?.({ ok: false, reason: why, enemy: foe.name });
        return;
      }
      if (!moves(foe)) {
        let to = retreatPoint(c.position, foe.nearest, [], NEST_STEP);
        if (isWorm(foe)) { // out of its reach, behind own turrets if there are some
          const memo = o.owner?.() ?? own, shot = { ...foe.nearest, name: foe.name }, worms = noteWorms(memo, [shot]);
          to = wayOut(c, shot, shot, cover(noteSeen(memo, c), c.position, worms));
        }
        await stoppable(() => o.stepAway(to), { hands: o.hands, limitMs: 10_000 });
        said.push(`A ${foe.name} at ${at(foe.nearest)} hit you: you stepped away from it (done for you). ${/worm/.test(foe.name) ? wormText({ ...foe.nearest, name: foe.name }) : 'Keep more than 30 tiles from it.'}`);
        o.onFight?.({ ok: true, reason: 'stepped away', enemy: foe.name });
        return;
      }
      const f = await stoppable((signal) => o.fight(foe.nearest, FIGHT_SECONDS, signal), { hands: o.hands, limitMs: (FIGHT_SECONDS + 15) * 1000 });
      const r = f.value;
      if (!r || /time is over/.test(r.reason)) notBefore = now() + PAUSE_MS; // still not over after all that time: the model gets a turn. Otherwise the next bite is answered at once
      const seen = Object.entries(r?.enemies_seen ?? {}).map(([n, k]) => `${k} ${n}`).join(', ') || `${count} ${foe.name}`;
      const ammo = r && r.magazines_left < LOW_MAGAZINES ? `; only ${r.magazines_left} magazines left: craft 10 firearm-magazine (4 iron plates each)` : '';
      const danger = [r?.worm ? `You left or kept out of a worm's reach. ${wormText(r.worm)}` : '', r?.acid ? 'You stood on acid and left it.' : ''].filter(Boolean).join(' ');
      if (danger) said.push(danger);
      if (r?.fell_back) said.push(`You were attacked at ${at(c.position)} (done for you): ${fallBackText(r.fell_back)} ${r.ok ? '' : `It ended: ${r.reason}. `}Health ${r.health ?? 'unknown'} of ${c.maxHealth}, ${r.enemies_left} enemies on screen${ammo}. What you were doing was stopped.`);
      else said.push(`You were attacked at ${at(c.position)} by ${seen} and shot back (done for you): ${r?.reason ?? 'the fight did not end by itself'}; ${r?.enemies_left ?? 'some'} left, health ${r?.health ?? 'unknown'} of ${c.maxHealth}` +
        `${ammo}. What you were doing was stopped: look what is done. Repair what was hit here, and put gun turrets on this side.`);
      o.onFight?.({ ok: r?.ok ?? false, reason: r?.reason ?? 'not settled', enemy: foe.name, left: r?.enemies_left ?? -1, fell_back: r?.fell_back?.toward ?? 'no', health: r?.health ?? -1, magazines: r?.magazines_left ?? -1 });
    } finally {
      trouble(); // also a fight that was given up
      busy = false; readAt = -Infinity;
      lostAt = -Infinity;
      last = undefined; hurt = false; // the next look starts afresh: health lost in the fight is no new bite
    }
  };
  return {
    alarm, defend,
    whileIdle() {
      const over = new AbortController();
      const run = (async () => { while (!over.signal.aborted) { await defend().catch(() => {}); await rest(ASK_EVERY_MS, over.signal); } })();
      return async () => { over.abort(); await run; };
    },
    lines: () => said.splice(0).join('\n') || undefined,
  };
}
