-- The team board's event log (docs/team.md): claims, releases, refused calls, tasks and messages between agents, one row per
-- line of runtime/games/SERVER/events.jsonl. Keeps history. The Live page reads it.
CREATE TABLE swarm.board_event (
  game text NOT NULL,
  n int NOT NULL,
  at timestamptz NOT NULL,
  kind text NOT NULL,
  agent text,
  detail text,
  PRIMARY KEY (game, n)
);
CREATE INDEX board_event_at ON swarm.board_event (at);
COMMENT ON TABLE swarm.board_event IS 'One board event per row (game = the server name). kind: task_posted, task_claimed, task_done, claim_area, claim_conflict, claim_refused, claim_released, claim_expired, violation_refused, message. agent is who acted ("human:NAME" for a human claim); detail is the rest of the event as JSON (message text is cut to 500 characters).';
