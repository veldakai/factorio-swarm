// Tiny zero-dependency OTLP/HTTP JSON emitter: one span, metric or log line per call.
// Never throws and never waits long: a failed send returns false so callers can count it.
export const OTLP_URL = process.env.SWARM_OTLP_URL ?? 'http://127.0.0.1:4318';

export type Attrs = Record<string, string | number | boolean>;
export type Resource = { service: string; attrs?: Attrs };

const nowNano = (): string => String(BigInt(Date.now()) * 1_000_000n);
const hex = (bytes: number): string => Array.from({ length: bytes }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join('');
export const newTraceId = (): string => hex(16);
export const newSpanId = (): string => hex(8);

function value(v: string | number | boolean): Record<string, unknown> {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { boolValue: v };
  return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
}

export function attrList(a: Attrs = {}): { key: string; value: Record<string, unknown> }[] {
  return Object.entries(a).map(([key, v]) => ({ key, value: value(v) }));
}

const resource = (r: Resource) => ({ attributes: attrList({ 'service.name': r.service, ...r.attrs }) });
const scope = { name: 'swarm' };

export function spanPayload(r: Resource, s: { name: string; traceId?: string; spanId?: string; parentSpanId?: string; startMs: number; endMs: number; attrs?: Attrs }) {
  const toNano = (ms: number) => String(BigInt(Math.round(ms)) * 1_000_000n);
  return {
    resourceSpans: [{
      resource: resource(r),
      scopeSpans: [{
        scope,
        spans: [{
          traceId: s.traceId ?? newTraceId(),
          spanId: s.spanId ?? newSpanId(),
          ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
          name: s.name,
          kind: 1,
          startTimeUnixNano: toNano(s.startMs),
          endTimeUnixNano: toNano(s.endMs),
          attributes: attrList(s.attrs),
        }],
      }],
    }],
  };
}

/** A gauge data point; use `sum` for a monotonic counter. */
export function metricPayload(r: Resource, m: { name: string; value: number; kind?: 'gauge' | 'sum'; unit?: string; attrs?: Attrs }) {
  const point = { asDouble: m.value, timeUnixNano: nowNano(), attributes: attrList(m.attrs) };
  const body = m.kind === 'sum' ? { sum: { dataPoints: [point], aggregationTemporality: 2, isMonotonic: true } } : { gauge: { dataPoints: [point] } };
  return { resourceMetrics: [{ resource: resource(r), scopeMetrics: [{ scope, metrics: [{ name: m.name, unit: m.unit ?? '', ...body }] }] }] };
}

export function logPayload(r: Resource, l: { body: string; severity?: string; traceId?: string; spanId?: string; atMs?: number; attrs?: Attrs }) {
  return {
    resourceLogs: [{
      resource: resource(r),
      scopeLogs: [{
        scope,
        logRecords: [{
          timeUnixNano: l.atMs === undefined ? nowNano() : String(BigInt(Math.round(l.atMs)) * 1_000_000n),
          severityText: l.severity ?? 'INFO',
          body: { stringValue: l.body },
          attributes: attrList(l.attrs),
          ...(l.traceId ? { traceId: l.traceId } : {}),
          ...(l.spanId ? { spanId: l.spanId } : {}),
        }],
      }],
    }],
  };
}

/** One point of a histogram: cumulative counts per bucket (counts has bounds.length + 1 entries), the sum and the count. */
export type Hist = { bounds: number[]; counts: number[]; sum: number; count: number };
export type MetricSet = { name: string; kind: 'gauge' | 'sum' | 'histogram'; unit?: string; points: { value?: number; hist?: Hist; attrs?: Attrs }[] };

/** Several metrics, each with many points (one per label set), in one request. Sums are cumulative and monotonic. */
export function metricsPayload(r: Resource, metrics: MetricSet[]) {
  const t = nowNano();
  const dp = (m: MetricSet) => m.points.map((p) => (m.kind === 'histogram' && p.hist
    ? { timeUnixNano: t, attributes: attrList(p.attrs), count: String(p.hist.count), sum: p.hist.sum, bucketCounts: p.hist.counts.map(String), explicitBounds: p.hist.bounds }
    : { timeUnixNano: t, attributes: attrList(p.attrs), asDouble: p.value ?? 0 }));
  const body = (m: MetricSet) => m.kind === 'sum' ? { sum: { dataPoints: dp(m), aggregationTemporality: 2, isMonotonic: true } }
    : m.kind === 'histogram' ? { histogram: { dataPoints: dp(m), aggregationTemporality: 2 } } : { gauge: { dataPoints: dp(m) } };
  return { resourceMetrics: [{ resource: resource(r), scopeMetrics: [{ scope, metrics: metrics.map((m) => ({ name: m.name, unit: m.unit ?? '', ...body(m) })) }] }] };
}

async function post(path: string, body: unknown, timeoutMs: number): Promise<boolean> {
  try {
    const res = await fetch(OTLP_URL + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    await res.arrayBuffer();
    return res.ok;
  } catch {
    return false;
  }
}

export const sendSpan = (r: Resource, s: Parameters<typeof spanPayload>[1], timeoutMs = 2000) => post('/v1/traces', spanPayload(r, s), timeoutMs);
export const sendMetric = (r: Resource, m: Parameters<typeof metricPayload>[1], timeoutMs = 2000) => post('/v1/metrics', metricPayload(r, m), timeoutMs);
export const sendMetrics = (r: Resource, ms: MetricSet[], timeoutMs = 5000) => post('/v1/metrics', metricsPayload(r, ms), timeoutMs);
export const sendLog = (r: Resource, l: Parameters<typeof logPayload>[1], timeoutMs = 2000) => post('/v1/logs', logPayload(r, l), timeoutMs);
