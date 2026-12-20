import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObsWs } from '../../src/stream/obsws.ts';
import { PROFILE, removeGlobalAudio, copyAudio, copyProfile, ensureProfile, profileComplete, parseAudioDefs, setResolution, outputsActive } from '../../src/stream/setup.ts';
import { fakeObs } from './fake-obs.ts';

const collection = {
  AuxAudioDevice1: { name: 'Mic/Aux', id: 'coreaudio_input_capture', settings: { device_id: 'USB Mic' }, volume: 0.8, muted: false, monitoring_type: 2, sync: 20_000_000, balance: 0.5,
    filters: [{ name: 'Gain', id: 'gain_filter', versioned_id: 'gain_filter', settings: { db: 3 }, enabled: true }, { name: 'Noise Suppression', id: 'noise_suppress_filter', versioned_id: 'noise_suppress_filter_v2', settings: { method: 'rnnoise' }, enabled: true }, { name: 'Gate', id: 'noise_gate_filter', versioned_id: 'noise_gate_filter', settings: {}, enabled: false }] },
  DesktopAudioDevice1: { name: 'Desktop Audio', id: 'coreaudio_output_capture', settings: { device_id: 'loop' }, volume: 1, muted: false, monitoring_type: 0, sync: 0 },
};

test('audio definitions: device, volume, monitoring, sync and every filter in order, with the versioned filter kind', () => {
  const [mic, ...rest] = parseAudioDefs(collection);
  assert.equal(mic.role, 'mic'); assert.equal(mic.monitoring, 2); assert.equal(mic.sync, 20_000_000);
  assert.deepEqual(mic.filters.map((f) => [f.name, f.kind, f.enabled]), [['Gain', 'gain_filter', true], ['Noise Suppression', 'noise_suppress_filter_v2', true], ['Gate', 'noise_gate_filter', false]]);
  assert.deepEqual(rest, [], 'the owner\'s Desktop Audio is never copied');
  assert.deepEqual(parseAudioDefs({}), []);
});

test('copyAudio makes the inputs with filters, volume, monitoring and sync, and never starts or stops an output', async () => {
  const obs = await fakeObs((t) => {
    if (t === 'GetInputList') return { inputs: [] };
    if (t === 'GetSceneList') return { scenes: [{ sceneName: 'Overview' }] };
    if (t === 'GetSourceFilterList') return { filters: [] };
    if (/Status$/.test(t)) { if (t === 'GetReplayBufferStatus') throw { code: 604, comment: 'Replay buffer is not available.' }; return { outputActive: false }; }
    return {};
  });
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    const lines = await copyAudio(c, parseAudioDefs(collection), 'Overview');
    assert.match(lines[0], /swarm-mic: coreaudio_input_capture, volume 0.8, 3 filter/);
    const kinds = obs.requests.map((r) => r.type);
    assert.deepEqual(kinds.filter((k) => k === 'CreateSourceFilter').length, 3);
    assert.ok(obs.requests.some((r) => r.type === 'SetInputAudioMonitorType' && r.data.monitorType === 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT'));
    assert.ok(obs.requests.some((r) => r.type === 'SetInputAudioSyncOffset' && r.data.inputAudioSyncOffset === 20));
    assert.ok(obs.requests.some((r) => r.type === 'SetSourceFilterEnabled' && r.data.filterName === 'Gate' && r.data.filterEnabled === false));
    assert.ok(kinds.every((k) => !/^(Start|Stop|Toggle)/.test(k) && !/StreamServiceSettings|SetProfileParameter/.test(k)), 'no output or service request was sent');
    c.close();
  } finally { await obs.close(); }
});

test('with an output live nothing is changed: audio and resolution refuse', async () => {
  const obs = await fakeObs((t) => (t === 'GetRecordStatus' ? { outputActive: true } : t === 'GetProfileList' ? { currentProfileName: PROFILE, profiles: [PROFILE] } : { outputActive: false }));
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    assert.equal((await outputsActive(c)).record, true);
    await assert.rejects(copyAudio(c, parseAudioDefs(collection), 'Overview'), /output running \(record\)/);
    await assert.rejects(setResolution(c, '1440p'), /output running/);
    assert.ok(obs.requests.every((r) => /^Get/.test(r.type)), 'only reads were sent');
    c.close();
  } finally { await obs.close(); }
});

test('the resolution is only changed in the Factorio Swarm profile', async () => {
  let current = 'Mine';
  const obs = await fakeObs((t) => (t === 'GetProfileList' ? { currentProfileName: current, profiles: [current] } : t === 'GetVideoSettings' ? { fpsNumerator: 30, fpsDenominator: 1 } : { outputActive: false }));
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    await assert.rejects(setResolution(c, '1440p'), /only ever changed in the Factorio Swarm profile/);
    current = PROFILE;
    assert.match(await setResolution(c, '1440p'), /2560x1440 at 30 fps/);
    const set = obs.requests.find((r) => r.type === 'SetVideoSettings')!;
    assert.deepEqual(set.data, { baseWidth: 2560, baseHeight: 1440, outputWidth: 2560, outputHeight: 1440, fpsNumerator: 30, fpsDenominator: 1 });
    c.close();
  } finally { await obs.close(); }
});

test('copyProfile copies a profile folder into the Factorio Swarm one, renames it in basic.ini and leaves the source untouched', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'obshome-'));
  try {
    const src = path.join(home, 'basic/profiles/Mine');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'basic.ini'), '[General]\nName=Mine\n\n[Video]\nBaseCX=1920\nName=keep\n');
    fs.writeFileSync(path.join(src, 'service.json'), '{"x":1}');
    copyProfile('Mine', home);
    const dst = path.join(home, 'basic/profiles', 'Factorio_Swarm');
    assert.equal(fs.readFileSync(path.join(dst, 'basic.ini'), 'utf8'), `[General]\nName=${PROFILE}\n\n[Video]\nBaseCX=1920\nName=keep\n`);
    assert.equal(fs.readFileSync(path.join(dst, 'service.json'), 'utf8'), '{"x":1}');
    assert.equal(fs.readFileSync(path.join(src, 'basic.ini'), 'utf8').includes('Name=Mine'), true);
    assert.throws(() => copyProfile('Nope', fs.mkdtempSync(path.join(os.tmpdir(), 'obshome2-'))), /no OBS profile named Nope/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

/** A fake OBS that keeps the current profile, like the real one. */
async function profileObs(profiles: string[], start: string) {
  const st = { current: start, profiles: [...profiles] };
  const obs = await fakeObs((type, d) => {
    if (type === 'GetProfileList') return { currentProfileName: st.current, profiles: st.profiles };
    if (type === 'CreateProfile') { st.profiles.push(d.profileName); st.current = d.profileName; return {}; }
    if (type === 'SetCurrentProfile') { st.current = d.profileName; return {}; }
    if (type === 'GetReplayBufferStatus') throw { code: 604, comment: 'not available' };
    return { outputActive: false };
  });
  return { obs, st };
}
const homeWith = (...names: string[]) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'obshome-'));
  for (const n of names) { fs.mkdirSync(path.join(home, 'basic/profiles', n), { recursive: true }); fs.writeFileSync(path.join(home, 'basic/profiles', n, 'basic.ini'), `[General]\nName=${n}\n`); fs.writeFileSync(path.join(home, 'basic/profiles', n, 'service.json'), '{}'); }
  return home;
};

test('ensureProfile: the profile that is current is the default source, the copy is marked complete last, and the owner ends on the new profile', async () => {
  const home = homeWith('Mine');
  const { obs, st } = await profileObs(['Mine'], 'Mine');
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    assert.equal(profileComplete(home), false);
    assert.match(await ensureProfile(c, undefined, home), /made profile Factorio Swarm as a copy of Mine/);
    assert.equal(st.current, PROFILE);
    assert.equal(profileComplete(home), true);
    assert.ok(obs.requests.every((r) => !/^(Start|Stop|Toggle)/.test(r.type)));
    c.close();
  } finally { await obs.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('ensureProfile: a failure after CreateProfile restores the owner\'s profile and leaves the new one incomplete', async () => {
  const home = homeWith(); // OBS lists the profile Mine but its folder is not on disk, so the copy fails after CreateProfile
  const { obs, st } = await profileObs(['Mine'], 'Mine');
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    await assert.rejects(ensureProfile(c, undefined, home), /no OBS profile named Mine to copy/);
    assert.ok(obs.requests.some((r) => r.type === 'CreateProfile'));
    assert.equal(st.current, 'Mine', 'the owner is back on their own profile');
    assert.equal(profileComplete(home), false);
    c.close();
  } finally { await obs.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('ensureProfile: a half-made profile is not switched to; the next run repairs it from the current profile', async () => {
  const home = homeWith('Mine');
  fs.mkdirSync(path.join(home, 'basic/profiles/Factorio_Swarm'), { recursive: true }); // what a failed run leaves: OBS defaults only
  fs.writeFileSync(path.join(home, 'basic/profiles/Factorio_Swarm/basic.ini'), '[General]\nName=Factorio Swarm\n');
  const { obs, st } = await profileObs(['Mine', PROFILE], 'Mine');
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    assert.equal(profileComplete(home), false);
    assert.match(await ensureProfile(c, undefined, home), /repaired profile Factorio Swarm as a copy of Mine/);
    assert.equal(profileComplete(home), true);
    assert.equal(fs.readFileSync(path.join(home, 'basic/profiles/Factorio_Swarm/service.json'), 'utf8'), '{}');
    assert.equal(st.current, PROFILE);
    c.close();
  } finally { await obs.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('ensureProfile: on an incomplete Factorio Swarm profile with no other source named, it says so and changes nothing', async () => {
  const home = homeWith('Mine');
  fs.mkdirSync(path.join(home, 'basic/profiles/Factorio_Swarm'), { recursive: true });
  const { obs, st } = await profileObs(['Mine', PROFILE], PROFILE);
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    await assert.rejects(ensureProfile(c, undefined, home), /incomplete: say which profile to copy with --from/);
    assert.equal(st.current, PROFILE);
    assert.match(await ensureProfile(c, 'Mine', home), /repaired/);
    c.close();
  } finally { await obs.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('removeGlobalAudio disables both desktop devices in this profile, removes our legacy and any global input, and only in the Factorio Swarm collection', async () => {
  const inputs = [{ inputName: 'swarm-desktop', inputKind: 'coreaudio_output_capture' }, { inputName: 'Desktop Audio', inputKind: 'coreaudio_output_capture' }, { inputName: 'swarm-mic', inputKind: 'coreaudio_input_capture' }, { inputName: 'My Music', inputKind: 'coreaudio_output_capture' }, { inputName: 'feed:x', inputKind: 'display_capture' }];
  const obs = await fakeObs((t) => (t === 'GetProfileList' ? { currentProfileName: PROFILE, profiles: [PROFILE] } : t === 'GetSceneCollectionList' ? { currentSceneCollectionName: 'Factorio Swarm' } : t === 'GetSpecialInputs' ? { desktop1: 'Desktop Audio', desktop2: null } : t === 'GetInputList' ? { inputs } : /Status$/.test(t) ? { outputActive: false } : {}));
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    await removeGlobalAudio(c, 'Factorio Swarm');
    const removed = obs.requests.filter((r) => r.type === 'RemoveInput').map((r) => r.data.inputName).sort();
    assert.deepEqual(removed, ['Desktop Audio', 'feed:x', 'swarm-desktop'], 'the owner\'s own named sources are not ours to remove');
    assert.deepEqual(obs.requests.filter((r) => r.type === 'SetProfileParameter').map((r) => [r.data.parameterName, r.data.parameterValue]), [['DesktopDevice1', 'disabled'], ['DesktopDevice2', 'disabled']]);
    c.close();
  } finally { await obs.close(); }
  const other = await fakeObs((t) => (t === 'GetProfileList' ? { currentProfileName: 'Mine', profiles: ['Mine'] } : t === 'GetSceneCollectionList' ? { currentSceneCollectionName: 'Mine' } : {}));
  try {
    const c = await ObsWs.connect({ url: other.url }, 2000);
    await assert.rejects(removeGlobalAudio(c, 'Factorio Swarm'), /only removed in the Factorio Swarm profile/);
    assert.ok(other.requests.every((r) => /^Get/.test(r.type)), 'nothing was changed in the owner\'s profile');
    c.close();
  } finally { await other.close(); }
});
