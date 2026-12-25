// A reload of a play session starts a new stream engine against an OBS that already shows the windows. Measured here with the
// fakes of the stream tests: which requests the second engine sends (docs/play.md, Reload). The real list is asserted, not a wish.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObsWs } from '../../src/stream/obsws.ts';
import { StreamEngine } from '../../src/stream/engine.ts';
import { fakeObs } from './fake-obs.ts';
import { sceneModel } from './fake-scenes.ts';

const until = async (what: string, f: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timed out: ' + what); };

/** A fake OBS that keeps its scenes, and engines on it one after the other. wins: the game window of each agent. */
async function rig() {
  const wins: Record<string, number> = { mira: 12, kit: 13 };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-reload-'));
  const layoutPath = path.join(dir, 'layout.json');
  const m = sceneModel();
  const base = m.handler;
  const obs = await fakeObs((t, d) => {
    switch (t) {
      case 'GetVersion': return { obsVersion: '32.1.2' };
      case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080, fpsNumerator: 30, fpsDenominator: 1 };
      case 'GetProfileList': return { currentProfileName: 'Factorio Swarm', profiles: ['Factorio Swarm'] };
      case 'GetSceneCollectionList': return { currentSceneCollectionName: 'Factorio Swarm', sceneCollections: ['Factorio Swarm'] };
      case 'GetStreamStatus': case 'GetRecordStatus': case 'GetVirtualCamStatus': return { outputActive: false };
      case 'GetReplayBufferStatus': throw { code: 604, comment: 'not available' };
      case 'GetCurrentProgramScene': return { currentProgramSceneName: 'Starting soon' };
      case 'SetCurrentProgramScene': return {};
      case 'GetInputPropertiesListPropertyItems': return { propertyItems: Object.values(wins).map((v) => ({ itemName: '[Factorio] Factorio: Space Age', itemValue: v })) };
      case 'GetSourceScreenshot': throw { code: 702, comment: 'no picture in the test' };
      default: return base(t, d);
    }
  });
  // The waiting time of a new window is the one of the real server, except for the engine that builds the scenes: with 0 a start that makes every capture again looks fine.
  const make = (more: { settleMs?: number } = {}) => new StreamEngine({
    layoutPath, connect: () => ObsWs.connect({ url: obs.url }, 2000),
    clients: async () => Object.entries(wins).map(([agent, window]) => ({ agent, running: true, profile: 'watch', window })),
    ps: async () => '', play: () => ({ agents: ['mira', 'kit'], alive: true, session: { owners: ['wellczech'], paused: false, startedAt: new Date().toISOString(), agents: ['mira', 'kit'].map((name) => ({ name, state: 'running' })) } as any }),
    goal: () => 'Mine iron', control: 'http://127.0.0.1:4470', tickMs: 50, ...more,
  });
  const first = make({ settleMs: 0 }); first.start(); // the old supervisor's engine builds the scenes
  await until('scenes built', () => m.scenes.get('Overview')?.some((x) => x.source === 'feed:mira@12' && x.enabled && x.w > 0) ?? false);
  assert.ok((await first.run({ cmd: 'rebind', arg: 'kit' })).ok); // a capture that was replaced once: its name carries a generation
  await until('replaced', () => m.inputs.has('feed:kit@13.1') && !m.inputs.has('feed:kit@13'));
  await new Promise((r) => setTimeout(r, 400));
  await first.stop(); // the reload stops the control server and its engine
  return { m, obs, wins, make, close: async () => { await obs.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a new engine against an OBS that already matches the windows: the requests it sends', async () => {
  const { m, obs, make, close } = await rig();
  try {
    const feeds = () => JSON.stringify([...m.inputs].filter(([n]) => !n.startsWith('swarm-overlay-') && n !== 'swarm-board'));
    const feedsBefore = feeds();
    const scenesBefore = JSON.stringify([...m.scenes]);
    obs.requests.length = 0;
    const second = make(); second.start(); // the new supervisor
    await new Promise((r) => setTimeout(r, 1200));
    const feedStates = second.state().feeds.filter((f) => f.kind === 'agent').map((f) => [f.name, f.window, f.state]);
    await second.stop();
    assert.deepEqual(feedStates, [['mira', 12, 'live'], ['kit', 13, 'live']], 'no placeholder card over a game that is there');
    const sent = obs.requests.filter((r) => !/^Get/.test(r.type));
    const kinds = [...new Set(obs.requests.map((r) => r.type))].sort();
    assert.ok(obs.requests.length > 0, 'the engine did look at OBS (the layout load runs a forced tick)');
    // Measured: one write per overlay page and one for the board page. The new engine has a new cache-busting stamp, so it points the overlay browser sources at new
    // URLs (the pages reload). It creates, removes or re-points no feed input and changes no scene.
    assert.deepEqual(sent.map((r) => [r.type, r.data.inputName, /^http:\/\/127\.0\.0\.1:4470\/(?:overlay\?scene=\w+&|board\?)v=\w+$/.test(r.data.inputSettings.url)]), [...['Overview', 'Focus', 'Grid', 'Board', 'Code'].map((s) => 'swarm-overlay-' + s), 'swarm-board'].map((n) => ['SetInputSettings', n, true]), 'writes sent: ' + JSON.stringify(sent));
    assert.deepEqual(kinds.filter((k) => !/^Get/.test(k)), ['SetInputSettings']);
    assert.ok(!kinds.some((k) => /^(Create|Remove)/.test(k)), 'request types: ' + kinds.join(', '));
    assert.equal(feeds(), feedsBefore, 'no feed input or helper input created, removed or re-pointed');
    assert.equal(JSON.stringify([...m.scenes]), scenesBefore, 'scenes unchanged');
  } finally { await close(); }
});

test('a new engine against an OBS that holds a window that is gone: that capture goes, the new window waits its time, the other game is not touched', async () => {
  const { m, obs, wins, make, close } = await rig();
  try {
    wins.mira = 14; // the client was restarted while no server ran
    obs.requests.length = 0;
    const second = make(); second.start();
    await until('the old capture is gone', () => !m.inputs.has('feed:mira@12'));
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(m.inputs.has('feed:mira@14'), false, 'a window nobody captured before still waits');
    await until('the new window', () => m.scenes.get('Overview')!.some((x) => x.source === 'feed:mira@14' && x.enabled), 5000);
    await second.stop();
    const touched = obs.requests.filter((r) => /^(CreateInput|RemoveInput)$/.test(r.type)).map((r) => [r.type, r.data.inputName]);
    assert.deepEqual(touched, [['RemoveInput', 'feed:mira@12'], ['CreateInput', 'feed:mira@14']]);
  } finally { await close(); }
});
