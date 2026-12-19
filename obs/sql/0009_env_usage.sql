-- Resource use per environment row (docs/environment.md, Profiles): the client profile, CPU (percent of one core), memory (MB) and
-- frames per second of a running client; resident memory of a running server. kind machine, name host: memory_mb is the memory
-- the machine could give a new process.
ALTER TABLE swarm.env_status ADD COLUMN profile text, ADD COLUMN cpu_pct double precision, ADD COLUMN memory_mb double precision, ADD COLUMN fps double precision;
