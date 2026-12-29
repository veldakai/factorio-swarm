---
name: live-game-testing
description: How to run and write tests against a live Factorio server and agent clients without disturbing the operator. Load before starting clients, running rig/test/live, or debugging in-game behaviour.
---

# Testing against the live game

## Bring up and tear down
- ./swarm status shows what is running. Do not start what already runs.
- A server of your own first needs ./swarm server create NAME once; then as below. ./swarm sense smoke --client NAME needs about 20 s after the join.
- ./swarm server start dev, then ./swarm client start a1 --server dev (and a2 when a test needs two players). A client starts in the background profile (reduced sprite quality, window hidden): about 1.8 GB of memory and 3 to 12 s to join. Use --profile stream only for a client that is being captured. Check free memory before starting one more client.
- Stop only what you started: ./swarm client stop NAME, ./swarm server stop NAME. Never the live session's names (see the guard under Lab from a copy of a save).
- Use your own server and client names when someone else is using dev, a1, a2 (the brief says so).
- Lab servers take turns: 2 at once on the machine, and no start while a swarm land or swarm play candidate runs its checks. ./swarm server start then waits up to 15 minutes and says for whom: give it a timeout of 17 minutes and let it wait, do not start it a second time. Stop your server as soon as you do not need it; a start line that names yours as unused is meant for you.

## Lab from a copy of a save
`--from-play first` copies that session's newest save (`--save FILE` for any other). SERVER must be new, at most 20 characters.
Never start, stop or create the server named first; SERVER and CLIENT are new names, never first, a1, a2, juno, kit, mira, otto, nor any name `./swarm play status --name first` lists.

    ./swarm server create SERVER --from-play first && ./swarm server start SERVER
    ./swarm client start CLIENT --server SERVER
    ./swarm client stop CLIENT; ./swarm server stop SERVER

With nobody connected the game is paused; add `--no-auto-pause` to create if it must run.

## Never disturb the operator
- Never run swarm client window with --front or --attach, and never send a bridge window op with order front or detached false.
- Never start a client with --attached.
- Do not use screencapture, osascript, or anything that touches the real keyboard, mouse or focus.

## Timeouts
Every command and every wait gets a timeout. A hung call once cost 30 minutes.

## Ground truth
- RCON (./swarm server rcon NAME ... or rig/src/rcon.ts) is for tests only: fixtures and comparing a sense with the server's truth.
- A server you created has its own RCON password: read it from its server.json and pass it as FSWARM_RCON_PASS.
- A script that uses Player ends with process.exit, or the open connection keeps it alive.
- On macOS the game's Control in keyboard shortcuts is Left Command (copy, paste, undo); see Blueprint tools in docs/environment.md.
- A test sets up its own preconditions through fixtures (known position, cleared cursor, closed GUIs, known inventory). Never depend on leftovers from an earlier run.
- Live test files share one player; rig/test/live/fixture.ts holds a cross-process lock so files run one at a time. Use it.
- More than one player may be online. Compare by player name; do not assume player index 1.

## Tests must pass from a cold start
- A live test passes on a server and client that were started a moment ago as well as on a world used by earlier runs. Before reporting, run it once straight after starting the client, then again on the warm client.
- fixture.connect() takes the lock until the process exits: call it once per test file.
- A fixture set through RCON reaches the client a moment later: poll for it with a timeout before reading through the client.
- The first RCON command on a fresh server may need repeating (achievements warning).
- arena() clears chests and rocks only: a test that places other entities removes them itself.
- Long labs: WATCH of ship-fixture.ts registers event handlers, and no client can join until the server was restarted from its save. A server with nobody on it stands still. At game.speed 60 a client falls minutes behind and answers nothing: stay at 8, or restart the client.
- Script steps of over 30 s on a real-save lab overlap: the next one starts while the first still runs. Wait for the end of each before you send the next.

## Screenshots
./swarm client shot NAME --scale 0.3 and view it only when numbers cannot answer the question. They are expensive to read.

At --scale 0.5 a screenshot's pixel coordinates equal window points, which makes measuring a GUI layout quick.

## Desync check
After anything that adds or changes Lua queries: confirm the client is still in game (bridge ping, senses work) and that the server log has no desync line. A new or changed Lua read is proven on a copy of the real save, not only in the empty lab: ./swarm lab real-save --run FILE --only (docs/bridge.md). For a new heavy query run the soak test: FSWARM_SOAK=1 node --test rig/test/live/soak.test.ts

## Run
- node --test --test-concurrency=1 rig/test/live/    all live tests (in parallel the files change each other's world)
- node --test rig/test/live/FILE.ts     one file
Report pass and fail counts exactly as printed.
