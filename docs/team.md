# Team: the shared board

Several agents on one map without stepping on each other. Working and measured with two
scripted agents (no model calls) on a peaceful server, and played once with two model-driven
agents (below). Not yet tried with a real human building.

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
- Turn it on for a real run with `FSWARM_BOARD=SERVER swarm agent run ...`. Add `--team` (with `--charter`, no `--planner`) to split the charter between the agents.

## Team play with model agents (`--team`)

Code: `agent/src/team.ts`, the `team` option of the charter driver. Each agent runs the same charter and takes one
unit at a time from the board. A unit is a milestone whose children are all tasks (burner-city-2 has seven). Unit tests
cover it; one live game each way is measured below.

| Rule | Detail |
| --- | --- |
| Claim a unit | The unit is a board task "ID: title". The first agent to claim it works it; the others take the next one. Posting is idempotent |
| Order | Units that only place things (iron-line, coal-supply, copper-line) open to all at once. The others (fuel, working, bag, research) open when every earlier unit is done |
| Done is the team's | An agent marks its unit done when its own checks hold; its area claims are then given back. A unit done by a partner is not repeated |
| Failure | A unit whose attempts run out is marked failed, not released: the partner does not repeat it. The run ends stuck when nothing can open any more |
| Waiting | An agent with nothing to take polls every 5 s, at most 10 minutes per run, then ends stuck. Fuel upkeep keeps running while it waits |
| Machines | The coded fuel upkeep works only on machines this agent placed. The known list in the prompt marks the others as the partner's. The model's own tools may fuel them when its unit asks, unless they stand in the partner's claim |
| Counting goals | Judged from what this agent has looked at, so it must look at the partner's machines too |

### Measured: seed 1577936, default map settings, Haiku 5.5, playbook burner-city, 1500 s per game

Server truth over RCON every 4 s (test side). Solo reference: one agent, 1405 s.

| | Solo | (a) two agents, board, `--team` | (b) two agents, no board |
| --- | --- | --- | --- |
| Required goals held by truth (of 20) | 20 | 17 (16 at the end) | 20 (19 at the end) |
| Wall time | 1405 s | stopped at the 1500 s limit; t1 stuck at 811 s | team had all 20 at 910 s; agents finished at 1030 s and 1283 s |
| Entities built for the same purpose by both | - | stone furnaces only: 7 for 3 needed | all six purposes built by both (drill, chest, coal drill, copper drill, lab, furnaces 6 for 3) |
| Touches of the partner's entities (tool calls) | - | 9 by t2 (fuel into t1's machines), 0 by t1 | 10 (4 by t1, 6 by t2) |
| Refused claims or calls | - | 0 | n/a |
| Idle share (waiting plus failed or wait calls) | - | t1 83%, t2 47% | t1 47%, t2 46% |
| Model calls and cost | - | 24 and 131 calls, 0.0121 and 0.0654 USD | 121 and 103 calls, 0.0474 and 0.0387 USD |
| Desync lines in the server log | - | 0 | 0 |

What went wrong in (a), with trace steps (`runtime/traces/20261220-074010/`):

1. **The partner sat idle.** t1 finished iron-line at 211 s, then every other unit was held or gated behind `running`, which t2 claimed at 407 s.
   t1 waited 600 s (121 `team_wait` spans, then step 24 of t1.jsonl) and ended stuck at 811 s while its own drills ran dry. `running` took t2 975 s alone.
2. **The tail ran as a solo game.** t2 did running, reserve, materials and research alone from 407 s: 13 failed calls (gather failed at t2 steps 14, 15, 20, 29, 37, each 60 to 80 s long),
   fuelled t1's machines 9 times (step 7 and later), and claimed the research unit at 1479 s with 21 s left.
3. **Shared raw material.** Only one iron patch lay in t1's claim. t2 needed plates for its copper drill, asked by `board_message` (t2 steps 7, 11) and was allowed to hand-mine inside t1's claim; it then built its own iron furnaces (stone furnaces 7 for 3). The board settled it by talking, not by the guard.

Not verified: touches through `refuel_round` (no position in the span), a human building, a second seed, a repeat of either game (one game each: a repeat on one seed spreads as much as seeds do, see evaluation.md).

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
