// Constants shared by the CLI parsing and the model code, kept free of the SDK import.

/** The operator rung's model (docs/agents.md, decision ladder). */
export const DEFAULT_MODEL = 'claude-sonnet-5-5';

/** Live play (--stay) on Haiku: the model for the owner's first jobs and for goals that failed before (two-models.ts), and what it may cost per agent and hour. The agent's own cap counts it too. */
export const STRONG_MODEL = 'claude-sonnet-5-6';
export const STRONG_CAP_USD_PER_HOUR = 0.6;
