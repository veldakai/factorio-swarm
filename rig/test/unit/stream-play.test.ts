import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlayStart } from '../../src/play.ts';

test('play start --stream: capturable watch profile by default, stream profile on request; off without the flag', () => {
  assert.deepEqual([parsePlayStart(['--owner', 'Alexa']).stream, parsePlayStart(['--owner', 'Alexa']).streamProfile], [false, 'watch']);
  const s = parsePlayStart(['--owner', 'Alexa', '--stream']);
  assert.deepEqual([s.stream, s.streamProfile], [true, 'watch']);
  assert.equal(parsePlayStart(['--owner', 'Alexa', '--stream', '--stream-profile', 'stream']).streamProfile, 'stream');
  assert.throws(() => parsePlayStart(['--owner', 'Alexa', '--stream-profile', 'stream']), /needs --stream/);
  assert.throws(() => parsePlayStart(['--owner', 'Alexa', '--stream', '--stream-profile', 'background']), /watch or stream/);
});
