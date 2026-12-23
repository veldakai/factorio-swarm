// Live: set_filter and limit_chest stopped by an alarm in the middle (agent/src/loop.ts callTool). Truth over RCON: the old filter and the old
// limit stand again, no window is open, and the inserter still moves items.
//   FSWARM_SOCK=runtime/clients/NAME/bridge.sock FSWARM_PLAYER=NAME FSWARM_RCON=127.0.0.1:PORT FSWARM_RCON_PASS=... FSWARM_LIVE=1 node --test agent/test/live/stop-undo.test.ts
import '../../../rig/src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from '../../../rig/test/live/fixture.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Cancelled } from '../../../rig/src/cancel.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools } from '../../src/tools.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const { p, rcon, truth } = await connect();
for (let i = 0; i < 3; i++) { try { await truth('return true'); break; } catch { await sleep(500); } } // the first RCON command on a fresh server can fail once
const hands = noBoardHands(Object.assign(p, { looks: new Looks(p) }) as any);
const tools = defaultTools();
const clear = () => truth(`for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 14, force = P.force, type = {'inserter', 'splitter', 'container', 'electric-energy-interface', 'electric-pole'}}) do e.destroy() end return 1`);
after(async () => { await p.releaseAll().catch(() => {}); await quality(false).catch(() => {}); await clear().catch(() => {}); p.close(); rcon.close(); setTimeout(() => process.exit(), 200).unref(); });

type Truth = { on: boolean; mode: string; items: string; out: string; item: string; open: number; moved: number; full: boolean; window: boolean };
let O = { x: 0, y: 0 };
/** A chest with coal and iron plates, a burner inserter that empties it into a second chest, a splitter; none has a filter or limit. */
async function build() {
  await arena(truth);
  await clear();
  O = await truth(`local s, x, y = P.surface, math.floor(P.position.x), math.floor(P.position.y)
    for _, e in ipairs(s.find_entities_filtered{area = {{x - 6, y - 5}, {x + 6, y + 5}}}) do if e.type ~= 'character' and e.type ~= 'resource' then e.destroy() end end
    local a = s.create_entity{name = 'iron-chest', position = {x + 2.5, y + 0.5}, force = P.force}
    local i = s.create_entity{name = 'burner-inserter', position = {x + 3.5, y + 0.5}, force = P.force, direction = defines.direction.west}
    s.create_entity{name = 'iron-chest', position = {x + 4.5, y + 0.5}, force = P.force}
    s.create_entity{name = 'splitter', position = {x - 3, y + 0.5}, force = P.force}
    a.insert{name = 'coal', count = 700} a.insert{name = 'iron-plate', count = 700}
    i.get_inventory(defines.inventory.fuel).insert{name = 'coal', count = 5}
    return {x = x, y = y}`);
  assert.ok((await p.until(() => p.nearby(8, { types: ['inserter', 'splitter', 'container'] }), (l) => l.length === 4, 5000)).held);
}
const REFS = () => `local s = P.surface local i = s.find_entity('burner-inserter', {${O.x + 3.5}, ${O.y + 0.5}}) local sp = s.find_entity('splitter', {${O.x - 3}, ${O.y + 0.5}})
  local a, b = s.find_entity('iron-chest', {${O.x + 2.5}, ${O.y + 0.5}}), s.find_entity('iron-chest', {${O.x + 4.5}, ${O.y + 0.5}}) local bar = b.get_inventory(1)`;
const real = (): Promise<Truth> => truth(`${REFS()} local l = {} for k = 1, 5 do local f = i.get_filter(k) if f then l[#l + 1] = f.name end end
  return {on = i.use_filters, mode = i.inserter_filter_mode, items = table.concat(l, ','), item = sp.splitter_filter and sp.splitter_filter.name or '', out = sp.splitter_output_priority,
    open = bar.get_bar() - 1, moved = b.get_item_count(), window = P.opened_gui_type ~= defines.gui_type.none}`);
const same = ({ on, mode, items, item, out, open, window }: Truth) => ({ on, mode, items: on ? items.split(',').sort().join(',') : '', item, out, open, window });
const at = (name: string) => ({ name, reason: '', ...({ 'burner-inserter': { x: O.x + 3.5, y: O.y + 0.5 }, splitter: { x: O.x - 3, y: O.y + 0.5 }, 'iron-chest': { x: O.x + 4.5, y: O.y + 0.5 } }[name]!) });
/** The items the inserter has moved since; it must go on, within a few swings. */
const moves = async () => { const n = (await real()).moved; assert.ok((await p.until(() => real(), (t) => t.moved > n, 6000, 200)).held, 'the inserter moves nothing: ' + JSON.stringify(await real())); };
/** With quality researched the selection window waits for its green check mark after a click on an item. */
const quality = async (on: boolean) => { const got = await truth(`local f = P.force f.technologies['quality-module'].researched = ${on} if ${on} then f.unlock_quality('uncommon') else f.lock_quality('uncommon') end return f.is_quality_unlocked('uncommon')`); assert.equal(got, on); await sleep(300); };
/** One call with the attack alarm raised ms after its start. */
async function alarmed(name: string, input: Record<string, unknown>, ms: number, exact = EXACT) {
  const before = same(await real()), t0 = Date.now();
  // The alarm is asked for every half second; FSWARM_EXACT=1 stops the call at the very moment instead, with the same reason.
  const ctl = new AbortController(), timer = exact ? setTimeout(() => ctl.abort(new Cancelled('alarm')), ms) : undefined;
  const c = await callTool(tools.get(name)!, hands, input, { limitMs: 60_000, signals: [ctl.signal], ...(exact ? {} : { defence: { alarm: async () => (Date.now() - t0 >= ms ? 'near' : undefined) } as never }) });
  clearTimeout(timer);
  const took = Date.now() - t0;
  await sleep(300);
  const t = same(await real());
  console.log(`# ${name} ${JSON.stringify(input.items ?? input.slots)} alarm at ${ms}: ${took} ms, heeded ${c.heeded}, ${JSON.stringify(c.result)} | ${JSON.stringify(t)}`);
  return { before, after: t, c, took };
}
const EXACT = process.env.FSWARM_EXACT === '1';
const times = (l: string) => (process.env.FSWARM_ALARMS ?? l).split(',').map(Number);

for (const [what, setup, name, input] of [
  ['an inserter without a filter', '', 'set_filter', () => ({ ...at('burner-inserter'), items: ['coal', 'iron-plate'], mode: 'whitelist', side: '' })],
  ['an inserter with a filter', `i.use_filters = true i.set_filter(1, 'coal')`, 'set_filter', () => ({ ...at('burner-inserter'), items: ['iron-plate', 'stone'], mode: 'blacklist', side: '' })],
  // Four of the five old items go out again: more than one search fits into the time of a stop, so what is missing is said.
  ['an inserter with five items', `i.use_filters = true for k, n in ipairs{'stone', 'wood', 'iron-ore', 'copper-ore', 'coal'} do i.set_filter(k, n) end`, 'set_filter', () => ({ ...at('burner-inserter'), items: ['iron-plate'], mode: 'whitelist', side: '' })],
  ['a splitter with a filter', `sp.splitter_filter = 'coal' sp.splitter_output_priority = 'right'`, 'set_filter', () => ({ ...at('splitter'), items: ['iron-plate'], mode: '', side: 'left' })],
  ['a splitter without one', '', 'set_filter', () => ({ ...at('splitter'), items: ['iron-plate'], mode: '', side: 'right' })],
  ['a chest with a limit', 'bar.set_bar(6)', 'limit_chest', () => ({ ...at('iron-chest'), slots: '9' })],
  ['a chest without a limit', '', 'limit_chest', () => ({ ...at('iron-chest'), slots: '9' })],
] as const) test(`${what}: stopped by an alarm it is as it was`, { timeout: 120_000 }, async () => {
  const wrong: string[] = [];
  const quick = name === 'limit_chest'; // done in about half a second, all its clicks between two questions for the alarm
  for (const ms of times(quick ? '260,320,380,440' : '400,900,1500')) {
    await build();
    if (setup) { await truth(`${REFS()} ${setup} return 1`); await sleep(300); }
    const r = await alarmed(name, input(), ms, quick || EXACT);
    // A stop that came after the last click finds the change made.
    if (!r.c.result.ok && JSON.stringify(r.after) !== JSON.stringify(r.before)) {
      const said = /not put back into the filter: ([a-z, -]+)/.exec(String(r.c.result.reason))?.[1].split(', ') ?? [], gone = r.before.items.split(',').filter((n) => !r.after.items.split(',').includes(n));
      if (what !== 'an inserter with five items' || !gone.length || said.sort().join() !== gone.join()) wrong.push(`${ms}: ${JSON.stringify(r.after)}`);
    }
    assert.equal(r.after.window, false);
    if (name === 'set_filter') await moves();
  }
  assert.deepEqual(wrong, []);
});

// Taking a filter away, stopped at every 20 ms between the first clicks and the end: always at the exact moment.
for (const on of [false, true]) for (const [what, setup, name, old] of [
  ['a whitelist of one item', `i.use_filters = true i.inserter_filter_mode = 'whitelist' i.set_filter(1, 'coal')`, 'burner-inserter', ['coal']],
  ['a whitelist of two items', `i.use_filters = true i.inserter_filter_mode = 'whitelist' i.set_filter(1, 'coal') i.set_filter(2, 'iron-plate')`, 'burner-inserter', ['coal', 'iron-plate']],
  ['a blacklist of one item', `i.use_filters = true i.inserter_filter_mode = 'blacklist' i.set_filter(1, 'coal')`, 'burner-inserter', ['coal']],
  ['a splitter', `sp.splitter_filter = 'coal' sp.splitter_output_priority = 'right'`, 'splitter', ['coal']],
] as const) test(`clearing ${what}, quality ${on ? 'on' : 'off'}: stopped by an alarm the old filter is back or the reason names what is not`, { timeout: 240_000 }, async () => {
  await quality(on);
  const wrong: string[] = [], ends = { cleared: 0, back: 0, partly: 0 };
  let longest = 0;
  for (const ms of times('200,220,240,260,280,300,320,340,360,380,400,420,440,460')) {
    await build();
    await truth(`${REFS()} ${setup} return 1`); await sleep(300);
    const r = await alarmed('set_filter', { ...at(name), items: [], mode: '', side: '' }, ms, true);
    longest = Math.max(longest, r.took - ms);
    const { ok, reason = '' } = r.c.result as { ok: boolean; reason?: string };
    const said = /not put back into the filter: ([a-z, -]+)/.exec(reason)?.[1].split(', ') ?? [];
    const has = name === 'splitter' ? [r.after.item] : r.after.items.split(','), gone = old.filter((n) => !has.includes(n));
    const whole = JSON.stringify(r.after) === JSON.stringify(r.before);
    if (ok) { ends.cleared++; if (r.after.on || r.after.item) wrong.push(`${ms}: said cleared, ${JSON.stringify(r.after)}`); }
    else if (whole && !said.length && !/could not be read/.test(reason)) ends.back++;
    else if (old.length > 1 && r.after.on && r.after.mode === r.before.mode && gone.length && [...said].sort().join() === gone.join()) ends.partly++;
    else wrong.push(`${ms}: ${reason} | ${JSON.stringify(r.after)}`);
    assert.equal(r.after.window, false);
    if (!wrong.length) await moves();
  }
  console.log(`# clearing ${what}, quality ${on ? 'on' : 'off'}: ${JSON.stringify(ends)}, wrong ${wrong.length}, at most ${longest} ms from the alarm to the answer`);
  await quality(false);
  assert.deepEqual(wrong, []);
});
