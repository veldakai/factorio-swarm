// The schedule of a train that shuttles between two stops, set in its locomotive's window by clicks: the loading stop with the wait
// condition 'full cargo', the unloading stop with 'empty cargo', then the switch to Automatic. The window's schedule is the one of a
// platform's hub (schedule-window.ts), read through trainTree. Measured on 2.1.28: the window opens in the map view; the station list is
// sorted by name; the list of wait conditions of a train has 15 rows.
import { readTree, trainTree } from '../layout.ts';
import type { Player } from '../player.ts';
import { query, type Pos } from '../senses.ts';
import { scheduleWindow } from './schedule-window.ts';
import { readStops, type Fail } from './train-place.ts';

export const CONDITIONS = { full: 5, empty: 1, all: 15 } as const;

export type ScheduleHands = Pick<Player, 'bridge' | 'name' | 'window' | 'self' | 'walkTo' | 'openEntity' | 'closeGui' | 'closeMap' | 'click' | 'moveMouse' | 'wheel' | 'type' | 'releaseAll'>;
export type Record_ = { station: string; conditions: string[] };
export type TrainState = { records: Record_[]; manual: boolean; state: string; speed: number; at?: string; position: Pos };

/** What the open locomotive window shows: the schedule, the switch, and where the train is. */
export const TRAIN = `local P = game.get_player(A.player)
local e = P.opened
if P.opened_gui_type ~= defines.gui_type.entity or not e or not e.valid or e.type ~= 'locomotive' then return 'null' end
local t = e.train
local records = {}
for i, r in ipairs(t.get_schedule().get_records() or {}) do
  local c = {}
  for j, w in ipairs(r.wait_conditions or {}) do c[j] = w.type end
  records[i] = {station = r.station or '', conditions = c}
end
local state
for k, v in pairs(defines.train_state) do if v == t.state then state = k end end
return helpers.table_to_json{records = records, manual = t.manual_mode, state = state, speed = t.speed, position = e.position,
  at = t.station and t.station.backer_name or nil}`;
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []);
export async function readTrain(h: Pick<ScheduleHands, 'bridge' | 'name'>): Promise<TrainState | null> {
  const t = await query(h.bridge, TRAIN, { player: h.name });
  return t ? { ...t, records: list<Record_>(t.records).map((r) => ({ station: r.station, conditions: list<string>(r.conditions) })) } : null;
}
/** The stop names as the station list shows them: each once, by name. */
export const listed = (names: string[]): string[] => [...new Set(names)].sort((a, b) => a.localeCompare(b));
export const wanted = (load: string, unload: string): Record_[] => [{ station: load, conditions: ['full'] }, { station: unload, conditions: ['empty'] }];

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<{ held: boolean; value: T }> => {
  for (const end = Date.now() + ms; ; await sleep(60)) {
    const value = await read();
    if (ok(value) || Date.now() > end) return { held: ok(value), value };
  }
};

/** Opens the locomotive's window, runs, and always closes it and the map view it opened in. */
async function inWindow<T>(h: ScheduleHands, at: Pos, run: (train: () => Promise<TrainState>) => Promise<T>): Promise<T | Fail> {
  try {
    const g = await h.closeGui();
    if (!g.ok) return { ok: false, reason: g.reason };
    const m = await h.closeMap();
    if (!m.ok) return { ok: false, reason: m.reason };
    const me = await h.self();
    if (me.reach && Math.hypot(at.x - me.position.x, at.y - me.position.y) > me.reach.reach - 1) await h.walkTo(at, me.reach.reach - 2);
    const open = await h.openEntity({ name: 'locomotive', position: at });
    if (!open.ok) return { ok: false, reason: `the locomotive at ${at.x}, ${at.y}: ${open.reason}` };
    return await run(async () => (await until(() => readTrain(h), (t) => !!t, 1500)).value ?? refuse('the locomotive window closed'));
  } catch (e) {
    await h.releaseAll().catch(() => {});
    return { ok: false, reason: (e as Error).message };
  } finally {
    await h.closeGui().catch(() => {});
    await h.closeMap().catch(() => {});
  }
}

/** The schedule and state of the train of the locomotive at `locomotive`. */
export async function trainStatus(h: ScheduleHands, locomotive: Pos): Promise<({ ok: true } & TrainState) | Fail> {
  return inWindow(h, locomotive, async (train) => ({ ok: true as const, ...(await train()) }));
}

/** Sets the two stops and their wait conditions and switches the train to automatic. A schedule that is something else is cleared first. */
export async function setTrainSchedule(h: ScheduleHands, o: { locomotive: Pos; load: string; unload: string; /** Asked before a schedule that is there already is cleared, rewritten or set running: a reason refuses. */ allow?: (now: TrainState) => Promise<string | undefined> }): Promise<({ ok: true } & TrainState) | Fail> {
  if (!o.load || !o.unload || o.load === o.unload) return { ok: false, reason: 'give two different stop names: load and unload' };
  return inWindow(h, o.locomotive, async (train) => {
    const names = listed((await readStops(h.bridge, h.name)).map((s) => s.name));
    const missing = [o.load, o.unload].filter((n) => !names.includes(n));
    if (missing.length) refuse(`no train stop named ${missing.join(' or ')} here; there are: ${names.join(', ') || 'none'}`);
    const view = { guard: async () => { await train(); }, tree: async () => { const t = await readTree(h.bridge, h.window.pxPerPt); return t && trainTree(t); }, until, refuse };
    const plan = scheduleWindow(h, view, 'Next: call train with action status, then again');
    const becomes = async (ok: (t: TrainState) => boolean, what: string): Promise<TrainState> => {
      const got = await until(train, ok, 2000);
      return got.held ? got.value : refuse(`${what}; the schedule now: ${JSON.stringify(got.value.records)}`);
    };
    const want = wanted(o.load, o.unload);
    const same = (t: TrainState) => JSON.stringify(t.records) === JSON.stringify(want);
    let t = await train();
    if (t.records.length && (!same(t) || t.manual)) {
      const no = await o.allow?.(t);
      if (no) refuse(no);
    }
    if (!same(t)) {
      for (let n = t.records.length; n > 0; n--) {
        await plan.press({ stop: 0, part: 'remove' });
        t = await becomes((x) => x.records.length === n - 1, 'a stop was not removed');
      }
      for (let i = 0; i < want.length; i++) {
        const { station, conditions } = want[i]!;
        await plan.press({ part: 'station', stops: i });
        await plan.row('stations', names.indexOf(station), names.length);
        await becomes((x) => x.records[i]?.station === station, `the stop ${station} was not added`);
        await plan.press({ stop: i, part: 'add' });
        await plan.row('conditions', CONDITIONS[conditions[0] as 'full' | 'empty'], CONDITIONS.all);
        await becomes((x) => x.records[i]?.conditions.join() === conditions.join(), `the wait condition of ${station} was not set`);
      }
    }
    if ((await train()).manual) await plan.press('automatic');
    t = await becomes((x) => !x.manual && same(x), 'the train was not switched to automatic with that schedule');
    return { ok: true as const, ...t };
  });
}
