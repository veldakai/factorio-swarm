// Minimal Source RCON client. Operator/evaluator side only: agents never get this.
import net from 'node:net';

export class Rcon {
  private sock: net.Socket;
  private buf = Buffer.alloc(0);
  private next = 1;
  private waiting = new Map<number, (body: string) => void>();

  private constructor(sock: net.Socket) {
    this.sock = sock;
    sock.on('data', (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      while (this.buf.length >= 4) {
        const len = this.buf.readInt32LE(0);
        if (this.buf.length < 4 + len) break;
        const id = this.buf.readInt32LE(4);
        const body = this.buf.toString('utf8', 12, 4 + len - 2);
        this.buf = this.buf.subarray(4 + len);
        this.waiting.get(id)?.(body);
        this.waiting.delete(id);
      }
    });
  }

  private send(type: number, body: string, timeoutMs = 30_000): Promise<string> {
    const id = this.next++;
    const b = Buffer.from(body, 'utf8');
    const pkt = Buffer.alloc(14 + b.length);
    pkt.writeInt32LE(10 + b.length, 0);
    pkt.writeInt32LE(id, 4);
    pkt.writeInt32LE(type, 8);
    b.copy(pkt, 12);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`rcon: no reply within ${timeoutMs} ms`));
      }, timeoutMs);
      this.waiting.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      this.sock.write(pkt);
    });
  }

  static async connect(host: string, port: number, password: string): Promise<Rcon> {
    const sock = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.createConnection(port, host);
      s.once('error', reject);
      s.once('connect', () => resolve(s));
    });
    const r = new Rcon(sock);
    // The server answers auth with our id on success and with id -1 on a wrong password.
    const authed = await new Promise<boolean>((resolve) => {
      r.waiting.set(-1, () => resolve(false));
      void r.send(3, password).then(() => resolve(true));
      setTimeout(() => resolve(false), 5000);
    });
    r.waiting.clear();
    if (!authed) {
      sock.destroy();
      throw new Error('rcon: authentication failed');
    }
    return r;
  }

  /** Runs a console command and returns its output. */
  command(cmd: string): Promise<string> {
    return this.send(2, cmd);
  }

  /** Evaluates Lua silently; the snippet should call rcon.print(...). */
  lua(code: string): Promise<string> {
    return this.command('/sc ' + code);
  }

  close(): void {
    this.sock.end();
  }
}
