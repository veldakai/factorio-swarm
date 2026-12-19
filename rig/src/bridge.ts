// Client for the in-process bridge (bridge/bridge.m). One JSON object per line over a Unix socket.
import net from 'node:net';

export type Step = Record<string, unknown> & { op: string };
export type Reply = Record<string, any> & { ok: boolean; error?: string };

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
      for (const w of this.waiting.values()) w({ ok: false, error: 'bridge connection closed' });
      this.waiting.clear();
    });
  }

  static connect(socketPath: string): Promise<Bridge> {
    return new Promise((resolve, reject) => {
      const s = net.createConnection(socketPath);
      s.once('error', reject);
      s.once('connect', () => resolve(new Bridge(s)));
    });
  }

  /** Sends one request; resolves with the reply even when ok is false. Never hangs. */
  raw(req: Step, timeoutMs = 60_000): Promise<Reply> {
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
