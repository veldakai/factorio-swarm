-- False done split (docs/evaluation.md, Scores): false_done now counts goals held done at the final evaluation while the game says
-- not done (gated at 0). Episodes before this migration counted every moment and are not comparable. Early done is reported.
ALTER TABLE swarm.eval_episode ADD COLUMN early_done int;
ALTER TABLE swarm.eval_episode ADD COLUMN early_done_lead_s numeric;
COMMENT ON COLUMN swarm.eval_episode.false_done IS 'Level 3, gated at 0: goals the agent holds as done at its final evaluation while the game says not done (over the same window for a sustained goal). Rows from before migration 0014 counted every moment.';
COMMENT ON COLUMN swarm.eval_episode.early_done IS 'Level 3, reported: goals the agent declared done before the game first held them (or never held).';
COMMENT ON COLUMN swarm.eval_episode.early_done_lead_s IS 'Level 3, reported: median seconds the agent was ahead of the game on early done goals that held later.';
