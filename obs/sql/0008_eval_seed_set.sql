-- Which seed set an evaluation episode ran on (dev, heldout or adhoc): held-out use is recorded per episode.
ALTER TABLE swarm.eval_episode ADD COLUMN seed_set text;
CREATE OR REPLACE VIEW swarm.eval_case_latest AS
SELECT DISTINCT ON (case_id, case_version, seed) *
FROM swarm.eval_episode
ORDER BY case_id, case_version, seed, started_at DESC;
