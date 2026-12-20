-- Rows from before migration 0014 counted every moment (early_done is null there): their false_done is another measure, so it is
-- cleared. Dashboards and the gate read false_done only where it is set.
UPDATE swarm.eval_episode SET false_done = NULL WHERE early_done IS NULL AND false_done IS NOT NULL;
