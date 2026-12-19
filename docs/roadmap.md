# Roadmap to the end of stage 3

What we build next, in what order, and what could stop us. Stages and tracks come from
the build plan in [agents.md](agents.md); test levels and gates live in
[evaluation.md](evaluation.md). Matrix item ids are in `code` (`swarm matrix list`).

## Where we are

| | |
| --- | --- |
| Environment | Stage 0 done: bridge, CLI, motor primitives, GUIs, chat, Grafana stack |
| First real run | Sonnet 5.5 finished `burner-city` v1 on one seed: 54 model calls, 216 s, 0.22 USD, server truth agrees |
| Where the time went | 106 s waiting for the model, 110 s in tools; 45 of 97 tool calls were single `mine` actions (90 s) |
| Cost rate | About 3.60 USD per agent-hour on Sonnet; half of it re-reading the growing conversation from cache |
| In flight | Four-seed study, gather routine, reflex layer, research and lab GUI, calculator, test plan |

## Stage exits

Every number is checked by the operator side (RCON ground truth, traces), never by the
agent's own claim. "Dev seeds" are the four seeds of the seed study; "held-out seeds" are
never tuned on (see [evaluation.md](evaluation.md)).

### Stage 1: one agent plays (remaining)

| Exit statement | Threshold |
| --- | --- |
| Charter `burner-city` v2 (iron, copper, stone and coal drills fuelled; 100 iron and 50 copper plates; a lab researching `automation` with hand-made red science) completes | 4 of 4 dev seeds, fresh map, enemies off |
| Wall time per run | median under 20 min, worst under 30 min |
| Cost per run | median under 1.00 USD (Sonnet operator) |
| Model calls | under 80 per run; no single primitive is more than 20% of tool calls |
| Fair play | no desync, no RCON or console in agent code, every fact read with its gesture (trace check) |
| Hearing the owner | an owner instruction in chat ("a1: put furnaces north of the drills") is acknowledged within 15 s and obeyed in the build, 3 of 3 scripted trials |
| Regression | every failure found on the dev seeds exists as a level 1 or 2 case that passes |

**Demo.** One agent window beside the Grafana game-agents dashboard. The agent opens the
map and pans to ore, walks, mines, places drills and furnaces, feeds them, opens the lab and
starts research. The goal tree ticks green; a cost counter runs. The owner types an
instruction, the agent answers in chat and builds accordingly.

### Stage 2: a team plays

| Exit statement | Threshold |
| --- | --- |
| Charter `red-science` (electric power on with 25% headroom; red science automated at 30/min held 10 min) completes from a fresh map with three agents and the owner | 3 of 4 dev seeds |
| Wall time | under 90 min per run |
| Cost per run | under 12 USD for all agents together (about 2.70 USD per agent-hour) |
| Builds are blueprints | smelting, science and power are placed from the library, each placement matching its blueprint entity for entity |
| No stepping on each other | zero entities of one agent mined, rotated or blocked by another; zero claimed areas overlapping (board log and RCON) |
| Roles | each agent wears a role from the board; at least one role swap during the run on request of the Lead |
| Level 3 episodes | four seeds from saves in parallel, all four finish in under 45 min wall |

**Demo.** A stream layout: three agent windows, the owner's game, and a live panel of who
does what and why, with the agents' messages to each other. The owner asks for more iron;
the Lead agent reassigns a builder, which stamps a smelting column and fills it.

### Stage 3: it gets cheap and good

| Exit statement | Threshold |
| --- | --- |
| Charter `starter-base`: 60 SPM of red and green science held 10 min, a mall that builds belts, inserters, assemblers, drills, furnaces and poles | 2 of 2 held-out seeds, three agents |
| Wall time | under 5 h per run |
| Cost | under 1.00 USD per agent-hour averaged over the run |
| Rung shares | at least 80% of decisions taken at rungs 0 to 3; operator calls per placed entity falling run over run |
| Readability | a level 4 review rates the base readable (modules labelled, regular, no spaghetti), owner agrees |
| Never idle | idle share under 10% per agent; debt older than the phase allows: none at the end |

**Demo.** A full afternoon run on a held-out seed, streamed: the base grows from a burner
start to 60 SPM; the Grafana KPI history shows cost per hour and rung shares falling across
the month's runs.

## Milestones

Each is one or two days of sub-agent work. **CP** = on the critical path. Lanes: rows in
the same lane run one after another; different lanes run in parallel.

### Stage 1

| # | Milestone | Depends on | Covers | Lane |
| --- | --- | --- | --- | --- |
| 1 | Seed study triaged: each finding is a case, a fix or a playbook line | seed study | `seed-study` | eval |
| 2 | **CP** Gather routine exposed as one tool; burner-city v1 rerun under 20 calls | gather routine | `gather-routine` | play |
| 3 | Case runner for levels 1 and 2, cases from milestone 1 | 1, test plan | `case-runner`, `eval-plan` | eval |
| 4 | Research and lab GUI in the tools | | `gui-research` | hands |
| 5 | **CP** Charter `burner-city` v2, playbooks burner city and build standards | 2, 4 | `playbook-burner`, `playbook-standards` | play |
| 6 | Event and deadline checks (rate waits for stage 2) | | `checks` (split) | goals |
| 7 | Reflex layer: Haiku now, Jev slot, labelled sets, accuracy in Grafana | | `reflex-layer` | team |
| 8 | Chat reflex and owner rulebook | 7 | `chat-reflex`, `rulebook` | team |
| 9 | Milestone saves: each charter goal done leaves a save | 6 | `milestone-saves` | eval |
| 10 | Haiku operator trial on burner-city v2 (see hard problem 1) | 5 | new `operator-trial` | play |
| 11 | Monthly credit gauge: spend against the plan credit, per agent and per eval | | new `credit-budget` | obs |
| 12 | **CP** Stage 1 exit: four dev seeds in parallel, the demo recorded | 3, 5, 8, 9 | new `stage1-exit` | eval |

### Stage 2

| # | Milestone | Depends on | Covers | Lane |
| --- | --- | --- | --- | --- |
| 13 | Calculator from the data dump | | `calculator` | goals |
| 14 | Production window look; rate checks | 6 | `production-window`, `checks` (rate) | hands |
| 15 | Gap report and bottleneck finder | 13, 14 | `gap-report` | goals |
| 16 | **CP** Blueprint place: import a library string through the GUI, place it as ghosts, rotated | 12 | `blueprints` (split) | hands |
| 17 | **CP** Ghost fill routine: walk the ghosts, fill each from the inventory, verify | 16 | new `ghost-fill` | knowhow |
| 18 | Blueprint library: smelting column, power block, red science, each with measured throughput | 13, 17 | `blueprints` (split) | knowhow |
| 19 | Site picker: free rectangle near inputs, from map looks; reflex chooses among three | 17 | new `site-pick` | knowhow |
| 20 | Base registry: every stamped module with footprint, inputs, outputs, owner | 17 | new `base-registry` | goals |
| 21 | Codify stage 1: refuel round, feed furnaces, craft chain | 12 | `first-routines` | knowhow |
| 22 | **CP** Task board with area claims; coordination variant A | 20 | `task-board`, `coordination-a` | team |
| 23 | Two scripted agents on one map: collision count from RCON | 22 | `multi-agent-map` (split) | eval |
| 24 | **CP** Planner rung (Opus) on a fixed cadence, owning the goal tree and the board | 22 | new `planner-rung` | play |
| 25 | Role playbooks; roles assigned and swapped | 24 | `role-playbooks`, `roles-live` | play |
| 26 | Live view, agent messages, stream layout | | `live-agents`, `agent-messages`, `stream-views` | obs |
| 27 | Level 3 episodes from saves, four seeds in parallel | 9, 3 | `episodes`, `multi-seed` | eval |
| 28 | Map-view survey for patches and sites | | `map-work` | hands |
| 29 | **CP** Stage 2 exit: `red-science` with three agents and the owner | 15, 18, 19, 23, 25, 27 | `multi-agent-map`, new `stage2-exit` | eval |

### Stage 3

| # | Milestone | Depends on | Covers | Lane |
| --- | --- | --- | --- | --- |
| 30 | Debt ledger: hand-fed links listed with age, priority by phase | 20 | new `debt-ledger` | goals |
| 31 | Filler work from gap report and debt | 15, 30 | `filler-work` | goals |
| 32 | **CP** Mall blueprint and its upkeep routine | 18 | new `mall` | knowhow |
| 33 | Green science and belt-fed main line blueprints | 18 | `blueprints` | knowhow |
| 34 | Rung shares per behaviour, codify the top three model-driven behaviours | 29 | `rung-drift` | knowhow |
| 35 | KPI history and review status | 26 | `kpi-history` | obs |
| 36 | Held-out seeds wired; level 4 reviews | 27 | `held-out`, `run-reviews` | eval |
| 37 | **CP** Charter `starter-base` on dev seeds until it passes twice | 31, 32, 33, 34 | `starter-base` | play |
| 38 | **CP** Stage 3 exit on held-out seeds | 35, 36, 37 | new `stage3-exit` | eval |

**Critical path:** 2 gather tool, 5 burner-city v2, 12 stage 1 exit, 16 blueprint place,
17 ghost fill, 22 task board, 24 planner rung, 29 stage 2 exit, 32 mall, 37 starter base,
38 stage 3 exit. Rough length: 5 working days to stage 1, 15 more to stage 2, 20 more to
stage 3. Everything else runs beside it; the eval and obs lanes never block play.

## Hard problems, most dangerous first

### 1. Model calls per unit of progress (speed and cost are one problem)

| | |
| --- | --- |
| Why hard | Half of every run is waiting for the model, and every call re-reads the whole task conversation. Three Sonnet agents at today's rate cost about 11 USD an hour: the 100 USD monthly credit buys nine hours of team play, before any evaluation |
| Approach | The operator chooses routines, not primitives: `gather`, `feed`, `build blueprint here`, `refuel round` run for 20 to 120 s each while no model is called. Single primitives stay as tools for the unexpected. Tasks stay short (fresh conversation, memory carries over). Haiku runs the operator for tasks with a playbook; Sonnet only on escalation |
| Cheap experiment | Burner-city v1 with the gather tool, Sonnet and then Haiku, on the four dev seeds (about 2 USD in total). Pass: under 20 calls and under 0.10 USD per run on Sonnet; Haiku completes 3 of 4 |
| Fallback | Sonnet with routines only, two agents instead of three, and runs capped at one hour; ask the owner about credit before stage 3 |

Monthly credit plan (100 USD): evaluation runs 40, demos and play with the owner 40,
reserve 20. The gauge in milestone 11 makes this visible.

### 2. Readable factories through real input

| | |
| --- | --- |
| Why hard | Belts, inserters and their rotations placed one by one by a model are slow, error-prone and turn into spaghetti; a factory also has to be extended later by someone who reads it |
| Approach | Models do not lay out entities. Every build is a library blueprint placed as ghosts through the blueprint GUI (a visible human gesture), then filled by the ghost fill routine. The calculator sizes how many copies; the site picker chooses where; the base registry remembers what each module is. Hand layout by a model is allowed only when proposing a new blueprint |
| Cheap experiment | Stamp a two-column smelting blueprint by hand-written routine on the four dev seeds; compare every placed entity (name, position, direction) with the blueprint over RCON. Pass: 4 of 4 exact, under 3 min each |
| Fallback | Place from the same templates with `place` and explicit rotation, no ghosts; keep the template library and registry unchanged |

### 3. Several agents on one map

| | |
| --- | --- |
| Why hard | Agents share ore, space, chests and the character's way. One agent mining another's drill, or two agents building into the same rectangle, wrecks both plans silently |
| Approach | The task board holds area claims (rectangles with owner and expiry) and the base registry holds who built what. Rule in every routine: never mine, rotate or build into another agent's claim; ask on the board instead. The planner hands out non-overlapping tasks |
| Cheap experiment | Two scripted agents doing burner-city on one map, starting 10 tiles apart, with and without claims; count conflicts from RCON. Pass: zero with claims |
| Fallback | Fixed quadrants per agent from the spawn, shared only through chests at the boundary |

### 4. Reliability across seeds

| | |
| --- | --- |
| Why hard | Water, cliffs, trees, ore far from spawn, coal missing near iron. One run on one seed says little |
| Approach | Every failure on any seed becomes a level 2 case before it is fixed; motor primitives own obstacle handling (walk around water and cliffs); playbooks own the judgement (which patch, how far) |
| Cheap experiment | The running seed study; then the same four seeds after milestone 2 |
| Fallback | Narrow map settings (starting area richness) for dev seeds while the held-out seeds keep defaults |

### 5. Knowing the base over hours

| | |
| --- | --- |
| Why hard | A starter base run lasts hours; each task starts with a fresh conversation. Notes go stale (lesson: drills that ran dry) |
| Approach | Two memories, both code: the look memory (facts with age) and the base registry (modules stamped, footprint, intended rate). The gap report compares the registry's intent with measured rates. The planner reads a one-page summary, not history |
| Cheap experiment | Restart the agent mid-run of burner-city v2 and check it continues without redoing work |
| Fallback | A planner-written summary note per phase, capped at 2 KB |

### 6. Moving down the ladder without becoming a script

| | |
| --- | --- |
| Why hard | A routine that silently fails in an unseen situation is worse than a slow model |
| Approach | Each routine has pre- and postconditions and returns a problem report when one fails; the operator sees it and decides. Codify only behaviour seen on several seeds. Held-out seeds judge it |
| Cheap experiment | Run `gather` on a patch split by water and on an empty patch: it must escalate, not loop |
| Fallback | Keep the behaviour at the operator with a playbook |

### 7. Hearing and obeying humans

| | |
| --- | --- |
| Why hard | Chat is short and ambiguous; a wrong scope applies a rule where it does not fit |
| Approach | The chat reflex classifies kind and addressee; the rulebook stores words, rule and scope; the agent repeats its reading in chat |
| Cheap experiment | 200 labelled chat lines through Haiku. Pass: 95% on "instruction for me" with escalation below 10% |
| Fallback | Require addressing by name ("a1: ...") for instructions |

### 8. Fast evaluation that is not flaky

| | |
| --- | --- |
| Why hard | Hand mining sets wall time; each client needs 3.3 GB, which caps parallel seeds |
| Approach | Start from milestone saves, not fresh maps; run seeds in parallel; details in [evaluation.md](evaluation.md) |
| Cheap experiment | Level 2 cases at server game speed 2 (operator RCON): same pass rate as speed 1 means half the wall time |
| Fallback | Fewer seeds per gate, more runs overnight |

### 9. Game updates breaking bridge offsets

| | |
| --- | --- |
| Why hard | Three struct offsets break on a new build; a third-party server forces the version |
| Approach | Stay pinned to 2.1.25 in `runtime/`; the bridge refuses with a clear error on a mismatch; port with the bridge-native skill when we choose |
| Cheap experiment | None needed now |
| Fallback | Only play on our own servers until ported |

## Not yet

| Deliberately left out | Until |
| --- | --- |
| Trains, logistic bots, other planets, quality | Stage 4 |
| Enemies and combat (charters run with enemies off) | Stage 4 |
| Jev in production (the slot exists, Haiku answers) | A labelled set shows Jev at Haiku's accuracy |
| Fable for planning | A planner decision that Opus gets wrong twice |
| Blueprint proposals and co-design with humans | Stage 4 |
| Third-party servers | After stage 3 |
| Coordination variants B and C | After variant A passes the stage 2 exit |
| Fine-tuning or training any model | Not planned |

## Proposed matrix changes

Not applied; for the lead to decide.

| Change | Item | Stage | Why |
| --- | --- | --- | --- |
| Add | `operator-trial` | s1 | Haiku as operator decides the cost plan |
| Add | `credit-budget` | s1 | Monthly credit is the binding limit |
| Add | `stage1-exit`, `stage2-exit`, `stage3-exit` | s1, s2, s3 | Exits are runs with numbers, not a feeling |
| Split | `checks` into `checks` (event, deadline) and `checks-rate` | s1, s2 | Rate needs the production window |
| Split | `blueprints` into `blueprint-place` and `blueprint-library`; add `ghost-fill` | s2 | Each is a day or two; ghost fill is its own routine |
| Add | `site-pick`, `base-registry`, `planner-rung` | s2 | The design needs them and the matrix has none |
| Split | `multi-agent-map`: scripted collision test first | s2 | Cheap proof before model spend |
| Add | `debt-ledger`, `mall` | s3 | Debt and mall are in the design, not in the matrix |
| Move | `later-phases`, `trains-bots`, `planets-combat`, `blueprint-proposals` | s3 to new s4 | Stage 3 ends at the starter base |
| Drop | `status-page` | s1 | Retired; `dashboard-retire` covers it |
| Reorder | `production-window` before `gap-report`, `calculator` in parallel | s2 | Gap report needs both |
