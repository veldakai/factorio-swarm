// Unit tests for the pure logic behind the swarm CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validName, socketPathOk, configIni } from '../../src/paths.ts';
import { parseArgs, flag } from '../../src/proc.ts';
import { pickPorts } from '../../src/server.ts';
import { parseSize, windowRequest, parseBridge } from '../../src/client.ts';
import { parseRunArgs } from '../../../agent/src/args.ts';

test('pickPorts takes the base pair when nothing is used', () => {
  assert.deepEqual(pickPorts({ game: new Set(), rcon: new Set() }), { port: 34297, rconPort: 27115 });
});

test('pickPorts skips pairs where either port is taken', () => {
  assert.deepEqual(pickPorts({ game: new Set([34297]), rcon: new Set() }), { port: 34298, rconPort: 27116 });
  assert.deepEqual(pickPorts({ game: new Set(), rcon: new Set([27115, 27116]) }), { port: 34299, rconPort: 27117 });
});

test('validName', () => {
  for (const ok of ['a1', 't-a1', 'x'.repeat(20)]) assert.ok(validName(ok), ok);
  for (const bad of ['', 'A1', 'a_b', 'a b', '../x', 'x'.repeat(21)]) assert.ok(!validName(bad), bad);
});

test('socketPathOk', () => {
  assert.ok(socketPathOk('/a/b/bridge.sock'));
  assert.ok(!socketPathOk('/' + 'a'.repeat(100)));
});

test('parseArgs separates positionals, valued flags and boolean flags', () => {
  const a = parseArgs(['a1', '--server', 'dev', '--attached', 'x'], ['attached']);
  assert.deepEqual(a.pos, ['a1', 'x']);
  assert.equal(flag(a, 'server'), 'dev');
  assert.equal(a.flags.attached, true);
  assert.throws(() => parseArgs(['--seed']));
});

test('windowRequest maps flags to the bridge window op', () => {
  const req = (argv: string[]) => windowRequest(parseArgs(argv, ['front', 'back', 'attach', 'detach']));
  assert.deepEqual(req(['--front']), { op: 'window', order: 'front' });
  assert.deepEqual(req(['--back']), { op: 'window', order: 'back' });
  assert.deepEqual(req(['--attach']), { op: 'window', detached: false, order: 'front' });
  assert.deepEqual(req(['--detach']), { op: 'window', detached: true, order: 'back' });
  assert.deepEqual(req(['--back', '--frame', '100,100,1280,748']), { op: 'window', order: 'back', frame: [100, 100, 1280, 748] });
  assert.throws(() => req([]));
  assert.throws(() => req(['--front', '--back']));
  assert.throws(() => req(['--back', '--frame', '1,2,3']));
});

test('parseSize and config', () => {
  assert.equal(parseSize('1280x720'), '1280x720');
  assert.throws(() => parseSize('big'));
  assert.match(configIni('/x/y'), /write-data=\/x\/y\n/);
});

test('agent run arguments: defaults, flags and errors', () => {
  assert.deepEqual(parseRunArgs(['a1', '--goal', 'mine iron']), { agent: 'a1', goal: 'mine iron', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 50 });
  const r = parseRunArgs(['a1', '--goal', 'x', '--model', 'claude-haiku-5-5', '--cap', '0.25', '--max-steps', '7']);
  assert.deepEqual([r.model, r.capUsdPerHour, r.maxSteps], ['claude-haiku-5-5', 0.25, 7]);
  assert.deepEqual(parseRunArgs(['a1', '--charter', 'burner-city', '--playbook', 'p']), { agent: 'a1', charter: 'burner-city', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 50, playbooks: ['p'] });
  assert.throws(() => parseRunArgs(['a1', '--goal', 'x', '--charter', 'burner-city']), /--goal or --charter, not both/);
  assert.throws(() => parseRunArgs(['a1']), /usage/);
  assert.throws(() => parseRunArgs(['--goal', 'x']), /usage/);
  assert.throws(() => parseRunArgs(['a1', '--goal', 'x', '--cap', '-1']), /--cap/);
  assert.throws(() => parseRunArgs(['a1', '--goal', 'x', '--max-steps', '2.5']), /--max-steps/);
});

test('parseBridge: shared by default, exp on request, anything else refused', () => {
  assert.equal(parseBridge(undefined), 'shared');
  assert.equal(parseBridge('shared'), 'shared');
  assert.equal(parseBridge('exp'), 'exp');
  assert.throws(() => parseBridge('/tmp/evil.dylib'), /shared or exp/);
});

test('gitCommonDir reads the shared .git from files: main checkout, worktree, outside a repository', async () => {
  const { gitCommonDir, mainCheckout } = await import('../../src/paths.ts');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-gcd-')));
  try {
    const main = path.join(tmp, 'repo'); const tree = path.join(tmp, 'trees', 'a');
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'a'), { recursive: true }); fs.mkdirSync(path.join(main, 'rig', 'src'), { recursive: true }); fs.mkdirSync(path.join(tree, 'rig'), { recursive: true });
    fs.writeFileSync(path.join(main, '.git', 'worktrees', 'a', 'commondir'), '../..\n');
    fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'a')}\n`);
    assert.equal(gitCommonDir(path.join(main, 'rig', 'src')), path.join(main, '.git'));
    assert.equal(gitCommonDir(path.join(tree, 'rig')), path.join(main, '.git'));
    assert.equal(mainCheckout(path.join(tree, 'rig')), main);
    assert.equal(gitCommonDir(tmp), undefined);
    assert.equal(mainCheckout(tmp), tmp);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
