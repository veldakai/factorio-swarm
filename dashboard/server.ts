// Dashboard HTTP server: serves dashboard/public and the JSON and event endpoints behind it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from '../rig/src/paths.ts';
import { matrixPath, parseMatrix } from '../rig/src/matrix.ts';
import { serverStatus } from '../rig/src/server.ts';
import { clientStatus } from '../rig/src/client.ts';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const ENV_EVERY_MS = 5000;
const POLL_EVERY_MS = 10_000;
const DEBOUNCE_MS = 150;

const environment = async () => ({ servers: serverStatus(), clients: await clientStatus() });

function activity(): Promise<{ hash: string; subject: string; when: string }[]> {
  return new Promise((resolve) => {
    execFile('git', ['log', '-8', '--format=%h%x09%s%x09%cr'], { cwd: ROOT, timeout: 3000, encoding: 'utf8' }, (err, out) => {
      if (err) return resolve([]);
      resolve(out.split('\n').filter(Boolean).map((l) => { const [hash, subject, when] = l.split('\t'); return { hash, subject, when }; }));
    });
  });
}

export async function startDashboard(opts: { port: number }): Promise<{ close(): Promise<void> }> {
  const file = matrixPath();
  const clients = new Set<http.ServerResponse>();
  const send = (res: http.ServerResponse, event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event: string, data: unknown) => clients.forEach((c) => send(c, event, data));

  // Matrix changes: fs.watch on the directory (editors replace files), debounced, plus a slow poll.
  let lastText = '';
  const check = () => {
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (text === lastText) return;
      const m = parseMatrix(text);
      lastText = text;
      broadcast('matrix', m);
    } catch {
      // half-written or invalid: keep the last good state, the next change or poll retries
    }
  };
  try { lastText = fs.readFileSync(file, 'utf8'); } catch { /* shown as an error by /api/matrix */ }
  let debounce: NodeJS.Timeout | undefined;
  const watcher = fs.watch(path.dirname(file), (_e, name) => {
    if (name && name !== path.basename(file)) return;
    clearTimeout(debounce);
    debounce = setTimeout(check, DEBOUNCE_MS);
  });
  const poll = setInterval(check, POLL_EVERY_MS);
  let envBusy = false;
  const envTimer = setInterval(async () => {
    if (!clients.size || envBusy) return;
    envBusy = true;
    try {
      broadcast('environment', await environment());
    } catch {
      // bad state on disk must not take the dashboard down; the next tick retries
    } finally {
      envBusy = false;
    }
  }, ENV_EVERY_MS);

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
      const f = FILES[url.pathname];
      if (f) {
        res.writeHead(200, { 'content-type': f[1], 'cache-control': 'no-store' });
        return res.end(fs.readFileSync(path.join(PUBLIC, f[0])));
      }
      if (url.pathname === '/api/matrix') return json(res, 200, parseMatrix(fs.readFileSync(file, 'utf8')));
      if (url.pathname === '/api/environment') return json(res, 200, await environment());
      if (url.pathname === '/api/activity') return json(res, 200, await activity());
      if (url.pathname === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        let open = true;
        req.on('close', () => { open = false; clients.delete(res); });
        try { send(res, 'matrix', parseMatrix(fs.readFileSync(file, 'utf8'))); } catch { /* the page falls back to /api/matrix */ }
        try { const env = await environment(); if (open) send(res, 'environment', env); } catch { /* the timer retries */ }
        if (open) clients.add(res);
        return;
      }
      json(res, 404, { error: 'not found' });
    } catch (e) {
      console.error('dashboard:', (e as Error).message);
      if (!res.headersSent) json(res, 500, { error: 'internal error, see the dashboard server output' });
      else res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', resolve);
  });
  return {
    close: () => {
      clearInterval(poll);
      clearInterval(envTimer);
      clearTimeout(debounce);
      watcher.close();
      clients.forEach((c) => c.end());
      return new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    },
  };
}
