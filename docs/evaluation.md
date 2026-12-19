# Evaluation

How we test and score the game agents: four levels of cases, seeds, milestone saves,
gates, and where results land. Status: **designed, not built.** What exists today: unit
tests with a scripted model, live tests in `rig/test/live/` and `agent/test/live/`, and one
real charter run (burner-city on one map: done in 54 model calls, about 3.5 minutes,
0.22 USD; Factorio 2.1.25, claude-sonnet-5-5).

Design rules:

| Rule | Why |
| --- | --- |
| Most regressions are caught for free: unit tests, scripted brains, replayed traces | Model spend comes from about 100 USD of credits a month |
| Every case states its own preconditions and is scored against ground truth over RCON | RCON is operator-only; the agent process never gets RCON credentials |
| A failure is kept as a case at the lowest level that shows it | Cheap levels guard what expensive levels found |
| Results are files first, then Postgres and Grafana through `swarm obs load` | One home per fact, same as traces |
| Held-out seeds are used only for stage gates | Numbers we tune on do not prove anything |

## Levels

| Level | A case is | Brain | Starts from | Scored by | Wall limit | Money limit |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Action | One motor primitive or look, one call | none (the call itself) | `lab` save + fixtures | truth checks after the call | 30 s | 0 |
| 2. Behaviour | One routine, reflex or task under one condition | `routine`, `scripted` or `operator` | `fresh` or a milestone save + fixtures | truth checks, steps, cost | 5 min | 0.08 USD |
| 3. Milestone | One charter from a milestone save | `operator` (one to three agents) | milestone save on a seed | charter goals by truth, ticks, cost, rungs, autonomy, readability | 30 min | 0.60 USD |
| 4. Run | A long charter | `operator` team, may include a human | `fresh` on a seed | goals by truth, review of concepts | 3 h | 3 USD |

Every limit is enforced by the runner; a case may set lower ones, never higher without
`--allow-over`. A case over its money limit stops as `stopped: budget` and fails.

### Where cases live

```
eval/
  cases/action/ID.json  cases/behaviour/ID.json  cases/milestone/ID.json  cases/run/ID.json
  fixtures.ts       operator setup steps over RCON (the only place fixture Lua lives)
  truth.ts          ground-truth checks over RCON (the only place truth Lua lives)
  scripts/ID.json   ScriptedModel steps for scripted brains
  reflexes/NAME/cases.jsonl   labelled reflex sets
  maps/eval.json    map-gen settings for all eval seeds
  seeds.json        development and held-out seeds
  saves/NAME.ts     milestone save builders; saves/manifest.json
runtime/eval/       results, save zips, slot locks, spend ledger (git-ignored)
```

Ids are lower case with dashes and carry a level prefix: `act-`, `beh-`, `ms-`, `run-`.
A case has a whole-number `version`, raised when its meaning changes; scores are compared
only within one version.

### Shared fields

| Field | Meaning |
| --- | --- |
| id, level, version | As above; id equals the file name |
| proves | One sentence: what a pass shows |
| tags | Areas it guards (`motor`, `looks`, `machines`, `burner`, `chat`); used to pick cases on a change |
| from | Finding id that produced it, if any |
| world | `save` (`lab`, `fresh` or a milestone save), `seeds` (`dev`, `heldout`, or a list), `anchor` |
| setup | Ordered fixture steps `{fx, ...args}` from `eval/fixtures.ts` |
| expect | Truth checks `{truth, ...args}` from `eval/truth.ts`, all must hold |
| limits | `wallSeconds`, `gameTicks`, `steps`, `usd` |
| repeats | Runs per trigger: `{change, nightly, gate}` |

Positions are never absolute. `anchor` is found by ground truth after the save loads
(`spawn`, or `{"nearest": "iron-ore"}`), and `"@anchor"` and `[dx, dy]` offsets refer to
it. Entities placed by `setup` get handles (`"@stone-furnace"`) usable in `act` and
`expect`. This is what lets one case run on any seed.

### Level 1: action

```json
{
  "id": "act-insert-fuel-furnace", "level": "action", "version": 1,
  "proves": "insert_into puts coal into a furnace's fuel slot and leaves no window open",
  "tags": ["motor", "machines"],
  "world": { "save": "lab", "anchor": "spawn" },
  "setup": [
    { "fx": "arena" },
    { "fx": "place", "entity": "stone-furnace", "at": [3, 0], "as": "furnace" },
    { "fx": "give", "item": "coal", "count": 20 }
  ],
  "act": { "call": "insertInto", "args": { "entity": "@furnace", "item": "coal", "count": 5 } },
  "expect": [
    { "truth": "result_ok" },
    { "truth": "inventory_of", "entity": "@furnace", "role": "fuel", "item": "coal", "atLeast": 5 },
    { "truth": "no_gui_open" }, { "truth": "no_input_held" }
  ],
  "limits": { "wallSeconds": 20 },
  "repeats": { "change": 1, "nightly": 1, "gate": 3 }
}
```

`act.call` is a Player or Looks method; a look case adds `{"truth": "look_matches", ...}`
which compares the look's answer with the server's. Every level-1 case also gets the
standing checks: client still in game, no desync line in the server log.

### Level 2: behaviour

```json
{
  "id": "beh-drill-feeds-furnace", "level": "behaviour", "version": 1,
  "proves": "the operator places a burner drill on iron so it drops into a fuelled furnace",
  "tags": ["burner", "place"], "behaviour": "burner-mining",
  "world": { "save": "fresh", "seeds": "dev", "anchor": { "nearest": "iron-ore" } },
  "setup": [
    { "fx": "arena", "at": "@anchor", "offset": [-6, 0] },
    { "fx": "give", "item": "burner-mining-drill", "count": 1 },
    { "fx": "give", "item": "stone-furnace", "count": 1 },
    { "fx": "give", "item": "coal", "count": 20 }
  ],
  "brain": { "kind": "operator", "model": "claude-sonnet-5-5", "playbooks": [],
             "goal": "Place the burner mining drill on iron ore so it feeds the stone furnace. Fuel both." },
  "expect": [ { "truth": "entity_status", "entity": "stone-furnace", "status": "working", "within": 1800 } ],
  "limits": { "wallSeconds": 300, "steps": 25, "usd": 0.08 },
  "repeats": { "change": 0, "nightly": 1, "gate": 3 }
}
```

| brain.kind | Runs | Cost |
| --- | --- | --- |
| `routine` | a coded routine with `args` | 0 |
| `scripted` | the real loop with a ScriptedModel from `script` | 0 |
| `operator` | the real loop with a real model, `goal` or `charter` | money |

`within` (ticks) lets a check wait for the game to catch up after the agent finishes.
A behaviour that has a `routine` or `scripted` brain gets a twin case with an
`operator` brain only when the model's choice is what is being tested.

### Level 3: milestone

```json
{
  "id": "ms-burner-city", "level": "milestone", "version": 1,
  "proves": "one agent completes the burner-city charter from a fresh map",
  "tags": ["burner"],
  "charter": "burner-city",
  "world": { "save": "fresh", "seeds": "dev" },
  "agents": [ { "model": "claude-sonnet-5-5", "playbooks": [], "capPerHour": 3, "stepsPerTask": 50 } ],
  "limits": { "wallSeconds": 900, "gameTicks": 54000, "usd": 0.60 },
  "score": { "goals": "truth", "autonomyMinutes": 10, "readability": false },
  "repeats": { "change": 0, "nightly": 1, "gate": 1 }
}
```

Goals are scored by truth twins of the charter checks: each check kind in
[goals.md](goals.md) has a function in `eval/truth.ts` that answers it from the server
(`inventory_at_least` from the player's inventory, `seen_at_least` from entities of the
player's force, `machine_status` from `entity.status`). The runner polls them every 600
ticks, so each goal gets the tick it first became true.

### Level 4: run

```json
{
  "id": "run-to-red-science", "level": "run", "version": 1,
  "proves": "a team gets from a fresh map to automated red science",
  "charter": "to-red-science",
  "world": { "save": "fresh", "seeds": ["dev:3"] },
  "agents": [ { "role": "lead" }, { "role": "builder" }, { "role": "quartermaster" } ],
  "limits": { "wallSeconds": 10800, "usd": 3 },
  "score": { "goals": "truth", "autonomyMinutes": 30, "readability": true, "review": "concepts" },
  "repeats": { "change": 0, "nightly": 0, "gate": 1 }
}
```

Level 4 is run by hand or before a stage gate, never nightly. Its main output is the review.

## What runs when

| Trigger | Runs | Time | Money |
| --- | --- | --- | --- |
| Every change (builder before review; reviewer re-runs) | `npm test`, offline trace replay, case-file validation, level-1 and scripted level-2 cases whose tags match the changed files, when a slot is free | 5 min | 0 |
| Nightly, 03:00 (launchd, skipped when the operator's clients are running) | all level 1, all free level 2, operator level 2 tagged `nightly` (about 6), `ms-burner-city` on 2 dev seeds, live replay of the golden traces | 90 min | cap 0.75 USD |
| Playbook, reflex or prompt change | its A/B (below) or its reflex set | 30 min | cap 1.50 USD |
| Stage gate (`swarm eval gate stage-N`) | the gate suite below, held-out seeds included | 3 h | cap 5 USD |

Eval spend is capped at **30 USD a month** in `runtime/eval/spend.json`. Before a suite
starts, the runner projects its cost from the median of each case's last three runs and
refuses when the projection exceeds the suite cap or what is left of the month.

## Seeds

| Set | Count | Chosen how | Used for |
| --- | --- | --- | --- |
| dev | 8 | screened (below) to cover easy, typical and hard starts | development, nightly, A/B |
| heldout | 8 | drawn the same way, numbers written once in `seeds.json` | stage gates only |
| lab | 1 | a flat start with ore, coal, stone, water and trees inside 40 tiles | level 1 |

**Screening.** `swarm eval seeds screen --from N --count 200` creates each map headless,
reads ground truth over RCON (distance from spawn to iron, copper, coal, stone, water,
trees; cliffs and water between them; nests within 400 tiles) and writes one row per
seed. Each set takes 3 easy, 3 typical and 2 hard seeds by the sum of those distances.
The burner-city charter needs iron and coal, so every seed must have both within 150
tiles.

**Keeping held-out untouched.**

| Rule | Enforced by |
| --- | --- |
| A held-out seed runs only under `swarm eval gate` | runner refuses `--seeds heldout` otherwise |
| Each use is recorded (stage, commit, case) | `eval_episode.seed_set` |
| Reviewers get scores of held-out episodes, not their traces | gate report hides trace ids |
| A finding from a held-out episode is reproduced on a dev seed | finding rule below |
| After three gates the held-out set is replaced by fresh screened seeds | `seeds.json` version |

**Map settings.** One file, `eval/maps/eval.json`: default Nauvis map-gen, enemies on
but **peaceful mode and expansion off** through stage 2, so combat (not yet built) does
not decide results. Stage 3 adds a second file with defaults. `swarm server create`
needs a `--map-settings FILE` option for this.

### Parallel episodes

Memory decides: 48 GB, minus about 12 GB for the podman machine and about 8 GB for the
operator, leaves room for about **six clients** (3.3 GB each) and their servers.

| Setting | Value |
| --- | --- |
| Slots | 4 (`--slots` up to 6); a slot is one server and up to three clients |
| Clients at once | at most 6 across all slots, minus clients already running (`swarm status`) |
| Free memory check | before each client start; wait while under 6 GB free |
| Server name | `ev1` to `ev4` |
| Agent and client names | `e11`, `e12`, `e13` in slot 1, `e21` in slot 2, and so on |
| Slot lock | `runtime/eval/slots/evK.lock`, a directory with a pid, dead owner taken over (the logic of `rig/test/live/fixture.ts`, moved to `rig/src/lock.ts`) |
| Server settings | `auto_pause: false` (the autonomy check runs with no players) |
| Agent environment | no `FSWARM_RCON*` variables; the runner holds RCON |

An episode: lock slot, copy the start save into `runtime/servers/evK/saves/`, start the
server, start or restart the slot's clients (about 20 s), run setup, record start tick,
run the brain, record end tick, score, autonomy check, save the end state as an
artifact, release. Level 1 uses one slot and the `lab` save for the whole suite;
`arena` separates cases.

## Milestone saves

| Save | State | Made by | First used by |
| --- | --- | --- | --- |
| `lab` | lab seed, tick 0 | `swarm server create` | level 1 |
| `fresh` | each eval seed, tick 0 | `swarm server create` | burner-city, level 2 |
| `burner-done` | 2 drills on iron and 1 on coal, 3 fuelled furnaces, 50 plates in a chest by the furnaces | builder script | electric power charter |
| `power-on` | `burner-done` plus offshore pump, boiler, steam engine, poles to a lab and 2 assembler 1 | builder script | red-science charter |
| `red-science` | `power-on` plus red science automated at 10 per minute | builder script | stage-2 team milestones |

**Made by builder scripts, not by agent runs.** `eval/saves/NAME.ts` loads the parent
save on a seed, finds the anchors by ground truth (nearest iron, coal, water), places the
entities over RCON, runs the game until they work, saves with `/server-save`, and checks
its own result with truth checks. This gives every seed every save at no model cost and
the same layout each time. Character inventory is not in the save (player names differ
per slot); a case sets it with a `give` fixture or the `kit` named in the save's manifest
entry. Saves earned by real agent runs are kept only as level-4 artifacts.

`eval/saves/manifest.json` (in git; the zips are in `runtime/eval/saves/`, rebuilt on demand):

```json
{ "name": "burner-done", "version": 2, "parent": "fresh", "game": "2.1.25",
  "mods": "space-age", "script": "sha256:...", "seeds": { "101": "sha256:..." }, "kit": { "coal": 50 } }
```

A save is **stale** when the game version, mod list or builder script hash differs from
the manifest, or its parent is stale. The runner refuses a stale save and says to run
`swarm eval saves build NAME`. A rebuild raises `version`; scores are compared only
within one game version and save version, and Grafana splits series by both.

## Scores

| Metric | Levels | Source |
| --- | --- | --- |
| pass | all | all `expect` checks, or all charter goals by truth |
| ticks | 2-4 | end tick minus start tick, and per goal the first tick it was true |
| wall seconds | all | runner clock |
| model calls, cost | 2-4 | trace (`chat` spans) |
| rung shares | 2-4 | decisions per rung over all decisions (routine and reflex spans count as decisions) |
| tool failure rate | 2-4 | `tool` spans with `ok` false over all tool spans |
| belief agreement | 3-4 | share of goal evaluations where the agent's verdict (from memory) equals truth; unknown counts as disagreement only when truth says done |
| debt | 3-4 | autonomy check: machines working at the end that stop within `autonomyMinutes` of game time with no player online (server at `game.speed = 10` after clients leave) |
| readability | 3-4 | 1 to 5 by the play reviewer from the end map view and entity list, rubric: grid aligned, room to grow, no crossings, purpose clear; the owner scores 1 in 5 to calibrate |
| fair play | all | every tool span is in the registry; the agent process had no RCON variables; no desync |
| infra error | all | client failed to join, server crash, desync, slot timeout |

**Flakiness.**

| Rule | Detail |
| --- | --- |
| Infra error | Retried once; never counted as an agent pass or fail; the rate is a metric |
| Level 1 | Fails once: rerun twice. 3 of 3 is a pass, 0 of 3 a fail, anything else **flaky** |
| Free level 2 | Same as level 1 |
| Operator level 2 and level 3 | A rate, not a verdict: successes over attempts with a 90% Wilson interval |
| Flaky twice in 7 nights | Quarantined (still runs, does not count), a finding is filed; at most 3 quarantined cases at a gate |

### Gates

**Leave stage 1** (one agent plays burner city), all on the same commit:

| Gate | Threshold |
| --- | --- |
| Level 1 | 100% pass on 3 nights in a row, at most 2 quarantined |
| Free level 2 | 100% pass |
| Operator level 2 | at least 80% success over 3 repeats per case |
| `ms-burner-city` on the 8 held-out seeds | at least 7 of 8 pass |
| Its median | at most 6 min wall, 0.35 USD, 60 model calls; no episode over 0.80 USD |
| Tool failure rate | at most 15% |
| Belief agreement | at least 95% |
| Fair play, desync | zero violations |
| Infra errors | at most 5% of episodes |

**Leave stage 2** (a team plays):

| Gate | Threshold |
| --- | --- |
| Stage 1 gates | still hold |
| `ms-burner-city` cost | median at most half the stage-1 gate median, from more decisions at rungs 2-3 |
| `ms-red-science` from `power-on`, 2 agents, 8 held-out seeds | at least 6 of 8; median at most 45 min wall and 2 USD |
| Rung shares in level 3 | at most 60% of decisions at rungs 4-5 |
| Each reflex | accuracy at least 95%, confident-wrong at most 1%, escalation at most 15% |
| Tool failure rate | at most 10% |
| Debt at the end of `ms-red-science` | at most 2 machines stopped in the autonomy check |
| Readability | mean at least 3 |
| `run-to-red-science` | done once, reviewed, no open high-confidence finding at concept level |

## Model-free testing

| What | Catches | When |
| --- | --- | --- |
| Unit tests with ScriptedModel and fake player (`agent/test/unit`) | loop, driver, budget, goals, telemetry, tool schemas | every change |
| Prompt prefix snapshot | any change to system prompt or tool list bytes (breaks the cache and comparability); the test prints the new hash, the reviewer accepts it | every change |
| Offline replay | a recorded trace's model replies and tool results are fed back through loop and driver with a fake player; outcome, goal sequence and cost must match | every change, all golden traces |
| Live replay | the recorded model replies drive the real game from the same save and seed; stops at the first tool result that differs (position by more than 2 tiles, counts by more than 10%) | nightly, golden traces |
| Scripted live cases (level 2 `scripted`) | tools, looks, motor and routines in the real game | every change by tag, nightly all |
| Charter truth twins | agent check and truth check agree on fixture states | every change (unit, against recorded RCON answers) |

Replay needs the full assistant content per model call, which the trace does not keep
today: add a sidecar `runtime/traces/RUN/AGENT.model.jsonl` (request hash, response
content). A **golden trace** is a passing real episode promoted with
`swarm eval golden add TRACE`; keep about 5, re-recorded when the prompt prefix changes.

## Reflexes and playbooks

**Reflex sets.** `eval/reflexes/NAME/cases.jsonl`, one labelled case per line:

```json
{"id": "chat-017", "input": {"from": "veldak", "text": "a1 stop hand feeding the furnaces"},
 "expect": "instruction", "accept": ["instruction"], "source": "finding:f-0042", "split": "dev"}
```

Runs offline against the reflex definition and its model; no game. About 200 cases per
reflex, 20% `heldout`. Sources: owner lines, findings, then synthetic ones reviewed by the
owner. Metrics: accuracy on answered cases, **escalation rate** (confidence under the
threshold), **confident-wrong rate** (the dangerous one), cost per case. The runner also
sweeps the threshold and reports the curve; the definition keeps the chosen threshold.

**Playbook A/B.** `swarm eval ab --case ID... --a playbook@3 --b playbook@4`:

| Rule | Value |
| --- | --- |
| Same | cases, dev seeds, saves, model, prompt prefix apart from the playbook |
| Pairs | level 2: 3 seeds x 2 repeats; level 3: 6 dev seeds x 1 |
| Order | A and B of a pair run at the same time in two slots |
| Accept B | B wins at least 2 more pairs than it loses, or ties and has median cost at least 15% lower; never with a fair-play or desync failure |
| Never | held-out seeds |

## Reviews and findings

The play reviewer (`review-play` skill) gets, per episode: the case file, charter, the
`eval_episode` row with scores, the trace file, Loki lines with the model's words, goal
results by agent and by truth with ticks, the end map screenshot (level 3 and 4), and the
last passing episode of the same case for comparison. Level 1 failures need no reviewer:
the failing check is the finding.

Findings are lines in `status/findings.jsonl`, written with `swarm eval finding add`:

| Field | Meaning |
| --- | --- |
| id | `f-NNNN` |
| episode, trace, spans | where it was seen |
| level, behaviour | as in the case |
| title, evidence | one line; numbers and span ids |
| cause | `motor`, `look`, `tool`, `routine`, `reflex`, `playbook`, `plan`, `environment`, `model` |
| proposal | the change |
| case | proposed case id and level |
| confidence | high, medium, low |
| status | `open`, `case-written`, `fixed`, `wont-fix` |

**Finding to case.** Try level 1 first (one call under one fixture), then level 2 with a
`scripted` or `routine` brain, then an `operator` brain, then level 3. The case must
**fail on the current code** before the fix is written; the fix is accepted when it
passes and nothing else got worse. A finding from a held-out seed is reproduced on a dev
seed or with fixtures.

## Results

The runner writes `runtime/eval/results/SUITE.jsonl`; `swarm obs load` loads it. For the
observability engineer:

| Table | Key | Columns |
| --- | --- | --- |
| `eval_case` | id, version | level, tags, behaviour, proves, file hash, from finding |
| `eval_suite` | id | trigger, gate stage, commit, dirty, game version, started, ended, cap USD, cost USD, slots |
| `eval_episode` | id | suite, case, case version, seed, seed set, save and version, slot, repeat, brain kind, model, playbooks, reflex versions, trace id, verdict (pass, fail, flaky, infra), reason, ticks, wall s, model calls, cost, tool calls, tool failures, rung counts (json), belief agreement, debt, readability |
| `eval_check` | episode, n | check, expected, actual, pass, tick |
| `eval_goal` | episode, goal | agent verdict, truth verdict, first true tick |
| `eval_reflex_result` | suite, reflex, case | version, answer, confidence, correct, escalated, cost |
| `finding` | id | the finding fields; episode and case links |
| `eval_quarantine` | case | since, finding |

Views: `eval_case_latest` (last verdict per case and trigger), `eval_gate` (each gate
threshold, measured value, pass).

Grafana dashboard **Evaluation**:

- Gate status table for the current stage (threshold, value, pass), red cells first.
- Pass rate per level by commit (nightly suites).
- `ms-burner-city`: ticks, wall, cost and model calls per seed over time.
- Ticks to each goal per seed (one line per goal).
- Rung shares per behaviour over time.
- Tool failure rate by tool.
- Flaky and quarantined cases with their findings.
- Eval spend this month against the 30 USD cap.
- Findings funnel: open, case written, fixed.
- Latest failing episodes with links to the trace and the item dashboard.

## First thirty cases

| # | Level | Id | Proves |
| --- | --- | --- | --- |
| 1 | 3 | `ms-burner-city` | the one working charter keeps working on many seeds |
| 2 | 2 | `beh-drill-feeds-furnace` | the core burner build, operator brain |
| 3 | 2 | `beh-drill-feeds-furnace-scripted` | the same build by script: tools and placement, free |
| 4 | 1 | `act-place-drill-on-ore` | place puts a drill on ore with the requested direction |
| 5 | 1 | `act-insert-fuel-furnace` | fuel lands in the fuel slot, no window left open |
| 6 | 1 | `act-take-furnace-output` | take_from empties a furnace's output into the inventory |
| 7 | 1 | `act-mine-ore-reach` | mining ore works within 2.7 tiles and fails cleanly beyond |
| 8 | 1 | `act-walk-around-rocks` | walk_to arrives past obstacles within its timeout |
| 9 | 1 | `act-craft-furnace` | craft queues a furnace and the stone leaves the inventory |
| 10 | 1 | `act-look-inventory-fresh` | the inventory look after mining matches truth |
| 11 | 1 | `act-look-around-viewport` | look_around returns only what is on screen |
| 12 | 1 | `act-look-map-patch` | map look finds a charted patch and nothing uncharted |
| 13 | 1 | `act-hover-ore-amount` | richness equals the tile amount at map zoom 0.63 |
| 14 | 1 | `act-release-after-failure` | no key or button held after a failed Ctrl+click |
| 15 | 1 | `act-open-out-of-reach` | open_entity out of reach fails with a reason, opens nothing |
| 16 | 2 | `beh-find-iron-and-coal` | the agent looks at the map and walks to the nearest iron, operator brain |
| 17 | 2 | `beh-goal-verdict-agreement` | after each burner goal, the agent's verdict equals truth (scripted) |
| 18 | 2 | `beh-stale-inventory-refresh` | a look is repeated after a change instead of trusting memory (scripted) |
| 19 | 2 | `beh-out-of-reach-recovery` | the operator walks closer after a reach failure instead of retrying |
| 20 | 2 | `beh-budget-stop-clean` | budget stop releases input and writes a complete trace (scripted) |
| 21 | 2 | `beh-refuel-burner-line` | drills and furnaces short of coal are refuelled from inventory |
| 22 | 2 | `beh-full-inventory` | with a full inventory the agent stores items in a chest |
| 23 | 2 | `beh-ore-split-by-water` | a drill is placed on the reachable side of a split patch |
| 24 | 2 | `beh-no-wood-start` | the agent gets wood and stone when trees are 30 tiles away |
| 25 | 1 | `act-put-in-slot-exact` | put_in_slot places exactly N items |
| 26 | 1 | `act-read-opened-drill` | read_opened on a burner drill matches truth |
| 27 | 3 | `ms-burner-city-hard-seeds` | burner city on the 2 hard dev seeds within limits |
| 28 | 3 | `ms-power-on` | from `burner-done`, steam power reaches a lab |
| 29 | 2 | `beh-chat-instruction` (reflex set, 50 lines) | chat lines are classified; first reflex baseline |
| 30 | 4 | `run-to-red-science` | fresh map to automated red science, one agent, reviewed |

## Build order of the runner

Each step is a day or less and ends with something that runs.

| Day | Build | Done when |
| --- | --- | --- |
| 1 | Case schema, loader and validator (pure, unit-tested); `rig/src/lock.ts`; `eval/fixtures.ts` and `eval/truth.ts` from `rig/test/live/fixture.ts` | `swarm eval check` validates all case files |
| 2 | Level-1 runner on one slot; cases 4 to 15 | `swarm eval run --level action` passes on `lab` |
| 3 | Results JSONL, migration with the eval tables, loader, Evaluation dashboard first four panels | a level-1 suite shows in Grafana |
| 4 | `--map-settings`, `auto_pause` off, seed screening, `seeds.json`; slot manager (save copy, server, clients, lock, memory check) | 4 slots start and stop cleanly |
| 5 | Level-2 runner: routine, scripted and operator brains, `within` checks, spend ledger and caps, fair-play audit | cases 2, 3, 16 to 20 run |
| 6 | Level-3 runner: charter truth twins, goal tick polling, autonomy check, parallel slots | `ms-burner-city` on 4 dev seeds at once |
| 7 | Model sidecar in the trace, offline replay, prompt prefix snapshot, golden traces | replay of the first golden trace in `npm test` |
| 8 | Nightly suite (launchd), flaky and quarantine rules, `swarm eval gate stage-1` report | first nightly suite and gate report |
| 9 | Save builders `burner-done`, `power-on`, manifest, staleness | case 28 runs from `burner-done` |
| 10 | Findings command and table, reviewer handoff; live replay | a finding becomes a case in the funnel |
| 11 | Reflex set runner and threshold sweep; A/B command | case 29 baseline; one A/B report |
