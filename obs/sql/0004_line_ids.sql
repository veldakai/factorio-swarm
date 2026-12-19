-- Work log lines get an identity of their own (a hash of the line), so two lines of the same item,
-- phase and millisecond stay separate. The tables are rebuilt by the next swarm obs load.
TRUNCATE swarm.phase_event, swarm.spend_line;
ALTER TABLE swarm.phase_event DROP CONSTRAINT phase_event_pkey;
ALTER TABLE swarm.phase_event ADD COLUMN line_id text NOT NULL PRIMARY KEY;
CREATE INDEX phase_event_item ON swarm.phase_event (item, occurred_at);
ALTER TABLE swarm.spend_line DROP CONSTRAINT spend_line_pkey;
ALTER TABLE swarm.spend_line ADD COLUMN line_id text NOT NULL PRIMARY KEY;
