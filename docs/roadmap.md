# Roadmap to the end of stage 3

What we build next, in what order, and what could stop us. Stages and tracks come from
the build plan in [agents.md](agents.md). The numeric gate for each stage lives in one
table in [evaluation.md](evaluation.md#gates); this page states the exits in words and
does not repeat those numbers. Matrix item ids are in `code` (`swarm matrix list`).
Every other number here is tagged **measured** or **guess**.

## Where we are

| | |
| --- | --- |
| Environment | Stage 0 done: bridge, CLI, motor primitives, GUIs, chat, Grafana stack with one navigation row on every dashboard |
| First real run | Sonnet 5.5 finished `burner-city` v1 on one seed: 54 model calls, 216 s, 0.22 USD, server truth agrees (measured, one run) |
| Where the time went | 106 s waiting for the model, 110 s in tools; 45 of 97 tool calls were single `mine` actions (measured, same run) |
| Done or in progress | Calculator from the data dump (done); research and lab hands, reflex layer, gather routine, first slice of the evaluation runner, four-seed study (in progress) |
| Cost rate | About 3.60 USD per agent-hour on Sonnet, half of it re-reading the growing conversation from cache (measured, one run) |

## Stage exits

### Stage 1: one agent plays (remaining)

**Exit, in words.** One agent completes charter `burner-city` v2 (iron, copper, stone and
coal mined by fuelled drills; plates smelted; a lab researching `automation` with
hand-made red science) on the development and held-out seeds within the stage 1 gate.
Every fact is read with its gesture, with no desync. The agent obeys an owner instruction
given in chat. And one agent plays for 30 minutes on a server where the owner builds his
own base nearby: it never touches what he built, it is never idle for long (idle share
is on the dashboard), and when its task is done it picks a filler task from its list.

**Demo.** The first stream layout: the agent's window beside the Grafana agent view
(goal tree, current task and reason, cost). The agent opens the map and pans to ore,
walks, mines, places drills and furnaces, feeds them, opens the lab and starts research.
The owner, building next door, types an instruction; the agent answers in chat and does it.

### Stage 2: a team plays

**Exit, in words.** Two agents take a seed from the `power-on` save to automated red
science within the stage 2 level 3 gate, building from the blueprint library and never
stepping on each other. Once, as a level 4 demonstration, three agents and the owner go
from a fresh map to red science within the run's cost limit, with roles on the board and
at least one role swap.

**Demo.** Three agent windows, the owner's game, and a live panel of who does what and
why, with the agents' messages to each other. The owner asks for more iron; the Lead
agent reassigns a builder, which picks a site, places a smelting module and fills it.

### Stage 3: it gets cheap and good

**Exit, in words.** Three agents build a starter base (60 science per minute of red and
green, a mall for belts, inserters, assemblers, drills, furnaces and poles) on held-out
seeds, within the stage 3 cost per agent-hour in the gate table (lowered after three
measured runs). Most decisions are taken below the operator, debt is cleared, and a
level 4 review and the owner rate the base readable.

**Demo.** A full afternoon run on a held-out seed, streamed: the base grows from a burner
start to the target; the KPI history shows cost per hour and rung shares falling across
the month's runs.

## Milestones

Each is one or two days of sub-agent work (guess). **CP** = on the critical path. Rows in
the same lane run one after another; different lanes run in parallel. Stage 1 starts with
the three milestones that decide what everything else costs.

### Stage 1

| # | Milestone | Depends on | Covers | Lane |
| --- | --- | --- | --- | --- |
| 1 | **CP** Gather routine exposed as one tool; burner-city v1 rerun | in progress | `gather-routine` | play |
| 2 | **CP** Haiku operator trial on burner-city v1 with the gather tool (hard problem 1) | 1 | new `operator-trial` | play |
| 3 | Monthly credit gauge: spend against the plan credit, per agent and per eval | | new `credit-budget` | obs |
| 4 | Seed study triaged: each finding is a case, a fix or a playbook line | in progress | `seed-study` | eval |
| 5 | Evaluation runner, levels 1 and 2 (its build order is in evaluation.md) | in progress | `case-runner` | eval |
| 6 | Research and lab hands in the tools | in progress | `gui-research` | hands |
| 7 | **CP** Charter `burner-city` v2; playbooks burner city and build standards | 2, 6 | `playbook-burner`, `playbook-standards` | play |
| 8 | Event and deadline checks (rate waits for stage 2) | | `checks` (split) | goals |
| 9 | Reflex layer: Haiku answers, Jev in shadow beside it once its key exists | in progress | `reflex-layer` | team |
| 10 | Chat reflex and owner rulebook | 9 | `chat-reflex`, `rulebook` | team |
| 11 | Human-built entities are protected claims; idle share metric; first filler task | 8 | new `human-claims`, `filler-work` (split) | team |
| 12 | Milestone saves made by builder scripts | 5 | `milestone-saves` | eval |
| 13 | Held-out seeds wired into the stage gate | 5 | `held-out` (moved) | eval |
| 14 | **CP** Stage 1 exit: gate run, then 30 minutes beside the owner, recorded | 7, 10, 11, 12, 13 | new `stage1-exit` | eval |

### Stage 2

| # | Milestone | Depends on | Covers | Lane |
| --- | --- | --- | --- | --- |
| 15 | Production window look; rate checks | 8 | `production-window`, `checks` (rate) | hands |
| 16 | Gap report and bottleneck finder | calculator, 15 | `gap-report` | goals |
| 17 | **CP** Blueprint hands: import a string through the GUI, place as ghosts, rotate | 14 | `blueprint-place` (split) | hands |
| 18 | **CP** Ghost fill routine: walk the ghosts, fill each from the inventory, verify | 17 | new `ghost-fill` | knowhow |
| 19 | Blueprint library as examples and constraints, and the layout checker (hard problem 2) | calculator, 18 | `blueprint-library` (split), new `layout-check` | knowhow |
| 20 | Base registry in Postgres: every module with footprint, interface, owner | 18 | new `base-registry` | goals |
| 21 | **CP** Task board with area claims (human claims from 11 included); variant A | 20 | `task-board`, `coordination-a` | team |
| 22 | Two scripted agents on one map: conflicts counted over RCON | 21 | `multi-agent-map` (split) | eval |
| 23 | **CP** Planner rung: Opus every 10 game minutes or on a big event, capped at 0.50 USD per hour (guess) | 21 | new `planner-rung` | play |
| 24 | Role playbooks; roles assigned and swapped | 23 | `role-playbooks`, `roles-live` | play |
| 25 | Live view, agent messages, stream layout | | `live-agents`, `agent-messages`, `stream-views` | obs |
| 26 | Level 3 episodes in batches: six clients at most, so two seeds with three agents, or three with two, per batch | 12, 5 | `episodes`, `multi-seed` | eval |
| 27 | Map-view survey for patches and sites | | `map-work` | hands |
| 28 | Codify where held-out seeds show the model choosing the same each time | 14, 26 | `first-routines` | knowhow |
| 29 | **CP** Stage 2 exit: level 3 gate with two agents, then the level 4 demonstration | 16, 19, 22, 24, 26 | `multi-agent-map`, new `stage2-exit` | eval |

### Stage 3

| # | Milestone | Depends on | Covers | Lane |
| --- | --- | --- | --- | --- |
| 30 | Debt ledger: hand-fed links listed with age, priority by phase | 20 | new `debt-ledger` | goals |
| 31 | Filler work from the gap report and the debt ledger | 16, 30 | `filler-work` | goals |
| 32 | **CP** Mall: library examples, composed by the model, checked; its upkeep task | 19 | new `mall` | knowhow |
| 33 | Green science and a main line in the library | 19 | `blueprint-library` | knowhow |
| 34 | Rung shares per behaviour; codify the top three repeated choices | 29 | `rung-drift` | knowhow |
| 35 | KPI history and review status | 25 | `kpi-history` | obs |
| 36 | Level 4 reviews | 26 | `run-reviews` | eval |
| 37 | **CP** Charter `starter-base` on development seeds until it passes twice | 31, 32, 33, 34 | `starter-base` | play |
| 38 | **CP** Stage 3 exit on held-out seeds | 35, 36, 37 | new `stage3-exit` | eval |

**Critical path:** 1 gather tool, 2 Haiku trial, 7 burner-city v2, 14 stage 1 exit,
17 blueprint hands, 18 ghost fill, 21 task board, 23 planner rung, 29 stage 2 exit,
32 mall, 37 starter base, 38 stage 3 exit. Rough length (guess): 5 working days to
stage 1, 15 more to stage 2, 20 more to stage 3. The eval and obs lanes never block play.

## Hard problems, most dangerous first

### 1. Model calls per unit of progress (speed and cost are one problem)

| | |
| --- | --- |
| Why hard | Half of the first run was waiting for the model, and every call re-reads the whole task conversation (measured). Three Sonnet agents at that rate cost about 11 USD an hour, so the 100 USD monthly credit buys about nine hours of team play before any evaluation (guess, from one run) |
| Approach | The operator chooses routines, not primitives: `gather`, `feed`, `fill ghosts`, `refuel round` run for tens of seconds each with no model call. Single primitives stay as tools for the unexpected. Tasks stay short (fresh conversation, memory carries over). Haiku runs tasks that have a playbook; Sonnet only on escalation |
| Cheap experiment | Milestones 1 and 2: burner-city v1 with the gather tool on Sonnet, then on Haiku, on the four development seeds (about 2 USD, guess). Pass: Sonnet under 20 calls per run; Haiku completes 3 of 4 |
| Fallback | Sonnet with routines only, two agents instead of three, runs capped at one hour; raise credit with the owner before stage 3 |

Monthly credit split (guess): evaluation 30 USD (the cap in evaluation.md), demos and play
with the owner 50, reserve 20. Milestone 3 puts this on the dashboard.

### 2. Readable factories without scripting the layout

| | |
| --- | --- |
| Why hard | Belts, inserters and rotations placed one by one are slow and error-prone and turn into spaghetti; but a fixed stamp for every case is a script, not a player, and fails on the first odd site |
| Approach | The blueprint library holds examples and constraints, not orders: each entry has its interface (where inputs enter and outputs leave), ratios from the calculator, and footprint. The model composes or adapts entries for the site and the target rate; a layout checker (code) verifies the result against the constraints (ratios, interface alignment, no crossings, room to grow) before anything is placed. Placement goes through the blueprint GUI as ghosts, then the ghost fill routine. A layout choice becomes a routine only after held-out seeds show the model choosing the same thing each time |
| Cheap experiment | Ask Sonnet for a smelting module for 15 iron per minute (guess) on the four development sites from saves; run the checker; place and compare with truth over RCON. Pass: checker accepts 4 of 4 on the first or second try, placement exact |
| Fallback | The model picks from library entries unchanged and only chooses the site and count; the checker stays |

### 3. Several agents and humans on one map

| | |
| --- | --- |
| Why hard | Agents share ore, space and chests. One agent mining another's drill, or building into a human's base, wrecks a plan silently and costs the owner's trust |
| Approach | From stage 1, entities a human built are protected claims: no agent mines, rotates or builds into them. From stage 2, the task board holds area claims (rectangle, owner, expiry) and the base registry holds who built what; every routine refuses another's claim and asks on the board instead. The planner hands out non-overlapping tasks |
| Cheap experiment | Two scripted agents doing burner-city on one map, starting 10 tiles apart, with and without claims; count conflicts over RCON. Pass: zero with claims |
| Fallback | Fixed quadrants per agent from the spawn, shared only through chests at the boundary |

### 4. Reliability across seeds

| | |
| --- | --- |
| Why hard | Water, cliffs, trees, ore far from spawn, coal far from iron. One run on one seed says little |
| Approach | Every failure on any seed becomes a level 1 or 2 case before it is fixed; motor primitives own obstacles; playbooks own the judgement (which patch, how far) |
| Cheap experiment | The running seed study, repeated after milestone 1 |
| Fallback | Narrower map settings for development seeds; held-out seeds keep the evaluation settings |

### 5. Knowing the base over hours

| | |
| --- | --- |
| Why hard | A starter base run lasts hours; each task starts with a fresh conversation; notes go stale |
| Approach | Two memories, both code: the look memory (facts with age) and the base registry (modules, footprint, intended rate). The gap report compares intent with measured rates. The planner reads a one-page summary, not history |
| Cheap experiment | Restart the agent in the middle of burner-city v2; it must continue without redoing work |
| Fallback | A planner-written note per phase, capped at 2 KB (guess) |

### 6. Moving down the ladder without becoming a script

| | |
| --- | --- |
| Why hard | A routine that silently fails in an unseen situation is worse than a slow model |
| Approach | Codify only choices the model made the same way on held-out seeds. Each routine has pre- and postconditions and returns a problem report when one fails |
| Cheap experiment | Run `gather` on a patch split by water and on an empty patch: it must escalate, not loop |
| Fallback | Keep the behaviour at the operator with a playbook |

### 7. Hearing and obeying humans; reflexes that are worth it

| | |
| --- | --- |
| Why hard | Chat is short and ambiguous; a wrong scope applies a rule where it does not fit. A small model that is unsure costs an escalation every time |
| Approach | The chat reflex classifies kind and addressee; the rulebook stores words, rule and scope; the agent repeats its reading in chat. Jev runs in shadow beside Haiku as soon as its key exists, scored on the same labelled sets. A low-confidence answer is a finding: reshape the state the reflex sees or the question it is asked, not only escalate |
| Cheap experiment | The labelled chat set in evaluation.md through Haiku and Jev in shadow; the gate thresholds are in the gate table |
| Fallback | Instructions must be addressed by name ("a1: ...") |

### 8. Fast evaluation that is not flaky

| | |
| --- | --- |
| Why hard | Hand mining sets wall time; memory allows six clients, so four seeds with three agents run as two batches |
| Approach | Start from script-built milestone saves, run seeds in batches, model-free replay for most regressions; details in [evaluation.md](evaluation.md) |
| Cheap experiment | Level 2 cases at server game speed 2 (operator RCON): the same pass rate means half the wall time |
| Fallback | Fewer seeds per nightly run; held-out seeds only at gates |

### 9. Game updates breaking bridge offsets

| | |
| --- | --- |
| Why hard | Three struct offsets break on a new build; a third-party server forces the version |
| Approach | Stay pinned to 2.1.25 in `runtime/`; the bridge refuses with a clear error on a mismatch; port with the bridge-native skill when we choose |
| Cheap experiment | None needed now |
| Fallback | Play only on our own servers until ported |

## Not yet

| Deliberately left out | Until |
| --- | --- |
| Trains, logistic bots, other planets, quality | Stage 4 |
| Enemies and combat (charters run with enemies off) | Stage 4 |
| Jev answering for real (it runs in shadow) | Its labelled-set scores reach Haiku's |
| Fable for planning | A planner decision that Opus gets wrong twice |
| Blueprint co-design with humans | Stage 4 |
| Third-party servers | After stage 3 |
| Coordination variants B and C | After variant A passes the stage 2 exit |
| Fine-tuning or training any model | Not planned |

## Proposed matrix changes

Not applied; for the lead to decide.

| Change | Item | Stage | Why |
| --- | --- | --- | --- |
| Add | `operator-trial`, `credit-budget` | s1 | They decide what every later run costs; first after the gather routine |
| Add | `human-claims` | s1 | Humans' builds are protected from stage 1 |
| Split | `filler-work`: first filler task and idle share | s1 (rest s3) | The 30 minutes beside the owner needs it |
| Move | `held-out` | s3 to s1 | The stage 1 gate uses held-out seeds |
| Add | `stage1-exit`, `stage2-exit`, `stage3-exit` | s1, s2, s3 | Exits are gate runs, not a feeling |
| Split | `checks` into `checks` (event, deadline) and `checks-rate` | s1, s2 | Rate needs the production window |
| Split | `blueprints` into `blueprint-place` and `blueprint-library`; add `ghost-fill`, `layout-check` | s2 | Each is a day or two; the checker is what makes model layout safe |
| Add | `base-registry`, `planner-rung` | s2 | In the design, missing from the matrix |
| Split | `multi-agent-map`: scripted conflict test first | s2 | Cheap proof before model spend |
| Add | `debt-ledger`, `mall` | s3 | In the design, missing from the matrix |
| Move | `later-phases`, `trains-bots`, `planets-combat`, `blueprint-proposals` | s3 to new s4 | Stage 3 ends at the starter base |
| Drop | `status-page` | s1 | Retired; `dashboard-retire` covers it |
| Mark done | `calculator` | s2 | Committed |
