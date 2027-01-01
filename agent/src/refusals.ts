// What an agent was refused lately, so that the same refusal for the same call says so and, where the reason
// tells it, names what would have to change. It only words a line on the answer: no call is ever held back. Kept in memory for the run (a restart forgets), across tasks.

export const REFUSAL_KEPT_MS = 30 * 60_000;
type Input = Record<string, unknown>;

/** Calls that are meant to be repeated: looking, waiting, walking, fighting, the board and chat. */
export const REPEATS = /^(look_|area_status$|board_|walk_|(glance|read_opened|open_map|close_map|open_entity|close_gui|drive_to|wait_until|chat|finish_task|gap_report|fight|clear_nest|tank_nest|laser_strike|kill_demolisher)$)/;
/** Refusals that say nothing of the call itself. */
const PASSING = /^(you are dead|tool crashed|the board |unchanged: )/;

/** The call by its main arguments: the words, the places and areas to the tile, and the switches set to true (a dry run is another
 *  call than the real one). Amounts, refresh and the reason given for it are not counted. */
function keyOf(tool: string, input: Input): string {
  const parts: string[] = [];
  const walk = (v: unknown, k: string): void => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, k));
    else if (v && typeof v === 'object') for (const [name, x] of Object.entries(v).sort()) walk(x, name);
    else if (v === true || v === 'true') { if (k !== 'refresh') parts.push(k); }
    else if (typeof v === 'number') { if (/^((.*_)?[xy][12]?|radius|w|h)$/.test(k)) parts.push(`${k}:${Math.floor(v)}`); }
    else if (typeof v === 'string' && v && v !== 'false' && k !== 'reason') parts.push(`${k}=${v}`);
  };
  walk(input, '');
  return `${tool} ${parts.join(' ')}`;
}

/** The first that fits the reason says what would have to change; none, or an empty one, gives no advice. */
const CHANGE: [RegExp, string][] = [
  [/\bNext: /, 'Do the "Next" step above'],
  // The call was worded wrongly, or the way there is shut: another place or more items would not help.
  [/^bad arguments|walled in|enclosed at|could not walk|not reachable|cannot (be )?reach|no path/i, ''],
  [/bag (has no room|may be full)|no free slot/i, 'Free bag slots first'],
  [/which nobody makes/i, 'Get that made first'],
  [/goes there\b/i, 'Choose another place'],
  [/\bshort\b|\bmissing\b|you have (no|0)\b|not enough/i, 'Get the missing items first'],
  [/stands there|is taken|water there|in the way/i, 'Choose another spot or clear that one'],
  [/nothing (more )?moved/i, 'Look into the target first'],
  [/not (yet )?researched|research .* first/i, 'Research it first'],
  [/\byet\b/i, 'Do something else until it is there'],
  [/no (way|path|place)\b/i, 'Choose another place'],
];
const changeFor = (reason: string): string => CHANGE.find(([re]) => re.test(reason))?.[1] ?? '';

const nth = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

export class Refusals {
  private readonly kept = new Map<string, { reason: string; times: number[] }>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }

  /** Takes in an answered call. For a refusal given before, within REFUSAL_KEPT_MS and with no ok in between: the line to add. */
  note(tool: string, input: Input, result: { ok: boolean; reason?: unknown }): string | undefined {
    if (REPEATS.test(tool)) return undefined;
    const key = keyOf(tool, input), now = this.now();
    if (result.ok) { this.kept.delete(key); return undefined; }
    const said = String(result.reason ?? '');
    if (PASSING.test(said)) return undefined;
    // How long ago something was seen or answered grows by itself: it is no change (route_pipe marks a repeat in front of its reason).
    const reason = said.replace(/^nothing changed since your last call \(\d+ s ago\): the same answer\. /, '').replace(/\d+ min ago/g, ''), was = this.kept.get(key);
    const times = [...(was?.reason === reason ? was.times.filter((t) => now - t <= REFUSAL_KEPT_MS) : []), now];
    for (const [k, v] of this.kept) if (now - v.times.at(-1)! > REFUSAL_KEPT_MS) this.kept.delete(k);
    this.kept.set(key, { reason, times });
    if (times.length < 2) return undefined;
    const change = changeFor(said);
    return `${nth(times.length)} time in ${Math.max(1, Math.round((now - times[0]!) / 60_000))} min with this same reason.${change ? ` ${change}, or leave it.` : ''}`;
  }
}
