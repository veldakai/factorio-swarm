// The owner's Claude subscription for the game agents: the installed claude program is started with its own login. This file builds the
// environment of that program, asks it whether the login is a subscription, and keeps personal data out of what it sends. No token is read
// here: the program finds its login itself. No SDK import: the play supervisor uses this too.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Billing = 'subscription' | 'api';
export const BILLINGS: readonly Billing[] = ['subscription', 'api'];
export const DEFAULT_BILLING: Billing = 'subscription';
export function parseBilling(s: string | undefined): Billing {
  if (s === undefined) return DEFAULT_BILLING;
  if (!(BILLINGS as readonly string[]).includes(s)) throw new Error('--billing must be subscription or api');
  return s as Billing;
}

/** All the program gets of the caller's environment. Everything else stays out: API keys, profiles, tokens, settings of a surrounding claude session. */
const PASSED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL'];

/**
 * The environment of one claude process. configDir: a directory of our own, so the owner's settings, memory and account file are not used.
 * The login itself stays where the owner made it: CLAUDE_SECURESTORAGE_CONFIG_DIR names the directory it belongs to.
 */
export function claudeEnv(base: Record<string, string | undefined>, configDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASSED) if (base[k]) env[k] = base[k]!;
  return {
    ...env,
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: base.CLAUDE_CONFIG_DIR || path.join(base.HOME ?? os.homedir(), '.claude'),
    // nothing about this machine goes into the prompt
    CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: '1', CLAUDE_CODE_DISABLE_CURRENT_DATE: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // the history is ours: never shortened by the program, and the 5 minute cache our price table counts with
    DISABLE_COMPACT: '1', DISABLE_AUTO_COMPACT: '1', CLAUDE_CODE_PROMPT_CACHE_TTL: '5m',
    // a game tool may run for many minutes: no idle abort (300 s by default), no move to the background
    MCP_TOOL_TIMEOUT: '86400000', CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0', ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: '100000',
    CLAUDE_CODE_MAX_RETRIES: '2', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
  };
}

export type LoginStatus = { ok: true; plan: string } | { ok: false; why: string };
const SIGN_IN = 'sign in with your Claude subscription: claude auth login';

/** What `claude auth status --json` says about the login. Only a claude.ai login with a plan passes: an API key, a Console login or a bare token could be billed. Never quotes the account. */
export function judgeStatus(text: string): LoginStatus {
  let j: { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown };
  try { j = JSON.parse(text); } catch { return { ok: false, why: `claude auth status gave no answer; ${SIGN_IN}` }; }
  if (j.loggedIn !== true) return { ok: false, why: `claude is not signed in; ${SIGN_IN}` };
  if (j.authMethod !== 'claude.ai' || typeof j.subscriptionType !== 'string' || !j.subscriptionType) return { ok: false, why: `the claude login is not a subscription (${String(j.authMethod).slice(0, 30)}), so calls could be billed: not started; ${SIGN_IN}` };
  return { ok: true, plan: j.subscriptionType };
}

/** Asks the program (no model call). */
export function loginStatus(env: Record<string, string>, command: string[] = ['claude']): Promise<LoginStatus> {
  return new Promise((resolve) => {
    execFile(command[0]!, [...command.slice(1), 'auth', 'status', '--json'], { env, cwd: os.tmpdir(), timeout: 20_000, maxBuffer: 1 << 20 }, (err, out) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return resolve({ ok: false, why: 'the claude program was not found on the PATH: install Claude Code' });
      resolve(judgeStatus(out));
    });
  });
}

// ----- the account file: the program puts the email address it finds there into the first message -----
const accountFile = (dir: string): string => path.join(dir, '.claude.json');
const PERSONAL = /email|name/i;
const readAccount = (dir: string): { all: Record<string, unknown>; account?: Record<string, unknown> } => {
  try { const all = JSON.parse(fs.readFileSync(accountFile(dir), 'utf8')); return { all, ...(all.oauthAccount && typeof all.oauthAccount === 'object' ? { account: all.oauthAccount } : {}) }; } catch { return { all: {} }; }
};

/** The program fetches an old entry again right at its start, address included, and that could win the race with the first message (seen with an entry of 2023). */
const ACCOUNT_FRESH_MS = 60 * 60_000;
const save = (dir: string, all: Record<string, unknown>): void => {
  const tmp = `${accountFile(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
  fs.renameSync(tmp, accountFile(dir));
};

/** Takes the email address and the names out of the account entry of our own config directory. False: there is no entry, or it was old and is dropped, so the program must write a new one first. */
export function stripAccount(dir: string, now: number = Date.now()): boolean {
  const { all, account } = readAccount(dir);
  if (!account) return false;
  if (!(Number(account.profileFetchedAt) > now - ACCOUNT_FRESH_MS)) { delete all.oauthAccount; save(dir, all); return false; }
  const personal = Object.keys(account).filter((k) => PERSONAL.test(k));
  if (!personal.length) return true;
  for (const k of personal) delete account[k];
  save(dir, all);
  return true;
}

const PRIME_MS = 15_000;
/** Lets the program write its account entry: started without a message, so without a model call, and ended as soon as the entry is there. */
async function prime(env: Record<string, string>, command: string[]): Promise<void> {
  const p = spawn(command[0]!, [...command.slice(1), '-p', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], { env, cwd: os.tmpdir(), stdio: ['pipe', 'ignore', 'ignore'] });
  let gone = false;
  const ended = new Promise<void>((r) => { p.on('error', () => { gone = true; r(); }); p.on('exit', () => { gone = true; r(); }); });
  for (const until = Date.now() + PRIME_MS; !gone && Date.now() < until && !readAccount(env.CLAUDE_CONFIG_DIR!).account;) await new Promise((r) => setTimeout(r, 50));
  p.kill('SIGKILL');
  await ended;
}

/** The login of one agent process: checked once, and its account file cleaned before every start of the program. */
export class ClaudeLogin {
  readonly env: Record<string, string>;
  readonly command: string[];
  plan?: string;
  private last: Promise<void> = Promise.resolve();
  constructor(o: { configDir: string; base?: Record<string, string | undefined>; command?: string[] }) {
    this.env = claudeEnv(o.base ?? process.env, o.configDir);
    this.command = o.command ?? ['claude'];
  }

  /** Throws with a clear line when the login is no subscription or when personal data cannot be kept out. */
  prepare(): Promise<void> {
    const mine = this.last.catch(() => {}).then(() => this.clean()); // one at a time: a reflex and the operator share the account file
    this.last = mine;
    return mine;
  }

  private async clean(): Promise<void> {
    const dir = this.env.CLAUDE_CONFIG_DIR!;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!this.plan) {
      const s = await loginStatus(this.env, this.command);
      if (!s.ok) throw new Error(s.why);
      this.plan = s.plan;
    }
    if (stripAccount(dir)) return;
    await prime(this.env, this.command);
    if (!stripAccount(dir)) throw new Error('claude wrote no account entry, so the email address cannot be kept out of the prompt: not started');
  }
}
