// The clicks in the flight plan of an open hub window, shared by platform-go.ts and ship-wait.ts: a button scrolled into sight, a row of a
// list that opened, the number box.
import { centre, scheduleList, scheduleNumber, schedulePane, schedulePart, type SchedulePane, type SchedulePart, type Tree } from '../layout.ts';
import { MOUSE } from '../keys.ts';
import type { Player } from '../player.ts';
import { wait, type platformView } from './platform-view.ts';

/** How long one button is looked for: a tip of the game lies over it until it fades, about 10 s after it appeared. */
const TIP_MS = 12_000;
/** At most so many wheel notches to one button of the flight plan. */
const TURNS = 40;

type View = ReturnType<typeof platformView>;
export function scheduleWindow(h: Pick<Player, 'click' | 'moveMouse' | 'wheel' | 'type'>, v: Pick<View, 'guard' | 'tree' | 'until' | 'refuse'>, again: string) {
  const { guard, tree, until, refuse } = v;
  const pane = async (): Promise<SchedulePane> => {
    const got = await until(async () => { const t = await tree(); return t && schedulePane(t); }, (p) => !!p, 1500);
    return got.value ?? refuse(`the flight plan was not found in the hub window: clicked nothing. ${again}`);
  };
  /** Clicks a part of the plan, scrolled into sight first. */
  const press = async (want: SchedulePart | 'automatic' | 'paused'): Promise<void> => {
    const end = Date.now() + TIP_MS;
    for (let turns = 0; turns < TURNS && Date.now() < end;) {
      await guard();
      const p = await pane(), s = typeof want === 'string' ? p[want] : schedulePart(p, want);
      if (s && typeof s === 'object' && s.free) return h.click(centre(s.rect));
      // Not drawn yet, or under a tip, which fades.
      if (!s || (typeof s === 'object' && (typeof want === 'string' || (s.rect.y >= p.pane.y && s.rect.y + s.rect.h <= p.pane.y + p.pane.h)))) { await wait(200); continue; }
      const down = typeof s === 'object' ? centre(s.rect).y > centre(p.pane).y : s === 'down';
      await h.moveMouse(centre(p.pane));
      await h.wheel(down ? -1 : 1); // one notch is one row
      turns++;
      await wait(120);
    }
    refuse(`a button of the flight plan could not be reached in the hub window. ${again}`);
  };
  const open = async <T>(find: (t: Tree) => T | null, what: string): Promise<T> =>
    (await until(async () => { const t = await tree(); return t && find(t); }, (x) => x !== null, 1500)).value ?? refuse(`${what} did not open. ${again}`);
  const row = async (kind: 'stations' | 'conditions' | 'compare', index: number, of: number): Promise<void> => {
    await open((t) => scheduleList(t, kind), 'the list in the flight plan');
    const rows = (await until(async () => { const t = await tree(); return t && scheduleList(t, kind); }, (x) => x?.length === of, 1500)).value ?? []; // open, but maybe not filled yet
    if (rows.length !== of) refuse(`the list in the flight plan has ${rows.length} rows, not the ${of} expected: chose nothing. Next: tell a person`);
    await h.click(centre(rows[index]));
  };
  const number = async (n: number): Promise<void> => {
    const box = await open(scheduleNumber, 'the number box');
    await h.click(centre(box.field), MOUSE.right); // empties it
    await wait(100);
    await h.click(centre(box.field));
    await wait(100);
    await h.type(String(n));
    await wait(120);
    await h.click(centre(box.ok));
  };
  return { press, open, row, number };
}

/** The rows of the list under 'Add wait condition' that are used, and of the list of comparisons. */
export const CONDITION_ROWS = { requests: 0, circuit: 3, item: 6, time: 11, all: 12 } as const, COMPARE = { '=': 2, '≥': 3, '≤': 4, all: 6 } as const;
