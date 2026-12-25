import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_LAYOUT, feedsOf } from '../../src/stream/layout.ts';
import { ObsWs } from '../../src/stream/obsws.ts';
import { ALLOWED_KINDS, FORBIDDEN_KINDS, audioSources, badValue, requestProblem } from '../../src/stream/guard.ts';
import { desiredState, planFor } from '../../src/stream/plan.ts';
import { crashReportsSince } from '../../src/stream/crashes.ts';
import { fakeObs } from './fake-obs.ts';

const env = (layout = DEFAULT_LAYOUT, agents = ['mira', 'kit']) => ({ layout, feeds: feedsOf(layout, agents), canvas: { w: 1920, h: 1080 }, windows: { owner: 11, mira: 12, kit: 13 }, control: 'http://127.0.0.1:4470', titleCrop: 0.04, audio: ['swarm-mic'] });

test('the payloads that crashed OBS are refused: an empty application, and the application list of the audio capture source', () => {
  assert.match(requestProblem('SetInputSettings', { inputName: 'x', inputSettings: { application: '' } })!, /bundle id/);
  assert.match(requestProblem('CreateInput', { sceneName: 'Overview', inputName: 'x', inputKind: 'sck_audio_capture', inputSettings: {} })!, /not allowed/);
  assert.match(requestProblem('GetInputPropertiesListPropertyItems', { inputName: 'x', propertyName: 'application' })!, /only the window list/);
  assert.equal(requestProblem('GetInputPropertiesListPropertyItems', { inputName: 'feed:owner', propertyName: 'window' }), undefined);
});

test('no null, undefined, NaN or infinity anywhere in a payload; strings are non-empty; unknown requests need the developer flag', () => {
  for (const bad of [null, undefined, NaN, Infinity]) assert.ok(badValue({ a: { b: [1, bad] } }));
  assert.equal(badValue({ a: { b: [1, 'x'] }, c: false }), undefined);
  assert.match(requestProblem('SetInputMute', { inputName: '', inputMuted: true })!, /inputName/);
  assert.match(requestProblem('SetInputVolume', { inputName: 'a', inputVolumeMul: NaN })!, /not a finite/);
  assert.match(requestProblem('Whatever', {})!, /not a request this tool has tested/);
  assert.equal(requestProblem('Whatever', {}, { experimental: true }), undefined);
  assert.match(requestProblem('Whatever', { a: null }, { experimental: true })!, /null/);
});

test('display capture, desktop sound and output audio can never be created or set', () => {
  for (const kind of ['display_capture', 'window_capture', 'coreaudio_output_capture', 'sck_audio_capture', 'invented']) assert.match(requestProblem('CreateInput', { sceneName: 's', inputName: 'n', inputKind: kind, inputSettings: {} })!, /not allowed/);
  assert.match(requestProblem('CreateInput', { sceneName: 's', inputName: 'n', inputKind: 'screen_capture', inputSettings: { type: 0, window: 1 } })!, /capture type must be 1/);
  assert.match(requestProblem('SetInputSettings', { inputName: 'n', inputSettings: { type: 2 } })!, /capture type/);
  assert.equal(requestProblem('CreateInput', { sceneName: 's', inputName: 'n', inputKind: 'screen_capture', inputSettings: { type: 1, window: 5, show_cursor: false } }), undefined);
  assert.match(requestProblem('SetProfileParameter', { parameterCategory: 'Audio', parameterName: 'DesktopDevice1', parameterValue: 'default' })!, /only the global desktop/);
});

test('no camera, video capture device, display or desktop sound kind can be created', () => {
  for (const kind of FORBIDDEN_KINDS) assert.match(requestProblem('CreateInput', { sceneName: 's', inputName: 'n', inputKind: kind, inputSettings: {} })!, /not allowed/, kind);
  assert.ok(FORBIDDEN_KINDS.includes('macos-avcapture'));
});

test('whatever the layout, every request of the plan passes the guard and creates only whitelisted kinds', () => {
  const layouts = [DEFAULT_LAYOUT, { ...DEFAULT_LAYOUT, owner: { ...DEFAULT_LAYOUT.owner, enabled: false } }, { ...DEFAULT_LAYOUT, scenes: ['Overview'] }];
  for (const l of layouts) {
    const d = desiredState(env(l as any));
    for (const i of d.inputs.filter((x) => x.kind)) assert.ok((ALLOWED_KINDS as readonly string[]).includes(i.kind), i.kind);
    const p = planFor({ scenes: {}, inputs: {} }, d);
    for (const q of [...p.prepare, ...p.commit]) assert.equal(requestProblem(q.requestType, q.requestData), undefined, q.requestType);
  }
});

test('the owner game sound rides on his window capture: heard in every scene but the two cards, parked off canvas where his tile is hidden; no extra audio source', () => {
  const d = desiredState(env({ ...DEFAULT_LAYOUT, focus: 'mira', strip: false } as any));
  assert.ok(!d.inputs.some((i) => /audio/.test(i.kind)), 'one audio path per feed: no separate audio source');
  const has = (scene: string) => d.scenes.find((s) => s.name === scene)!.items.find((x) => x.source === 'feed:owner@11');
  for (const sc of ['Overview', 'Focus', 'Grid', 'Board']) assert.ok(has(sc) && has(sc)!.rect, sc + ' has his game enabled');
  assert.ok(has('Focus')!.rect!.x >= 1920, 'Focus on an agent without a strip: parked outside the canvas');
  assert.ok(has('Board')!.rect!.x >= 1920);
  assert.ok(!has('Starting soon') && !has('Be right back'), 'silent on the cards');
  const p = planFor({ scenes: {}, inputs: {} }, d);
  const i = p.prepare.findIndex((r) => r.requestType === 'CreateInput' && r.requestData!.inputName === 'feed:owner@11');
  assert.deepEqual(p.prepare[i + 1], { requestType: 'SetInputAudioMonitorType', requestData: { inputName: 'feed:owner@11', monitorType: 'OBS_MONITORING_TYPE_NONE' } });
});

test('an earlier swarm-desktop (output audio) is removed by the plan', () => {
  const d = desiredState(env());
  const scenes = Object.fromEntries(d.scenes.map((s) => [s.name, s.items.map((it, index) => ({ id: index + 1, source: it.source, enabled: true, index, x: 0, y: 0, w: 0, h: 0, boundsType: '', alignment: 0, cropTop: 0, cropBottom: 0, srcH: 0 }))]));
  const inputs = { ...Object.fromEntries(d.inputs.filter((i) => i.kind).map((i) => [i.name, { kind: i.kind, settings: i.settings }])), 'swarm-desktop': { kind: 'coreaudio_output_capture', settings: {} } };
  assert.ok(planFor({ scenes, inputs }, d).commit.some((r) => r.requestType === 'RemoveInput' && r.requestData!.inputName === 'swarm-desktop'));
});

test('stream check lists audio sources with kind and flags anything global', () => {
  const l = audioSources([{ name: 'swarm-mic', kind: 'coreaudio_input_capture' }, { name: 'bad', kind: 'sck_audio_capture', settings: { type: 0 } }, { name: 'one', kind: 'sck_audio_capture', settings: { type: 1, application: 'com.x' } }, { name: 'out', kind: 'coreaudio_output_capture' }, { name: 'disp', kind: 'display_capture' }, { name: 'page', kind: 'browser_source' }]);
  assert.deepEqual(l.map((x) => [x.name, x.global]), [['swarm-mic', false], ['bad', true], ['one', false], ['out', true], ['disp', true]]);
});

test('ObsWs refuses to send a bad request: nothing reaches OBS, in a request or in a batch; batch execution types follow the protocol', async () => {
  const obs = await fakeObs(() => ({}));
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    await assert.rejects(c.request('CreateInput', { sceneName: 's', inputName: 'n', inputKind: 'display_capture', inputSettings: {} }), /refused to send CreateInput/);
    await assert.rejects(c.batch([{ requestType: 'SetInputMute', requestData: { inputName: 'a', inputMuted: true } }, { requestType: 'SetInputSettings', requestData: { inputName: 'a', inputSettings: { application: '' } } }]), /refused to send SetInputSettings in a batch/);
    assert.equal(obs.requests.length, 0);
    c.experimental = true;
    await c.request('SomethingNew', { a: 1 });
    assert.equal(obs.requests.length, 1);
    c.close();
  } finally { await obs.close(); }
});

test('crash reports newer than a time are listed, only OBS ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
  try {
    fs.writeFileSync(path.join(dir, 'OBS-old.ips'), 'x'); fs.utimesSync(path.join(dir, 'OBS-old.ips'), 1000, 1000);
    fs.writeFileSync(path.join(dir, 'OBS-new.ips'), 'x'); fs.writeFileSync(path.join(dir, 'Other-new.ips'), 'x');
    assert.deepEqual(crashReportsSince(Date.now() - 60_000, dir), ['OBS-new.ips']);
    assert.deepEqual(crashReportsSince(0, path.join(dir, 'missing')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
