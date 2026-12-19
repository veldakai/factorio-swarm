// Tracing: spans shaped like OpenTelemetry spans, written as JSON lines. The Tracer interface is all
// the loop knows. The file is the source of truth; an optional second sink (telemetry.ts, OTLP) gets the same records.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export type AttrValue = string | number | boolean | string[] | number[];
export type Attrs = Record<string, AttrValue>;
export type StatusCode = 'UNSET' | 'OK' | 'ERROR';

/** One finished span, one line of the trace file. Times are unix nanoseconds as strings, as in OTLP JSON. */
export type SpanRecord = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: 'INTERNAL' | 'CLIENT';
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status: { code: StatusCode; message?: string };
  attributes: Attrs;
  resource: Attrs;
};

export interface Span {
  readonly traceId: string;
  readonly spanId: string;
  setAttributes(a: Attrs): void;
  setStatus(code: StatusCode, message?: string): void;
  end(): void;
}

export interface Tracer {
  /** A span without a parent starts a new trace. */
  startSpan(name: string, opts?: { parent?: Span; attributes?: Attrs; kind?: 'INTERNAL' | 'CLIENT' }): Span;
}

const nano = (ms: number) => (BigInt(Math.round(ms)) * 1_000_000n).toString();
const hexId = (bytes: number) => randomBytes(bytes).toString('hex');

/** A tracer that hands each finished span to sink. resource attributes are copied onto every record. */
export function createTracer(opts: { sink: (r: SpanRecord) => void; resource?: Attrs; now?: () => number; newId?: (bytes: number) => string }): Tracer {
  const now = opts.now ?? Date.now;
  const newId = opts.newId ?? hexId;
  const resource = opts.resource ?? {};
  return {
    startSpan(name, o = {}) {
      const traceId = o.parent?.traceId ?? newId(16);
      const spanId = newId(8);
      const start = now();
      const attributes: Attrs = { ...o.attributes };
      let status: SpanRecord['status'] = { code: 'UNSET' };
      let ended = false;
      return {
        traceId,
        spanId,
        setAttributes(a) { Object.assign(attributes, a); },
        setStatus(code, message) { status = message === undefined ? { code } : { code, message }; },
        end() {
          if (ended) return;
          ended = true;
          opts.sink({
            traceId, spanId, parentSpanId: o.parent?.spanId ?? null, name, kind: o.kind ?? 'INTERNAL',
            startTimeUnixNano: nano(start), endTimeUnixNano: nano(now()), status, attributes, resource,
          });
        },
      };
    },
  };
}

/** Appends each span as one JSON line. The directory and file appear with the first span. */
export function fileSink(file: string): (r: SpanRecord) => void {
  let made = false;
  return (r) => {
    if (!made) { fs.mkdirSync(path.dirname(file), { recursive: true }); made = true; }
    fs.appendFileSync(file, JSON.stringify(r) + '\n');
  };
}

/** runtime/traces/RUN/AGENT.jsonl */
export const traceFile = (tracesDir: string, run: string, agent: string) => path.join(tracesDir, run, `${agent}.jsonl`);

/**
 * A tracer writing to runtime/traces/RUN/AGENT.jsonl, with the run and agent as resource attributes.
 * also receives each record after it is written; it must not throw or wait (a throw is swallowed).
 */
export function fileTracer(tracesDir: string, run: string, agent: string, also?: (r: SpanRecord) => void): { tracer: Tracer; file: string } {
  const file = traceFile(tracesDir, run, agent);
  const toFile = fileSink(file);
  const sink = (r: SpanRecord) => {
    toFile(r);
    try { also?.(r); } catch { /* a second sink never breaks the run */ }
  };
  const tracer = createTracer({ sink, resource: { 'service.name': 'factorio-swarm', 'swarm.run': run, 'swarm.agent': agent } });
  return { tracer, file };
}
