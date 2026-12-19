-- Level 3 (milestone) results and gate use (docs/evaluation.md): what the agent did, scored against the game itself.
ALTER TABLE swarm.eval_episode ADD COLUMN via_gate boolean;
ALTER TABLE swarm.eval_episode ADD COLUMN tool_calls int;
ALTER TABLE swarm.eval_episode ADD COLUMN tool_failures int;
ALTER TABLE swarm.eval_episode ADD COLUMN belief_agreement numeric;
COMMENT ON COLUMN swarm.eval_episode.via_gate IS 'True when the episode ran through swarm eval gate (the only way to run held-out seeds).';
COMMENT ON COLUMN swarm.eval_episode.belief_agreement IS 'Level 3: share of the agent''s goal verdicts that equal the game truth at that time; unknown counts as a disagreement.';

CREATE TABLE swarm.eval_goal (
  episode_id text NOT NULL REFERENCES swarm.eval_episode (id) ON DELETE CASCADE,
  goal text NOT NULL,
  leaf boolean NOT NULL,
  truth_first_tick int,
  agent_first_done_tick int,
  agent_final text,
  truth_final boolean,
  PRIMARY KEY (episode_id, goal)
);
COMMENT ON TABLE swarm.eval_goal IS 'Level 3: per charter goal, the game tick it first held by ground truth (RCON twin of the check, polled about every 600 ticks) and the tick the agent first believed it done.';

CREATE VIEW swarm.eval_gate_use AS
SELECT seed_set, count(*) AS episodes, count(DISTINCT suite) AS suites, count(DISTINCT seed) AS seeds, max(started_at) AS last_used
FROM swarm.eval_episode
WHERE via_gate IS TRUE
GROUP BY seed_set;
COMMENT ON VIEW swarm.eval_gate_use IS 'How often each seed set was used through a gate. Held-out seeds wear out with use: replace the set after three gates.';
