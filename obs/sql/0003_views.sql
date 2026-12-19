-- Views for the obvious questions. Time per phase is the time until the next phase line of the item.

CREATE VIEW swarm.phase_span AS
SELECT item, phase, occurred_at AS started_at, agent, model,
       lead(occurred_at) OVER w AS ended_at,
       extract(epoch FROM coalesce(lead(occurred_at) OVER w, CASE WHEN phase = 'committed' THEN occurred_at ELSE now() END) - occurred_at) AS seconds,
       lead(occurred_at) OVER w IS NULL AS open
FROM swarm.phase_event
WINDOW w AS (PARTITION BY item ORDER BY occurred_at, phase);
COMMENT ON VIEW swarm.phase_span IS 'Each phase line with its duration; the last phase of an item is open (running until now, except committed).';

CREATE VIEW swarm.item_current AS
SELECT DISTINCT ON (item) item, phase, occurred_at AS since, agent, model, note, commit_hash
FROM swarm.phase_event
ORDER BY item, occurred_at DESC, phase;
COMMENT ON VIEW swarm.item_current IS 'The latest phase line of each item.';

CREATE VIEW swarm.item_cost AS
SELECT item, sum(cost_usd) AS cost_usd, sum(input + output + cache_read + cache_write) AS tokens, sum(calls) AS calls
FROM swarm.run_usage WHERE item <> '' GROUP BY item;
COMMENT ON VIEW swarm.item_cost IS 'Measured cost per item (runs linked to the item).';

CREATE VIEW swarm.item_overview AS
SELECT i.id AS item, i.title, i.track, i.stage, i.state, c.phase, c.since, c.agent,
       coalesce(k.cost_usd, 0) AS cost_usd, coalesce(k.tokens, 0) AS tokens,
       (SELECT count(*) FROM swarm.commit m WHERE m.item = i.id) AS commits
FROM swarm.item i
LEFT JOIN swarm.item_current c ON c.item = i.id
LEFT JOIN swarm.item_cost k ON k.item = i.id;
COMMENT ON VIEW swarm.item_overview IS 'One row per build-matrix item: state, current phase, measured cost, commits.';
