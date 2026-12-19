-- The trace of an evaluation episode (Tempo trace id), when the runner recorded one; dashboards link to it.
ALTER TABLE swarm.eval_episode ADD COLUMN trace_id text;
CREATE OR REPLACE VIEW swarm.eval_case_latest AS
SELECT DISTINCT ON (case_id, case_version, seed) *
FROM swarm.eval_episode
ORDER BY case_id, case_version, seed, started_at DESC;
