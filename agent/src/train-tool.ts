// train: put a train stop beside a rail, put a train on a rail and fuel it, set its two-stop shuttle schedule, or look at it
// (the gestures are rig/src/routines/train-place.ts and train-schedule.ts).
import type { Board } from './board.ts';
import { actWith, driveHands } from './hands-guard.ts';
import { nestTeam } from './losses-nests.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { placeTrain, placeTrainStop, type Heading, type TrainHands } from '../../rig/src/routines/train-place.ts';
import { setTrainSchedule, trainStatus, type ScheduleHands } from '../../rig/src/routines/train-schedule.ts';
import type { Hands, Tool, ToolResult } from './tools.ts';

const HEADINGS = ['north', 'east', 'south', 'west'];
export const TRAIN_SECONDS = 180;
export type TrainRoutines = { placeTrainStop: typeof placeTrainStop; placeTrain: typeof placeTrain; setTrainSchedule: typeof setTrainSchedule; trainStatus: typeof trainStatus };

/**
 * The rule of the guarded hands for changing another's machine (hands-guard.ts), for the clicks in the locomotive's window, which the
 * hands do not see: another agent's claim stops it unless a reason is given, and the change goes on the board. A train moves, so whose
 * it is cannot be told from where it stands.
 */
function boardRule(h: Hands, at: { x: number; y: number }, reason: string) {
  const memory = (h.looks as unknown as { memory?: Memory } | undefined)?.memory, team = memory && nestTeam(memory);
  const board = team?.board as unknown as Partial<Pick<Board, 'check' | 'noted'>> | undefined;
  let changed = false;
  return {
    async allow(): Promise<string | undefined> {
      const c = await board?.check?.(team!.agent, [{ x1: at.x - 0.5, y1: at.y - 0.5, x2: at.x + 0.5, y2: at.y + 0.5 }], 'set_schedule', reason ? { help: { additive: true } } : {});
      if (c && !c.ok) return c.reason;
      changed = true;
      return undefined;
    },
    async note(): Promise<void> {
      if (!changed) return;
      try { await board?.noted?.(team!.agent, 'touch', { act: 'set_schedule', group: 'changing', mode: 'norm', entity: 'locomotive', x: at.x, y: at.y, owner: 'unknown', ...(reason ? { reason } : {}) }); } catch { /* the record must not undo the answer */ }
    },
  };
}

export const trainToolWith = (r: TrainRoutines): Tool => ({
  name: 'train',
  description:
    'A train that shuttles between two stops on one straight ground rail (no curves needed). action "stop": a train stop beside the rail cell x, y for trains going heading; answers its name. ' +
    '"train": front locomotive at x, y facing heading (towards the loading stop), cargo wagon 7 tiles behind, a second locomotive 14 behind facing back, each locomotive fuelled with one stack of fuel; needs 2 locomotive, 1 cargo-wagon and straight rail under all of it. It builds a train: to refuel one that stands, use insert_into on each locomotive. ' +
    '"schedule": x, y = a locomotive of the train (standing still); wait "full cargo" at load and "empty cargo" at unload, then automatic. "status": x, y = a locomotive; its schedule and state. ' +
    'The wagon halts 10 tiles short of a stop (centre to the stop\'s rail x or y): put inserters and chests there.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['action', 'x', 'y', 'heading', 'fuel', 'load', 'unload', 'reason'],
    properties: {
      action: { type: 'string', description: 'What to do.', enum: ['stop', 'train', 'schedule', 'status'] },
      x: { type: 'number', description: 'World x.' }, y: { type: 'number', description: 'World y.' },
      heading: { type: 'string', description: 'stop and train: driving direction; else "".' },
      fuel: { type: 'string', description: 'train: fuel item, e.g. solid-fuel; else "".' },
      load: { type: 'string', description: 'schedule: name of the loading stop; else "".' },
      unload: { type: 'string', description: 'schedule: name of the unloading stop; else "".' },
      reason: { type: 'string', description: 'Why, if not yours; else "".' },
    },
  },
  effect: { at: 'xy' },
  deadlineSeconds: () => TRAIN_SECONDS,
  settleMs: 4000,
  async run(h, i) {
    const action = String(i.action), at = { x: Number(i.x), y: Number(i.y) };
    const heading = String(i.heading ?? ''), fuel = String(i.fuel ?? ''), load = String(i.load ?? ''), unload = String(i.unload ?? '');
    if (!['stop', 'train', 'schedule', 'status'].includes(action)) return { ok: false, reason: 'action is stop, train, schedule or status' };
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return { ok: false, reason: 'give x and y' };
    if ((action === 'stop' || action === 'train') && !HEADINGS.includes(heading)) return { ok: false, reason: 'give heading: north, east, south or west' };
    if (action === 'train' && !fuel) return { ok: false, reason: 'give fuel: the item the locomotives burn, from your bag' };
    if (action === 'schedule' && (!load || !unload || load === unload)) return { ok: false, reason: 'give two different stop names: load and unload' };
    // The full set behind the guard: places go through it; the clicks in the locomotive's window and the fuel are the player's own.
    const hands = driveHands(h) as unknown as TrainHands & ScheduleHands;
    if (action === 'status') return await r.trainStatus(hands, at) as ToolResult;
    const reason = String(i.reason ?? '').trim().slice(0, 160), rule = boardRule(h, at, reason);
    try {
      return await actWith(h, reason, (): Promise<unknown> =>
        action === 'stop' ? r.placeTrainStop(hands, { rail: at, heading: heading as Heading })
        : action === 'train' ? r.placeTrain(hands, { at, heading: heading as Heading, fuel })
        : r.setTrainSchedule(hands, { locomotive: at, load, unload, allow: rule.allow })) as ToolResult;
    } finally {
      await rule.note();
      for (const k of ['inventory', 'at', 'around', 'map']) h.looks.changed(k);
    }
  },
});
export const trainTool: Tool = trainToolWith({ placeTrainStop, placeTrain, setTrainSchedule, trainStatus });
