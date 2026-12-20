// Live: hand-crafting an inserter (a circuit, a gear and a plate) works from raw plates, and a failure says why.
// The fixture sets the research state of 'electronics' (which unlocks the inserter) and gives plates by RCON; it restores the state at the end.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, arena } from './fixture.ts';

let ctx: Awaited<ReturnType<typeof connect>>;
let p: Awaited<ReturnType<typeof connect>>['p'];
let truth: Awaited<ReturnType<typeof connect>>['truth'];
let was: { researched: boolean; inserter: boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const give = async (iron: number, copper: number) => {
  await arena(truth);
  await truth(`if ${iron} > 0 then P.insert{name = 'iron-plate', count = ${iron}} end if ${copper} > 0 then P.insert{name = 'copper-plate', count = ${copper}} end return 1`);
  await sleep(600); // the client sees the fixture a moment later
};
const research = (on: boolean) => truth(`local t = P.force.technologies['electronics'] t.researched = ${on} for _, n in ipairs{'inserter', 'copper-cable', 'electronic-circuit'} do P.force.recipes[n].enabled = ${on} end return 1`);

before(async () => {
  ctx = await connect();
  ({ p, truth } = ctx);
  for (let i = 0; i < 4; i++) { try { await truth('return 1'); break; } catch { await sleep(1000); } } // the first RCON command on a fresh server may need repeating
  was = await truth("return {researched = P.force.technologies['electronics'].researched, inserter = P.force.recipes['inserter'].enabled}");
});
after(async () => {
  await research(was.researched && was.inserter);
  await arena(truth);
  p.close(); ctx.rcon.close();
});

test('3 inserters from 20 iron and 20 copper plates: the bag ends with 3 inserters', async () => {
  await research(true);
  await give(20, 20);
  const t0 = Date.now();
  const r = await p.craft('inserter', 3);
  assert.equal(r.ok, true, JSON.stringify(r));
  let n = 0;
  for (let i = 0; i < 60 && n < 3; i++) { n = await truth("return P.get_item_count('inserter')"); if (n < 3) await sleep(500); }
  console.log(`craft inserter x3: queued and finished in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  assert.equal(n, 3);
  assert.equal(await truth("return P.get_item_count('burner-inserter')"), 0); // the first search result is not what was crafted
});

test('without the research the answer names the technology', async () => {
  await research(false);
  await give(20, 20);
  const r = await p.craft('inserter', 3) as any;
  assert.equal(r.ok, false);
  assert.equal(r.why, 'inserter is not available yet: it needs the technology electronics researched');
  assert.equal(await truth("return P.get_item_count('inserter')"), 0);
  await research(true);
});

test('with 1 copper plate the answer names the shortfall counting the circuits', async () => {
  await research(true);
  await give(20, 1);
  const r = await p.craft('inserter', 3) as any;
  assert.equal(r.ok, false);
  assert.match(r.why, /^missing for 3 inserter: 4 copper plate \(have 1, need 5 counting the electronic circuit/);
  assert.equal(await truth("return P.crafting_queue_size"), 0);
});

test('a wood shortage for a small electric pole is named', async () => {
  await research(true);
  await give(5, 10);
  const r = await p.craft('small-electric-pole', 1) as any;
  assert.equal(r.ok, false);
  assert.equal(r.why, 'missing for 1 small electric pole: 1 wood (have 0, need 1)');
});
