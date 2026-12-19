# Observability

Status: the stack runs and accepts data (verified: one span, metric and log line over OTLP
and a Postgres row, read back, and still there after `swarm obs down` and `up`). No project
data is loaded and no dashboards exist yet. Working rules: `.claude/skills/observability`.

```
 code (rig, agent, dashboard)                      one podman pod "swarm-obs", ports on 127.0.0.1
   |  OTLP/HTTP JSON (obs/otlp.ts)               +-----------------------------------------+
   +--------------------------------------------> | grafana/otel-lgtm                       |
   |                                              |   collector :4318 -> Prometheus :9090   |
   |  loader (later task)                         |                   -> Loki       :3100   |
   +-------------------------------------+        |                   -> Tempo      :3200   |
                                         v        |   Grafana :3000  (reads all four)       |
                                      +--------+  +-----------------------------------------+
                                      |Postgres| <---- Grafana reads it too
                                      +--------+
```

Why one image for the telemetry half: `grafana/otel-lgtm` bundles collector, Prometheus,
Loki, Tempo and Grafana, wired together, so there are two containers instead of six.
It is documented as a development image; with one machine and one team that is the right size.

## What goes where

| Data | Store | Query with |
| --- | --- | --- |
| Records with identity and state: work items, phases, commits, runs, episodes, reviews | Postgres, schema `swarm` | SQL |
| Numbers over time: tokens, dollars, tool calls, decisions per rung | Prometheus | PromQL |
| Text events: chat, messages, failures, logs | Loki | LogQL |
| Decision trees: charter, task, step, model call | Tempo | trace id |

A fact has one home; link by id (trace id on records and log lines).

## Commands

| Command | What it does |
| --- | --- |
| `swarm obs up` | creates what is missing, starts, waits (180 s) until every part answers, applies migrations, prints URLs. Safe to repeat. |
| `swarm obs down` | stops the pod; data stays in the volumes |
| `swarm obs status` | per part: running, port, healthy |
| `swarm obs reset --yes` | removes the pod and both data volumes; refuses without `--yes` |

Needs the podman machine running (`podman machine start`); `swarm obs` does not start it.

## Ports and URLs

All on 127.0.0.1. Images are pinned in `rig/src/obs.ts`: `grafana/otel-lgtm:0.44.0`
(Grafana 13.4.0), `postgres:18.7-alpine3.25`.

| Part | URL |
| --- | --- |
| Grafana | http://127.0.0.1:3030/ (anonymous viewer, no login; admin password in `runtime/obs/obs.env`) |
| OTLP/HTTP (collector) | http://127.0.0.1:4318 (`/v1/traces`, `/v1/metrics`, `/v1/logs`) |
| Prometheus | http://127.0.0.1:9090 |
| Loki | http://127.0.0.1:3100 |
| Tempo | http://127.0.0.1:3200 |
| Postgres | 127.0.0.1:5433, user and database `swarm`, password in `runtime/obs/obs.env` |

## Emitting

`obs/otlp.ts` has `sendSpan`, `sendMetric`, `sendLog`: plain `fetch`, 2 s timeout, return
`false` instead of throwing. `SWARM_OTLP_URL` overrides the endpoint.

## Querying by hand

```sh
curl -s http://127.0.0.1:3200/api/traces/<traceId>                         # Tempo
curl -s 'http://127.0.0.1:9090/api/v1/query?query=<metric>'                # Prometheus
curl -sG http://127.0.0.1:3100/loki/api/v1/query_range \
  --data-urlencode 'query={service_name="<service>"}' --data-urlencode since=1h   # Loki
podman exec swarm-obs-postgres psql -U swarm -d swarm -c 'select * from public.schema_migrations'
curl -s http://127.0.0.1:3030/api/health                                   # Grafana
curl -s -u admin:<password> http://127.0.0.1:3030/api/datasources          # data sources
```

OTLP metric names reach Prometheus as sent (dots become underscores). The service name
is the `service_name` label in Prometheus and Loki.

## Where things live

| Path | What |
| --- | --- |
| `obs/grafana/provisioning/datasources/` | Prometheus, Loki, Tempo, Postgres; trace-to-logs, trace-to-metrics, log-to-trace links |
| `obs/grafana/dashboards/` | dashboard JSON files, loaded automatically (empty) |
| `obs/sql/NNNN_name.sql` | Postgres migrations, applied in order and recorded in `public.schema_migrations` |
| `runtime/obs/obs.env` | generated passwords (git-ignored) |
| podman volumes `swarm-obs-lgtm-data`, `swarm-obs-pg-data` | the data |

## Resources

Measured idle after the proof: about 440 MB for the telemetry container and 25 MB for
Postgres, inside the podman machine (12 GB, shared with other containers).

## Not built yet

Loader from the project files into Postgres, tables, dashboards, emitting from rig and
agent, Prometheus retention settings, backups.
