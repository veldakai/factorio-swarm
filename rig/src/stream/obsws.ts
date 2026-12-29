// A small obs-websocket v5 client over Node's built-in WebSocket: hello, identify with the sha256 challenge, requests and
// batch requests, events. Every call has a timeout. It exposes only what the stream tool needs and has no helper for
// starting or stopping a stream, recording, the virtual camera or the replay buffer: those are the owner's alone.
// The password is held in memory only and never appears in an error, a log or a printout.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requestProblem } from './guard.ts';

export const OBS_CONFIG = path.join(os.homedir(), 'Library/Application Support/obs-studio/plugin_config/obs-websocket/config.json');

/** base64(sha256(base64(sha256(password + salt)) + challenge)), the v5 authentication string. */
export function authString(password: string, salt: string, challenge: string): string {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
}

export type ObsConnection = { url: string; password?: string };

/** The websocket address and password: OBS_WEBSOCKET_PASSWORD when set to something, else OBS's own config file, read now. */
export function obsConnection(env: Record<string, string | undefined> = process.env, configFile: string = OBS_CONFIG): ObsConnection {
  let port = 4455;
  let filePassword: string | undefined;
  try {
    const j = JSON.parse(fs.readFileSync(configFile, 'utf8')) as { server_port?: number; server_password?: string; auth_required?: boolean };
    if (Number.isInteger(j.server_port)) port = j.server_port!;
    if (j.auth_required !== false && j.server_password) filePassword = j.server_password;
  } catch { /* no config file: OBS never ran here, or the plugin is not set up */ }
  const fromEnv = (env.OBS_WEBSOCKET_PASSWORD ?? '').length > 0 ? env.OBS_WEBSOCKET_PASSWORD : undefined;
  const password = fromEnv ?? filePassword;
  return { url: `ws://127.0.0.1:${port}`, ...(password ? { password } : {}) };
}

export class ObsError extends Error {
  code: number;
  constructor(message: string, code = 0) { super(message); this.code = code; }
}

export type ObsEvent = { eventType: string; eventData?: Record<string, any> };
export type BatchRequest = { requestType: string; requestData?: Record<string, unknown> };
export type BatchResult = { requestType: string; ok: boolean; code: number; comment?: string; data?: any };

/** General | Config | Scenes | Inputs | Outputs. INPUT_METERS (volume meters, many events per second) is asked for only by the audio check. */
const EVENTS = 1 | 2 | 4 | 8 | 64;
export const INPUT_METERS = 1 << 16;

export class ObsWs {
  private ws: WebSocket;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private next = 1;
  private listeners = new Set<(e: ObsEvent) => void>();
  private closeListeners = new Set<() => void>();
  closed = false;
  /** Developer flag: lets requests the guard has no test for through (never set by the control server). Still refuses null and desktop captures. */
  experimental = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (m) => this.onMessage(String(m.data)));
    ws.addEventListener('close', () => this.onClose());
    ws.addEventListener('error', () => { /* the close event follows */ });
  }

  /** Opens the socket and identifies. Rejects with a short reason (never the password) after timeoutMs. */
  static connect(conn: ObsConnection, timeoutMs = 4000, events = EVENTS): Promise<ObsWs> {
    return new Promise((resolve, reject) => {
      let done = false;
      const ws = new WebSocket(conn.url);
      const fail = (why: string) => { if (done) return; done = true; clearTimeout(timer); try { ws.close(); } catch { /* closed */ } reject(new ObsError(why)); };
      const timer = setTimeout(() => fail(`OBS did not answer on ${conn.url} within ${timeoutMs} ms`), timeoutMs);
      ws.addEventListener('error', () => fail(`cannot reach OBS on ${conn.url} (is OBS running, with the websocket server on?)`));
      ws.addEventListener('close', (e) => fail(e.code === 4009 ? 'OBS refused the websocket password' : `OBS closed the connection (${e.code})`));
      ws.addEventListener('message', (m) => {
        let j: any;
        try { j = JSON.parse(String(m.data)); } catch { return fail('OBS sent something that is not JSON'); }
        if (j.op === 0) {
          const identify: Record<string, unknown> = { rpcVersion: 1, eventSubscriptions: events };
          if (j.d?.authentication) {
            if (!conn.password) return fail('OBS needs a websocket password: set OBS_WEBSOCKET_PASSWORD, or turn the OBS websocket server on');
            identify.authentication = authString(conn.password, j.d.authentication.salt, j.d.authentication.challenge);
          }
          ws.send(JSON.stringify({ op: 1, d: identify }));
        } else if (j.op === 2 && !done) {
          done = true;
          clearTimeout(timer);
          resolve(new ObsWs(ws));
        }
      });
    });
  }

  private onClose(): void {
    this.closed = true;
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new ObsError('the connection to OBS closed')); this.pending.delete(id); }
    for (const l of this.closeListeners) l();
  }

  private onMessage(text: string): void {
    let j: any;
    try { j = JSON.parse(text); } catch { return; }
    if (j.op === 5) { for (const l of this.listeners) l(j.d as ObsEvent); return; }
    if (j.op === 7 || j.op === 9) {
      const p = this.pending.get(j.d?.requestId);
      if (!p) return;
      this.pending.delete(j.d.requestId);
      clearTimeout(p.timer);
      p.resolve(j.d);
    }
  }

  onEvent(fn: (e: ObsEvent) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  onClosed(fn: () => void): void { this.closeListeners.add(fn); }

  private send(op: number, d: Record<string, unknown>, ms: number, what: string): Promise<any> {
    if (this.closed) return Promise.reject(new ObsError('the connection to OBS is closed'));
    const requestId = String(this.next++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new ObsError(`OBS did not answer ${what} within ${ms} ms`)); }, ms);
      this.pending.set(requestId, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ op, d: { requestId, ...d } }));
    });
  }

  /** One request; the response data, or an ObsError with OBS's code and comment. */
  async request(requestType: string, requestData?: Record<string, unknown>, ms = 3000): Promise<any> {
    const bad = requestProblem(requestType, requestData, this);
    if (bad) throw new ObsError(`refused to send ${requestType}: ${bad}`);
    const r = await this.send(6, { requestType, ...(requestData ? { requestData } : {}) }, ms, requestType);
    if (!r.requestStatus?.result) throw new ObsError(`${requestType}: ${r.requestStatus?.comment ?? 'failed'}`, r.requestStatus?.code ?? 0);
    return r.responseData ?? {};
  }

  /** A batch. serial 'realtime' runs the requests back to back; 'frame' runs the whole batch in one tick of the video thread (unless it holds a Sleep). Failures are in the results. */
  async batch(requests: BatchRequest[], opts: { executionType?: 'realtime' | 'frame' | 'parallel'; haltOnFailure?: boolean } = {}, ms = 5000): Promise<BatchResult[]> {
    if (!requests.length) return [];
    for (const q of requests) { const bad = requestProblem(q.requestType, q.requestData, this); if (bad) throw new ObsError(`refused to send ${q.requestType} in a batch: ${bad}`); }
    const exec = { realtime: 0, frame: 1, parallel: 2 }[opts.executionType ?? 'realtime']; // RequestBatchExecutionType: SerialRealtime 0, SerialFrame 1, Parallel 2
    const r = await this.send(8, { executionType: exec, haltOnFailure: opts.haltOnFailure ?? false, requests: requests.map((q, i) => ({ requestId: `b${i}`, ...q })) }, ms, 'a batch');
    return (r.results as any[]).map((x, i) => ({ requestType: requests[i]?.requestType ?? x.requestType, ok: !!x.requestStatus?.result, code: x.requestStatus?.code ?? 0, comment: x.requestStatus?.comment, data: x.responseData }));
  }

  close(): void { this.closed = true; try { this.ws.close(); } catch { /* closed */ } }
}
