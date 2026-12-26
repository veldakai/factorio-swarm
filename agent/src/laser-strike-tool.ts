// The laser_strike tool: construction robots place a block of laser turrets beside a nest in one blow, from the map
// (rig/src/routines/laser-strike.ts). The team leaves the ghosts to the robots (robots-wait.ts), and clears them when the call is stopped (strike-note.ts).
import { laserStrike, LASER_CREEP_SECONDS, LASER_STRIKE, LASER_STRIKE_SECONDS, OUTPOST, type StrikeHands, type StrikeOptions, type StrikePlace, type StrikeResult } from '../../rig/src/routines/laser-strike.ts';
import { powerHands } from './hands-guard.ts';
import { nestTeam } from './losses-nests.ts';
import { drawnForRobots } from './robots-wait.ts';
import { forgetHeld, heldNear, nestDead, noteStrike } from './strike-note.ts';
import { rememberPlaced, type Tool, type ToolResult } from './tools.ts';

const ACTIONS = ['strike', 'creep', 'take_back', 'outpost'] as const, DRAWS = ['strike', 'creep'];

type Hands = Parameters<Tool['run']>[0];
const strikeHands = (h: Hands): StrikeHands => Object.assign(powerHands(h), { looks: h.looks }) as unknown as StrikeHands;
/** Takes away what a stopped strike left at this place (strike-note.ts). */
export const sweepWith = (h: Hands, strike: typeof laserStrike = laserStrike) => (place: StrikePlace): Promise<StrikeResult> =>
  strike(strikeHands(h), { action: 'sweep', x: place.box.left_top.x, y: place.box.left_top.y, place });

export const laserStrikeTool = (watch: Tool['watch'], strike: typeof laserStrike = laserStrike): Tool => ({
  name: 'laser_strike',
  description:
    'Destroy a biter nest with laser turrets that construction robots place; nobody walks there. Stay at the store or farther back and out of every worm\'s reach, not right behind the last block: an enemy near you ends the call ("stay" in the answer says where). ' +
    'You name the nest (x, y from look_threats): it counts worms and spawners on the map and works out the block. First call it with dry_run true: missing names in one list all that the whole job takes (lasers, substations or poles, repair packs, with the chest; power, idle robots, old ghosts, people without armour). Carry by hand only for the first block; for the rest link this roboport to the mall\'s network by roboports about 50 tiles apart and put a buffer-chest there with chest_request for these amounts. It needs a working roboport 35 to 50 tiles from the nest, out of the worms\' reach, with a chest that holds the parts; roboport_at names a place when there is none. ' +
    'Each block goes up in two stages: its substation or poles first, and only when they have power all its lasers at once. ' +
    'action strike, for a small nest: one block of 8 to 30 lasers 16 to 20 tiles from the nearest worm; it looks on for a minute and takes the ghosts away again when too few lasers stand with power. ' +
    'action creep, for a nest that strike calls too strong, or one that lies deep: the first block out of every worm\'s reach, where the biters come and die, then blocks of 4 to 12 lasers, each 8 to 10 tiles ahead under the cover of the last, until nothing is left or the roboport\'s square ends; then roboport_at names the next one. A block that worms hit from beyond its reach stays as bait and is mended, while the next goes up in front of it: take nothing back before the nest is dead. One call takes some steps in about 5 minutes; the same call again goes on from what stands. ' +
    `action take_back: robots bring the lasers round x, y back into the chests for the next strike, the poles stay. action outpost: the same, but ${OUTPOST} lasers stay to guard the place. Old ghosts in the way: remove_ghosts.`,
  input_schema: {
    type: 'object', additionalProperties: false, required: ['action', 'x', 'y', 'dry_run'],
    properties: {
      action: { type: 'string', enum: [...ACTIONS], description: 'strike or creep: attack the nest at x, y. take_back or outpost: the block of lasers at x, y.' },
      x: { type: 'number', description: 'World x of the nest or the block.' }, y: { type: 'number', description: 'World y of it.' },
      dry_run: { type: 'boolean', description: 'true: only look, say the plan and what is missing.' },
    },
  },
  routine: { name: LASER_STRIKE.name, version: LASER_STRIKE.version },
  effect: 'global', // turrets go up far from the base and come back
  watch,
  nearOnly: true, // an attack elsewhere does not end it: only an enemy near the body, or a hit on it
  deadlineSeconds: (i) => (i.action === 'creep' ? LASER_CREEP_SECONDS : LASER_STRIKE_SECONDS) + 10,
  async run(h, i): Promise<ToolResult> {
    const action = (i.action || 'strike') as (typeof ACTIONS)[number], x = Number(i.x), y = Number(i.y);
    if (!ACTIONS.includes(action)) return { ok: false, reason: `action is one of ${ACTIONS.join(', ')}` };
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'x and y are the place on the map: look_threats names the nests' };
    const team = h.looks.memory && nestTeam(h.looks.memory), strikes = team?.board.strikes?.bind(team.board);
    const looks = team?.board.laserLooks?.bind(team.board);
    const noted: Awaited<ReturnType<typeof noteStrike>>[] = [], dryRun = i.dry_run === true || String(i.dry_run) === 'true';
    let how: Pick<StrikeResult, 'clean' | 'remains' | 'holds'> = {}, held: boolean[] | undefined;
    try {
      const from = DRAWS.includes(action) && team && strikes ? await heldNear({ strikes }, team.agent, { x, y }).catch(() => []) : [];
      const { built, clean, remains, holds, held: each, ...r } = await strike(strikeHands(h), {
        // What the call sees stand is off the fallen count of a bait block (bait-call.ts).
        ...(team && looks ? { seen: { tick: async () => (await h.self()).tick, tell: (lasers, tick) => looks(team.agent, lasers.map((l) => ({ ...l, tick }))) } satisfies StrikeOptions['seen'] } : {}),
        action, x, y, dryRun, drawing: (ghosts) => drawnForRobots(h.looks, ghosts), ...(from.length ? { from } : {}),
        ...(team && strikes ? { note: async (place: StrikePlace) => { noted.push(await noteStrike({ board: { strikes }, agent: team.agent }, place, (await h.self()).tick)); } } : {}),
      });
      how = { clean, remains, holds };
      held = each;
      if (r.dead && team && strikes) await nestDead({ strikes }, team.agent, { x, y }).catch(() => undefined);
      if (r.ok && !dryRun && !DRAWS.includes(action) && team && strikes) await forgetHeld({ strikes }, team.agent, { x, y }).catch(() => undefined);
      if (built?.length) try { // like robot_build: the agent knows what was built for it
        const clock = { tick: (await h.self()).tick, wall: Date.now() };
        for (const e of built) rememberPlaced(h.looks.memory, e.name, { x: e.x, y: e.y }, clock);
      } catch { /* they stand; the note is only a memory */ }
      return r as unknown as ToolResult;
    } finally {
      // Not taken off (a lock that is busy): the note grows silent, and the next agent looks there.
      // Of a creep each block has its own note: one that holds sleeps, one that does not is looked at by the next agent.
      for (const [k, n] of noted.entries()) await n.end(!held ? how : held[k] ? { holds: true } : k === noted.length - 1 ? how : {}).catch(() => undefined);
      for (const k of ['at', 'around', 'map', 'threats']) h.looks.changed(k);
    }
  },
});
