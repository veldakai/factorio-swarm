# Evaluation

How the game agents are tested and scored. **Levels 1, 2 and 3 work for one agent alone.**
Team play, stay mode and whole runs are not scored, although play uses them
([review](review.md)). Checked against the code on 22 December 2026, game 2.1.25.

## Levels

| Level | A case is | Brain | State | Cases in `eval/cases/` |
| --- | --- | --- | --- | --- |
| 1. Action | One motor primitive or look | none | works | 10 in `action/` |
| 2. Behaviour | One routine or task under one condition | `routine` or `scripted` (free) | works; a real-model (`operator`) brain is not built | 7 in `behaviour/` |
| 3. Milestone | One charter, from a fresh map or a save | the real `swarm agent run`, one agent | works; team cases are not built | 4 in `milestone/` |
| 4. Run | A long charter with a team and the owner | team | not built | none |

Without a live game: `npm test` (loop, driver, budget, goals, tools, and replay of
recorded model replies through the loop with a fake player). Live tests are in
`rig/test/live/` and `agent/test/live/`.

## Running it

| Command | Does |
| --- | --- |
| `swarm eval check` | validates every case file |
| `swarm eval run --level action\|behaviour\|milestone [--case ID] [--seed N[,N]] [--slots N \| --slot ev1[,ev3]] [--budget USD] [--billing subscription\|api] [--keep]` | runs a level; `--budget` and `--billing` are required at level 3; asks for 3 slots by default, at most 8, but 2 lab servers run at once on the machine ([environment.md](environment.md)): a further slot waits up to 15 minutes, then leaves its seeds to the others; exit 1 unless all pass |
| `swarm eval ab --case ID --playbook NAME --budget USD --billing subscription\|api` | the same milestone case on the same seeds, without and with a playbook; refused when the case's charter lists `playbooks`, which override `--playbook` |
| `swarm eval gate stage-1` | level 1 and free level 2 on development and held-out seeds; lists the other rows as NOT BUILT; spends nothing |
| `swarm eval seeds screen --from N --count 60` / `choose` / `list` | screens maps and writes `eval/seeds.json` once; `list` hides held-out numbers |
| `swarm eval saves build NAME` / `check` | builds or checks milestone saves; the only builder today is `burner-start` |
| `swarm reflex eval NAME [--split held\|tune\|all] [--provider haiku\|jev]` | scores a reflex on `reflexes/cases/NAME.jsonl` ([reflexes.md](reflexes.md)) |
| `swarm flow TRACE`, `swarm trace RUN ...` | idle share by cause; tool failures, board events and goals of a recorded run |

**Slots.** Slot `evK` has its own server and client `eK1`. The runner stops only what it
started (`--keep` leaves it running) and takes a slot lock and a client lock. Ctrl-C closes
open slots and releases input.

**A case** states its world (save, seeds, anchor), its fixtures, what it runs, the truth
checks and its limits. Positions are never absolute: they are relative to an anchor or a
fixture handle, so a case runs on any seed. Ids start with `act-`, `beh-` or `ms-`; raise
`version` when a case's meaning changes, and compare scores only within one version. The
validator is `rig/src/eval/schema.ts`; fixtures and truth checks live in `rig/src/eval/`.

**Saves.** A save is built by script per seed and refused when the game version or builder
changed. A case on a save starts from the pristine zip every time.

**Results** go to `runtime/eval/results/SUITE.jsonl`; `swarm obs load` puts them into
Postgres and the Evaluation dashboard in Grafana ([observability.md](observability.md)).

## Scoring

The agent never scores itself. The runner asks the server over RCON (the agent process gets
no RCON credentials). A level 3 case passes when every charter goal with a truth twin held by
truth, within the limits, with no desync. Goals are sampled about every 600 ticks.

| Metric | Meaning |
| --- | --- |
| pass | all checks or all goals by truth |
| ticks, wall seconds, model calls, cost, tool failures | from the runner and the trace |
| final agreement | share of goals where the agent's last verdict equals the server's; unknown counts as disagreement |
| false done | goals the agent holds as done at its last evaluation while the server says not done |
| early done | goals declared done before the server first held them |
| time to know | game ticks from a goal becoming true to the agent saying done |
| idle share | share of game time with nothing visible (`swarm flow`) |

| Rule | Detail |
| --- | --- |
| Infra error (join, crash, desync, timeout) | retried once; never a pass or a fail |
| Level 1 and free level 2 failure | rerun twice; all failed is `fail`, a mix is `flaky`; flaky counts as a fail at a gate |
| Levels 2 (operator) and 3 | a rate over runs, not a verdict |
| Failure found | keep it as a case at the lowest level that shows it, and see it fail before the fix |
| Money | level 3 needs `--budget`; the monthly ledger (`runtime/eval/spend.json`) stops at 30 USD, counted at list price |
| Who pays | level 3 needs `--billing`: `subscription` (your Claude plan) or `api` (API credits, profile `swarm`). There is no default; without it nothing starts |
| On the subscription | an agent makes no calls once 50 % of a window of the plan is used ([play.md](play.md#billing-and-plan-limits)), and such an episode counts as a fail: look at `play status` or the last report first |
| Sample size | one run per seed cannot show a change of less than about 30% |

## Seeds and overload

| Set | Count | Used for |
| --- | --- | --- |
| dev | 8 | development, A/B |
| heldout | 8 | stage gates only |

Version 2 of `eval/seeds.json` was screened from 180 maps on the game's default settings
(enemies, expansion and pollution on). Every seed has iron, copper, coal and stone within
150 tiles.

| Rule | Detail |
| --- | --- |
| Held-out stays untouched | only `swarm eval gate` may run these seeds; numbers we tune on prove nothing |
| Each held-out use is recorded | stage, commit, case |
| A finding from a held-out run | reproduce it on a dev seed |
| After three gates | replace the held-out set with fresh screened seeds |
| What separates seeds | mostly distance to ores and coal; "no tree nearby" is normal, and the one "enemy base" seed tests nothing |
| Map profile | `default` for level 3 and 4; `peaceful` only for a level 1 or 2 case that gives a `mapReason` |

| Overload | Detail |
| --- | --- |
| Before each client start | needs 2.5 GB free per new client, and the 1-minute load average (plus 2 per running slot) at or under 60% of the cores |
| During a run | an episode whose load went above the core count is `overloaded`: left out of pass rates and medians |
| Why | 8 slots at once reached a load of 57 on 18 cores, and tool failures of 15 to 27% were not the agent's |
| Measurement runs | do not run them beside builders' live checks or lab sessions |

## Results

Burner city (`ms-burner-city-2`), one agent, development seeds, from
[review.md](review.md#what-the-numbers-really-show):

| Suite | Passed | Median calls |
| --- | --- | --- |
| 20 Dec, morning | 1 of 7 | 162 |
| 20 Dec, 15:29 | 5 of 8 | 129 |
| 20 Dec, 22:42 | 8 of 8 | 86 |
| 21 Dec, 05:25 | 7 of 8 | 77 |

Conditions and limits: Haiku 5.5 as operator, game 2.1.25. The code changed between suites,
and a scoring change between the second and third row may explain part of the gain. The
median time until all goals first hold stayed at 18 to 22 game minutes. A pass does not mean
the base still runs: all 20 goals were true at the end in 4 of 8 and 3 of 8 runs. No level 3
case has run on the held-out seeds.

## Gates

A gate is one commit meeting a stage's rows. The stage 1 rows are what the Evaluation
dashboard shows. "guess" thresholds were set before there were numbers to base them on.

| Stage 1 test | Threshold | Basis |
| --- | --- | --- |
| `ms-burner-city` on held-out seeds | at least 3 of 4 | guess |
| `ms-burner-city` on dev seeds | 4 of 4 | guess |
| its median wall time, cost, model calls | at most 8 min, 0.40 USD, 60 calls | guess |
| level 1 and free level 2 | 100% pass, no flaky case | rule |
| operator level 2 | at least 80% over 3 repeats | guess |
| tool failure rate | at most 15% | guess |
| final agreement | at least 95% | guess |
| false done | zero | rule |
| early done, time to know | reported, no threshold | rule |
| idle share; longest stall | at most 25%; at most 30 s | guess |
| fair play, desync | zero | rule |
| infra errors | at most 5% of episodes | guess |
| owner session | the owner plays 30 min beside one agent and accepts | rule |

| Later stage | Main tests (all guess unless said) |
| --- | --- |
| 2 | stage 1 still holds; red science from a power-on save with 2 agents, 3 of 4 held-out seeds, at most 2 USD each; a team demonstration with the owner within 12 USD; no human's machines harmed (rule); idle share at most 10% |
| 3 | a starter base on 2 of 2 held-out seeds with three agents, at most 2 USD per agent-hour; readability at least 3 of 5 |

## Not built

| What | Note |
| --- | --- |
| **Time ratio to a person** (headline number) | the owner's milestone times are not recorded |
| **Share of machines still working after the agents leave** (headline number) | the end-of-run check |
| Team and stay-mode cases, level 4 | play uses both |
| Operator level 2 | gate row stays empty |
| Saves past the fresh map (`burner-done`, `power-on`, `red-science`) | only `burner-start` exists |
| Nightly suite, golden traces, findings command | run suites by hand |

The two headline numbers are meant to replace the pass rate ([review](review.md)).
