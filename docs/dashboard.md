# Dashboard

A live status page for the project, served from this machine. Working: the build matrix,
the the live development flow (work log), the running servers and agent clients, and recent commits. Later sections (live game
agents, training charts) are not built yet.

The page is dark and made for a 1920x1080 OBS browser source; it stays usable down to
about 1280 px wide. Verified in headless Chrome at 1920x1080 and 1280 px wide; not yet
tried inside OBS.

## Start it

```sh
./swarm dashboard [--port 8787]     # then open http://127.0.0.1:8787/
```

It runs in the foreground until Ctrl-C and listens on 127.0.0.1 only. It needs no
install and no network. The page updates by itself and reconnects if the server restarts.

## Use it in OBS

Add a Browser source with URL `http://127.0.0.1:8787/`, width 1920, height 1080.
Add `?static` to the URL to load one snapshot without a live connection (for screenshots).

## What the page shows

| Section | Content |
| --- | --- |
| Header | Done items out of all, current stage (first stage not fully done) with its goal, connection state |
| In flow | One row per unfinished item plus items committed in the last hour: title, phase track (brief, build, review, fix, accepted, committed; passed filled, current highlighted, `xN` when review repeats), agent and model, time in phase (ticks live), estimated time left or "overdue by", tokens and estimated cost. Blocked items are red with their note. `accepted` shows as "waiting to commit" |
| Cost (estimate) | Estimated cost today and overall, by role and by model |
| Latest | The last 10 phase changes from the work log, newest first: item, phase, agent, note, commit |
| Build matrix | Tracks as rows, stages as columns; each item with its state mark (a doing item also shows its current phase); counts per cell and stage |
| Environment | Running servers and agent clients (with bridge reachability) |
| Recent activity | The last 8 git commits |

States use a mark and a colour: to do (empty ring), doing (half-filled amber ring),
done (green check), blocked (red diamond). A legend sits above the matrix.

## Update an item

The data is `status/build-matrix.json`. The page follows changes to the file within a
second. Change items with the CLI:

```sh
./swarm matrix list [--state doing]
./swarm matrix set <item-id> <todo|doing|done|blocked> [--note "text"]
```

`set` writes the file, sets `updated` and the item's `changed` date to today. An
omitted `--note` keeps the old note; `--note ""` removes it. Set `FSWARM_MATRIX=<file>`
to work on another file.

## Work log

The data is `status/work-log.jsonl` (one JSON line per phase change or finished sub-agent
run). The page follows the file within a second. Cost is an estimate from sub-agent token
counts at one blended rate per model family; it excludes the lead's own usage. Time left is
the median of earlier finished phases (defaults until three samples exist).

```sh
./swarm work phase <item-id> <brief|build|review|fix|accepted|committed|blocked> [--agent NAME] [--model ID] [--note "text"] [--commit HASH]
./swarm work spend <item-id> --role <lead|builder|reviewer|council> --tokens N [--ms N] [--agent NAME] [--model ID]
./swarm work list
```

`work phase` also sets the build-matrix state (brief, build, review, fix: doing; accepted,
committed: done; blocked: blocked). Set `FSWARM_WORKLOG=<file>` to use another log.

## Endpoints

| Path | Returns |
| --- | --- |
| `/api/matrix` | The matrix file, read on each request |
| `/api/environment` | Servers and clients: running, ports, bridge reachable |
| `/api/work` | Work log summary: items with phase, history, tokens, estimated cost and time left; totals by role and model; today's spend; the last 10 phase events |
| `/api/activity` | Last 8 commits: hash, subject, relative time |
| `/events` | Server-sent events: `matrix` and `work` when their files change, `environment` every 5 s |

## Add a section

Code is in `dashboard/`: `server.ts` (HTTP and events), `public/` (plain HTML, CSS and
JavaScript, no build step). In `public/app.js`, write a function that returns a DOM
element and add it to the `sections` list of a page in `pages`. A new page is a new
entry in `pages`; the nav in the header shows it. New data goes in as a new endpoint in
`server.ts` plus a fetch in `refresh()`.
