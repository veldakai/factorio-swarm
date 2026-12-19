-- Level 3 belief scores (docs/evaluation.md, Scores): the gated number is final_agreement, not the run-wide share.
ALTER TABLE swarm.eval_episode ADD COLUMN final_agreement numeric;
ALTER TABLE swarm.eval_episode ADD COLUMN false_done int;
ALTER TABLE swarm.eval_episode ADD COLUMN time_to_know_ticks int;
ALTER TABLE swarm.eval_episode ADD COLUMN variant text;
ALTER TABLE swarm.eval_episode ADD COLUMN playbooks text;
COMMENT ON COLUMN swarm.eval_episode.final_agreement IS 'Level 3, gated at 0.95: at the last evaluation, the share of scored goals where the agent''s verdict equals the game truth; unknown counts as disagreement.';
COMMENT ON COLUMN swarm.eval_episode.false_done IS 'Level 3, gated at 0: times the agent held a goal as done while the game said not done (a latched goal that later became untrue counts).';
COMMENT ON COLUMN swarm.eval_episode.time_to_know_ticks IS 'Level 3, reported: median game ticks from a goal becoming true to the agent''s check saying done.';
COMMENT ON COLUMN swarm.eval_episode.belief_agreement IS 'Level 3, informational only: run-wide share over every evaluation (goals not yet looked at count against it). Not gated.';
COMMENT ON COLUMN swarm.eval_episode.variant IS 'A/B variant label (on or off) of a playbook comparison.';
