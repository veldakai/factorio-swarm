// Prices and the spend cap. The clock is injected so tests can move time; the spend can be kept in a file
// so the cap holds across process restarts. Beside that file, which is pruned, every spend is also appended to a
// ledger that is never pruned: the play session's total is summed from it (rig/src/play.ts sessionSpend).
import fs from 'node:fs';
import path from 'node:path';

/** Tokens of one model call, by billing kind. input is the uncached part only. */
export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** USD per million tokens. cacheWrite is the 5-minute rate, which is what we use. fallback: server-side refusal fallback is offered. */
export type Price = { input: number; output: number; cacheRead: number; cacheWrite: number; fallback: boolean };

// From docs/agents.md "Runtime choices" and the claude-api skill (model table, prompt-caching economics).
// Haiku 5.5 cache rates are the generic 0.1x read and 1.25x write; the others are quoted rates.
export const PRICES: Record<string, Price> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, fallback: false },
  // Jev: $0.042 per million input tokens, output free (docs.typesafe.ai/go/models.md; half price on input until 2026-12-31 is not counted).
  'jev-1.16.0': { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0, fallback: false },
  'jev-1.14.0': { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0, fallback: false },
  'jev-1.13.0': { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0, fallback: false },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, fallback: false },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, fallback: true },
  'claude-sonnet-5-6': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, fallback: true },
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, fallback: true },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, fallback: true },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, fallback: true },
};

// A model missing from the table is billed at the dearest rates, so the cap errs on the safe side.
const UNKNOWN: Price = PRICES['claude-fable-5-2'];

export const priceFor = (model: string): Price => PRICES[model] ?? UNKNOWN;

export function costUsd(model: string, u: Usage): number {
  const p = priceFor(model);
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6;
}

export type BudgetCheck =
  | { ok: true; spent: number; cap: number }
  | { ok: false; spent: number; cap: number; resumeAtMs: number; reason: string };

/** spend.json -> spend.ledger.jsonl */
export const ledgerPath = (file: string): string => file.replace(/\.json$/, '') + '.ledger.jsonl';

/** Something besides the money that forbids calls for now (a used-up subscription window): until when, and why. */
export type BudgetHold = () => { untilMs: number; reason: string } | undefined;

/** Spend cap per agent over a rolling window (one hour). Ask before every model call. */
export class Budget {
  readonly capUsdPerHour: number;
  private readonly now: () => number;
  private readonly windowMs: number;
  private entries: { at: number; usd: number }[] = [];
  private readonly file?: string;
  private readonly hold?: BudgetHold;

  /** file: where the spend entries are kept (runtime/agents/AGENT/spend.json). Loaded now, pruned to the window, saved on every spend. */
  constructor(opts: { capUsdPerHour: number; now?: () => number; windowMs?: number; file?: string; hold?: BudgetHold }) {
    if (!(opts.capUsdPerHour >= 0)) throw new Error('cap must be a number of dollars per hour, 0 or more');
    this.capUsdPerHour = opts.capUsdPerHour;
    this.now = opts.now ?? Date.now;
    this.windowMs = opts.windowMs ?? 3_600_000;
    this.file = opts.file;
    this.hold = opts.hold;
    if (this.file && fs.existsSync(this.file)) {
      // An unreadable file must stop the run: ignoring it would silently lift the cap.
      let raw: unknown;
      try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { throw new Error(`spend file ${this.file} is unreadable: ${(e as Error).message}`); }
      if (!Array.isArray(raw) || raw.some((e) => typeof e?.at !== 'number' || typeof e?.usd !== 'number')) throw new Error(`spend file ${this.file} is malformed`);
      this.entries = raw;
      this.spent(); // prune
    }
  }

  spend(usd: number): void {
    const at = this.now();
    this.entries.push({ at, usd });
    if (this.file) {
      this.spent(); // keep the file small
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      // One append per spend: nothing already written can be lost, also when a process is replaced or dies.
      fs.appendFileSync(ledgerPath(this.file), JSON.stringify({ at, usd }) + '\n');
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.entries));
      fs.renameSync(tmp, this.file);
    }
  }

  /** Dollars spent inside the window. */
  spent(): number {
    const from = this.now() - this.windowMs;
    this.entries = this.entries.filter((e) => e.at > from);
    return this.entries.reduce((a, e) => a + e.usd, 0);
  }

  /** ok while the window's spend is under the cap. One call can overshoot the cap; the next check then fails. */
  check(): BudgetCheck {
    const spent = this.spent();
    const cap = this.capUsdPerHour;
    const held = this.hold?.();
    if (held) return { ok: false, spent, cap, resumeAtMs: held.untilMs, reason: held.reason };
    if (spent < cap) return { ok: true, spent, cap };
    // The earliest moment enough old spend has aged out of the window to get back under the cap.
    let left = spent;
    let resumeAtMs = this.now();
    for (const e of this.entries) {
      if (left < cap) break;
      left -= e.usd;
      resumeAtMs = e.at + this.windowMs;
    }
    const when = new Date(resumeAtMs).toISOString().slice(11, 19);
    return {
      ok: false, spent, cap, resumeAtMs,
      reason: `spend cap reached: $${spent.toFixed(4)} spent in the last hour, cap $${cap.toFixed(2)} per hour; can continue at ${when} UTC`,
    };
  }
}
