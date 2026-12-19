# obs/

The observability stack as code. Start with [docs/observability.md](../docs/observability.md).

| Path | What |
| --- | --- |
| grafana/provisioning/datasources/ | Grafana data sources (Prometheus, Loki, Tempo, Postgres) |
| grafana/provisioning/dashboards/ | the provider that loads JSON files from grafana/dashboards/ |
| grafana/dashboards/ | dashboards as JSON files (none yet) |
| sql/ | Postgres migrations, applied in file-name order by `swarm obs up` |
| otlp.ts | tiny zero-dependency OTLP/HTTP JSON emitter (span, metric, log) |
