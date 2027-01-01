// The queue's head lacks a pack the labs' network holds none of while a later entry can run: the fact is given as one job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LAND_MS, researchDuty, SAY_AGAIN_MS, SLOW_MS, type DutyOptions } from '../../src/research-duty.ts';
import { CHANGE_MS } from '../../src/research-order.ts';
import type { Tech } from '../../../rig/src/research.ts';

const RED = 'automation-science-pack', MIL = 'military-science-pack', AGRI = 'agricultural-science-pack';
const tech = (name: string, ...packs: string[]): Tech => ({ name, units: 1000, seconds: 30, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const topics = [tech('rocket-turret', RED, AGRI), tech('physical-projectile-damage-7', RED, MIL), tech('mining-productivity-3', RED)];
const queue = topics.map((t) => t.name);

function game(net: Record<string, number> | ((t: number) => Record<string, number> | null), moves = 0, record?: any) {
  let t = 0, progress = 0.3;
  const jobs: string[] = [], at: number[] = [], reads: number[] = [];
  const duty = researchDuty({
    now: () => t, glance: async () => ({ name: 'rocket-turret', progress }),
    view: async () => ({ current: { name: 'rocket-turret', progress }, queue, researched: [], by_action: [], available: topics }),
    goals: async () => [], packs: async () => [RED], rates: async () => undefined, labs: async () => 29,
    arrived: async () => { reads.push(t); return typeof net === 'function' ? net(t) : net; },
    ...(record ? { record: (async (f: (r: any) => unknown) => f(record)) as DutyOptions['record'] } : {}),
  });
  const run = async (turns = 40) => {
    for (let i = 0; i < turns; i++, t += SLOW_MS / 2, progress += moves) {
      const text = await duty.job();
      if (text) { jobs.push(text); at.push(t); }
    }
    return jobs;
  };
  return { run, at, reads };
}

test('the head lacks a pack and a later entry can run: one job, not repeated', async () => {
  const jobs = await game({ [RED]: 100, [MIL]: 510, [AGRI]: 0 }).run();
  assert.deepEqual(jobs, ['JOB (research), when your hands are free: queue head rocket-turret lacks agricultural-science-pack (0 in store); physical-projectile-damage-7 and mining-productivity-3 can run: put them first, in ONE start_research call with first: true.']);
});

test('nothing in the queue can run: no job', async () => {
  assert.deepEqual(await game({ [RED]: 0, [MIL]: 0, [AGRI]: 0 }).run(), []);
});

test('the head runs: no job', async () => {
  assert.deepEqual(await game({ [RED]: 100, [MIL]: 510, [AGRI]: 0 }, 0.01).run(), []);
});

const blocked = { [RED]: 100, [MIL]: 510, [AGRI]: 0 };

test('no job within CHANGE_MS of a switch', async () => {
  const g = game(blocked, 0, { at: 0 });
  assert.equal((await g.run()).length, 1);
  assert.ok(g.at[0]! >= CHANGE_MS && g.at[0]! <= CHANGE_MS + SLOW_MS, String(g.at[0]));
});

test('a pack a lab holds is not missing', async () => {
  const labs = (p: string) => ({ labs: { '0,0': { tick: 0, items: { [p]: 1 } } } });
  assert.deepEqual(await game(blocked, 0, labs(AGRI)).run(), []);
  // and it counts for a later entry: the network reads 0 of a belt-fed pack
  const [job] = await game({ [RED]: 100, [MIL]: 0, [AGRI]: 0 }, 0, labs(MIL)).run();
  assert.match(job!, /physical-projectile-damage-7 and mining-productivity-3 can run/);
});

test('a read that got nothing waits LAND_MS', async () => {
  const g = game(() => null);
  assert.deepEqual(await g.run(), []);
  assert.ok(g.reads.length > 1);
  for (let i = 1; i < g.reads.length; i++) assert.ok(g.reads[i]! - g.reads[i - 1]! >= LAND_MS, g.reads.join());
});

test('a count going between 0 and 1 gives the job no second time', async () => {
  let n = 0;
  assert.equal((await game(() => ({ ...blocked, [AGRI]: n++ % 2 })).run(200)).length, 1);
  n = 0; // a later entry's pack flickers: each of the two facts is given once
  assert.equal((await game(() => ({ ...blocked, [MIL]: n++ % 2 })).run(200)).length, 2);
});

test('the same fact after SAY_AGAIN_MS unseen is given again', async () => {
  const gap = (ms: number) => game((t) => ({ ...blocked, [AGRI]: t > 2 * LAND_MS && t < 2 * LAND_MS + ms ? 5 : 0 })).run(240);
  assert.equal((await gap(SAY_AGAIN_MS / 2)).length, 1);
  assert.equal((await gap(SAY_AGAIN_MS + 2 * LAND_MS)).length, 2);
});
