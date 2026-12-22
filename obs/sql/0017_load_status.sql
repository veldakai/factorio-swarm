-- The loader's own health: when each table was last loaded and, while it fails, why. Home and swarm obs status read it.
CREATE TABLE swarm.load_status (
  name text PRIMARY KEY,
  ok_at timestamptz,
  failed_at timestamptz,
  error text
);
COMMENT ON TABLE swarm.load_status IS 'One row per loaded table: ok_at is the last successful load, error is set while the latest load of the table failed. Written by the loader.';
