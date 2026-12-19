---
name: observability
description: Architecture and working rules for factorio-swarm's observability stack (OpenTelemetry, Prometheus, Loki, Tempo, Postgres, Grafana in podman): what goes into which store, how code emits it, how dashboards are kept as code and how to verify. Load before any work in obs/ or on telemetry emitted by rig/, agent/ or dashboard/.
---

# Observability

docs/observability.md is the human-readable picture; keep it current. This is the operating manual.

## What goes where
| Kind of data | Examples | Store | Why |
| --- | --- | --- | --- |
| Records with identity and state | work items and their phases, commits, sub-agent runs and their usage, game-agent runs, charters and goal results, episodes, reviews, findings | Postgres | Joins, history, exact numbers, drill-down by id; Grafana reads it natively |
| Numbers over time | tokens and dollars per model and role, tool calls and failures, decisions per rung, clients running, later game rates | Prometheus | Rates and aggregates, alerting |
| Text events | chat heard and said, agent-to-agent messages, rule changes, failures, bridge and server logs | Loki | Search next to the metrics, labels by agent and run |
| Decision trees | charter -> task -> step -> model call and tool calls | Tempo | The why behind a number; linked from records and logs by trace id |
Grafana is the one place to look. A fact has one home: do not write the same thing to two stores, link by id instead (trace id on records and log lines, commit hash, item id, run id).
Commits are records, not a time series: rows in Postgres, shown in Grafana as a table and as annotations on the charts.

## How code emits
- Telemetry (traces, metrics, logs) leaves the code as OpenTelemetry over OTLP/HTTP to one collector on 127.0.0.1. The collector fans out to Tempo, Prometheus and Loki. Code never talks to those three directly.
- rig/ and dashboard/ stay free of runtime dependencies: send OTLP as JSON with fetch, in one small module. agent/ already has a Tracer interface: add an OTLP exporter beside the file writer.
- Records go to Postgres through one loader that reads the project's own append-only files (status/work-log.jsonl, git log, transcript usage, runtime/traces) and upserts by natural key, so it can be re-run and a wiped database can be rebuilt. The files stay the source of truth; the database is the place to query.
- Emitting must never break or slow the thing observed: short timeouts, failures counted and dropped, nothing awaited on the agent's action path.
- Low-cardinality labels only (agent, role, model, rung, tool, item). Ids and free text go into records, logs and span attributes, never into metric labels.

## The stack
- Everything lives in obs/ as code: container definitions, collector and store configs, Grafana provisioning (data sources and dashboards as JSON files), SQL schema migrations. swarm obs up, down and status drive it.
- podman on this Mac, every port bound to 127.0.0.1, image tags pinned, data in named volumes or under runtime/obs (ignored by git). Check the current image names and versions in their documentation before pinning; do not pin from memory.
- No secrets in the repository. Local-only default credentials go in an env file under runtime/ that swarm obs up creates.
- A dashboard changed in the Grafana UI is exported back to its JSON file in the same task, or the change is lost.
- Dashboards are for a 1920x1080 OBS browser source in kiosk mode and for the owner's browser: dark, few panels, each answering a question; drill-down by links (item -> runs -> trace).

## Verify
- A thing is not done because a container is up. Query the store for the datum you just emitted (psql, the Prometheus HTTP API, LogQL, a Tempo trace id) and show the result.
- A dashboard is checked with a headless screenshot or the Grafana HTTP API. Never open a visible browser window or anything that takes focus.
- State what was not verified.

## Privacy
Transcripts hold the owner's conversations: only numbers and ids leave them, never message text. Nothing is sent off this machine.
