// A load launch_rocket sent up reaches platform_go, by the file beside the team board.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rocketTool } from '../../src/rocket-tool.ts';
import { goTool } from '../../src/go-tool.ts';
import { useNests } from '../../src/losses-nests.ts';

const bridge = { raw: async () => ({ ok: true, result: '5000' }) };
const launch = (async () => ({ ok: true, launched: true, on_board: { 'plastic-bar': 2000 }, platform: { location: 'nauvis' } })) as never;
const CALL = { x: 0, y: 0, target: 'Pelican', cargo: [{ item: 'plastic-bar', count: 2000 }], count: 0, dry_run: false, wait_seconds: 0 };

test('what one agent launched another one sees at its departure; a start false reads nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launches-'));
  const hands = (agent: string) => {
    const memory = { invalidate: () => {} };
    useNests(memory as never, { dir } as never, agent);
    return { bridge, looks: { changed: () => {}, memory } } as never;
  };
  await rocketTool(() => async () => undefined, launch).run(hands('a'), CALL);
  const got: { launched?: unknown }[] = [];
  const go = goTool(undefined, (async (_h: unknown, o: { launched?: unknown }) => { got.push(o); return { ok: true }; }) as never);
  await go.run(hands('b'), { stops: [], start: true });
  await go.run(hands('b'), { stops: [], start: false });
  assert.deepEqual(got.map((o) => o.launched), [[{ tick: 5000, platform: 'Pelican', over: 'nauvis', items: { 'plastic-bar': 2000 } }], undefined]);
  fs.rmSync(dir, { recursive: true });
});

test('a lift-off not seen to the end is noted too, with the planet of the platform from the list', async () => {
  const slow = (async () => ({ ok: false, launched: true, on_board: { pipe: 5 }, platforms: [{ name: 'Gull', location: 'fulgora' }, { name: 'Pelican', location: 'nauvis' }] })) as never;
  const h = { bridge, looks: { changed: () => {} } } as never;
  await rocketTool(() => async () => undefined, slow).run(h, CALL);
  const got: { launched?: unknown }[] = [];
  await goTool(undefined, (async (_h: unknown, o: { launched?: unknown }) => { got.push(o); return { ok: true }; }) as never).run(h, { stops: [], start: true });
  assert.deepEqual(got[0].launched, [{ tick: 5000, platform: 'Pelican', over: 'nauvis', items: { pipe: 5 } }]);
});

test('a start, and a ship seen elsewhere, are done with what was launched before; a look at the launch planet, a refusal and a later launch are not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launches-'));
  const memory = { invalidate: () => {} };
  useNests(memory as never, { dir } as never, 'a');
  const h = { bridge, looks: { changed: () => {}, memory } } as never;
  let answer: object = {};
  const got: ({ items: object }[] | undefined)[] = [];
  const go = goTool(undefined, (async (_h: unknown, o: { launched?: { items: object }[] }) => { got.push(o.launched); return answer; }) as never);
  const send = () => rocketTool(() => async () => undefined, launch).run(h, CALL);
  /** How many launches a start would still look for, after a call that ended so. */
  const left = async (result: object, input: object): Promise<number> => {
    answer = { platform: 'Pelican', ...result };
    await go.run(h, { stops: [], ...input });
    answer = { ok: false };
    await go.run(h, { stops: [], start: true });
    return got.at(-1)?.length ?? 0;
  };
  await send();
  assert.equal(await left({ ok: true, state: 'paused', at: 'nauvis', started: false }, { start: false }), 1);
  assert.equal(await left({ ok: false, state: 'waiting at station', at: 'nauvis', started: true }, { start: true }), 1);
  assert.equal(await left({ ok: true, state: 'waiting at station', at: 'nauvis', started: true }, { start: true, dry_run: true }), 1);
  assert.equal(await left({ ok: true, state: 'waiting at station', at: 'nauvis', started: true }, { start: true }), 1, 'done already, or no stops: the cargo was not looked for');
  assert.equal(await left({ ok: true, state: 'waiting at station', at: 'nauvis', started: true, cargo_checked: true }, { start: true }), 0);
  await send();
  assert.equal(await left({ ok: true, state: 'waiting at station', at: 'vulcanus' }, { dry_run: true }), 0);
  await send();
  assert.equal(await left({ ok: true, state: 'on the path' }, { dry_run: true }), 0);
  await send();
  assert.equal(await left({ ok: false }, { start: false }), 1, 'a ship not seen is not marked');
  fs.rmSync(dir, { recursive: true });
});
