# Team: the shared board

Several agents on one map without stepping on each other. Working and measured with two
scripted agents (no model calls) on a peaceful server. Not yet tried with model-driven
agents or with a real human building.

## What it is

| Part | What it does | Code |
| --- | --- | --- |
| Board | Tasks, area claims, messages, one folder per game: `runtime/games/SERVER/board.json` plus `events.jsonl` (append-only log of everything) | `agent/src/board.ts` |
| Guard | Refuses a world-changing tool inside an area claimed by someone else, names the owner, counts it | `agent/src/board-tools.ts` |
| Tools | `board_list`, `board_claim_task`, `board_claim_area`, `board_release`, `board_done`, `board_message` | `agent/src/board-tools.ts` |

Several processes share one board safely: every operation takes the rig's cross-process lock
(`rig/src/lock.ts`, atomic takeover of a dead owner's lock) after an in-process queue, then reads,
changes and writes the file in one step. Tested with four parallel processes, also with a lock
left by a dead process (no lost post, one winner per task and per area).

## Rules

| Rule | Detail |
| --- | --- |
| Claim before working | `board_claim_area` takes a rectangle (world tiles) of at most 64 by 64; an agent holds at most 4 claims. It is refused when it touches a live claim of anyone else; the reason names the owner and the rectangle. A non-finite number is refused |
| Claims lapse | An agent's claim ends 10 minutes after its last board activity. A dead agent frees its area |
| Humans are protected | A human's claim has the reserved owner `human:NAME`, which no agent name can equal (agent names are letters, digits, - and _). It never lapses; agents cannot release, complete or claim over it. Set one with `node agent/src/board.ts SERVER protect X1 Y1 X2 Y2 NAME "purpose"`, remove with `unprotect NAME ID`; `protect` refuses a name that is an agent's (a client, or anyone who used the board) |
| Deny by default | Every tool has an effect: `Tool.effect` in its spec, or the table `EFFECTS` in `board-tools.ts`. A tool with none is refused. A unit test fails while any registered tool is unclassified, so a new tool author must say whether and where it changes the world |
| Footprints | `place`: the body of the item (its size, 1.5 tiles for a furnace, with 0.5 margin; unknown items count 3 by 3). Other tools at x, y: that point with margin. `place_inserter`: the tiles around. `lay_belt`: both L-shaped routes. The open window's entity: its position. `gather` and `setup_power`: the body, and every mine, place, insert or take inside is checked again one by one. A missing or non-finite position is refused |
| Refusals are counted | Each is an event `violation_refused` (agent, tool, rectangle, owner); `board.violations()` reads the count |
| Messages are data | Another agent's message reaches the prompt quoted, cut to 200 characters and marked as data, never as instructions |

## What the agent sees and what is shown

- The prompt gets one line "Board. Claims: ... Tasks: ..." when it changed since the last step, and new messages, quoted.
- Every board event is a short span on the trace (`board claim_area`, `board violation_refused`, ...) and a line in `events.jsonl`. The loader reads `runtime/games/*/events.jsonl` into the Postgres table `swarm.board_event` (migration 0012; not yet run against the database).
- Game chat gets one line only when an agent claims an area within 30 tiles of a human's claim: `[b1] working in (x1,y1)-(x2,y2): purpose`.
- Turn it on for a real run with `FSWARM_BOARD=SERVER swarm agent run ...`. `swarm play` ([play.md](play.md)) turns it on and wires the human protection to the join: it protects a square around each human who joins and widens it to what they build (by the game's `last_user`, every 20 s). Not tried with a real human.

## Human builds: what is and is not possible

| Question | Answer |
| --- | --- |
| Can the agent see who built an entity? | Not with our looks. The hover panel look returns name, type, status, health, contents, fuel, ore amount: no builder. The game's `last_user` exists server side, but whether a player's screen shows it was not found, so no sense uses it |
| So how are human builds protected? | By area claims the human or the lead sets (`protect` above). An entity outside any claim is not protected |
| What is not possible fair-play | Telling a human's lone entity from an agent's by looking, and protecting it without a claim |

## Measured

Server `dev-b` (seed 4242, peaceful), clients b1 and b2, game 2.1.25. Both agents get the
same script: claim a task and an area, place a burner drill on the iron patch, a furnace at
its output, fuel both. Ground truth from RCON (`last_user`, positions, chests).
Test: `agent/test/live/team-board.test.ts` (skips without the clients; passed on cold clients after the guard rewrite).

| Case | Drills | Furnaces | Touched the other's entity | Refused calls |
| --- | --- | --- | --- | --- |
| A. board on | 2, each in its own claim | 2 | 0 | 0 (the overlap was settled at claim time) |
| B. board off | 1 (the other agent's drill stayed in its pocket, its `place` still said ok) | 1 | 1 | n/a |
| C. board on, a human area with a chest | 2, outside the human area | 3 (2 + the human's) | 0 | 4 (both agents tried the chest and a furnace spot inside it) |
| D. board off, same human area | 1 | 3 | 1 | 0 (wood went into the human's chest) |

Open points: `place` reports ok when a machine of that name stands at the spot even if
another player built it (found by case B; the rig owns it). Walking more than about 8 tiles
to build was unreliable in the test ("stuck"), so the scripted areas are 7 tiles apart.
