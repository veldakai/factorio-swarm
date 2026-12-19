-- Records of the project, loaded by "swarm obs load" from the project's own files.
-- Every table has a natural key so the loader can upsert; no foreign keys, so a partial load never fails.

CREATE TABLE swarm.stage (
  id text PRIMARY KEY, title text NOT NULL, goal text NOT NULL, ord int NOT NULL
);
COMMENT ON TABLE swarm.stage IS 'Loaded from status/build-matrix.json (stages).';

CREATE TABLE swarm.track (
  id text PRIMARY KEY, title text NOT NULL, ord int NOT NULL
);
COMMENT ON TABLE swarm.track IS 'Loaded from status/build-matrix.json (tracks).';

CREATE TABLE swarm.item (
  id text PRIMARY KEY, title text NOT NULL, track text NOT NULL, stage text NOT NULL,
  state text NOT NULL, note text, changed date
);
COMMENT ON TABLE swarm.item IS 'Loaded from status/build-matrix.json (cells.items): the build matrix.';

CREATE TABLE swarm.phase_event (
  item text NOT NULL, phase text NOT NULL, occurred_at timestamptz NOT NULL,
  agent text, model text, note text, commit_hash text, run_id text,
  PRIMARY KEY (item, occurred_at, phase)
);
CREATE INDEX phase_event_time ON swarm.phase_event (occurred_at);
COMMENT ON TABLE swarm.phase_event IS 'Loaded from status/work-log.jsonl (lines with a phase).';

CREATE TABLE swarm.spend_line (
  item text NOT NULL, occurred_at timestamptz NOT NULL, role text NOT NULL,
  agent text, model text, tokens bigint NOT NULL, ms bigint, est_cost_usd double precision NOT NULL,
  PRIMARY KEY (item, occurred_at, role)
);
COMMENT ON TABLE swarm.spend_line IS 'Loaded from status/work-log.jsonl (hand-entered spend lines); cost is a blended estimate.';

CREATE TABLE swarm.commit (
  hash text PRIMARY KEY, committed_at timestamptz NOT NULL, author text NOT NULL, subject text NOT NULL,
  files_changed int NOT NULL, insertions int NOT NULL, deletions int NOT NULL, item text
);
CREATE INDEX commit_time ON swarm.commit (committed_at);
CREATE INDEX commit_item ON swarm.commit (item);
COMMENT ON TABLE swarm.commit IS 'Loaded from git log --numstat; item from the work log commit field or the item id in the subject, else null.';

CREATE TABLE swarm.session (
  id text PRIMARY KEY, started_at timestamptz, ended_at timestamptz
);
COMMENT ON TABLE swarm.session IS 'Loaded from the Claude Code transcripts directory (timestamps only).';

CREATE TABLE swarm.run (
  id text PRIMARY KEY, session_id text NOT NULL, kind text NOT NULL, role text NOT NULL,
  agent_type text, model text, calls int NOT NULL, first_at timestamptz, last_at timestamptz
);
CREATE INDEX run_session ON swarm.run (session_id);
COMMENT ON TABLE swarm.run IS 'Loaded from Claude Code transcripts (ids, models, times; never text). The lead session is a run of role lead with id = session id.';

CREATE TABLE swarm.run_usage (
  run_id text NOT NULL, item text NOT NULL DEFAULT '', model text NOT NULL,
  input bigint NOT NULL, output bigint NOT NULL, cache_read bigint NOT NULL, cache_write bigint NOT NULL,
  calls int NOT NULL, cost_usd double precision NOT NULL,
  PRIMARY KEY (run_id, item, model)
);
CREATE INDEX run_usage_item ON swarm.run_usage (item);
COMMENT ON TABLE swarm.run_usage IS 'Loaded from Claude Code transcripts through rig/src/usage.ts; item is empty when no work log line names the run. Cost is measured per token kind.';

CREATE TABLE swarm.agent_run (
  trace_id text PRIMARY KEY, run text, agent text, charter text, charter_version text, goal text,
  playbooks text[], outcome text, status text, tasks int, steps int, cost_usd double precision,
  started_at timestamptz, ended_at timestamptz
);
CREATE INDEX agent_run_start ON swarm.agent_run (started_at);
COMMENT ON TABLE swarm.agent_run IS 'Loaded from runtime/traces/RUN/AGENT.jsonl (the root span of each trace).';

CREATE TABLE swarm.agent_step (
  span_id text PRIMARY KEY, trace_id text NOT NULL, step int, started_at timestamptz, duration_ms double precision
);
CREATE INDEX agent_step_trace ON swarm.agent_step (trace_id);
COMMENT ON TABLE swarm.agent_step IS 'Loaded from runtime/traces (spans named "step N").';

CREATE TABLE swarm.model_call (
  span_id text PRIMARY KEY, trace_id text NOT NULL, step_span text, model text, rung text, stop_reason text,
  input bigint, output bigint, cache_read bigint, cache_write bigint, cost_usd double precision,
  started_at timestamptz, duration_ms double precision
);
CREATE INDEX model_call_trace ON swarm.model_call (trace_id);
COMMENT ON TABLE swarm.model_call IS 'Loaded from runtime/traces (spans named "chat MODEL").';

CREATE TABLE swarm.tool_call (
  span_id text PRIMARY KEY, trace_id text NOT NULL, step_span text, tool text NOT NULL, ok boolean, reason text,
  started_at timestamptz, duration_ms double precision
);
CREATE INDEX tool_call_trace ON swarm.tool_call (trace_id);
CREATE INDEX tool_call_tool ON swarm.tool_call (tool);
COMMENT ON TABLE swarm.tool_call IS 'Loaded from runtime/traces (spans named "tool NAME"); arguments are not kept.';

CREATE TABLE swarm.goal_result (
  trace_id text NOT NULL, goal_id text NOT NULL, status text NOT NULL, reason text,
  PRIMARY KEY (trace_id, goal_id)
);
COMMENT ON TABLE swarm.goal_result IS 'Loaded from runtime/traces (swarm.goal.ID attributes of a charter span).';

CREATE TABLE swarm.loader_sent (
  kind text NOT NULL, key text NOT NULL, sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, key)
);
COMMENT ON TABLE swarm.loader_sent IS 'Written by swarm obs load: which events were already sent to Loki, so each goes once.';
