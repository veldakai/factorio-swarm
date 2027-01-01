// The queue's head lacks a pack the labs' network holds none of while a later entry can run: the fact is given as one job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { researchDuty, SLOW_MS } from '../../src/research-duty.ts';
import type { Tech } from '../../../rig/src/research.ts';

const RED = 'automation-science-pack', MIL = 'military-science-pack', AGRI = 'agricultural-science-pack';
const tech = (name: string, ...packs: string[]): Tech => ({ name, units: 1000, seconds: 30, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const topics = [tech('rocket-turret', RED, AGRI), tech('physical-projectile-damage-7', RED, MIL), tech('mining-productivity-3', RED)];
const queue = topics.map((t) => t.name);

function game(net: Record<string, number>, moves = 0) {
  let t = 0, progress = 0.3;
  const jobs: string[] = [];
  const duty = researchDuty({
    now: () => t, glance: async () => ({ name: 'rocket-turret', progress }),
    view: async () => ({ current: { name: 'rocket-turret', progress }, queue, researched: [], by_action: [], available: topics }),
    goals: async () => [], packs: async () => [RED], rates: async () => undefined, labs: async () => 29,
    arrived: async () => net,
  });
  const run = async () => {
    for (let i = 0; i < 40; i++, t += SLOW_MS / 2, progress += moves) {
      const text = await duty.job();
      if (text) jobs.push(text);
    }
    return jobs;
  };
  return { run };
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
