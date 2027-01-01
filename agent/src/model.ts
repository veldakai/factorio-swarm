// The model seam: one Model interface, the Anthropic implementation, and a scripted one for tests.
// The loop only sees these plain types; SDK types stay inside AnthropicModel.
import Anthropic from '@anthropic-ai/sdk';
import { priceFor, type Usage } from './budget.ts';
import { DEFAULT_MODEL } from './defaults.ts';

/** A content block as the API sends and accepts it. Thinking blocks must be passed back unchanged, so blocks stay opaque. */
export type Block = { type: string; [k: string]: unknown };
export type ToolUseBlock = { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };
export type Message = { role: 'user' | 'assistant'; content: string | Block[] };
export type ToolSpec = { name: string; description: string; input_schema: Record<string, unknown> };

export type StopReason =
  | 'end_turn' | 'tool_use' | 'max_tokens' | 'pause_turn' | 'refusal' | 'stop_sequence'
  | 'model_context_window_exceeded' | 'compaction';

export type ModelRequest = { system: string; tools: ToolSpec[]; messages: Message[] };
export type ModelResponse = {
  content: Block[];
  stopReason: StopReason;
  usage: Usage;
  /** The model that produced the answer (differs from the requested one after a refusal fallback). */
  model: string;
  /** The thinking effort this call was made at (low to max); absent when the model takes none. */
  effort?: string;
  stopDetails?: { category: string | null; explanation?: string | null };
};

export interface Model {
  /** The requested model id. */
  readonly id: string;
  /** One call. Throws ModelError. Must honour signal. */
  call(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse>;
}

export type ModelErrorKind = 'auth' | 'billing' | 'rate_limit' | 'overloaded' | 'bad_request' | 'connection' | 'aborted' | 'api' | 'client' | 'script' | 'unknown';

export class ModelError extends Error {
  readonly kind: ModelErrorKind;
  readonly status?: number;
  constructor(kind: ModelErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'ModelError';
    this.kind = kind;
    this.status = status;
  }
}

export const textOf = (blocks: Block[]): string =>
  blocks.filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('\n').trim();

export const toolUses = (blocks: Block[]): ToolUseBlock[] => blocks.filter((b): b is ToolUseBlock => b.type === 'tool_use');

// ---------- Anthropic ----------

export type AnthropicModelOptions = {
  model?: string;
  client?: Pick<Anthropic, 'beta'>;
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  timeoutMs?: number;
};

/**
 * Messages API, not streamed (replies here are short tool calls). Tools and system are the stable prefix: one
 * cache breakpoint on the system block covers both, and a top-level breakpoint caches the growing conversation.
 * Adaptive thinking. Where the model offers it, a refused request is retried server side on the fallback model.
 */
export class AnthropicModel implements Model {
  readonly id: string;
  private readonly client: Pick<Anthropic, 'beta'>;
  private readonly maxTokens: number;
  private readonly effort: NonNullable<AnthropicModelOptions['effort']>;

  constructor(o: AnthropicModelOptions = {}) {
    this.id = o.model ?? DEFAULT_MODEL;
    this.client = o.client ?? new Anthropic({ timeout: o.timeoutMs ?? 120_000 });
    this.maxTokens = o.maxTokens ?? 16_000;
    this.effort = o.effort ?? 'medium';
  }

  async call(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
    let res;
    try {
      res = await this.client.beta.messages.create(
        {
          model: this.id,
          max_tokens: this.maxTokens,
          thinking: { type: 'adaptive' },
          output_config: { effort: this.effort },
          cache_control: { type: 'ephemeral' },
          system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
          tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as Anthropic.Beta.BetaTool['input_schema'] })),
          messages: req.messages as unknown as Anthropic.Beta.BetaMessageParam[],
          ...(priceFor(this.id).fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        },
        { signal },
      );
    } catch (e) {
      throw toModelError(e);
    }
    const u = res.usage;
    return {
      content: res.content as unknown as Block[],
      stopReason: res.stop_reason ?? 'end_turn',
      usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 },
      model: res.model,
      effort: this.effort,
      stopDetails: res.stop_details ? { category: res.stop_details.category, explanation: res.stop_details.explanation } : undefined,
    };
  }
}

/** Maps SDK errors by class, most specific first. Never by message text. */
export function toModelError(e: unknown): ModelError {
  if (e instanceof ModelError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof Anthropic.CredentialsError || e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return new ModelError('auth', msg, (e as { status?: number }).status);
  if (e instanceof Anthropic.PaymentRequiredError) return new ModelError('billing', msg, 402);
  if (e instanceof Anthropic.RateLimitError) return new ModelError('rate_limit', msg, 429);
  if (e instanceof Anthropic.OverloadedError || e instanceof Anthropic.ServiceUnavailableError) return new ModelError('overloaded', msg, e.status);
  if (e instanceof Anthropic.BadRequestError) return new ModelError('bad_request', msg, 400);
  if (e instanceof Anthropic.APIUserAbortError) return new ModelError('aborted', msg);
  if (e instanceof Anthropic.APIConnectionError) return new ModelError('connection', msg);
  if (e instanceof Anthropic.APIError) return new ModelError('api', msg, e.status);
  // Raised by the SDK before anything is sent; in practice credentials that cannot be resolved or refreshed.
  if (e instanceof Anthropic.AnthropicError) return new ModelError('client', msg);
  return new ModelError('unknown', msg);
}

// ---------- Scripted (tests) ----------

export type ScriptStep =
  | ModelResponse
  | ModelError
  | ((req: ModelRequest, signal: AbortSignal) => Promise<ModelResponse> | ModelResponse);

const zero: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Builds a response. Defaults: end_turn, small usage, the model id given. */
export function reply(content: Block[], o: Partial<Omit<ModelResponse, 'content'>> = {}): ModelResponse {
  return { content, stopReason: 'end_turn', usage: { ...zero, input: 100, output: 10 }, model: 'claude-sonnet-5-5', ...o };
}
export const say = (text: string, o: Partial<Omit<ModelResponse, 'content'>> = {}) => reply([{ type: 'text', text }], o);
/** One turn of tool calls: [name, input] pairs, ids t1, t2... */
export const calls = (list: [string, Record<string, unknown>][], o: Partial<Omit<ModelResponse, 'content'>> = {}) =>
  reply(list.map(([name, input], i) => ({ type: 'tool_use', id: `t${i + 1}`, name, input })), { stopReason: 'tool_use', ...o });

/** Plays a fixed list of answers in order and keeps a copy of every request it saw. */
export class ScriptedModel implements Model {
  readonly id: string;
  readonly requests: ModelRequest[] = [];
  private i = 0;
  private readonly steps: ScriptStep[];

  constructor(steps: ScriptStep[], id = 'claude-sonnet-5-5') {
    this.steps = steps;
    this.id = id;
  }

  async call(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse> {
    this.requests.push(JSON.parse(JSON.stringify(req)));
    const step = this.steps[this.i++];
    if (!step) throw new ModelError('script', 'scripted model has no more answers');
    if (step instanceof ModelError) throw step;
    return typeof step === 'function' ? step(req, signal) : step;
  }
}
