// The clear_nest tool: reads the nest off the map as a player would, then runs the turret creep (rig/src/routines/clear-nest.ts).
import type { Looks } from '../../rig/src/looks.ts';
import { readCombat } from '../../rig/src/combat.ts';
import type { StopReason } from '../../rig/src/cancel.ts';
import { readThreats } from '../../rig/src/threats.ts';
import { gearHandsOf, shortOf, ARMOR } from '../../rig/src/routines/gear-up.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import type { Player } from '../../rig/src/player.ts';
import { clearNest, bring, inSight, raftPlan, noteSight, sightAge, mediumSeen, instead, LIMIT_KIT, OLD_SIGHT_MS, ROUND, lacking, linkedBase, mergeNests, readScreen, tooBig, tooStrong, notBiterNest, nameSpawners, biters, CLEAR_NEST, PIERCING, MEDIUM_SPAWNERS, MEDIUM_SMALL, MEDIUM_WORMS, MEDIUM_NEST, MEDIUM_TURRETS, MEDIUM_AMMO, MEDIUM_PIERCING, CROWD_MEASURED, SEE_HALF, MAX_NOTCHES, MAX_CLEAR_SECONDS, HOME_MAX_MS, MAX_SPAWNERS, MAX_WORMS, MAX_NEST, WIDE_SPAWNERS, WIDE_WORMS, WIDE_NEST, WIDE_TURRETS, WIDE_AMMO, NEST_RADIUS, TURRET, type Nest, type NestHands } from '../../rig/src/routines/clear-nest.ts';
import { LINK_TILES, MAX_NESTS } from '../../rig/src/threats.ts';
import { dropNests, hasLasers, hasTank, recallNests, tankStep } from './threats-tool.ts';
import { MOST } from '../../rig/src/routines/tank-nest.ts';
import { forgetGone, keepKinds, knownNests, label } from './losses-nests.ts';
import { diedNear } from './death.ts';
import { HELD_TILES, HELD_TURRETS } from './walk-nests.ts';
import { SPAWNER_TILES } from '../../rig/src/safe-route.ts';
import type { Memory } from '../../rig/src/memory.ts';
import type { Carried } from '../../rig/src/routines/turret-load.ts';
import { ownChests } from './chests.ts';
import { powerHands } from './hands-guard.ts';
import { hasDied, type Hands, type Tool, type ToolResult } from './tools.ts';

/** As far round the target as the map is read: a base reaches past the point aimed at. */
const MAP_RADIUS = NEST_RADIUS + 2 * LINK_TILES;

/** Whether the walking guard may count an own late death against a walk towards these: walk targets lie up to a spawner's
 *  reach out, so deaths are looked for round that ring too. Too wide only asks for more turrets. */
const diedByNests = (memory: Memory | undefined, nests: { x: number; y: number }[]): boolean =>
  !!memory && diedNear(memory, nests.flatMap((n) => [n, ...Array.from({ length: 8 }, (_, i) => ({ x: n.x + SPAWNER_TILES * Math.cos(i * Math.PI / 4), y: n.y + SPAWNER_TILES * Math.sin(i * Math.PI / 4) }))])).length > 0;

/** The biters on screen zoomed out as far as the run does, then zoomed back. */
async function lookAround(h: NestHands): Promise<number> {
  let zoomed = 0;
  try {
    for (; zoomed < MAX_NOTCHES; zoomed++) {
      const { box } = await readScreen(h.bridge, h.name);
      if ((box.y2 - box.y1) / 2 >= SEE_HALF) break;
      await h.wheel(-1);
      await new Promise((r) => setTimeout(r, 150));
    }
    return biters(await readCombat(h.bridge, h.name));
  } finally {
    if (zoomed) await h.wheel(zoomed);
  }
}

const STEEL_FOR_ARMOUR = 50;
/** What to say about armour: none worn, or the steel for heavy armour is in the bag. */
export function armourAdvice(worn: string | null, steel: number): string | undefined {
  if (worn && (worn !== 'light-armor' || steel < STEEL_FOR_ARMOUR)) return undefined;
  return steel >= STEEL_FOR_ARMOUR ? 'you carry the steel: call gear_up first, it makes and wears heavy armour'
    : `you wear no armour: call gear_up (heavy armour takes ${STEEL_FOR_ARMOUR} steel-plate and its research)`;
}

type Item = { name: string; count: number };
/** The nearest chest this agent has seen piercing rounds in. */
export function piercingFrom(h: Hands, from: { x: number; y: number }): string | undefined {
  const memory = (h.looks as Partial<Looks> | undefined)?.memory;
  if (!memory?.keys) return undefined;
  const c = ownChests(memory).filter((c) => !c.feeds && c.items[PIERCING]).sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y))[0];
  return c && `you saw ${c.items[PIERCING]} in the ${c.name} at ${Math.round(c.x)}, ${Math.round(c.y)}`;
}
/** The armour that can be made now, its parts and what of them the bag lacks. `heavy`: whether heavy armour is researched. */
export function armourTip(heavy: boolean, bag: Item[], recipes = loadGameData().recipes): string {
  const item = heavy ? ARMOR : 'light-armor', parts = (l: [string, number][]) => l.map(([name, n]) => `${n} ${name}`).join(' and ');
  const short = Object.entries(shortOf(item, bag, recipes));
  const light = parts((recipes['light-armor']?.ingredients ?? []).map((i) => [i.name, i.amount]));
  return `${item} can be made now from ${parts((recipes[item]?.ingredients ?? []).map((i) => [i.name, i.amount]))}${short.length ? ` (the bag lacks ${parts(short)})` : ' (you carry them)'}: `
    + (heavy ? `call gear_up; light-armor (${light}) is enough where no medium worm stands: craft it and put it on` : `craft it and put it on (${ARMOR} is not researched)`);
}
/** Said for a body without armour; nothing when it cannot be found out. */
async function tipFor(h: Hands): Promise<string | undefined> {
  try { return armourTip((await gearHandsOf((h.looks as unknown as Looks).p as Player).gear()).known.armor, (await h.self()).inventory); } catch { return undefined; }
}
/** How old the sight of the nest is, when it is over 10 minutes or not known. */
export function oldSight(age: number | undefined): string | undefined {
  if (age !== undefined && age <= OLD_SIGHT_MS) return undefined;
  return `not in sight now, ${age === undefined ? 'and when it was last seen is not known' : `last seen ${Math.floor(age / 60_000)} minutes ago`}: it may have grown since`;
}

type Box = { x1: number; y1: number; x2: number; y2: number };
type Charted = { nests: Nest[]; box: Box; /** No part of the base, nor the ground beside it, under fog. */ whole: boolean; own: { x: number; y: number }[]; standing: (t: { x: number; y: number }) => boolean };

/** Open the map on the nest, read every worm, spawner and own turret it shows there, close it. */
async function charted(h: Hands, x: number, y: number): Promise<Charted> {
  const looks = h.looks as unknown as Looks; // the sense needs the bridge; it only reads
  const r = MAP_RADIUS;
  try {
    const shown = await looks.map({ left_top: { x: x - r, y: y - r }, right_bottom: { x: x + r, y: y + r } }, { refresh: true, keepOpen: true });
    if (!shown.ok) throw new Error(`could not look at the map there: ${shown.reason}`);
    recallNests(looks); // after a restart the fogged nests are only in the agent's memory
    const t = await readThreats(looks.p.bridge, looks.p.name, shown.value.rect);
    const { left_top: a, right_bottom: b } = shown.value.rect;
    const nests = await nameSpawners(looks.p.bridge, looks.p.name, t.nests);
    const now = await inSight(looks.p.bridge, looks.p.name, t.nests);
    noteSight(looks.p.bridge, t.nests.filter((_, k) => now[k]));
    const listed = (n: { x: number; y: number }) => t.nests.some((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5);
    if (t.nests.length < MAX_NESTS) dropNests(looks, (n) => n.x >= a.x && n.x < b.x && n.y >= a.y && n.y < b.y && !listed(n));
    const beside = linkedBase(t.nests, { x, y }).flatMap((n) => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => ({ x: n.x + Math.cos(k * Math.PI / 4) * ROUND, y: n.y + Math.sin(k * Math.PI / 4) * ROUND })));
    const whole = (await inSight(looks.p.bridge, looks.p.name, beside)).every(Boolean);
    // A turret left out there that the map does not show has been fetched; off the map nothing is known.
    return { nests, whole, box: { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, own: t.turrets, standing: (p) => p.x < a.x || p.x > b.x || p.y < a.y || p.y > b.y || t.turrets.some((u) => Math.hypot(u.x - p.x, u.y - p.y) < 1.5) };
  } finally {
    await h.closeMap().catch(() => {});
  }
}

/** The next step after a refusal for size or strength: laser_strike once it is researched (creep for large nests), else tank_nest with a tank at hand and a nest it takes. */
const tankNext = async (h: Hands, target: { x: number; y: number }, base: Nest[], why: string | undefined): Promise<{ next?: string }> =>
  (!/too (strong|big): /.test(why ?? '') ? {}
    : h.looks.memory && hasLasers(h.looks.memory) ? { next: `call laser_strike with action creep and dry_run true at ${Math.round(target.x)}, ${Math.round(target.y)}` }
    : base.length <= MOST && await hasTank(h) ? { next: tankStep(target) } : {});

/** Nests a call began on and did not clear, per player: the next call there goes on with less. Lost with the process. */
export const begun = new WeakMap<object, { at: { x: number; y: number }; left: { x: number; y: number }[] }>();
const goingOn = (key: object, base: Nest[], standing: Charted['standing']) => {
  const b = begun.get(key);
  return b && base.some((n) => Math.hypot(n.x - b.at.x, n.y - b.at.y) <= NEST_RADIUS) ? { left: b.left.filter(standing) } : undefined;
};

/** At most so many nests are named where a call finds none. */
const NESTS_SHOWN = 8;
/** Where nests are, by what this agent and its team have seen: said where a call aims at none, so nobody probes for one. */
async function nestsSeen(h: Hands, from: { x: number; y: number }): Promise<string> {
  const memory = (h.looks as Partial<Looks>).memory;
  const me = await h.self().then((s) => s.position).catch(() => undefined) ?? from;
  const far = (n: { x: number; y: number }) => Math.hypot(n.x - me.x, n.y - me.y);
  const nests = knownNests(memory).filter((n, k, all) => all.findIndex((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5) === k).sort((a, b) => far(a) - far(b));
  const list = nests.length
    ? `Charted nests you or the team have seen on this planet, nearest first: ${nests.slice(0, NESTS_SHOWN).map((n) => `${label(n)} at ${Math.round(n.x)}, ${Math.round(n.y)} (${Math.round(far(n))} tiles)`).join('; ')}${nests.length > NESTS_SHOWN ? `; ${nests.length - NESTS_SHOWN} more` : ''}`
    : 'No nest on this planet has been seen by you or the team';
  const gleba = memory?.surface === 'gleba' || nests.some((n) => n.name?.startsWith('gleba-'));
  return `This is no scan: do not try dry runs at guessed points, look_threats shows the nests on the map. ${list}.${gleba ? ' Egg rafts: for small ones clear_nest dry_run at their place gives the turret creep; bigger ones only artillery (playbook gleba-base, When it stands).' : ''}`;
}

/** The tool; interrupted tells when a chat line is waiting; note, for tests, gets the routine's steps. */
export const nestTool = (interrupted?: () => Promise<boolean>, note?: (line: string) => void): Tool => ({
  name: 'clear_nest',
  description:
    `Destroy a biter nest (biter and spitter spawners only; of a pentapod nest of only small egg rafts it gives a turret-creep plan and does nothing itself; at most ${MAX_SPAWNERS} spawners and ${MAX_WORMS} small worms, ${MAX_NEST} of both together; or up to ${WIDE_SPAWNERS} spawners and ${WIDE_WORMS} small worms, ${WIDE_NEST} together, with ${WIDE_TURRETS} gun-turret and ${WIDE_AMMO} firearm-magazine; or with a medium worm up to ${MEDIUM_SPAWNERS} spawners, ${MEDIUM_SMALL} small and ${MEDIUM_WORMS} medium worm, ${MEDIUM_NEST} together, with ${MEDIUM_TURRETS} gun-turret, ${MEDIUM_AMMO} magazines of which ${MEDIUM_PIERCING} piercing-rounds-magazine, a submachine-gun and heavy armor worn; counting all linked to the one aimed at; bigger ones and big worms it refuses) by turret creep and come back: puts gun turrets in range, loads them, shoots what charges, moves the turrets forward and picks them up after. On a nest of more than 2 spawners or 3 worms it first stands a group of turrets far out and draws the biters onto it. ` +
    'With about 10 biters or more on the way it stands a group of turrets where it is and goes on group by group; above 45 it first draws them back to turrets (at most 4 times): bring 14 gun-turret and 500 firearm-magazine then. ' +
    'Bring a gun with ammunition (submachine gun is best; piercing-rounds-magazine counts too and is better). Up to 2 spawners and 3 worms: at least 4 gun-turret and 80 firearm-magazine. Bigger: 8 to 12 gun-turret and 300 to 400 firearm-magazine (dry_run says; for 5 spawners or more than 3 worms 12 turrets, 400 magazines and a submachine gun, as measured; past the first size the numbers above), and teammates hold the base turrets meanwhile. With more than 1 spawner it does not go without armour worn. About 70 tiles before the nest it looks at the map again: a nest that has grown past the sizes or past what you carry is left alone, it walks back and says what stands there. Once a medium-biter has been seen, bring ${MEDIUM_PIERCING} piercing-rounds-magazine for any nest. Once a big-biter, a medium-spitter or a big-spitter has been seen it refuses every nest and says what helps instead; at the first sight of one it turns back. x, y: the nest, from look_threats. Say in chat that you go. ' +
    'First call it with dry_run true: it says what you lack, what this nest needs (bring) and how big it is; for a nest not seen for 10 minutes (sight) it asks for the parts of the biggest size, as it may have grown. If it breaks off or the time runs out, call it again to go on: less is asked for then, except the full kit while a medium worm lives (turrets still standing there count). It ends when the nest is gone, when you are too hurt, half the turrets are lost, parts or time run out, no ground takes a turret, you die, or a person writes in chat (noticed once no worm reaches you and no biters are near; it says where turrets were left, fetch those later). However it ends, it first walks you out of the reach of every living worm. A NOW order on the team board and an attack on the base do not end it: you see them when it returns.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'max_seconds', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'World x of the nest.' }, y: { type: 'number', description: 'World y of it.' },
      max_seconds: { type: 'integer', description: `Seconds for the way out and the fight, 60 to ${MAX_CLEAR_SECONDS}; 240 is usual, 420 for a large nest. The walk home comes on top (at most ${HOME_MAX_MS / 1000} s).` },
      dry_run: { type: 'boolean', description: 'true: only look and report, do not go.' },
    },
  },
  routine: { name: CLEAR_NEST.name, version: CLEAR_NEST.version },
  effect: 'global', // turrets go down far from the base and come back
  deadlineSeconds: (i) => (i.dry_run ? 60 : Math.min(Math.max(Number(i.max_seconds) || MAX_CLEAR_SECONDS, 60), MAX_CLEAR_SECONDS) + 45 + HOME_MAX_MS / 1000),
  // Chat is not watched here: a stopped call may send no input, and the body has to walk out first (the routine asks).
  watch: (h) => {
    const died = hasDied(h);
    return async (): Promise<StopReason | undefined> => ((await died?.()) ? 'died' : undefined);
  },
  async run(h, i, ctx) {
    const target = { x: Number(i.x), y: Number(i.y) };
    const hands = powerHands(h) as unknown as NestHands;
    let nests: Nest[], own: Charted['own'], standing: Charted['standing'];
    const near = (n: { x: number; y: number }) => Math.hypot(n.x - target.x, n.y - target.y) <= NEST_RADIUS;
    const held = knownNests((h.looks as Partial<Looks>).memory).filter(near); // before the look at the map forgets them
    try { ({ nests, own, standing } = await charted(h, target.x, target.y)); } catch (e) { return { ok: false, reason: (e as Error).message }; }
    let base = linkedBase(nests, target);
    if (!base.length) {
      const gone = await forgetGone(h, held, near).catch(() => undefined);
      const unseen = knownNests((h.looks as Partial<Looks>).memory).find(near);
      if (unseen) return { ok: false, reason: `not started: no nest is in sight within ${NEST_RADIUS} tiles of there, but the nest at ${Math.round(unseen.x)}, ${Math.round(unseen.y)} is out of sight and the walking guard still counts it. Looking at the place on the map settles it: look_at there once it is in sight (no walk needed; a radar or roboport near it brings it in sight), then call clear_nest again` };
      return { ok: false, reason: gone ? `the nest at ${Math.round(gone.x)}, ${Math.round(gone.y)} is gone; nothing to clear here: go on with your order` : `no worm or spawner is charted within ${NEST_RADIUS} tiles of there; nothing to clear here: go on with your order. ${await nestsSeen(h, target)}` };
    }
    if (notBiterNest(base)) {
      try {
        const held = diedByNests((h.looks as Partial<Looks>).memory, base) ? { turrets: HELD_TURRETS, tiles: HELD_TILES } : undefined;
        const plan = raftPlan(base, (await readCombat(hands.bridge, hands.name)).position, await h.self() as Carried, held);
        if (plan) return plan as unknown as ToolResult;
      } catch (e) { return { ok: false, reason: (e as Error).message }; }
    }
    const wrong = notBiterNest(base);
    if (wrong) return { ok: false, reason: `not started: ${wrong}` };
    if (i.dry_run) {
      try {
        const c = await readCombat(hands.bridge, hands.name);
        const seen = await lookAround(hands);
        const near = (await readScreen(hands.bridge, hands.name)).nests; // worm sizes show only when on screen
        base = linkedBase(mergeNests(nests, near), target);
        const again = goingOn((h.looks as unknown as Looks).p, base, standing);
        const inventory = (await h.self()).inventory;
        const carried = inventory.reduce((n, s) => n + (s.name === TURRET ? s.count : 0), 0);
        const armour = armourAdvice(c.armour, inventory.reduce((n, s) => n + (s.name === 'steel-plate' ? s.count : 0), 0));
        const crowd = seen > CROWD_MEASURED;
        const piercing = inventory.reduce((n, s) => n + (s.name === PIERCING ? s.count : 0), c.ammo === PIERCING ? c.magazines : 0);
        const old = oldSight(sightAge(hands.bridge, base));
        const mediums = mediumSeen(hands.bridge, c.surface), from = piercingFrom(h, c.position);
        const lack = lacking(c, carried + (again?.left.length ?? 0), base, !!again, carried, crowd, piercing, !!old, mediums)
          .map((l) => (from && l.includes(PIERCING) ? `${l}: ${from}` : l));
        const want = old ? LIMIT_KIT : bring(base, !!again, crowd);
        const tip = c.armour ? undefined : await tipFor(h);
        const big = tooStrong(hands.bridge, c.surface) ?? tooBig(base, true);
        const spawners = base.filter((n) => !n.worm).length, worms = base.length - spawners;
        return {
          ok: true, dry_run: true, spawners, worms, ...(old ? { sight: old } : {}), distance: Math.round(Math.hypot(c.position.x - target.x, c.position.y - target.y)),
          biters_seen: seen, way: crowd ? 'thinned first: they are drawn back to turrets before the assault' : `direct (counted again from the edge of sight; above ${CROWD_MEASURED} they are thinned first)`,
          bring: mediums ? { ...want, piercing: Math.max(want.piercing ?? 0, MEDIUM_PIERCING) } : want, lacking: lack, ...(tip ?? armour ? { armour: tip ?? armour } : {}),
          advice: big ? `do not: ${big}` : old ? `${lack.length ? `get what is lacking first${instead(lack)}` : 'go: it is counted again on the way'}. The parts are for the biggest nest this takes, as the sight of it is old; to know what it needs now, go to 50 tiles from it and call dry_run again`
            : lack.length ? `get what is lacking first${instead(lack)}` : 'go: it is counted again on the way, and worm sizes are checked on arrival',
          ...await tankNext(h, target, base, big),
        };
      } catch (e) { return { ok: false, reason: (e as Error).message }; }
    }
    const key = (h.looks as unknown as Looks).p, again = goingOn(key, base, standing);
    const bare = await readCombat(hands.bridge, hands.name).then((c) => c.health !== null && !c.armour, () => false);
    const tip = bare ? await tipFor(h) : undefined;
    const from = piercingFrom(h, target);
    const recount = async () => { const m = await charted(h, target.x, target.y); return { nests: m.nests, box: m.box, whole: m.whole }; };
    const r = await clearNest(hands, { target, charted: nests, own, recount, ...(note ? { note } : {}), ...(tip ? { armourTip: tip } : {}), ...(from ? { piercingFrom: from } : {}), ...(again ? { again } : {}), maxSeconds: Math.max(Number(i.max_seconds) || MAX_CLEAR_SECONDS, 60), ...(interrupted ? { chat: interrupted } : {}), ...(ctx ? { signal: ctx.signal } : {}) });
    const memory = (h.looks as Partial<Looks>).memory;
    if (memory) await keepKinds(memory, hands.bridge).catch(() => {}); // what the run met is known after a restart
    if (r.cleared) { begun.delete(key); dropNests(h.looks, (n) => base.some((m) => Math.hypot(m.x - n.x, m.y - n.y) < 1.5)); }
    else if (r.turrets_back + r.turrets_lost + r.left_standing.length) begun.set(key, { at: target, left: r.left_standing });
    try { for (const k of ['around', 'at', 'inventory', 'map', 'threats']) h.looks.changed(k); h.looks.memory.invalidate('threats', 'me'); } catch { /* only notes */ }
    return { ...r, ...await tankNext(h, target, base, r.reason) } as unknown as ToolResult;
  },
});
