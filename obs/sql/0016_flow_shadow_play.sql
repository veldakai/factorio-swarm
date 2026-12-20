-- Map profile and seed-set version per evaluation episode, idle share per run, the Jev shadow log and play sessions.
-- All loaded by swarm obs load from files the project already writes; no new emitter.

ALTER TABLE swarm.eval_episode ADD COLUMN map_profile text;
ALTER TABLE swarm.eval_episode ADD COLUMN seed_set_version int;
COMMENT ON COLUMN swarm.eval_episode.map_profile IS 'default or peaceful: the result file field map when the runner writes it, else derived from the start time (before 2026-12-20 07:28 UTC every map was peaceful).';
COMMENT ON COLUMN swarm.eval_episode.seed_set_version IS 'Version of eval/seeds.json the seed came from: the result file field seedSetVersion when the runner writes it, else derived from the start time (version 2 from 2026-12-20 07:39 UTC).';

CREATE TABLE swarm.run_flow (
  trace_id text PRIMARY KEY,
  run text,
  agent text,
  at timestamptz,
  idle_share numeric,
  idle_seconds numeric,
  run_seconds numeric,
  longest_stall_seconds numeric,
  wait_seconds numeric,
  model_wait_seconds numeric,
  filler_seconds numeric
);
CREATE INDEX run_flow_run ON swarm.run_flow (run, agent);
COMMENT ON TABLE swarm.run_flow IS 'One row per game-agent run: idle share and longest stall by the definition of swarm flow, from the flow span at the end of the run (runtime/traces). Join to agent_run on run and agent; eval_episode.trace_id is an agent_run trace.';

CREATE TABLE swarm.shadow_ask (
  agent text NOT NULL,
  at timestamptz NOT NULL,
  reflex text NOT NULL,
  version int,
  agree boolean,
  primary_model text,
  jev_model text,
  primary_ms numeric,
  jev_ms numeric,
  primary_confidence numeric,
  jev_confidence numeric,
  jev_error text,
  PRIMARY KEY (agent, at, reflex)
);
COMMENT ON TABLE swarm.shadow_ask IS 'One row per ask of the Jev shadow (runtime/agents/NAME/shadow.jsonl and .1): whether the answers agree (null when either gave none) and both latencies. The question and answers stay in the file.';

CREATE TABLE swarm.play_session (
  name text PRIMARY KEY,
  server text,
  started_at timestamptz,
  agents text,
  agent_cap numeric,
  session_cap numeric,
  humans text,
  paused boolean,
  cap_reached boolean,
  team boolean,
  jev boolean,
  alive boolean,
  ended text,
  updated_at timestamptz
);
COMMENT ON TABLE swarm.play_session IS 'A swarm play session (runtime/play/NAME/session.json): agents (comma list), caps in USD per agent per hour and for the session, humans online (comma list, empty when none), paused, whether the supervisor process is alive.';
