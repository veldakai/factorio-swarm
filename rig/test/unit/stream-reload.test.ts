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

test('a new engine against an OBS that already matches the windows: the requests it sends', async () => {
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
      case 'GetInputPropertiesListPropertyItems': return { propertyItems: [12, 13].map((v) => ({ itemName: '[Factorio] Factorio: Space Age', itemValue: v })) };
      case 'GetSourceScreenshot': throw { code: 702, comment: 'no picture in the test' };
      default: return base(t, d);
    }
  });
  const make = () => new StreamEngine({
    layoutPath, connect: () => ObsWs.connect({ url: obs.url }, 2000),
    clients: async () => [{ agent: 'mira', running: true, profile: 'watch', window: 12 }, { agent: 'kit', running: true, profile: 'watch', window: 13 }],
    ps: async () => '', play: () => ({ agents: ['mira', 'kit'], alive: true, session: { owners: ['wellczech'], paused: false, startedAt: new Date().toISOString(), agents: ['mira', 'kit'].map((name) => ({ name, state: 'running' })) } as any }),
    goal: () => 'Mine iron', control: 'http://127.0.0.1:4470', tickMs: 50, settleMs: 0,
  });
  try {
    const first = make(); first.start(); // the old supervisor's engine builds the scenes
    await until('scenes built', () => m.scenes.get('Overview')?.some((x) => x.source === 'feed:mira@12' && x.enabled && x.w > 0) ?? false);
    await new Promise((r) => setTimeout(r, 400));
    first.stop(); // the reload stops the control server and its engine
    const feeds = () => JSON.stringify([...m.inputs].filter(([n]) => !n.startsWith('swarm-overlay-')));
    const feedsBefore = feeds();
    const scenesBefore = JSON.stringify([...m.scenes]);
    obs.requests.length = 0;
    const second = make(); second.start(); // the new supervisor
    await new Promise((r) => setTimeout(r, 1200));
    second.stop();
    const sent = obs.requests.filter((r) => !/^Get/.test(r.type));
    const kinds = [...new Set(obs.requests.map((r) => r.type))].sort();
    assert.ok(obs.requests.length > 0, 'the engine did look at OBS (the layout load runs a forced tick)');
    // Measured: one write per overlay page. The new engine has a new cache-busting stamp, so it points the overlay browser sources at new
    // URLs (the pages reload). It creates, removes or re-points no feed input and changes no scene.
    assert.deepEqual(sent.map((r) => [r.type, r.data.inputName, /^http:\/\/127\.0\.0\.1:4470\/overlay\?scene=\w+&v=\w+$/.test(r.data.inputSettings.url)]), ['Overview', 'Focus', 'Grid', 'Board', 'Code'].map((s) => ['SetInputSettings', 'swarm-overlay-' + s, true]), 'writes sent: ' + JSON.stringify(sent));
    assert.deepEqual(kinds.filter((k) => !/^Get/.test(k)), ['SetInputSettings']);
    assert.ok(!kinds.some((k) => /^(Create|Remove)/.test(k)), 'request types: ' + kinds.join(', '));
    assert.equal(feeds(), feedsBefore, 'no feed input or helper input created, removed or re-pointed');
    assert.equal(JSON.stringify([...m.scenes]), scenesBefore, 'scenes unchanged');
  } finally { await obs.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
