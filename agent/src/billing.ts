// Who pays for the Claude calls of one agent process: the owner's subscription (the claude program with its login, the default) or API
// credits (the SDK, only when --billing api asks for it). One choice for the operator, its stronger model, the reflexes and the planner:
// nothing here ever goes from one to the other by itself.
import path from 'node:path';
import { ClaudeLogin, type Billing } from '../../rig/src/claude-login.ts';
import { PlanLimit } from '../../rig/src/plan-limit.ts';
import { Budget, type BudgetHold } from './budget.ts';
import { askJson, ClaudeCliModel, clearTemp, type CliOptions } from './claude-cli.ts';
import { STRONG_CAP_USD_PER_HOUR, STRONG_MODEL } from './defaults.ts';
import { AnthropicModel, type Model } from './model.ts';
import { AnthropicPlanModel, PLAN_CALL_MS, PLAN_MAX_TOKENS, PLAN_SCHEMA, PLANNER_MODEL, type PlanModel } from './planner.ts';
import { HaikuProvider, REFLEX_MODEL, type ReflexProvider } from './reflex.ts';
import { TwoModels } from './two-models.ts';

export type Claude = {
  model: Model; reflexes: ReflexProvider; planModel?: PlanModel;
  /** Set while the plan has no room: Budget asks it before every step. */ hold?: BudgetHold;
  /** Fails with a clear line before anything touches the game. */ ready(): Promise<void>;
  /** For the end of the run. */ lines(): string[];
  close(): void;
};
export type ClaudeOptions = { agent: string; billing: Billing; maxShare: number; model: string; stay?: boolean; strongCapUsdPerHour?: number; planner?: boolean; runtime: string; /** Tests: the login and the plan file. */ login?: CliOptions['login']; limit?: CliOptions['limit'] };

type Common = Pick<CliOptions, 'login' | 'limit' | 'agent'>;
/** The reflexes: one short process per question, no thinking. */
export const cliReflexes = (c: Common, model: string = REFLEX_MODEL): ReflexProvider => ({
  id: model,
  complete: (q, signal) => askJson({ ...c, model, effort: 'low', maxTokens: 400, timeoutMs: 30_000, think: false }, q, signal),
});
export const cliPlanModel = (c: Common, model: string = PLANNER_MODEL): PlanModel => ({
  id: model,
  call: (system, user, signal) => askJson({ ...c, model, effort: 'medium', maxTokens: PLAN_MAX_TOKENS, timeoutMs: PLAN_CALL_MS - 10_000 }, { system, user, schema: PLAN_SCHEMA }, signal),
});

export function claudeFor(o: ClaudeOptions): Claude {
  const dir = path.join(o.runtime, 'agents', o.agent);
  /** Live play on Haiku has a stronger model for some tasks. */
  const mixed = (every: Model, strong: () => Model, hold?: BudgetHold): Model => (o.stay && /haiku/.test(every.id)
    ? new TwoModels({ every, strong: strong(), budget: new Budget({ capUsdPerHour: o.strongCapUsdPerHour ?? STRONG_CAP_USD_PER_HOUR, file: path.join(dir, 'strong-spend.json'), ...(hold ? { hold } : {}) }) }) : every);
  if (o.billing === 'api') {
    return { model: mixed(new AnthropicModel({ model: o.model }), () => new AnthropicModel({ model: STRONG_MODEL, effort: 'low' })), reflexes: new HaikuProvider(),
      ...(o.planner ? { planModel: new AnthropicPlanModel() } : {}), ready: async () => {}, lines: () => [], close: () => {} };
  }
  const login = o.login ?? new ClaudeLogin({ configDir: path.join(dir, 'claude') });
  const limit = o.limit ?? new PlanLimit({ maxShare: o.maxShare });
  const common: Common = { login, limit, agent: o.agent };
  const made: ClaudeCliModel[] = [];
  const cli = (model: string, effort: CliOptions['effort']): ClaudeCliModel => { const m = new ClaudeCliModel({ model, effort, ...common }); made.push(m); return m; };
  const model = mixed(cli(o.model, 'medium'), () => cli(STRONG_MODEL, 'low'), () => limit.hold(STRONG_MODEL));
  return {
    model, reflexes: cliReflexes(common), ...(o.planner ? { planModel: cliPlanModel(common) } : {}), hold: () => limit.hold(o.model),
    ready: () => { clearTemp(o.agent); return login.prepare(); },
    lines: () => made.filter((m) => m.stats.calls).map((m) => `claude ${m.id}: ${m.stats.calls} calls, ${m.stats.started} processes, ${m.stats.replayed} of them given an earlier history`),
    close: () => { for (const m of made) m.close(); },
  };
}
