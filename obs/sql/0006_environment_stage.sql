-- The environment (servers, agent clients, bridge reachability) as rows with a last-seen time, and stage progress.
-- Loaded by swarm obs load from the same source as swarm status. Rows follow the source: a removed client's row goes.

CREATE TABLE swarm.env_status (
  kind text NOT NULL, name text NOT NULL,
  port int, rcon_port int, pid int, connect text,
  running boolean NOT NULL, bridge boolean,
  last_seen timestamptz NOT NULL,
  PRIMARY KEY (kind, name)
);
COMMENT ON TABLE swarm.env_status IS 'Loaded by swarm obs load from swarm status (runtime/servers, runtime/clients): kind server or client; bridge is null for servers; last_seen is the loader pass that saw it.';

CREATE VIEW swarm.stage_progress AS
SELECT s.id, s.title, s.goal, s.ord,
       count(i.id) AS total,
       count(i.id) FILTER (WHERE i.state = 'done') AS done,
       count(i.id) FILTER (WHERE i.state = 'doing') AS doing,
       count(i.id) FILTER (WHERE i.state = 'todo') AS todo,
       count(i.id) FILTER (WHERE i.state = 'blocked') AS blocked
FROM swarm.stage s LEFT JOIN swarm.item i ON i.stage = s.id
GROUP BY s.id, s.title, s.goal, s.ord;
COMMENT ON VIEW swarm.stage_progress IS 'Items per stage by state. The current stage is the first stage (by ord) with done < total.';
