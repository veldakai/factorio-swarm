// The laser_strike tool: construction robots place a block of laser turrets beside a nest in one blow, from the map
// (rig/src/routines/laser-strike.ts). The team leaves the ghosts to the robots (robots-wait.ts), and clears them when the call is stopped (strike-note.ts).
import { laserStrike, LASER_STRIKE, LASER_STRIKE_SECONDS, type StrikeHands, type StrikeOptions, type StrikePlace, type StrikeResult } from '../../rig/src/routines/laser-strike.ts';
import { powerHands } from './hands-guard.ts';
import { nestTeam } from './losses-nests.ts';
import { drawnForRobots } from './robots-wait.ts';
import { noteStrike } from './strike-note.ts';
import { rememberPlaced, type Tool, type ToolResult } from './tools.ts';

const ACTIONS = ['strike', 'take_back', 'clear_ghosts'] as const;

type Hands = Parameters<Tool['run']>[0];
const strikeHands = (h: Hands): StrikeHands => Object.assign(powerHands(h), { looks: h.looks }) as unknown as StrikeHands;
/** Takes away what a stopped strike left at this place (strike-note.ts). */
export const sweepWith = (h: Hands, strike: typeof laserStrike = laserStrike) => (place: StrikePlace): Promise<StrikeResult> =>
  strike(strikeHands(h), { action: 'sweep', x: place.box.left_top.x, y: place.box.left_top.y, place });

export const laserStrikeTool = (watch: Tool['watch'], strike: typeof laserStrike = laserStrike): Tool => ({
  name: 'laser_strike',
  description:
    'Destroy a biter nest with laser turrets that construction robots place in one blow; you stay where you are, best far away, and nobody walks there. ' +
    'You name the nest (x, y from look_threats): it counts worms and spawners on the map, works out 8 to 30 lasers in rows 16 to 20 tiles from the nearest worm with two pole lines to your network, and refuses with everything that is missing (power, idle robots, lasers, twice the poles, repair packs, old ghosts, people without armour) and the next step. ' +
    'First call it with dry_run true and bring what missing names. It needs a working roboport 35 to 50 tiles from the nest, out of the worms\' reach, with a chest that holds the parts; roboport_at names a place when there is none. ' +
    'The real call draws all at once, looks on for a minute, and takes the ghosts away again when too few lasers stand with power. Then it says what is left and the next step: a second block farther forward, or taking this one back. ' +
    'action take_back: robots bring the lasers round x, y back into the chests for the next strike, the poles stay. action clear_ghosts: takes old ghosts of lasers and poles round x, y away.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['action', 'x', 'y', 'dry_run'],
    properties: {
      action: { type: 'string', enum: [...ACTIONS], description: 'strike: attack the nest at x, y. take_back: the block of lasers at x, y. clear_ghosts: ghosts of lasers and poles within 30 tiles.' },
      x: { type: 'number', description: 'World x of the nest, the block or the ghosts.' }, y: { type: 'number', description: 'World y of it.' },
      dry_run: { type: 'boolean', description: 'true: only look, say the plan and what is missing.' },
    },
  },
  routine: { name: LASER_STRIKE.name, version: LASER_STRIKE.version },
  effect: 'global', // turrets go up far from the base and come back
  watch,
  deadlineSeconds: () => LASER_STRIKE_SECONDS + 10,
  async run(h, i): Promise<ToolResult> {
    const action = (i.action || 'strike') as (typeof ACTIONS)[number], x = Number(i.x), y = Number(i.y);
    if (!ACTIONS.includes(action)) return { ok: false, reason: `action is one of ${ACTIONS.join(', ')}` };
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'x and y are the place on the map: look_threats names the nests' };
    const team = h.looks.memory && nestTeam(h.looks.memory), strikes = team?.board.strikes?.bind(team.board);
    let noted: Awaited<ReturnType<typeof noteStrike>> | undefined, how: Pick<StrikeResult, 'clean' | 'remains'> = {};
    try {
      const { built, clean, remains, ...r } = await strike(strikeHands(h), {
        action, x, y, dryRun: i.dry_run === true || String(i.dry_run) === 'true', drawing: (ghosts) => drawnForRobots(h.looks, ghosts),
        ...(team && strikes ? { note: async (place: StrikePlace) => { noted = await noteStrike({ board: { strikes }, agent: team.agent }, place, (await h.self()).tick); } } : {}),
      });
      how = { clean, remains };
      if (built?.length) try { // like robot_build: the agent knows what was built for it
        const clock = { tick: (await h.self()).tick, wall: Date.now() };
        for (const e of built) rememberPlaced(h.looks.memory, e.name, { x: e.x, y: e.y }, clock);
      } catch { /* they stand; the note is only a memory */ }
      return r as unknown as ToolResult;
    } finally {
      // Not taken off (a lock that is busy): the note grows silent, and the next agent looks there.
      await noted?.end(how).catch(() => undefined);
      for (const k of ['at', 'around', 'map', 'threats']) h.looks.changed(k);
    }
  },
});
