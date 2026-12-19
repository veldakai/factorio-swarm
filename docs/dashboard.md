# Dashboard

A live status page for the project, served from this machine. Working: the build matrix,
the running servers and agent clients, and recent commits. Later sections (live game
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
| Now | Items that are `doing` or `blocked`, with track, stage and note |
| Build matrix | Tracks as rows, stages as columns; each item with its state mark; counts per cell and stage |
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

## Endpoints

| Path | Returns |
| --- | --- |
| `/api/matrix` | The matrix file, read on each request |
| `/api/environment` | Servers and clients: running, ports, bridge reachable |
| `/api/activity` | Last 8 commits: hash, subject, relative time |
| `/events` | Server-sent events: `matrix` when the file changes, `environment` every 5 s |

## Add a section

Code is in `dashboard/`: `server.ts` (HTTP and events), `public/` (plain HTML, CSS and
JavaScript, no build step). In `public/app.js`, write a function that returns a DOM
element and add it to the `sections` list of a page in `pages`. A new page is a new
entry in `pages`; the nav in the header shows it. New data goes in as a new endpoint in
`server.ts` plus a fetch in `refresh()`.
