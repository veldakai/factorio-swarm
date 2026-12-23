// The game tools as one MCP server for the claude program (HTTP on 127.0.0.1, a random path, no dependencies). It runs no tool: a call waits
// here until the agent loop, which runs the tools itself, hands in the result with its next model call.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { ToolSpec } from './model.ts';

export type HandedResult = { text: string; isError: boolean };
type Rpc = { id?: number | string; method?: string; params?: { name?: string; protocolVersion?: string; _meta?: Record<string, unknown> } };

export class GameMcp {
  url = '';
  private readonly server: http.Server;
  private readonly results = new Map<string, HandedResult>();
  private readonly waiting = new Map<string, (r: HandedResult) => void>();

  private constructor(tools: ToolSpec[]) {
    const path = '/' + randomBytes(16).toString('hex');
    const list = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }));
    this.server = http.createServer((req, res) => {
      if (req.url !== path || req.method !== 'POST') { res.writeHead(req.url === path ? 405 : 404).end(); return; }
      let body = '';
      req.setEncoding('utf8').on('data', (d) => { body += d; }).on('end', () => {
        let m: Rpc;
        try { m = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
        if (m.id === undefined) { res.writeHead(202).end(); return; } // a notification
        const send = (o: object) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...o })); };
        if (m.method === 'initialize') send({ result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'game', version: '1' } } });
        else if (m.method === 'tools/list') send({ result: { tools: list } });
        else if (m.method === 'ping') send({ result: {} });
        else if (m.method === 'tools/call') void this.wait(String(m.params?._meta?.['claudecode/toolUseId'] ?? '')).then((r) => send({ result: { content: [{ type: 'text', text: r.text }], isError: r.isError } }));
        else send({ error: { code: -32601, message: 'method not found' } });
      });
    });
    this.server.keepAliveTimeout = 3_600_000; // a connection that closes while the program reuses it would lose a call
    this.server.on('connection', (s) => s.unref());
    this.url = path;
  }

  static async open(tools: ToolSpec[]): Promise<GameMcp> {
    const g = new GameMcp(tools);
    await new Promise<void>((ok, bad) => { g.server.once('error', bad); g.server.listen(0, '127.0.0.1', ok); });
    g.server.unref();
    g.url = `http://127.0.0.1:${(g.server.address() as AddressInfo).port}${g.url}`;
    return g;
  }

  private wait(id: string): Promise<HandedResult> {
    const ready = this.results.get(id);
    if (ready) { this.results.delete(id); return Promise.resolve(ready); }
    return new Promise((r) => this.waiting.set(id, r));
  }

  /** The result of one tool use; the program may ask for it before or after. */
  hand(id: string, r: HandedResult): void {
    const w = this.waiting.get(id);
    if (w) { this.waiting.delete(id); w(r); } else this.results.set(id, r);
  }

  close(): void { this.server.close(); this.server.closeAllConnections(); }
}
