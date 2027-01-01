# Observability

Status: working. Grafana is the project's dashboard (the home-made status page is gone). The stack runs,
`swarm obs load` fills Postgres from the project's files, and development metrics and the event
feed reach Prometheus and Loki. Six dashboards are provisioned (below).
Verified against this repository's real files; the game-agent tables only against a
hand-made trace file (no real trace exists yet). Working rules: `.claude/skills/observability`.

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
| `swarm obs load [--watch]` | loads the records, metrics and feed (below). `--watch`: again every 30 s and when the work log or build matrix changes; Ctrl-C stops it |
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

## Game agent, live

Status: working against fakes (scripted model, fake player, real stack); not yet seen with a
real model or a live game. `agent/src/telemetry.ts` posts a copy of every span, a few metrics and
log lines of a `swarm agent run` to the collector while it runs (`FSWARM_OTLP`, default
`http://127.0.0.1:4318`; resource `service.name=factorio-swarm-agent`, `swarm.agent`, `swarm.run`).
The trace file stays the source of truth and has the same trace and span ids, so Postgres
rows and Tempo traces link by trace id. The command prints the run's Explore URL when Grafana
answers.

| Store | What | Labels |
| --- | --- | --- |
| Tempo | the span tree: task, step, chat, tool (charter, evaluate) | trace id |
| Prometheus | `swarm_agent_model_calls`, `_tokens` (kind), `_cost_usd`, `_tool_calls` (ok), `_steps`, `_tasks` (outcome), `_budget_pauses`, `_gui_layout_fallbacks` (what: slot, picker, research, modal), `_goals` (gauge by state), `_telemetry_dropped`, and the context metrics below | agent, model, effort, rung, tool, ok, kind, charter, state, what, part |
| Loki | one line per tool call, model call, task start (goal and check), goal change, claim, task and charter outcome, chat heard, rule added, and the model's own words (`says: ...`) | `service_name`, structured metadata `trace_id`, `swarm_kind`, `swarm_agent`, `swarm_run` |

**Effort.** Operator model spans carry `swarm.effort` (low, medium, high, xhigh or max),
`swarm_agent_model_calls` the label `effort`, and the model log line `effort=`. Live and Cost
list calls by role (everyday, strong, reflex, plan), model and effort. Reflex and plan calls do
not record effort yet (shown as "not recorded"), and the trace file and Postgres have none.

**Context size.** The context of a call is its input, cache read and cache write tokens.
Only operator calls count: the planner, reflexes and chat-only steps do not change it.
The Context row of Game agents (linked from Home) shows these. Not yet seen live.

| Metric | What | Labels |
| --- | --- | --- |
| `swarm_agent_context_tokens` | size of the latest operator call | agent |
| `swarm_agent_context_window_tokens` | window of that call's model (`agent/src/context.ts`), 0 for an unlisted one; the dashboard divides the size by it for the share | agent |
| `swarm_agent_context_part_tokens` | estimate: the total split by characters into system text, playbooks, tool descriptions, task message, history | agent, part |
| `swarm_agent_context_size_tokens` | histogram of every operator call, for the median and 95th percentile | agent, model, rung |

Sending never waits for the stack: queues are in memory and bounded (2000 spans, 2000 lines;
the oldest are dropped), flushed every 2 s and once at the end (1.5 s request limit). A failed
request drops its batch and counts it; the run prints `telemetry URL: N sent, M dropped`.
`{service_name="factorio-swarm-agent"} | trace_id="ID"` shows one run's lines.

## Stream

Status: working with real runs (agents e11, e21, c1, c2 running, Haiku, 2026-12-19); the owner
and board lines (heard, rule, claim) are unit-tested only, no owner spoke during the check.
Not verified: transparency in OBS itself.

The **Live** page (`/d/swarm-live`, tab after Home) has one card per running agent, refreshed
every 5 s: model, the goal of the task it is on, the model's last words, steps, cost, cost per hour
and minutes running, the last tool calls (failures in red with the reason), the goal tree as
done of total / to do / unknown tiles (from the latest evaluation of the agent's latest run,
read from `goal_result`; goals marked later are counted), and the done condition. Below is one
feed across agents: goals done, task outcomes, claims (blocked with reason), chat heard, rules
added; then the board events table (`board_event`, newest 50; says "No board events yet" when
empty).
"Running" means a step in the last 3 minutes; the card list follows on every refresh.

Two more dashboards are made for OBS. They have no navigation, no visible variable and a 5 s
refresh. The kiosk parameters hide the time picker and refresh controls; the agent list is a hidden
variable. Grafana does this well enough for these two. The tile that says in words what each agent is doing is a page of our
own, because Grafana cannot pace text (a minimum time on screen, a goal that flips back is not shown): see [Streaming](streaming.md#the-team-tile).

| Browser source | Size | URL |
| --- | --- | --- |
| One agent, a tall side panel | 640 x 1080 | `http://127.0.0.1:3030/d/swarm-stream-agent/x?orgId=1&kiosk&_dash.hideTimePicker=true&_dash.hideVariables=true&_dash.hideLinks=true&var-agent=e11` |
| The team, a bottom strip | 1920 x 300 | `http://127.0.0.1:3030/d/swarm-stream-team/x?orgId=1&kiosk&_dash.hideTimePicker=true&_dash.hideVariables=true&_dash.hideLinks=true` |

`var-agent=NAME` picks the agent (a finished run too, for the last 15 minutes); without it the
first running agent shows. The strip repeats one column per running agent, up to six, each with its
latest goal or words and the goal tiles. Leave OBS's refresh at the default: the page updates
itself. Custom CSS for a transparent background and no "Powered by Grafana" corner (selectors not tested in OBS):

```css
body, .main-view, [class*="page-body"] { background: transparent !important; }
[class*="footer"] { display: none !important; }
```

The three dashboards are generated by `node obs/live.ts` (run it after editing `obs/live.ts`; the unit
test fails when a file is stale). Screenshots: `swarm obs check --shots` saves them to
`runtime/obs/shots/`.

What the agent emits for this (`agent/src/telemetry.ts`): a `task goal: GOAL | done when CHECK` line
just before the first model request of each task (`swarm_kind=task`, with its kind in `swarm_job` and an order's id in `swarm_order`; an order's GOAL is the short phrase of the [team tile](streaming.md#the-team-tile), not its text), `claim` lines (blocked or done, with
the reason and what the check said), `heard` and `rule` lines from the chat reflexes. Board claims
and agent-to-agent messages are not emitted yet: nothing in the agent produces them. The team tile also reads `board` lines (`swarm_kind=board`) for three board events
(`request_met`, `touch`, `violation_refused`) with the structured metadata `swarm_board_kind`, `swarm_board_with` (the other agent), `swarm_board_act` and `swarm_board_entity`: who and what, never message text and never a human's handle.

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

## Asking a recorded run (swarm trace)

Read-only, no game, no credentials. Working; tested on a fixture and on real runs.
`swarm trace RUN [NAME] SUBCOMMAND [--json]`. RUN is a run id (runtime/traces/RUN), a run
directory, a trace file, or a play session name (every run in runtime/play/SESSION/agent-*.log,
in time order). NAME limits it to one agent. Seconds count from the start of the run.

| Subcommand | Answers |
|---|---|
| failures | failed tool calls by tool and reason (numbers replaced), count, first and last second, two example calls; "N of M tool calls failed" first |
| board | team board events in time order (touch left out), then counts per kind |
| goals | per goal: first second it read done, later changes, end state; when all goals first read done |
| runs | per run: start, end, how it ended, steps, cost (a session shows its restarts) |
| timeline --from S --to S | every span in the window, one line each |

Where the facts are: tool results are spans named `tool NAME` (ok, reason) in
`runtime/traces/RUN/NAME.jsonl`; board events are spans `board KIND`; goal verdicts are
on `evaluate` spans and the final `charter` span. `NAME.model.jsonl` holds prompts and is
never read. Code: agent/src/trace-query.ts, tests agent/test/unit/trace-query.test.ts.

Time between a tool and the next model call: spans `hook after_tool` and
`hook before_step` under the task, and under the latter `hook before_step PART`
(clear_strikes, attack, orders, board, ears, line_mender, arm_lines, upkeep, ...; parts
under 1 ms are not written).

## Where things live

| Path | What |
| --- | --- |
| `obs/grafana/provisioning/datasources/` | Prometheus, Loki, Tempo, Postgres; trace-to-logs, trace-to-metrics, log-to-trace links |
| `obs/grafana/dashboards/` | dashboard JSON files, loaded automatically |
| `obs/sql/NNNN_name.sql` | Postgres migrations, applied in order and recorded in `public.schema_migrations` |
| `runtime/obs/obs.env` | generated passwords (git-ignored) |
| podman volumes `swarm-obs-lgtm-data`, `swarm-obs-pg-data` | the data |

## Dashboards

Provisioned from `obs/grafana/dashboards/*.json` (dark, tag `swarm`). Home is the default for
anonymous viewers.

**Navigation.** Every dashboard starts with the same tab row (Home, Live, Matrix, Flow, Cost, Agents,
Eval, Item) in the same place, the current page filled blue, and its title and purpose beside it.
Tabs keep the time range and carry `session`, `range` and `item` where the current page has
them. Page controls (Session, Range, Commits, Item) sit in Grafana's own bar above the tabs.
The row is a transparent HTML text panel (id 100, y=0, h=2) generated from one list in
`obs/nav.ts`: a library panel cannot know the active page, and dashboard links omit the current
page and sit after the variables. To add a dashboard, add it to `TABS` and run
`node obs/nav.ts`; `swarm obs check` fails when any dashboard lacks the row or differs.

| Dashboard | URL | Refresh | Answers |
| --- | --- | --- | --- |
| Swarm (home) | http://127.0.0.1:3030/d/swarm-home | 15 s | progress, current stage and goal, items in flow, blocked items with notes, servers and agent clients (profile, CPU, memory, fps, budget), the Machine row, cost, commits, latest events |
| Live | /d/swarm-live | 5 s | one card per running agent: its models of the last 15 minutes (role, effort, calls), goal, last words, last tool calls, goal tiles, steps and cost, idle share (green under 25 percent, amber to 40, red above), longest stall (red above 30 s), filler steps and seconds, spend this hour against the play cap, last chat heard; then play session (human online, game paused, cap reached), the team (requests open and met, claims, refused calls, joined tasks per agent), the feed of goals, claims, chat heard and rules, the team board events ([Stream](#stream)) |
| Build matrix | /d/swarm-matrix | 15 s | every track by stage with done/total, blocked items with notes, every item of the current stage, all items with state, phase and note |
| Development flow | /d/swarm-flow | 15 s | done by stage and track, items being worked on (brief, build, review, fix, blocked: title, agent, model, time in phase, time left, cost, note), phase timeline (items active in the range, newest first, at most 30, coloured by phase name), rounds, events, commits |
| Cost | /d/swarm-cost | 30 s | session, today and total cost, lead share, cost per accepted item and per commit (with and without the lead), running totals by role, model and kind, per item, per session |
| Game agents | /d/swarm-agents | 30 s | servers and agent clients, the Machine row, runs (model, steps, cost, outcome, tool failure share, link to the trace in Tempo), cost by model, tool failure rate by tool and by reason, model calls, goal results, the Context row (size now and share of the window, trend, median and 95th percentile, parts), GUI layout fallbacks (zero is good), idle share and longest stall by agent, filler by agent, the Jev shadow (agreement rate, median latency of both sides; "no data" until an agent ran with `--shadow-jev`) |
| Evaluation | /d/swarm-eval | 30 s | filters Map and Seed set (default: default settings, newest seed-set version; "all" shows everything); pass rate by level over time and by commit, latest verdict per case and seed, flaky list, wall time and ticks per case with trend, cost and model calls, held-out gate runs and gate uses per seed set, final agreement, false done and time to know per case, per episode commit, cost, idle share and longest stall, the stage 1 gate rows with measured value or "no data" (idle share: median of the latest run per case and seed at most 25 percent, labelled provisional) |
| Item | /d/swarm-item?var-item=ID | 30 s | one item: phases, runs, commits, events (linked from tables) |

Other pages as an OBS browser source, 1920x1080, no chrome around the panels (the stream pages have their own URLs, see [Stream](#stream)):
`http://127.0.0.1:3030/d/swarm-flow/x?orgId=1&kiosk`.

**Session and range (Development flow, Cost).** Variable `Session` lists the sessions, newest
first and selected by default; it scopes the session figures. Variable `Range` sets the time
range of the charts: session start to now (default), last hour, 6 hours, 24 hours, 7 days, or
"dashboard time picker" (the charts then follow the picker). The charts carry a relative-time
override from `Range`, so the picker only applies to them in that last mode.

**Definitions** (database views, migration `0005_session_views.sql`):

| Term | Definition |
| --- | --- |
| Session | from its first activity to the start of the next session (the newest is open) |
| Role | view `swarm.run_role`: lead; builder (`*-engineer`); reviewer (`work-reviewer`, `play-reviewer`); council; research (general-purpose, Explore, Plan, claude-code-guide, web-fetch, statusline-setup); other. The agent type is its own column |
| Session cost | measured cost of every run of the session, lead included; "no lead" leaves the lead out |
| Cost per accepted item | session cost divided by distinct items with an `accepted` phase line inside the session window; also shown without the lead |
| Cost per commit | session cost divided by commits made inside the session window; also shown without the lead |
| Lead share | lead cost divided by session cost; red above a third |

View `swarm.session_summary` holds all of these per session; Home shows the newest session's
cost and cost per accepted item with the same definition. The Cost charts plot running totals
(value minus its value at the start of the range), not rates: the loader writes cumulative totals,
and a rate of those is a row of spikes. Prometheus has totals only from when the loader first
emitted them, so a range that starts earlier is flat at first. The Prometheus `role` label still
carries the raw agent type; the Cost chart maps it to research in the query.

Refresh chain: `swarm obs up` starts `swarm obs load --watch` in the background (pid
`runtime/obs/loader.pid`, log `runtime/obs/loader.log`; `swarm obs status` shows it,
`swarm obs down` stops it). The loader runs when the work log or build matrix changes
(checked every second) and every 30 s (up to 50 s while nothing is new); Postgres, Prometheus and Loki are fresh
right after. Measured: a new phase line reached Postgres and Loki in 1.3 s. Transcript
usage and traces are only read at these passes. Dashboards poll at 15 s or 30 s.

`swarm obs check` proves the stores (emits a span, metric and log line and reads each back,
Postgres, Grafana health and data sources) and runs every panel and annotation query through
the Grafana API and the navigation check; `--shots` also saves a headless 1920x1080 screenshot
per dashboard (and 1280x720 for Home and Cost) to `runtime/obs/shots/`. Edit a dashboard in the UI, then export its JSON back into the file.
Cost today (Cost) comes from Prometheus running totals, so it is low when the loader started emitting later in the day; Session cost is the exact figure.
Note: cost per item by role stands in for phases (builder = build and fix, reviewer = review). The Tempo link of a run works (agent traces reach Tempo live, see Game agent, live). Loki `item` and `kind` are structured metadata:
`{service_name="swarm-dev"} | item="x"`.

## The loader

`swarm obs load` reads the build matrix, the work log, `git log`, the Claude Code
transcripts (ids, models, times and token counts only, through `rig/src/usage.ts`) and
`runtime/traces`, and upserts them by natural key. Run it twice and the second run writes
nothing (the CHANGED column is 0, except the running session's own growing usage). The
same pass sends the metrics and the Loki feed.

A watching loader does only the new work (`obs/incremental.ts`): transcripts and traces are
read from where the last pass stopped, other files again only when size or mtime changed,
and only new or changed rows are written. `*.model.jsonl` files hold no spans and are not
read. Client CPU, memory and fps are sampled every 2 min. A restarted loader reads
everything once (about 20 s of CPU, 2026-12-23: 2.8 GB of transcripts, 200 MB of traces);
upserts by natural key keep rows unique. A wiped database is rebuilt by
`swarm obs reset --yes && swarm obs up && swarm obs load`.

**Freshness.** Each pass records per table in `swarm.load_status` when it was last loaded.
A table that fails is rolled back and keeps its old time; the other tables still load. The
same holds for a table whose source is missing or unreadable (a directory, a file, git, the
environment); the reason is recorded as its error. Home
shows the age of every table, red above 10 minutes. `swarm obs status` prints the same, says
`STALE` when the loader is not running or a table is over 10 minutes old, and `FAILING`
while the latest pass had an error. The log has one line when an error first appears and one
when it is gone. `swarm obs load` applies pending database migrations first. A loader that is
already running keeps its old code until it is restarted (`swarm obs down` then `up`).

Why psql in the container: the loader feeds generated SQL to `psql` over `podman exec`,
so rig/ gets no database driver. Free text goes in only through one escaping function
(`obs/sqlgen.ts`: quotes doubled, NUL dropped), tested with hostile input.

Run it in the background with `swarm obs load --watch` (stop with Ctrl-C); it is not
started by anything.

**Metrics** (service `swarm-dev`; labels role, model, kind, state, phase only)

| Prometheus name | Meaning |
| --- | --- |
| `swarm_dev_tokens_total{role,model,kind}` | cumulative tokens (kind: input, output, cache_read, cache_write) |
| `swarm_dev_cost_usd_total{role,model}` | cumulative dollars, measured |
| `swarm_dev_items{state}`, `swarm_dev_items_in_phase{phase}` | build matrix items now |
| `swarm_dev_phase_seconds_bucket{phase}` | histogram of finished phases |
| `swarm_dev_commits_total` | commits |

Cost sums over every session in the transcripts directory, not only the newest one that
`swarm work usage` prints.

**Loki feed:** one line per phase event and per commit, `{service_name="swarm-dev"}` with
fields `kind` (phase or commit) and `item` (structured metadata). `swarm.loader_sent` remembers what was sent.

## Environment

`swarm obs load` reads what `swarm status` shows (server and client files, a pid check, a bridge
ping with a 2 s limit; read-only, it starts nothing, the whole check is cut off after 8 s) and
writes table `env_status` (one row per server and client, `last_seen` = the loader pass) and gauges
`swarm_env_running{kind}`, `swarm_env_known{kind}`, `swarm_env_bridge_up{agent}`. Home and Game agents
show both; `seen_s_ago` above 60 s means the loader is not running. Rows follow the source: a removed
client's row is deleted. Unit-tested; the `running` and `answers` states have not been seen live
(nothing was running when this was built).

### Machine page (the Mac itself)

<http://127.0.0.1:3030/d/swarm-host/machine> answers "why is the computer sluggish". Working;
measured on an M5 Pro, 48 GB, macOS 27. `swarm obs up` starts the sampler (`obs/host.ts`, log
`runtime/obs/host.log`), `swarm obs down` stops it, `swarm obs status` shows it. A new sample
every 10 s: one long-lived `top` (about 3 percent of a core) plus two short commands (`ioreg`,
and `sysctl`, every sixth time `notifyutil` for the thermal level).

| Prometheus name (prefix `swarm_host_`) | Meaning |
| --- | --- |
| `gpu_util_pct{engine}` | whole GPU: device, renderer, tiler |
| `gpu_memory_mb` | system memory the GPU holds |
| `gpu_proc_pct{proc}` | share of the interval a process kept the GPU busy |
| `cpu_pct{proc}`, `proc_memory_mb{proc}` | CPU (100 = one core) and footprint |
| `cpu_total_pct{mode}`, `load{window}`, `cores` | all cores, load averages |
| `memory_mb{kind}` | used, wired, compressor, unused |
| `swap_used_mb`, `swap_mb_per_s{dir}` | swap held and swap traffic |
| `memory_pressure_level` | 1 normal, 2 warning, 4 critical |
| `memory_free_pct`, `thermal_level` | free share; 0 nominal, 1 moderate, 2 heavy |

`proc` is one of: `client-NAME`, `server-NAME`, `factorio-other` (a game the swarm did not
start), `obs`, `windowserver`, `kernel`, `podman-vm`, `node`, `rest`. The "Agent run starts"
switch at the top marks agent runs on the curves (off by default: there are many).

Not collected, because macOS needs root for it (`powermetrics`): GPU, CPU and package power
in watts, core and GPU clock speeds, and energy per process.

### Machine row and Evaluation page

The **Machine** row on Home and Game agents: memory and CPU per client over time (Prometheus
`swarm_env_client_memory_mb`, `swarm_env_client_cpu_pct`), each with a dashed red budget line
from the resource-review skill (2.0 GB; 15 percent of a core idle, orange line, and 25 percent while an agent runs on that client, red line; background profile), the
total memory of clients and servers, and the free memory of the machine. The environment table
shows profile, load (active when an agent run of that name took a step in the last 3 minutes, else idle), CPU, memory, fps and a budget column (over or ok, judged for background clients
only, with the CPU limit that matches the load). The loader reads server memory with `ps` (resident, `swarm_env_server_memory_mb{server}`)
and machine memory with `vm_stat` (free, inactive and speculative pages,
`swarm_env_machine_free_mb`; stored as env_status row kind `machine`). Server and machine
memory are what the process holds, not the client footprint that `top` reports.

The **Evaluation** page reads `eval_episode` and the view `eval_case_latest` (rows from
`runtime/eval/results`, see [evaluation.md](evaluation.md)). Counts of latest results use the
newest version of each case. Seeds of the held-out set are shown as "held-out N", never as
numbers, and held-out episodes show no trace. The gate panel computes the stage 1 rows of the
gate table in SQL; a row with nothing to measure says "no data" (tool failure rate,
fair play and the owner session today). Level 3 belief is three panels of per-episode points:
final agreement against the 0.95 line (the old run-wide share as a faint reference), false done
(red above zero) and median time to know in seconds; the gate rows take the latest episode of each
case and seed. The page has two filters, Map and
Seed set (version of `eval/seeds.json`), set to default settings and the newest version; "all" mixes
them. Held-out gate runs, gate uses and spend ignore the filters (history). The runner does not yet
write the map profile or the seed-set version into the result file, so the loader derives them from
the start time (peaceful and version 1 before 2026-12-20 07:28 and 07:39 UTC) and takes the fields
`map` and `seedSetVersion` once they exist. Idle share and longest stall per episode come from the
`flow` span of the run that the episode's trace id belongs to; runs before 2026-12-20 have none. A trace link appears when an
episode carries a `trace_id` (the runner does not write one yet).

## Tables (schema swarm)

| Table | Key | Loaded from |
| --- | --- | --- |
| stage, track, item | id | status/build-matrix.json |
| phase_event | line_id (hash of the line) | status/work-log.jsonl |
| spend_line | line_id | status/work-log.jsonl (hand-entered spend) |
| commit | hash | git log; item from the work log commit field, else an `Item: id` trailer, else a subject that starts with `id:`; otherwise null (a common word in a subject proves nothing) |
| session, run | id | Claude Code transcripts; the lead is a run of role lead |
| run_usage | run_id, item, model | transcripts through usage.ts; item is empty when no phase line names the run |
| env_status | kind, name | server and client files, pid check, bridge ping (swarm status); profile, cpu_pct, memory_mb, fps of running clients, memory of running servers, kind machine for free memory |
| eval_episode | id | runtime/eval/results/*.jsonl (one row per case result) |
| agent_run, agent_step, model_call, tool_call, goal_result | span or trace ids | runtime/traces/RUN/AGENT.jsonl |
| run_flow | trace_id | the `flow` span at the end of a run (runtime/traces): idle share, longest stall, filler seconds; join to agent_run on run and agent |
| shadow_ask | agent, at, reflex | runtime/agents/NAME/shadow.jsonl and `.1` (Jev shadow): agreement and both latencies, never the question or answers |
| play_session | name | runtime/play/NAME/session.json: agents, caps, humans online, paused, supervisor alive |
| loader_sent | kind, key | written by the loader |

**Pruning.** item, stage, track and commit follow their source exactly: a row that is gone
from the matrix or from git is deleted (never when the source reads as empty), and run_usage
is replaced per run. phase_event, spend_line, session, run and the trace tables keep history.

**Free text.** commit.subject, item.note, phase_event.note come from the project's own files.
tool_call.reason, goal_result.reason and agent_run.goal are free text written by the game
agent's side (the agent runtime), not read from transcripts; they are stored as sent.

**Feed delivery.** Each phase line and commit is sent to Loki and marked in `loader_sent` right
after, one at a time. If the loader dies between the send and the mark, that line is sent
again on the next run: at worst twice, never lost.

**Running traces.** A trace whose root span is not written yet is loaded as an agent_run with
status `running` (steps and cost so far, no outcome); the next load fills it in.

Views: `phase_span` (each phase with its duration), `item_current`, `item_cost`,
`item_overview` (one row per matrix item: state, phase, cost, commits), `run_role`,
`session_window`, `session_summary` (definitions above), `stage_progress` (items per stage by state; the current stage is the first with done < total). Each table
carries a comment naming its source file (`\dt+ swarm.*`).

## Example queries

```sql
-- the ten latest items with phase and measured cost
select item, state, phase, round(cost_usd::numeric,2) cost, commits
from swarm.item_overview where phase is not null order by since desc limit 10;
-- cost by role
select r.role, round(sum(u.cost_usd)::numeric,2) from swarm.run_usage u join swarm.run r on r.id = u.run_id group by 1;
-- average minutes per phase
select phase, round(avg(seconds)/60) from swarm.phase_span where not open group by 1;
-- tool failures of the game agents
select tool, count(*) filter (where not ok) failed, count(*) from swarm.tool_call group by 1;
```

PromQL: `sum(swarm_dev_cost_usd_total) by (role)`. LogQL: `{service_name="swarm-dev"} | kind="commit"`.

## Resources

Measured idle after the proof: about 440 MB for the telemetry container and 25 MB for
Postgres, inside the podman machine (12 GB, shared with other containers).

## Testing the loader

Anything that writes the work log or the build matrix in a test uses a scratch copy:
`FSWARM_WORKLOG=/tmp/x.jsonl` and `FSWARM_MATRIX=/tmp/m.json` (honoured by `swarm work`,
`swarm matrix` and the loader).

## Build matrix and work log

The sources the loader reads. `status/build-matrix.json` is the build matrix, `status/work-log.jsonl` has one JSON
line per phase change, hand-entered spend or run link. Change them with the CLI:

```sh
./swarm matrix list [--state doing]
./swarm matrix set <item-id> <todo|doing|done|blocked> [--note "text"]
./swarm matrix add <item-id> --track T --stage S --title "text" [--state todo]
./swarm work phase <item-id> <brief|build|review|fix|verify|accepted|committed|blocked> [--agent NAME] [--model ID] [--note "text"] [--commit HASH] [--run AGENT-ID]
./swarm work spend <item-id> --role <lead|builder|reviewer|council> --tokens N [--ms N] [--agent NAME] [--model ID]
./swarm work link <item-id> --run AGENT-ID [--at ISO-TIME] [--note "text"]
./swarm work usage [--session DIR]
./swarm work list
```

`matrix add` checks that the track and stage exist and the id is new, lower case with dashes. `matrix set` sets
`updated` and the item's `changed` date; an omitted `--note` keeps the old note, `--note ""` removes it.
`work phase` also sets the matrix state (brief, build, review, fix, verify: doing; accepted, committed: done; blocked:
blocked). `FSWARM_MATRIX=<file>` and `FSWARM_WORKLOG=<file>` point both at other files (use them in tests).

**Cost is measured** from the Claude Code transcripts (`$CLAUDE_CONFIG_DIR/projects/<project path>/`, or
`FSWARM_TRANSCRIPTS` / `--session`): the lead's file and the sub-agent files under `SESSION/subagents/`. Only
ids, models, timestamps and token counts are read. Tokens are priced by kind per model family (rates copied from
`agent/src/budget.ts`; an unknown family is billed at the dearest; cache writes at the 5-minute rate).

| Rule | Behaviour |
| --- | --- |
| Run to item, automatic | a worker's `swarm work phase ITEM PHASE` commands in its transcript link the run to ITEM from that moment; a later command for another item moves the link; calls before the first command go to its item |
| Run to item, by hand | `--run AGENT-ID` on `work phase`, or `work link`; the latest line at or before a call wins; a prefix of 8+ characters of the id works |
| No link | the run is unattributed (the lead's session is role `lead`) |
| Hand-entered `work spend` | only for items with no linked run, at one blended rate, an estimate |

## Not built yet

Emitting from rig at run time, panels on the live agent metrics and logs, goal_result from real charters
(untested on a real trace), Prometheus retention settings, backups.
