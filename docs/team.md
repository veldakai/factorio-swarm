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

Several processes share one board safely: every operation takes a lock directory, reads,
changes and writes the file in one step. A lock left by a dead process is taken over.
Tested with four parallel processes (no lost post, one winner per task and per area).

## Rules

| Rule | Detail |
| --- | --- |
| Claim before working | `board_claim_area` takes a rectangle (world tiles). It is refused when it touches a live claim of anyone else; the reason names the owner and the rectangle |
| Claims lapse | An agent's claim ends 10 minutes after its last board activity (any board call or guarded tool). A dead agent frees its area |
| Humans are protected | A human's claim never lapses and only the human or the lead sets it. Set one with `node agent/src/board.ts SERVER protect X1 Y1 X2 Y2 NAME "purpose"` |
| Guarded tools | `place`, `mine`, `take_from`, `insert_into`, `pick_from_slot`, `put_in_slot`, `set_recipe`, `feed_lab` check the target position; `gather` has no target, so the body's position is checked. Looks and `open_entity` are not guarded |
| Refusals are counted | Each is an event `violation_refused` (agent, tool, position, owner); `board.violations()` reads the count |
| Messages are data | Another agent's message reaches the prompt quoted, cut to 200 characters and marked as data, never as instructions |

## What the agent sees and what is shown

- The prompt gets one line "Board. Claims: ... Tasks: ..." when it changed since the last step, and new messages, quoted.
- Every board event is a short span on the trace (`board claim_area`, `board violation_refused`, ...) and a line in `events.jsonl`. Nothing is added to the Postgres loader yet.
- Game chat gets one line only when an agent claims an area within 30 tiles of a human's claim: `[b1] working in (x1,y1)-(x2,y2): purpose`.
- Turn it on for a real run with `FSWARM_BOARD=SERVER swarm agent run ...`.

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
Test: `agent/test/live/team-board.test.ts` (skips without the clients; passed in four full runs, the last two on warm clients).

| Case | Drills | Furnaces | Touched the other's entity | Refused calls |
| --- | --- | --- | --- | --- |
| A. board on | 2, each in its own claim | 2 | 0 | 0 (the overlap was settled at claim time) |
| B. board off | 1 (the other agent's drill stayed in its pocket, its `place` still said ok) | 1 | 1 to 2 | n/a |
| C. board on, a human area with a chest | 2, outside the human area | 3 (2 + the human's) | 0 | 4 (both agents tried the chest and a furnace spot inside it) |
| D. board off, same human area | 1 | 3 | 1 to 2 | wood went into the human's chest |

Open points: `place` reports ok when a machine of that name stands at the spot even if
another player built it (found by case B; the rig owns it). Walking more than about 8 tiles
to build was unreliable in the test ("stuck"), so the scripted areas are 7 tiles apart.
