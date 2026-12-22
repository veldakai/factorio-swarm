// The control server: a tiny HTTP server on 127.0.0.1 that the swarm stream commands and the Stream Deck plugin both use.
// It accepts only the fixed commands below (never free text, never a shell), checks the Host header and a custom request
// header (so a web page cannot post to it), and serves the pages OBS shows (labels and cards) plus a live state stream.
import http from 'node:http';
import { NAME_RE } from './layout.ts';
import { cardPage, codeCardPage, overlayPage } from './overlay.ts';

export const DEFAULT_PORT = 4470;
export type ArgKind = 'none' | 'onoff' | 'focus' | 'name';
/** Every command the server will run, and the kind of argument it takes. */
export const COMMANDS: Record<string, ArgKind> = {
  status: 'none', check: 'none', apply: 'none', overview: 'none', grid: 'none', board: 'none', code: 'none', starting: 'none', brb: 'none',
  focus: 'focus', add: 'name', remove: 'name', rebind: 'name', strip: 'onoff', labels: 'onoff',
};
export type Command = { cmd: string; arg?: string };

/** Validates a command and its argument; throws a one-sentence reason. Nothing outside the table gets through. */
export function parseCommand(cmd: unknown, arg?: unknown): Command {
  if (typeof cmd !== 'string' || !Object.prototype.hasOwnProperty.call(COMMANDS, cmd)) throw new Error(`unknown command (known: ${Object.keys(COMMANDS).join(', ')})`);
  const kind = COMMANDS[cmd];
  if (kind === 'none') { if (arg !== undefined && arg !== '') throw new Error(`${cmd} takes no argument`); return { cmd }; }
  if (typeof arg !== 'string') throw new Error(`${cmd} needs an argument`);
  if (kind === 'onoff' && !['on', 'off', 'toggle'].includes(arg)) throw new Error(`${cmd} takes on, off or toggle`);
  if (kind === 'focus' && !(['owner', 'next', 'prev'].includes(arg) || NAME_RE.test(arg))) throw new Error('focus takes owner, next, prev or an agent name');
  if (kind === 'name' && !NAME_RE.test(arg)) throw new Error(`${cmd} takes an agent name (a-z, 0-9, -; up to 20 characters)`);
  return { cmd, arg };
}

export type CommandResult = { ok: boolean; message: string; data?: unknown };
export interface Engine {
  run(c: Command): Promise<CommandResult>;
  state(): unknown;
  /** The overlay's view: what is on air and the tiles to label. */
  onState(fn: (s: unknown) => void): () => void;
}

export type Control = { port: number; close: () => Promise<void> };

export function startControl(engine: Engine, port = DEFAULT_PORT): Promise<Control> {
  const sse = new Set<http.ServerResponse>();
  const server = http.createServer((req, res) => void handle(req, res));
  server.requestTimeout = 15_000;
  server.headersTimeout = 5000;
  let actual = port;
  const send = (res: http.ServerResponse, code: number, body: unknown, type = 'application/json') => {
    res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const host = (req.headers.host ?? '').toLowerCase();
      const local = req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1' || req.socket.remoteAddress === '::ffff:127.0.0.1';
      if (!local || !(host === `127.0.0.1:${actual}` || host === `localhost:${actual}`)) return send(res, 403, { ok: false, message: 'only 127.0.0.1 may talk to this server' });
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET') {
        if (url.pathname === '/state') return send(res, 200, engine.state());
        if (url.pathname === '/overlay') return send(res, 200, overlayPage(), 'text/html');
        if (url.pathname === '/card/starting') return send(res, 200, cardPage('Starting soon'), 'text/html');
        if (url.pathname === '/card/brb') return send(res, 200, cardPage('Be right back'), 'text/html');
        if (url.pathname === '/card/code') return send(res, 200, codeCardPage(), 'text/html');
        if (url.pathname === '/events') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
          res.write(`data: ${JSON.stringify(engine.state())}\n\n`);
          sse.add(res);
          req.on('close', () => sse.delete(res));
          return;
        }
        return send(res, 404, { ok: false, message: 'not found' });
      }
      if (req.method === 'POST' && url.pathname === '/cmd') {
        if (req.headers['x-swarm'] !== '1') return send(res, 403, { ok: false, message: 'missing X-Swarm header' });
        if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return send(res, 415, { ok: false, message: 'send JSON' });
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) { size += (c as Buffer).length; if (size > 1024) return send(res, 413, { ok: false, message: 'body too large' }); chunks.push(c as Buffer); }
        let body: { cmd?: unknown; arg?: unknown };
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { ok: false, message: 'not JSON' }); }
        let command: Command;
        try { command = parseCommand(body?.cmd, body?.arg); } catch (e) { return send(res, 400, { ok: false, message: (e as Error).message }); }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<CommandResult>((resolve) => { timer = setTimeout(() => resolve({ ok: false, message: 'the command took longer than 10 s' }), 10_000); });
        const r = await Promise.race([engine.run(command), late]).finally(() => clearTimeout(timer));
        return send(res, r.ok ? 200 : 409, r);
      }
      return send(res, 405, { ok: false, message: 'method not allowed' });
    } catch (e) {
      send(res, 500, { ok: false, message: (e as Error).message.slice(0, 200) });
    }
  }
  const off = engine.onState((s) => { const line = `data: ${JSON.stringify(s)}\n\n`; for (const r of sse) r.write(line); });
  const beat = setInterval(() => { for (const r of sse) r.write(': keepalive\n\n'); }, 15_000);
  return new Promise((resolve, reject) => {
    server.once('error', (e) => { off(); clearInterval(beat); reject(e); });
    server.listen(port, '127.0.0.1', () => {
      actual = (server.address() as { port: number }).port;
      resolve({
        get port() { return actual; },
        close: () => new Promise<void>((r) => { off(); clearInterval(beat); for (const x of sse) x.end(); server.closeAllConnections(); server.close(() => r()); }),
      } as Control);
    });
  });
}
