// A minimal WebSocket client (RFC 6455, text frames only) over node:net, because the Node 20 that Stream Deck runs plugins on
// has no WebSocket of its own and a plugin may not bring dependencies. Used for the Stream Deck's local socket.
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';

export type WsLite = { send: (text: string) => void; close: () => void };

export function connectWs(port: number, on: { open: () => void; message: (text: string) => void; close: () => void }, host = '127.0.0.1'): WsLite {
  const key = randomBytes(16).toString('base64');
  const sock = net.connect(port, host);
  let upgraded = false;
  let buf = Buffer.alloc(0);
  let text: Buffer[] = [];
  let closed = false;
  const done = () => { if (!closed) { closed = true; on.close(); } };
  const frame = (op: number, payload: Buffer): Buffer => {
    const mask = randomBytes(4);
    const head = payload.length < 126 ? Buffer.from([0x80 | op, 0x80 | payload.length]) : payload.length < 65536 ? Buffer.from([0x80 | op, 0x80 | 126, payload.length >> 8, payload.length & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 0x80 | 127; b.writeBigUInt64BE(BigInt(payload.length), 2); return b; })();
    const body = Buffer.from(payload);
    for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
    return Buffer.concat([head, mask, body]);
  };
  sock.on('connect', () => sock.write(`GET / HTTP/1.1\r\nHost: ${host}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
  sock.on('data', (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = buf.subarray(0, end).toString('latin1');
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      if (!/^HTTP\/1\.1 101/.test(head) || !head.includes(accept)) { sock.destroy(); return done(); }
      upgraded = true;
      buf = buf.subarray(end + 4);
      on.open();
    }
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0, op = buf[0] & 15;
      let len = buf[1] & 127, o = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); o = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); o = 10; }
      if (buf.length < o + len) return;
      const payload = buf.subarray(o, o + len);
      buf = buf.subarray(o + len);
      if (op === 1 || op === 0) { text.push(payload); if (fin) { const t = Buffer.concat(text).toString('utf8'); text = []; on.message(t); } }
      else if (op === 9) sock.write(frame(10, payload));
      else if (op === 8) { sock.end(); return done(); }
    }
  });
  sock.on('error', () => sock.destroy());
  sock.on('close', done);
  return { send: (t) => { if (upgraded && !closed) sock.write(frame(1, Buffer.from(t, 'utf8'))); }, close: () => sock.destroy() };
}
