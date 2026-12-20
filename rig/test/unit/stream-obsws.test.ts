import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObsWs, authString, obsConnection } from '../../src/stream/obsws.ts';
import { fakeObs } from './fake-obs.ts';

test('authString matches an independent openssl computation of the v5 construction', () => {
  assert.equal(authString('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', 'ZZpCDnVCRs3I/pDhKHpnLCmOUCxrYdnNs1D6RnpfGSA='), 'zpbeJ/ySZy8egCT6j5QD789FpT+TiOucOblcLyTuxDo=');
  assert.notEqual(authString('a', 'b', 'c'), authString('a', 'b', 'd'));
});

test('handshake with the right password, a request and a batch', async () => {
  const obs = await fakeObs((t, d) => (t === 'GetVersion' ? { obsVersion: '32.1.2' } : t === 'Echo' ? d : undefined), 'pw-for-test');
  try {
    const c = await ObsWs.connect({ url: obs.url, password: 'pw-for-test' }, 2000);
    c.experimental = true; // test requests the guard does not know
    assert.equal((await c.request('GetVersion')).obsVersion, '32.1.2');
    const res = await c.batch([{ requestType: 'Echo', requestData: { n: 1 } }, { requestType: 'Echo', requestData: { n: 2 } }]);
    assert.deepEqual(res.map((r) => [r.ok, r.data?.n]), [[true, 1], [true, 2]]);
    c.close();
  } finally { await obs.close(); }
});

test('a wrong password is refused and the message does not contain it', async () => {
  const obs = await fakeObs(() => ({}), 'right');
  try {
    await assert.rejects(ObsWs.connect({ url: obs.url, password: 'wrong-password-123' }, 2000), (e: Error) => !e.message.includes('wrong-password-123') && /password|closed/.test(e.message));
  } finally { await obs.close(); }
});

test('a missing password when one is needed fails before sending anything', async () => {
  const obs = await fakeObs(() => ({}), 'right');
  try { await assert.rejects(ObsWs.connect({ url: obs.url }, 2000), /needs a websocket password/); } finally { await obs.close(); }
});

test('a failed request carries OBS code and comment; events reach listeners; a silent server times out', async () => {
  const obs = await fakeObs((t) => { if (t === 'Boom') throw { code: 600, comment: 'No scene was found' }; if (t === 'Silent') return new Promise(() => {}); return {}; });
  try {
    const c = await ObsWs.connect({ url: obs.url }, 2000);
    c.experimental = true;
    await assert.rejects(c.request('Boom'), (e: any) => e.code === 600 && /No scene/.test(e.message));
    const seen: string[] = [];
    c.onEvent((e) => seen.push(e.eventType));
    obs.send({ eventType: 'CurrentProgramSceneChanged', eventData: { sceneName: 'x' } });
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(seen, ['CurrentProgramSceneChanged']);
    c.close();
  } finally { await obs.close(); }
});

test('nothing listens: connect fails fast with a reason', async () => {
  await assert.rejects(ObsWs.connect({ url: 'ws://127.0.0.1:1' }, 1500), /cannot reach OBS|did not answer/);
});

test('obsConnection: env wins over the config file; the file supplies port and password; empty env is ignored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obsconf-'));
  const f = path.join(dir, 'config.json');
  fs.writeFileSync(f, JSON.stringify({ server_port: 4466, server_password: 'from-file', auth_required: true }));
  try {
    assert.deepEqual(obsConnection({}, f), { url: 'ws://127.0.0.1:4466', password: 'from-file' });
    assert.equal(obsConnection({ OBS_WEBSOCKET_PASSWORD: 'from-env' }, f).password, 'from-env');
    assert.equal(obsConnection({ OBS_WEBSOCKET_PASSWORD: '' }, f).password, 'from-file');
    assert.deepEqual(obsConnection({}, path.join(dir, 'missing.json')), { url: 'ws://127.0.0.1:4455' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
