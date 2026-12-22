// Client for the in-process bridge (bridge/bridge.m). One JSON object per line over a Unix socket.
import net from 'node:net';

export type Step = Record<string, unknown> & { op: string };
export type Reply = Record<string, any> & { ok: boolean; error?: string };

/** Ops that change nothing in the game: safe to send again when the game was too busy to answer. */
export const READ_ONLY = new Set(['lua', 'console', 'ping', 'info', 'gui']);

export class Bridge {
  private sock: net.Socket;
  private buf = '';
  private next = 1;
  private waiting = new Map<number, (r: Reply) => void>();

  private constructor(sock: net.Socket) {
    this.sock = sock;
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      this.buf += chunk;
      let i: number;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let msg: Reply;
        try {
          msg = JSON.parse(line) as Reply;
        } catch {
          continue; // not ours to crash on
        }
        this.waiting.get(msg.id)?.(msg);
        this.waiting.delete(msg.id);
      }
    });
    sock.on('close', () => {
      for (const w of this.waiting.values()) w({ ok: false, error: 'bridge connection closed before the reply; the request may have taken effect' });
      this.waiting.clear();
    });
    sock.on('error', () => {}); // a write to a dead socket; 'close' follows and answers what waits
  }

  static connect(socketPath: string): Promise<Bridge> {
    return new Promise((resolve, reject) => {
      const s = net.createConnection(socketPath);
      s.once('error', reject);
      s.once('connect', () => resolve(new Bridge(s)));
    });
  }

  /**
   * Sends one request; resolves with the reply even when ok is false. Never hangs. A read-only request (lua, console, ping,
   * info, gui) the game's main thread did not service in time is sent once more; input is never repeated. Once the
   * connection is closed, waiting and later requests are answered with an error at once.
   */
  async raw(req: Step, timeoutMs = 60_000): Promise<Reply> {
    const r = await this.once(req, timeoutMs);
    if (!r.ok && READ_ONLY.has(req.op) && /main thread did not service/.test(String(r.error))) return this.once(req, timeoutMs);
    return r;
  }

  private once(req: Step, timeoutMs: number): Promise<Reply> {
    if (!this.sock.writable) return Promise.resolve({ ok: false, error: 'bridge connection closed' });
    const id = this.next++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve({ ok: false, error: `bridge did not answer within ${timeoutMs} ms` });
      }, timeoutMs);
      this.waiting.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      this.sock.write(JSON.stringify({ ...req, id }) + '\n');
    });
  }

  /** Sends one request; throws when the bridge reports an error. */
  async call(op: string, args: Record<string, unknown> = {}): Promise<Reply> {
    const r = await this.raw({ op, ...args });
    if (!r.ok) throw new Error(`bridge ${op}: ${r.error}`);
    return r;
  }

  /** Runs steps back to back inside the game process, so gesture timing is exact. */
  seq(steps: Step[]): Promise<Reply> {
    return this.call('seq', { steps });
  }

  close(): void {
    this.sock.end();
  }
}
