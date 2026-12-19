---
name: live-game-testing
description: How to run and write tests against a live Factorio server and agent clients without disturbing the operator. Load before starting clients, running rig/test/live, or debugging in-game behaviour.
---

# Testing against the live game

## Bring up and tear down
- ./swarm status shows what is running. Do not start what already runs.
- ./swarm server start dev, then ./swarm client start a1 --server dev (and a2 when a test needs two players). A client takes about 20 s to join and about 3.3 GB of memory.
- Stop only what you started: ./swarm client stop NAME, ./swarm server stop NAME.
- Use your own server and client names when someone else is using dev, a1, a2 (the brief says so).

## Never disturb the operator
- Never run swarm client window with --front or --attach, and never send a bridge window op with order front or detached false.
- Never start a client with --attached.
- Do not use screencapture, osascript, or anything that touches the real keyboard, mouse or focus.

## Timeouts
Every command and every wait gets a timeout. A hung call once cost 30 minutes.

## Ground truth
- RCON (./swarm server rcon NAME ... or rig/src/rcon.ts) is for tests only: fixtures and comparing a sense with the server's truth.
- A test sets up its own preconditions through fixtures (known position, cleared cursor, closed GUIs, known inventory). Never depend on leftovers from an earlier run.
- Live test files share one player; rig/test/live/fixture.ts holds a cross-process lock so files run one at a time. Use it.
- More than one player may be online. Compare by player name; do not assume player index 1.

## Screenshots
./swarm client shot NAME --scale 0.3 and view it only when numbers cannot answer the question. They are expensive to read.

## Desync check
After anything that adds or changes Lua queries: confirm the client is still in game (bridge ping, senses work) and that the server log has no desync line. For a new heavy query run the soak test: FSWARM_SOAK=1 node --test rig/test/live/soak.test.ts

## Run
- node --test rig/test/live/            all live tests
- node --test rig/test/live/FILE.ts     one file
Report pass and fail counts exactly as printed.
