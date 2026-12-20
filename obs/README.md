# obs/

The observability stack as code. Start with [docs/observability.md](../docs/observability.md).

| Path | What |
| --- | --- |
| grafana/provisioning/datasources/ | Grafana data sources (Prometheus, Loki, Tempo, Postgres) |
| grafana/provisioning/dashboards/ | the provider that loads JSON files from grafana/dashboards/ |
| grafana/dashboards/ | dashboards as JSON files |
| sql/ | Postgres migrations, applied in file-name order by `swarm obs up` |
| tile.ts, tile-page.ts, tile-server.ts | the stream team tile: pure pacing and phrase table, the page, the small server on 127.0.0.1:3031 (started by `swarm obs up`) |
| otlp.ts | tiny zero-dependency OTLP/HTTP JSON emitter (span, metric, log) |
