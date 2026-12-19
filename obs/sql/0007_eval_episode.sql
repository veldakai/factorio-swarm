-- Evaluation results (docs/evaluation.md): one row per case result, loaded by swarm obs load from
-- runtime/eval/results/*.jsonl. Keeps history: a result file that is deleted leaves its rows.

CREATE TABLE swarm.eval_episode (
  id text PRIMARY KEY,
  suite text NOT NULL,
  level text NOT NULL,
  case_id text NOT NULL,
  case_version int NOT NULL,
  case_hash text,
  seed bigint,
  slot text,
  verdict text NOT NULL,
  pass boolean NOT NULL,
  reason text,
  ticks int,
  wall_ms int,
  model_calls int,
  cost_usd numeric,
  attempts int,
  passes int,
  git_commit text,
  dirty boolean,
  started_at timestamptz NOT NULL
);
CREATE INDEX eval_episode_case ON swarm.eval_episode (case_id, case_version, started_at);
CREATE INDEX eval_episode_suite ON swarm.eval_episode (suite);
COMMENT ON TABLE swarm.eval_episode IS 'One case result per row (runtime/eval/results). verdict is pass, fail, flaky or infra; attempts and passes count the runs behind it (a failure is rerun twice); ticks, wall_ms and reason are of the last attempt that failed, or the last one.';

CREATE VIEW swarm.eval_case_latest AS
SELECT DISTINCT ON (case_id, case_version, seed) *
FROM swarm.eval_episode
ORDER BY case_id, case_version, seed, started_at DESC;
COMMENT ON VIEW swarm.eval_case_latest IS 'The latest result of each case version on each seed.';
