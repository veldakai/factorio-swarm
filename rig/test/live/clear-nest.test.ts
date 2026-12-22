// Live: clear_nest destroys a nest of spawners and small worms by turret creep, comes home, picks the turrets up.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './fixture.ts';
import { clean, setup } from './nest-fixture.ts';
import { clearNest, type Nest } from '../../src/routines/clear-nest.ts';
import { readThreats } from '../../src/threats.ts';

const { p, rcon, truth } = await connect();
after(async () => { await p.releaseAll().catch(() => {}); await clean(truth).catch(() => {}); p.close(); rcon.close(); });

const left = () => truth(`return {P.surface.count_entities_filtered{position = P.position, radius = 160, force = 'enemy', type = {'unit-spawner', 'turret'}}, P.character and P.character.health or 0}`);
async function charted(at: { x: number; y: number }): Promise<Nest[]> {
  await new Promise((r) => setTimeout(r, 1500));
  return (await readThreats(p.bridge, p.name, { left_top: { x: at.x - 40, y: at.y - 40 }, right_bottom: { x: at.x + 40, y: at.y + 40 } })).nests;
}
async function run(spawners: number, worms: number, opts: { turrets?: number; ammo?: number; signal?: AbortSignal } = {}) {
  const at = await setup(truth, spawners, worms, opts.turrets, opts.ammo);
  const t0 = Date.now();
  const sampler = setInterval(() => { if (process.env.NEST_TRACE) void truth(`local c = P.character if not c then return 'dead' end local near = {} for _, e in ipairs(P.surface.find_entities_filtered{position = P.position, radius = 30, force = 'enemy'}) do near[#near+1] = e.name .. ':' .. math.floor(((e.position.x - P.position.x)^2 + (e.position.y - P.position.y)^2)^0.5) end return {math.floor(P.position.x), math.floor(P.position.y), math.floor(c.health), table.concat(near, ' ')}`).then((v) => console.log(((Date.now() - t0) / 1000).toFixed(1), 'truth', JSON.stringify(v))).catch(() => {}); }, 700);
  const r = await clearNest(p, { target: at, charted: await charted(at), maxSeconds: 240, ...(process.env.NEST_TRACE ? { note: (l: string) => console.log(((Date.now() - t0) / 1000).toFixed(1), l) } : {}), ...(opts.signal ? { signal: opts.signal } : {}) });
  clearInterval(sampler);
  const [nestsLeft, health] = await left();
  console.log(`run ${spawners}sp ${worms}w`, JSON.stringify({ ...r, seconds: Math.round((Date.now() - t0) / 1000), truthLeft: nestsLeft, truthHealth: health }));
  assert.equal(await truth(`return P.shooting_state.state == defines.shooting.not_shooting`), true);
  assert.equal(await truth(`return not P.cursor_stack.valid_for_read`), true);
  return { r, nestsLeft, health };
}
const only = process.env.NEST_CASES?.split(',');
const when = (name: string) => ({ timeout: 300_000, skip: only && !only.includes(name) });

test('clear_nest: 2 spawners and 3 small worms', when('small'), async () => {
  const { r, nestsLeft, health } = await run(2, 3);
  assert.equal(r.cleared, true, r.reason);
  assert.equal(nestsLeft, 0);
  assert.ok(health > 0);
  assert.ok(r.turrets_back >= 4, `turrets back ${r.turrets_back}`);
});
test('clear_nest: too few parts, nothing is done', when('few'), async () => {
  const { r, nestsLeft } = await run(2, 3, { turrets: 2, ammo: 20 });
  assert.equal(r.cleared, false);
  assert.match(r.reason, /gun-turret.*firearm-magazine/);
  assert.equal(nestsLeft, 5);
});
test('clear_nest: a nest that is too big is left alone', when('big'), async () => {
  for (const [spawners, worms] of [[3, 3], [2, 4]] as const) {
    const { r, nestsLeft, health } = await run(spawners, worms);
    assert.match(r.reason, /too big/);
    assert.deepEqual([nestsLeft, health], [spawners + worms, 250]);
  }
});
test('clear_nest: a stop in the middle leaves no key held', when('stop'), async () => {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error('chat')), 15_000);
  const { r } = await run(2, 3, { signal: stop.signal });
  clearTimeout(timer);
  assert.equal(r.cleared, false);
  assert.match(r.reason, /stopped/);
});
