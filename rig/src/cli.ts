// The `swarm` operator CLI: sets up the runtime, runs servers and per-agent game clients.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP, ROOT, DYLIB, clientDir, requireName } from './paths.ts';
import { flag, parseArgs, isRunning } from './proc.ts';
import { createServer, listServers, loadServer, rconCommand, serverRunning, startServer, stopServer } from './server.ts';
import { bridgeReachable, bridgeRequest, clientRunning, listClients, loadClient, parseSize, screenshot, startClient, stopClient, windowRequest } from './client.ts';

const HELP = `swarm - operator CLI for factorio-swarm

  swarm setup [--from <factorio.app>]      clone the game (or use $FACTORIO_APP), build the bridge
  swarm server create <name> [--seed N] [--port P]
  swarm server start <name> [--lan]
  swarm server stop <name>
  swarm server rcon <name> <command...>
  swarm client start <agent> (--server <name> | --connect host:port) [--size 1280x720] [--attached]
  swarm client stop <agent>
  swarm client shot <agent> [--out file] [--scale 0.5]
  swarm client window <agent> (--front | --back | --attach | --detach) [--frame x,y,w,h]
                                         front: show above other windows (watching); back: park below
                                         (default); attach: a human takes over; detach: hand back
  swarm client call <agent> '<json>'       raw bridge request
  swarm status
`;

function run(cmd: string, args: string[]): void {
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
}

function setup(from: string | undefined): void {
  if (!fs.existsSync(APP)) {
    const src = from ?? process.env.FACTORIO_APP;
    if (!src) throw new Error('runtime/factorio.app missing: pass --from <path to factorio.app> or set FACTORIO_APP');
    fs.mkdirSync(path.dirname(APP), { recursive: true });
    run('cp', ['-Rc', src, APP]);
  }
  spawnSync('xattr', ['-dr', 'com.apple.quarantine', APP]);
  run('make', ['-C', path.join(ROOT, 'bridge')]);
  if (!fs.existsSync(DYLIB)) throw new Error('bridge build produced no dylib');
  const info = JSON.parse(fs.readFileSync(path.join(APP, 'Contents/data/base/info.json'), 'utf8'));
  console.log(`factorio ${info.version} ready at ${APP}`);
}

function table(rows: string[][]): string {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()).join('\n');
}

async function status(): Promise<void> {
  const yn = (b: boolean) => (b ? 'yes' : 'no');
  const servers = listServers();
  console.log(table([['SERVER', 'PORT', 'RCON', 'PID', 'RUNNING'], ...servers.map((s) => [s.name, String(s.port), String(s.rconPort), String(s.pid ?? '-'), yn(serverRunning(s))])]));
  console.log();
  const rows: string[][] = [['CLIENT', 'CONNECT', 'PID', 'RUNNING', 'BRIDGE']];
  for (const c of listClients()) {
    const up = clientRunning(c);
    rows.push([c.agent, c.connect, String(c.pid ?? '-'), yn(up), yn(up && (await bridgeReachable(c.agent)))]);
  }
  console.log(table(rows));
}

async function server(sub: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['lan']);
  const name = requireName('server', a.pos[0]);
  if (sub === 'create') {
    const seed = flag(a, 'seed');
    const port = flag(a, 'port');
    const info = await createServer(name, { seed: seed === undefined ? undefined : Number(seed), port: port === undefined ? undefined : Number(port) });
    console.log(`created server ${name}: game port ${info.port}/udp, rcon ${info.rconPort}/tcp`);
  } else if (sub === 'start') {
    const info = await startServer(name, a.flags.lan === true);
    console.log(`server ${name} running (pid ${info.pid}, port ${info.port})`);
  } else if (sub === 'stop') {
    console.log(`server ${name}: ${await stopServer(name)}`);
  } else if (sub === 'rcon') {
    if (a.pos.length < 2) throw new Error('usage: swarm server rcon <name> <command...>');
    console.log(await rconCommand(name, a.pos.slice(1).join(' ')));
  } else throw new Error('usage: swarm server create|start|stop|rcon <name>');
}

async function client(sub: string | undefined, rest: string[]): Promise<void> {
  const a = parseArgs(rest, ['attached', 'front', 'back', 'attach', 'detach']);
  const agent = requireName('agent', a.pos[0]);
  if (sub === 'start') {
    const srv = flag(a, 'server');
    let connect = flag(a, 'connect');
    if (srv) {
      const info = loadServer(srv);
      if (!serverRunning(info)) throw new Error(`server ${srv} is not running`);
      connect = `127.0.0.1:${info.port}`;
    }
    if (!connect) throw new Error('give --server <name> or --connect host:port');
    const info = await startClient(agent, connect, { size: parseSize(flag(a, 'size') ?? '1280x720'), attached: a.flags.attached === true });
    console.log(`client ${agent} in game (pid ${info.pid}, ${connect})`);
  } else if (sub === 'stop') {
    console.log(`client ${agent}: ${await stopClient(agent)}`);
  } else if (sub === 'shot') {
    console.log(await screenshot(agent, flag(a, 'out'), Number(flag(a, 'scale') ?? 0.5)));
  } else if (sub === 'window') {
    loadClient(agent);
    const r = await bridgeRequest(agent, windowRequest(a));
    if (!r.ok) throw new Error(`window failed: ${r.error}`);
    console.log(JSON.stringify(r.window));
  } else if (sub === 'call') {
    if (!a.pos[1]) throw new Error("usage: swarm client call <agent> '<json>'");
    loadClient(agent);
    console.log(JSON.stringify(await bridgeRequest(agent, JSON.parse(a.pos[1]))));
  } else throw new Error('usage: swarm client start|stop|shot|window|call <agent>');
}

async function main(argv: string[]): Promise<void> {
  const [cmd, sub, ...rest] = argv;
  if (cmd === 'setup') setup(flag(parseArgs(argv.slice(1)), 'from'));
  else if (cmd === 'server') await server(sub, rest);
  else if (cmd === 'client') await client(sub, rest);
  else if (cmd === 'status') await status();
  else if (!cmd || cmd === 'help' || cmd === '--help') console.log(HELP);
  else throw new Error(`unknown command ${cmd} (try: swarm help)`);
}

main(process.argv.slice(2)).then(
  () => process.exit(0),
  (e: Error) => {
    console.error(`swarm: ${e.message}`);
    process.exit(1);
  },
);
