-- Roles and sessions as views, so every dashboard uses one definition.
-- Role: lead, builder, reviewer, council, research (guides, fetches, exploration, planning), other.
-- Session window: from the session's first activity to the start of the next session (open for the newest).

CREATE VIEW swarm.run_role AS
SELECT r.id AS run_id, r.session_id, r.agent_type,
       CASE
         WHEN r.kind = 'lead' THEN 'lead'
         WHEN r.agent_type LIKE '%-engineer' THEN 'builder'
         WHEN r.agent_type IN ('work-reviewer', 'play-reviewer') THEN 'reviewer'
         WHEN r.agent_type = 'council-member' THEN 'council'
         WHEN r.agent_type IN ('general-purpose', 'Explore', 'Plan', 'claude-code-guide', 'web-fetch', 'statusline-setup') THEN 'research'
         ELSE 'other'
       END AS role
FROM swarm.run r;
COMMENT ON VIEW swarm.run_role IS 'The one place that maps a run (agent type) to a role: lead, builder, reviewer, council, research, other.';

CREATE VIEW swarm.session_window AS
SELECT s.id AS session_id, s.started_at, lead(s.started_at) OVER (ORDER BY s.started_at) AS ends_at
FROM (SELECT id, coalesce(started_at, (SELECT min(first_at) FROM swarm.run r WHERE r.session_id = id)) AS started_at FROM swarm.session) s
WHERE s.started_at IS NOT NULL;
COMMENT ON VIEW swarm.session_window IS 'Each session from its start to the start of the next one (ends_at null: the newest session).';

CREATE VIEW swarm.session_summary AS
WITH cost AS (
  SELECT rr.session_id, sum(u.cost_usd) AS cost_usd, sum(u.cost_usd) FILTER (WHERE rr.role <> 'lead') AS cost_ex_lead_usd
  FROM swarm.run_usage u JOIN swarm.run_role rr ON rr.run_id = u.run_id GROUP BY rr.session_id
), counts AS (
  SELECT w.session_id, w.started_at, w.ends_at,
    (SELECT count(DISTINCT p.item) FROM swarm.phase_event p
      WHERE p.phase = 'accepted' AND p.occurred_at >= w.started_at AND (w.ends_at IS NULL OR p.occurred_at < w.ends_at)) AS accepted,
    (SELECT count(*) FROM swarm.commit m
      WHERE m.committed_at >= w.started_at AND (w.ends_at IS NULL OR m.committed_at < w.ends_at)) AS commits
  FROM swarm.session_window w
)
SELECT n.session_id, n.started_at, n.ends_at,
       coalesce(c.cost_usd, 0) AS cost_usd, coalesce(c.cost_ex_lead_usd, 0) AS cost_ex_lead_usd,
       coalesce(c.cost_usd - c.cost_ex_lead_usd, 0) / nullif(c.cost_usd, 0) AS lead_share,
       n.accepted, n.commits,
       coalesce(c.cost_usd, 0) / nullif(n.accepted, 0) AS per_accepted_usd,
       coalesce(c.cost_ex_lead_usd, 0) / nullif(n.accepted, 0) AS per_accepted_ex_lead_usd,
       coalesce(c.cost_usd, 0) / nullif(n.commits, 0) AS per_commit_usd,
       coalesce(c.cost_ex_lead_usd, 0) / nullif(n.commits, 0) AS per_commit_ex_lead_usd
FROM counts n LEFT JOIN cost c ON c.session_id = n.session_id;
COMMENT ON VIEW swarm.session_summary IS 'Per session: measured cost (lead included, and without the lead), lead share, items accepted and commits inside the session window, and the cost per accepted item and per commit.';
