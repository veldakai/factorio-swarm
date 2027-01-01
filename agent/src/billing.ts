// Who pays for the Claude calls of one agent process: the owner's subscription (the claude program with its login, the default) or API
// credits (the SDK, only when --billing api asks for it). One choice for the operator, its stronger model, the reflexes and the planner:
// nothing here ever goes from one to the other by itself.
import path from 'node:path';
import { ClaudeLogin, type Billing } from '../../rig/src/claude-login.ts';
import { paceOf, paceOn, planFile, PlanLimit, readPlan } from '../../rig/src/plan-limit.ts';
import { Budget, type BudgetHold } from './budget.ts';
import { askJson, ClaudeCliModel, clearTemp, type CliOptions } from './claude-cli.ts';
import { STRONG_CAP_USD_PER_HOUR, STRONG_MODEL } from './defaults.ts';
import { ByEffort, readEffort, type Effort, type EffortSetting } from './effort.ts';
import { AnthropicModel, textOf, type Model } from './model.ts';
import { AnthropicPlanModel, PLAN_CALL_MS, PLAN_MAX_TOKENS, PLAN_SCHEMA, PLANNER_MODEL, type PlanModel } from './planner.ts';
import { ASK_MS, type AskReflect } from './reflect-run.ts';
import { SCHEMA as REFLECT_SCHEMA } from './reflect.ts';
import { HaikuProvider, REFLEX_MODEL, type ReflexProvider } from './reflex.ts';
import { TwoModels } from './two-models.ts';

export type Claude = {
  model: Model; reflexes: ReflexProvider; /** The next stronger model for a reflex the first gave no answer to (an owner's chat line). */ strongReflexes?: ReflexProvider; planModel?: PlanModel;
  /** The question of the look back (reflect.ts), to the agent's everyday model, the full one to that of its settings. */ reflect?: AskReflect;
  /** Set while the plan has no room: Budget asks it before every step. */ hold?: BudgetHold;
  /** Fails with a clear line before anything touches the game. */ ready(): Promise<void>;
  /** For the end of the run. */ lines(): string[];
  close(): void;
};
export type ClaudeOptions = { agent: string; billing: Billing; maxShare: number; model: string; stay?: boolean; /** The game's folder, for its pace setting. */ gameDir?: string; /** Tests: the plan's state file. */ planState?: string; strongCapUsdPerHour?: number; planner?: boolean; runtime: string; /** Tests: the login and the plan file. */ login?: CliOptions['login']; limit?: CliOptions['limit'] };

type Common = Pick<CliOptions, 'login' | 'limit' | 'agent'>;
/**
 * Room for one typed answer. Haiku 5.5 thinks through the program although MAX_THINKING_TOKENS is 0 (measured: 166 of 273 output tokens for a
 * 25 token answer, more for a longer line), so a limit close to the answer cuts it. Only what is used counts.
 */
export const REFLEX_MAX_TOKENS = 3000;
/** The reflexes: one short process per question, low effort. */
export const cliReflexes = (c: Common, model: string = REFLEX_MODEL): ReflexProvider => ({
  id: model,
  complete: (q, signal) => askJson({ ...c, model, effort: 'low', maxTokens: REFLEX_MAX_TOKENS, timeoutMs: 30_000, think: false }, q, signal),
});
export const cliPlanModel = (c: Common, model: string = PLANNER_MODEL): PlanModel => ({
  id: model,
  call: (system, user, signal) => askJson({ ...c, model, effort: 'medium', maxTokens: PLAN_MAX_TOKENS, timeoutMs: PLAN_CALL_MS - 10_000 }, { system, user, schema: PLAN_SCHEMA }, signal),
});

/** A look back: the agent's own model in a short process of its own, so the conversation of its task is not touched. */
export const REFLECT_MAX_TOKENS = 4000;
export const cliReflect = (c: Common, everyday: string): AskReflect => (system, user, signal, model = everyday, schema = REFLECT_SCHEMA) =>
  askJson({ ...c, model, effort: 'low', maxTokens: REFLECT_MAX_TOKENS, timeoutMs: ASK_MS }, { system, user, schema }, signal);
const apiReflect = (everyday: string): AskReflect => async (system, user, signal, model = everyday, schema = REFLECT_SCHEMA) => {
  const m = new AnthropicModel({ model, effort: 'low', maxTokens: REFLECT_MAX_TOKENS, timeoutMs: ASK_MS }), r = await m.call({ system: `${system}\n\nAnswer with one JSON object of this schema and nothing else: ${JSON.stringify(schema)}`, tools: [], messages: [{ role: 'user', content: user }] }, signal); return { text: textOf(r.content), usage: r.usage, model: r.model };
};

export function claudeFor(o: ClaudeOptions): Claude {
  const dir = path.join(o.runtime, 'agents', o.agent);
  /** Live play on Haiku has a stronger model for some tasks. */
  const mixed = (every: Model, strong: () => Model, hold?: BudgetHold, paced?: Pick<ConstructorParameters<typeof TwoModels>[0], 'pace' | 'low'>): Model => (o.stay && /haiku/.test(every.id)
    ? new TwoModels({ every, strong: strong(), budget: new Budget({ capUsdPerHour: o.strongCapUsdPerHour ?? STRONG_CAP_USD_PER_HOUR, file: path.join(dir, 'strong-spend.json'), ...(hold ? { hold } : {}) }), ...paced }) : every);
  /** A task model whose effort the game's effort setting may change between tasks; one model object per model and effort, made by make. */
  const byEffort = (make: (model: string, effort: Effort) => Model) => {
    const kept = new Map<string, Model>();
    const at = (model: string, effort: Effort): Model => kept.get(`${model} ${effort}`) ?? kept.set(`${model} ${effort}`, make(model, effort)).get(`${model} ${effort}`)!;
    return { at, set: (model: string, which: keyof EffortSetting, builtIn: Effort): Model => new ByEffort(() => at(model, readEffort(o.gameDir)[which] ?? builtIn)) };
  };
  if (o.billing === 'api') {
    const api = byEffort((model, effort) => new AnthropicModel({ model, effort }));
    return { model: mixed(api.set(o.model, 'everyday', 'medium'), () => api.set(STRONG_MODEL, 'strong', 'low')), reflexes: new HaikuProvider(), reflect: apiReflect(o.model),
      ...(o.planner ? { planModel: new AnthropicPlanModel() } : {}), ready: async () => {}, lines: () => [], close: () => {} };
  }
  const login = o.login ?? new ClaudeLogin({ configDir: path.join(dir, 'claude') });
  const limit = o.limit ?? new PlanLimit({ maxShare: o.maxShare });
  const common: Common = { login, limit, agent: o.agent };
  const made: ClaudeCliModel[] = [];
  const cli = (model: string, effort: CliOptions['effort']): ClaudeCliModel => { const m = new ClaudeCliModel({ model, effort, ...common }); made.push(m); return m; };
  const pace = () => (paceOn(o.gameDir) ? paceOf(readPlan(o.planState ?? planFile()), Date.now()) : { level: 0 as const, reason: 'switched off' });
  const tasks = byEffort(cli);
  // Pace at level 2 asks for `low` itself, so it wins over the effort setting.
  const model = mixed(tasks.set(o.model, 'everyday', 'medium'), () => tasks.set(STRONG_MODEL, 'strong', 'low'), () => limit.hold(STRONG_MODEL), { pace, low: () => tasks.at(o.model, 'low') });
  return {
    model, reflexes: cliReflexes(common), strongReflexes: cliReflexes(common, STRONG_MODEL), reflect: cliReflect(common, o.model), ...(o.planner ? { planModel: cliPlanModel(common) } : {}), hold: () => limit.hold(o.model),
    ready: () => { clearTemp(o.agent); return login.prepare(); },
    lines: () => made.filter((m) => m.stats.calls).map((m) => `claude ${m.id}: ${m.stats.calls} calls, ${m.stats.started} processes, ${m.stats.replayed} of them given an earlier history`),
    close: () => { for (const m of made) m.close(); },
  };
}
