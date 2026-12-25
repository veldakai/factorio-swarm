// A fake obs-websocket v5 server for unit tests: hello with a challenge, identify check, requests, batches, events.
import http from 'node:http';
import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { authString } from '../../src/stream/obsws.ts';

export function frame(text: string): Buffer {
  const p = Buffer.from(text);
  const head = p.length < 126 ? Buffer.from([0x81, p.length]) : p.length < 65536 ? Buffer.from([0x81, 126, p.length >> 8, p.length & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(p.length), 2); return b; })();
  return Buffer.concat([head, p]);
}

/** Decodes the masked text frames a client sent; returns them and the bytes of an incomplete last frame. */
export function parseFrames(buf: Buffer): { texts: string[]; rest: Buffer } {
  const texts: string[] = [];
  let i = 0;
  while (i + 2 <= buf.length) {
    const op = buf[i] & 15;
    let len = buf[i + 1] & 127;
    let o = i + 2;
    if (len === 126) { if (buf.length < o + 2) break; len = buf.readUInt16BE(o); o += 2; } else if (len === 127) { if (buf.length < o + 8) break; len = Number(buf.readBigUInt64BE(o)); o += 8; }
    if (buf.length < o + 4 + len) break;
    const mask = buf.subarray(o, o + 4); o += 4;
    const data = Buffer.from(buf.subarray(o, o + len));
    for (let k = 0; k < data.length; k++) data[k] ^= mask[k % 4];
    i = o + len;
    if (op === 1) texts.push(data.toString('utf8'));
  }
  return { texts, rest: buf.subarray(i) };
}

export type FakeObs = { port: number; url: string; requests: { type: string; data?: any }[]; send: (event: object) => void; /** cuts every connection; the server goes on */ drop: () => void; close: () => Promise<void> };

/** handler(type, data) returns the response data, or throws {code, comment}. password undefined: no authentication. */
export async function fakeObs(handler: (type: string, data: any) => any, password?: string): Promise<FakeObs> {
  const salt = 'c2FsdA==', challenge = 'Y2hhbGxlbmdl';
  const sockets = new Set<Duplex>();
  const requests: { type: string; data?: any }[] = [];
  const server = http.createServer();
  server.on('upgrade', (req, socket: Duplex) => {
    sockets.add(socket);
    const key = req.headers['sec-websocket-key'] as string;
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (o: object) => socket.write(frame(JSON.stringify(o)));
    send({ op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1, ...(password !== undefined ? { authentication: { challenge, salt } } : {}) } });
    let partial: Buffer = Buffer.alloc(0); // a frame may arrive in pieces, mostly when the machine is loaded
    socket.on('data', (buf: Buffer) => {
      const { texts, rest } = parseFrames(Buffer.concat([partial, buf]));
      partial = rest;
      for (const t of texts) {
        const m = JSON.parse(t);
        if (m.op === 1) {
          if (password !== undefined && m.d.authentication !== authString(password, salt, challenge)) { socket.write(Buffer.from([0x88, 2, 0x0f, 0xc1])); socket.end(); return; }
          send({ op: 2, d: { negotiatedRpcVersion: 1 } });
        } else if (m.op === 6) send({ op: 7, d: answer(m.d) });
        else if (m.op === 8) send({ op: 9, d: { requestId: m.d.requestId, results: m.d.requests.map(answer) } });
      }
    });
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    (server as any).last = send;
  });
  function answer(r: any) {
    requests.push({ type: r.requestType, data: r.requestData });
    try {
      const data = handler(r.requestType, r.requestData);
      return { requestType: r.requestType, requestId: r.requestId, requestStatus: { result: true, code: 100 }, ...(data !== undefined ? { responseData: data } : {}) };
    } catch (e: any) {
      return { requestType: r.requestType, requestId: r.requestId, requestStatus: { result: false, code: e.code ?? 600, comment: e.comment ?? String(e.message) } };
    }
  }
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    port, url: `ws://127.0.0.1:${port}`, requests,
    send: (event) => (server as any).last?.({ op: 5, d: event }),
    drop: () => { for (const s of sockets) s.destroy(); },
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
  };
}
