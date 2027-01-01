// artillery_aim: fires artillery by hand at a place on the map, as a player does. The artillery targeting remote comes into the hand by its
// key (ALT+T, the game's default), the map is opened on the target and clicked once per shot. Shells spent are read from the guns with the
// map open on one of them. Only mouse and keyboard; the senses are read-only. The cover of the guns is judged by the caller (`covered`).
import { cleanup, rest } from '../cancel.ts';
import { KEYS, MOUSE } from '../keys.ts';
import { altMode, query, type Pos } from '../senses.ts';
import { platformView, wait, type ViewHands, type ViewResult } from './platform-view.ts';
import type { Looks } from '../looks.ts';
import type { Player } from '../player.ts';

export const ARTILLERY_AIM = { name: 'artillery_aim', version: 1 } as const;
export const DEFAULT_SHOTS = 3, MAX_SHOTS = 10;
export const ARTILLERY_AIM_SECONDS = 150;
export const REMOTE = 'artillery-targeting-remote';
/** The map round a place that is looked at (tiles to each side). */
const ROUND = { x: 24, y: 16 };
/** Spawners and worms this near to the target are told of. */
const NEAR_TARGET = 12;
/** A gun turns and reloads between shots: so long without a shell gone ends the waiting, and no wait is longer than that in all. */
const QUIET_MS = 15000, FIRE_MS = 60000;
/** An artillery shell flies about a tile a tick. */
const SHELL_TILES_A_SECOND = 60;
const BODY_TILES = 25;

/** shells undefined: the gun is not in sight, so what it holds is not shown. min, max: what it reaches by hand; auto: by itself. */
export type Gun = { x: number; y: number; d: number; min: number; max: number; auto: number; shells?: number; /** The box in the gun's window; not there when the gun is not in sight. */ auto_targeting?: boolean };
export type AimRead = { charted: boolean; guns: Gun[] };
const sameSpot = (a: Pos) => (b: Pos): boolean => a.x === b.x && a.y === b.y;
export type TargetRead = { visible: boolean; spawners: number; worms: number };

export const AIM_READ = `local P = game.get_player(A.player)
local S, F = P.physical_surface, P.force
local function chunk(p) return {math.floor(p.x / 32), math.floor(p.y / 32)} end
local o = {charted = F.is_chunk_charted(S, chunk(A.at)), guns = {}}
for _, e in ipairs(S.find_entities_filtered{force = F, type = {'artillery-turret', 'artillery-wagon'}}) do
  local p = e.prototype
  local a = p.indexed_guns[1].attack_parameters
  local k = (1 + F.artillery_range_modifier) * e.quality.range_multiplier -- a gun of quality reaches farther
  local dx, dy = e.position.x - A.at.x, e.position.y - A.at.y
  local g = {x = e.position.x, y = e.position.y, d = math.sqrt(dx * dx + dy * dy), min = a.min_range, max = a.range * p.manual_range_modifier * k, auto = a.range * k}
  if F.is_chunk_visible(S, chunk(e.position)) then g.shells, g.auto_targeting = e.get_item_count('artillery-shell'), e.artillery_auto_targeting end
  o.guns[#o.guns+1] = g
end
return helpers.table_to_json(o)`;

export const TARGET_READ = `local P = game.get_player(A.player)
local S, F = P.physical_surface, P.force
local o = {visible = F.is_chunk_visible(S, {math.floor(A.at.x / 32), math.floor(A.at.y / 32)}), spawners = 0, worms = 0}
if o.visible then
  for _, e in ipairs(S.find_entities_filtered{position = A.at, radius = A.radius, force = 'enemy', type = {'unit-spawner', 'turret'}}) do
    if F.is_chunk_visible(S, {math.floor(e.position.x / 32), math.floor(e.position.y / 32)}) then -- a big radius reaches into chunks out of sight
      if e.type == 'turret' then o.worms = o.worms + 1 else o.spawners = o.spawners + 1 end
    end
  end
end
return helpers.table_to_json(o)`;

type Query = { bridge: Parameters<typeof query>[0]; name: string };
export const readAim = async (h: Query, at: Pos): Promise<AimRead> => {
  const r = await query(h.bridge, AIM_READ, { player: h.name, at });
  return { charted: !!r.charted, guns: Array.isArray(r.guns) ? r.guns as Gun[] : [] };
};
export const readTarget = (h: Query, at: Pos): Promise<TargetRead> => query(h.bridge, TARGET_READ, { player: h.name, at, radius: NEAR_TARGET }) as Promise<TargetRead>;

/** The guns that may answer a click: the target in their manual range. */
export const inRange = (guns: Gun[]): Gun[] => guns.filter((g) => g.d <= g.max && g.d >= g.min);
const loaded = (guns: Gun[]): number => guns.reduce((n, g) => n + (g.shells ?? 0), 0);

/** Why nothing is fired, or how many shots are: at most MAX_SHOTS and never more than the shells seen (a click without one stays pending). */
export function judgeAim(r: AimRead, shots: number = DEFAULT_SHOTS): { refuse: string } | { shots: number; guns: Gun[] } {
  if (!Number.isInteger(shots) || shots < 1) return { refuse: 'shots is a whole number from 1 to ' + MAX_SHOTS };
  if (!r.charted) return { refuse: 'the target is not charted: nothing to aim at on the map' };
  const guns = inRange(r.guns);
  if (!guns.length) {
    const near = [...r.guns].sort((a, b) => a.d - b.d)[0];
    return { refuse: near ? `no artillery has the target in range: the nearest gun, at ${Math.round(near.x)}, ${Math.round(near.y)}, is ${Math.round(near.d)} tiles off and reaches ${Math.round(near.min)} to ${Math.round(near.max)} by hand` : 'no artillery has the target in range: you have none on your planet' };
  }
  const shells = loaded(guns);
  if (!shells) {
    return { refuse: guns.some((g) => g.shells === undefined) ? 'no gun in range can be seen to hold shells: no radar, roboport or teammate sees it now' : 'the artillery in range holds no shells' };
  }
  return { shots: Math.min(shots, MAX_SHOTS, shells), guns };
}

export type AimHands = ViewHands & Pick<Player, 'self' | 'clearCursor' | 'closeGui'> & { looks: Pick<Looks, 'map'> };
export type AimResult = ViewResult & {
  /** Clicks made with the remote. */ clicked?: number; /** Shells in the guns in range, before and after. */ before?: number; after?: number; spent?: number;
  gun?: Pos; at_target?: string; note?: string;
  /** The guns that have the target in range, with their auto targeting box (artillery_auto); absent where not seen. */
  guns?: { x: number; y: number; auto_targeting?: boolean }[];
};

/** covered: why these guns are not to fire, or undefined; it is asked with the map on the own planet. There is no way past it. */
export async function artilleryAim(h: AimHands, o: { x: number; y: number; shots?: number }, covered: (guns: Pos[]) => Promise<string | undefined>): Promise<AimResult> {
  const at = { x: o.x, y: o.y }, res: AimResult = { ok: false };
  const view = platformView(h, res, { alertTiles: BODY_TILES, watched: new WeakMap() });
  const see = async (p: Pos) => {
    const m = await h.looks.map({ left_top: { x: p.x - ROUND.x, y: p.y - ROUND.y }, right_bottom: { x: p.x + ROUND.x, y: p.y + ROUND.y } }, { refresh: true, keepOpen: true });
    if (!m.ok) view.refuse(`the map did not show the place (${m.reason})`);
  };
  const work = async () => {
    await view.guard();
    for (const step of [() => h.closeGui(), () => h.closeMap(), () => h.clearCursor()]) { const s = await step(); if (!s.ok) view.refuse(s.reason); }
    const first = judgeAim(await readAim(h, at), o.shots);
    if ('refuse' in first) view.refuse(first.refuse);
    const plan = first as { shots: number; guns: Gun[] };
    const boxes = (guns: Gun[]) => guns.map(({ x, y, auto_targeting }) => ({ x, y, auto_targeting }));
    res.guns = boxes(plan.guns);
    // The map may open on a ship or another planet, and the cover is read on the surface it shows: put it on the own one before each gun.
    const own = (await h.view()).surface ?? view.refuse('which planet your character is on could not be read'); // the map is closed
    for (const { x, y } of plan.guns) {
      await view.openSurface(own, true);
      const why = await covered([{ x, y }]);
      if (why) view.refuse(why);
    }
    await view.openSurface(own, true); // the reading of the cover closed the map
    const gun = plan.guns.find((g) => g.shells) ?? plan.guns[0]!;
    res.gun = { x: gun.x, y: gun.y };
    await see(gun);
    const judged = judgeAim(await readAim(h, at), o.shots);
    if ('refuse' in judged) view.refuse(judged.refuse);
    const { shots, guns } = judged as { shots: number; guns: Gun[] };
    res.guns = boxes(guns);
    const added = guns.find((g) => !plan.guns.some(sameSpot(g)));
    if (added) view.refuse(`no shot fired: the artillery at ${Math.round(added.x)}, ${Math.round(added.y)} has the target in range now and its cover was not judged. Next: the same call again`);
    // A judged gun that is not seen may have fired: what it spent cannot be told then.
    let unseen = guns.find((g) => g.shells === undefined);
    const before = loaded(guns);
    let left = before;
    if (!unseen) res.before = before;
    await see(at); // with an empty hand: the map is panned by dragging
    await view.guard();
    const alt = await altMode(h.bridge, h.name);
    res.clicked = 0;
    try {
      await h.seq([
        { op: 'key', key: KEYS['show-info'], down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'T', down: true }, { op: 'wait', ms: 40 },
        { op: 'key', key: 'T', down: false }, { op: 'key', key: KEYS['show-info'], down: false },
      ]);
      if (!(await view.until(() => h.self(), (s) => s.cursor?.name === REMOTE, 1500)).held) view.refuse('the targeting remote did not come into the hand: is artillery researched? Nothing was clicked');
      const point = await view.pointOf(at);
      for (let i = 0; i < shots; i++) {
        await view.guard();
        await h.click(point, MOUSE.useItem); // the game's "use item": the left button does nothing with the remote
        res.clicked++;
        await wait(250);
      }
    } finally {
      await cleanup(async () => {
        await h.clearCursor();
        if ((await altMode(h.bridge, h.name)) !== alt) await h.tap('show-info');
        await rest(100);
      }, 4000);
    }
    await see(gun);
    let changed = Date.now();
    const end = changed + FIRE_MS;
    while ((unseen || before - left < res.clicked) && Date.now() < end && Date.now() - changed < QUIET_MS) {
      await wait(500);
      await view.guard();
      const now = (await readAim(h, at)).guns, seen = guns.map((g) => now.find(sameSpot(g)));
      unseen ??= guns.find((_, i) => seen[i]?.shells === undefined);
      const n = loaded(seen.filter((g) => g !== undefined));
      if (n !== left) changed = Date.now();
      left = n;
    }
    if (unseen) delete res.before;
    else { res.after = left; res.spent = before - left; }
    await see(at);
    await wait((Math.min(gun.d, gun.max) / SHELL_TILES_A_SECOND + 2) * 1000);
    const t = await readTarget(h, at);
    res.at_target = t.visible ? `${t.spawners} spawners and ${t.worms} worms seen within ${NEAR_TARGET} tiles of the target`
      : 'the target is not in sight: whether spawners stand there cannot be told';
    const notes = [
      ...(unseen ? [`how many shells left the guns cannot be told: the artillery at ${Math.round(unseen.x)}, ${Math.round(unseen.y)} was not in sight`] : []),
      ...(guns.some((g) => g.d <= g.auto) ? ['the target is inside the automatic range of a gun: some of the shells gone may be its own shots'] : []),
    ];
    if (notes.length) res.note = notes.join('; ');
    if (res.spent !== undefined && res.spent <= 0) view.refuse(`${res.clicked} clicks with the remote, and no shell left the guns in ${Math.round((Date.now() - changed) / 1000)} s`);
    res.ok = true;
  };
  await view.run(work, ARTILLERY_AIM_SECONDS);
  return res;
}
