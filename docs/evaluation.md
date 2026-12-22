# Evaluation

How we test and score the game agents: four levels of cases, seeds, milestone saves,
gates, and where results land. Status: **designed; levels 1 and 2 built for free brains** (see Running it). What exists today: unit
tests with a scripted model, live tests in `rig/test/live/` and `agent/test/live/`, and one
real charter run (burner-city on one map: done in 54 model calls, about 3.5 minutes,
0.22 USD; Factorio 2.1.25, claude-sonnet-5-5).

Design rules:

| Rule | Why |
| --- | --- |
| Most regressions are caught for free: unit tests, scripted brains, replayed traces | Model spend comes from about 100 USD of credits a month (budget below) |
| Every case states its own preconditions and is scored against ground truth over RCON | RCON is operator-only; the agent process never gets RCON credentials |
| A failure is kept as a case at the lowest level that shows it | Cheap levels guard what expensive levels found |
| Results are files first, then Postgres and Grafana through `swarm obs load` | One home per fact, same as traces |
| Held-out seeds are used only for stage gates | Numbers we tune on do not prove anything |

## Levels

| Level | A case is | Brain | Starts from | Scored by | Wall limit | Money limit |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Action | One motor primitive or look, one call | none (the call itself) | `lab` save + fixtures | truth checks after the call | 30 s | 0 |
| 2. Behaviour | One routine, reflex or task under one condition | `routine`, `scripted` or `operator` | `fresh` or a milestone save + fixtures | truth checks, steps, cost | 5 min | 0.08 USD |
| 3. Milestone | One charter from a milestone save | `operator` (one or two agents) | milestone save on a seed | charter goals by truth, ticks, cost, rungs, debt, module match | 30 min | 0.60 USD (2 USD for team cases) |
| 4. Run | A long charter, a demonstration | `operator` team with the owner | `fresh` on a seed | goals by truth, review of concepts | 3 h | 12 USD |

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
  maps/             the peaceful profile's map files (the default profile has none)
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
| world | `save` (`lab`, `fresh` or a milestone save), `seeds` (`dev`, `heldout`, or a list), `anchor`, optional `map` (`default`, or `peaceful` with a `mapReason`; see Maps) |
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
  "proves": "one agent completes burner-city v2 (through a lab researching automation) from a fresh map",
  "tags": ["burner"],
  "charter": "burner-city",
  "world": { "save": "fresh", "seeds": "dev" },
  "agents": [ { "model": "claude-haiku-5-5", "playbooks": ["burner-city"], "capPerHour": 3, "stepsPerTask": 50 } ],
  "limits": { "wallSeconds": 900, "gameTicks": 54000, "usd": 0.60 },
  "score": { "goals": "truth", "autonomyMinutes": 10 },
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
  "id": "run-red-science-team", "level": "run", "version": 1,
  "proves": "three agents and the owner get from a fresh map to automated red science",
  "charter": "red-science",
  "world": { "save": "fresh", "seeds": ["dev:3"] },
  "agents": [ { "role": "lead" }, { "role": "builder" }, { "role": "quartermaster" } ],
  "humans": ["owner"],
  "limits": { "wallSeconds": 10800, "usd": 12 },
  "score": { "goals": "truth", "autonomyMinutes": 30, "review": "concepts" },
  "repeats": { "change": 0, "nightly": 0, "gate": 1 }
}
```

Level 4 is a demonstration: run once per gate attempt, never nightly. Its main output is the review.
In a team case (level 3 or 4 with more than one player) agents may work on what a human built.
How well they do it as teammates is judged in the review, not by a hard check.

## What runs when

| Trigger | Runs | Time | Money |
| --- | --- | --- | --- |
| Every change (builder before review; reviewer re-runs) | `npm test`, offline trace replay, case-file validation, level-1 and free level-2 cases whose tags match the changed files, when a slot is free | 5 min | 0 |
| Nightly, 03:00 (launchd), **only when agent code, tools, playbooks or reflexes changed since the last passing night**; skipped when the operator's clients run | all level 1, all free level 2, operator level 2 tagged `nightly` (about 6), `ms-burner-city` on 2 dev seeds | 90 min | cap 0.60 USD |
| Reflex definition change | its labelled set (and Jev in shadow, below) | 5 min | cap 0.20 USD |
| Playbook change | level-2 A/B on Haiku (below) | 30 min | cap 1 USD |
| Stage gate (`swarm eval gate stage-N`) | that stage's rows of the gate table | 3 h | the gate's budget line |

**Model choice.** An operator case runs on `claude-haiku-5-5` when a playbook exists for
its behaviour, otherwise on `claude-sonnet-5-5`. The case file names the model; the
runner warns when a case uses Sonnet although a playbook for it exists.

**Monthly budget** (credits of about 100 USD; a month in which the stage 1 and stage 2
gates are both taken). The runner keeps a ledger per line in `runtime/eval/spend.json`,
projects a suite's cost from the median of each case's last three runs, and refuses a
suite that would overrun its line.

| Line | USD | Basis |
| --- | --- | --- |
| Variance baseline (7 burner-city runs, once) | 3 | guess, 0.22 USD measured for one v1 run |
| Nightly, about 20 nights with changes | 12 | guess |
| Reflex sets and Jev shadow | 1 | guess |
| Playbook A/B, about 5 | 5 | guess |
| Stage 1 gate, 2 attempts of 8 burner-city episodes plus level 2 repeats | 8 | guess |
| Stage 1 owner session, 30 min, one agent | 2 | guess |
| Stage 2 level-3 gate, 2 attempts of 4 episodes at 2 USD | 16 | guess |
| Stage 2 level-4 demonstration, one attempt | 12 | budget set by the lead |
| Development play outside the runner | 25 | guess |
| Reserve | 10 | |
| **Total** | **94** | |

## Seeds

| Set | Count | Chosen how | Used for |
| --- | --- | --- | --- |
| dev | 8 | screened on the default map (below): easy, typical and hard starts and every special trait found | development, nightly, A/B, the variance baseline |
| heldout | 8 | screened the same way, numbers written once in `seeds.json` | stage gates only |
| lab | 1 | a start with ore, coal, stone, water and trees inside 40 tiles | level 1 |

**Screening.** `swarm eval seeds screen --from N --count 60` creates each map headless on the game's default
settings and reads ground truth over RCON: distance from spawn to iron, copper, coal, stone, water and the nearest tree;
size of the nearest patch of each ore (tiles and amount within 25 tiles of its nearest tile); distance to the nearest
enemy spawner (within 330 tiles); share of water in the 128 by 128 tiles around spawn. One row
per seed, 3 s each. Every seed must have iron, copper, coal and stone within 150 tiles, since burner-city v2 needs all four.
The class is the third of the valid seeds by the sum of the distances (easy lowest, hard highest). Cliffs are no longer measured: all 180 first rows
read 0 because the starting area has no cliffs (checked on seed 7001: the nearest cliff is 322 tiles from spawn, the surface has 230), so the number carried nothing.

**Choosing.** `swarm eval seeds choose` keeps the earlier seeds in their own set, then fills each set to 8: every
trait below at least once (rarest first, the two sets alternating), then one easy, one typical and one hard start, then
the quota of 2 easy, 4 typical, 2 hard. `seeds.json` records per seed the class, the traits and why it was chosen.
Version 2 is screened from 180 seeds (7001 to 18.8 million, step 104729), because 60 held only one start with an enemy
base within 150 tiles.

| Trait | Found in 180 seeds | Note |
| --- | --- | --- |
| no tree within 40 tiles | 174 | the usual case: the nearest tree is 40 to 113 tiles away; seed 7001 (113) is the extreme |
| coal farther than 80 tiles | 10 | |
| enemy base within 150 tiles | 4 (149 to 150) | the default starting area keeps bases at about 150 tiles and more |
| water within 30 tiles | 0 | the game always makes a starting lake: the nearest water is 34 to 66 tiles away |
| water farther than 150 tiles | 0 | same reason; no start without water exists on the default map |

The last two cannot be met on default settings and are recorded as `missingTraits` in `seeds.json`.

**How strong each trait really is.** A trait marks a start that differs from the rest; these are weak.

| Trait | In the dev set | Strength |
| --- | --- | --- |
| no tree within 40 tiles | 6 of 8 seeds | weak: 174 of 180 seeds have it, so it is the normal start, not a special one; only the distance (40 to 113) varies |
| coal farther than 80 tiles | at least 1 of 8 (111730, 84 tiles) | real: 10 of 180 |
| enemy base within 150 tiles | 1 seed, at 149 tiles | very weak: it passes the 150 threshold by one tile, and no run had an enemy unit within 50 tiles of the character. It does not test defence against biters |

Do not read a result on these traits as a finding about trees, enemies or water; only coal distance and the ore distances separate the seeds.

**Keeping held-out untouched.**

| Rule | Enforced by |
| --- | --- |
| A held-out seed runs only under `swarm eval gate` | the runner refuses `--seeds heldout` otherwise |
| Each use is recorded (stage, commit, case) | `eval_episode.seed_set` |
| Reviewers get scores of held-out episodes, not their traces | the gate report hides trace ids |
| A finding from a held-out episode is reproduced on a dev seed | finding rule below |
| After three gates the held-out set is replaced by fresh screened seeds | `seeds.json` version |

### Maps

Evaluation and development servers are made with **the game's own settings**: no map-gen or map-settings file, so
enemy bases, expansion and pollution are as the game ships them. Levels 3 and 4 always use this map.

| Profile | Made with | Use |
| --- | --- | --- |
| `default` | nothing (the game's defaults) | the standard; a case without `world.map` |
| `peaceful` | `eval/maps/eval-gen.json` and `eval-settings.json` | a level 1 or 2 case whose fixture needs a character that cannot be attacked; `"map": "peaceful"` in `world` and `"mapReason"` saying why; the validator refuses it at levels 3 and 4 and without a reason. No shipped case asks for it. `swarm eval seeds screen --map peaceful` screens on it |

A slot server records its profile in `eval-slot.json` and is rebuilt when the next job needs another one; the runner
refuses a server whose game reports another (expansion and peaceful mode are checked after the join). A server made before
profiles existed counts as peaceful. Milestone saves are built on the default map; a save built earlier on the peaceful one
is stale until `swarm eval saves build NAME`.

**What the old files changed.** Only these keys differed from the game's own examples (checked key by key):

| File | Key | Old | Default |
| --- | --- | --- | --- |
| `eval-gen.json` | `peaceful_mode` | true | false |
| `eval-gen.json` | `autoplace_controls.enemy-base.size` | 0 (no bases) | 1 |
| `eval-settings.json` | `enemy_expansion.enabled` | false | true |

**Same seed, same terrain?** Yes for resources, water and trees. Seed 111730 made on both: the nearest tile of iron, copper,
coal and stone is at the same position, the patch sizes and amounts are identical (iron 570 tiles, 273866 ore), water 52
and the nearest tree 42 tiles away in both; the only difference is the nearest enemy base (167 tiles, none on peaceful).
All 20 seeds of the first screening (peaceful) gave the same distances to iron, copper, coal, stone, water, trees and cliffs
on the default map, so the four old dev seeds keep their terrain and their numbers stay comparable.

### Parallel episodes

Memory decides: 48 GB, minus about 12 GB for the podman machine and about 8 GB for the
operator. A background client takes about 1.8 GB, so the runner allows **up to eight slots** (`--slots 8`) when the machine has the room.

| Setting | Value |
| --- | --- |
| Clients at once | at most 8 (`--slots N` or `--slot ev1,ev3`), minus clients already running (`swarm status`) |
| Single-agent cases | one slot per seed: up to eight seeds at once |
| Team cases | 2 slots of 2 agents: four seeds run as two batches (not built) |
| Load check | the 1-minute load average plus 2 for each slot this process already runs must stay at or under 60% of the cores (18 cores: 10.8) before each client start; a worker that cannot start within 180 s hands its seed to the others and stops, so the run has as many slots at once as the machine allows (the last worker fails the run instead). Why: 8 slots at once peaked at a load of 57 on 18 cores, and the clients' timing and tool failures (15 to 27%) were not the agent's. 2 per slot is the steady load of a running slot (8 slots held about 17 to 20 around a base of 4 to 5); the average lags a minute, so the allowance covers clients that have just started. `FSWARM_EVAL_LOAD_FRACTION=N` replaces the 0.6, for measuring only |
| Overloaded | an episode whose highest load (sampled every 5 s, row field `loadMax`) was above the core count is `overloaded`: kept out of pass rates and medians, printed on its own line. Every row also has `loadStart`, `freeGbStart`, `cores`, `toolFailureRate`, `finalUnknown` and `finalTotal` |
| Free memory check | before the run: 2.5 GB per new client and a load average not above the core count. Before each client start, after its turn in the 5 s stagger: the same, counting clients this process started in the last 15 s as not yet in the reading |
| Budget (level 3) | a worker reserves the case's `expectUsd` before it starts an episode and settles to the real cost after; the month's ledger is rechecked with the reservations |
| Server name | `ev1` to `ev8` |
| Agent and client names | `e11`, `e12` in slot 1, `e21` in slot 2, and so on |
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
| idle share | 2-4, from stage 1 | share of game time in which the character does nothing visible; an explicit wait and waiting for a model answer count as idle (`swarm flow` computes it from the trace, [agents.md](agents.md#flow)) |
| final agreement | 3-4 | **gated.** At the agent's last evaluation (after the fresh looks of the driver's final check), the share of scored goals where its verdict equals the server's truth sampled right after the run; **unknown counts as disagreement**. A sustained goal (`sustainMinutes`) counts as true when its window held at some sample of the run, not only at the end (case version 3 of `ms-burner-city-2`); `finalAgreementEnd` keeps the end-state reading |
| false done | 3-4 | **gated.** Goals the agent holds as done at its final evaluation while the server says not done. A sustained goal is not false done when its window held at some sample of the run; `falseDoneEnd` is the end-state reading (the twin over the window ending at the last sample) |
| early done | 3-4 | reported. Goals the agent declared done before the server first held them (or never did): the count and the median lead in seconds. Truth is sampled every 600 ticks, so a lead under 10 s can be sampling |
| time to know | 3-4 | reported. Median game ticks from a goal becoming true on the server (a sustained goal: after its whole sustain time) to the agent's first evaluation saying done |
| belief agreement (run-wide) | 3-4 | informational. Share over every evaluation of the run; goals not yet looked at count against it all through the run, so it is not gated |
| debt | 3-4 | autonomy check: machines working at the end that stop within `autonomyMinutes` of game time with no player online (server at `game.speed = 10` after clients leave); reported with the number still working |
| module match | 3-4, stage 2 on | each placed module equals its blueprint entity for entity (name, position, direction) |
| readability | 4, stage 3 on | 1 to 5 by the play reviewer from the end map view and entity list; the owner scores 1 in 5 to calibrate |
| harm to a human's machines | team cases | machines a human built that an agent left removed or no longer working (server event log); any is a failure. Helping, fixing and emptying a full output are allowed |
| fair play | all | every tool span is in the registry; the agent process had no RCON variables; no desync |
| infra error | all | client failed to join, server crash, desync, slot timeout |

**Flakiness.**

| Rule | Detail |
| --- | --- |
| Infra error | Retried once; never counted as an agent pass or fail; the rate is a metric |
| Level 1 and free level 2 | Fails once: rerun twice. 3 of 3 is a pass, 0 of 3 a fail, anything else **flaky**; a flaky case gets a finding and counts as a fail at a gate |
| Operator level 2, levels 3 and 4 | A rate, not a verdict: successes over attempts with a 90% Wilson interval |

### Variance baseline

The first step of the plan, before any threshold is trusted: charter `burner-city` v2,
Sonnet, three times on one dev seed and once on each of the four dev seeds, by hand with
`swarm agent run` (the four seed games run today). The lead fills in the table; the gate
numbers marked guess are then re-set from it.

Measured 2026-12-19, Factorio 2.1.25, no playbook, ground truth checked over RCON: every
claim matched the server, no desync. All figures below are **measured**. Repeats on one seed
are in the Haiku table below; missing: the Sonnet repeats and v2 itself (the runs used the small charter v1 and a stretch goal).

Small charter (burner-city v1: burner drill, stone furnace, 20 iron plates), Sonnet,
seeds default, 101, 202, 303, 404:

| Measure | Same seed, 3 runs (min / median / max) | 5 seeds (min / median / max) |
| --- | --- | --- |
| Wall minutes | missing | 3.3 / 3.8 / 4.9 |
| Cost USD | missing | 0.173 / 0.211 / 0.217 |
| Model calls | missing | 48 / 56 / 61 |
| Goals done | missing | 5 of 5 on every seed |

Seed 404 needed one retry: the first attempt died after 8 steps on a character that was
not ready (counted as an infra error). Haiku on seed 404: 67 calls, 5.4 min, 0.021 USD, passed.

Stretch goal (two drills on iron each into a furnace, a coal drill, all fuelled, 60 iron
plates, 20 copper, 10 bricks, then craft a lab and a steam engine), 150 step cap:

| Run | Targets met | Declared done | Wall min | Cost USD | Note |
| --- | --- | --- | --- | --- | --- |
| Sonnet, seed 101 | yes (228 iron, 68 copper, 13 brick) | no | 17.4 | 1.36 | went on after the goal |
| Sonnet, seed 202 | no (97 iron, 15 copper, 7 brick) | no | not recorded | 1.07 | stopped at the step cap |
| Sonnet, seed 404 | yes | no | 16.1 | 1.06 | 4 coal left; no lab, engine or boiler placed |
| Haiku, seed 303 | yes | yes, 138 steps | 16.7 | 0.104 | one furnace left without fuel |

Across these runs, single-item `mine` calls were 37 to 50% of tool calls.

**Runner baseline: `ms-burner-city` (charter burner-city v1), Haiku 5.5, playbook `burner-city`.** Measured
2026-12-19 by `swarm eval run --level milestone`, game 2.1.25, one agent per client, fresh peaceful map, two slots running
at once. Wall seconds count from the agent's start; ticks are game ticks of that run. Every run passed by truth (5 of 5
goals held on the server).

| Measure | v1, same seed 111730, 3 runs: median (min to max) | v1, 4 dev seeds, 1 run each: median (min to max) | v2 (`ms-burner-city-2`), 4 dev seeds, 1 run each: median (min to max) | v2 after fuel upkeep, 4 dev seeds, 1 run each: median (min to max) | charter version 2 (any chest) and upkeep filling to 25 once per 300 s, 4 dev seeds, 1 run each: median (min to max) |
| --- | --- | --- | --- | --- | --- |
| Passed by truth | 3 of 3 | 4 of 4 | 2 of 4 (the other two stopped at the 1800 s wall limit with 15 and 17 of 20 goals) | 0 of 4: two held 20 of 20 goals by truth but stopped at the wall limit (1804 and 1805 s), two declared `coal-chest-placed` blocked at 404 and 528 s (5 of 20 by truth; the goal names a wooden chest, no trees at the start) | 2 of 4 (seeds 1577936 at 1405 s and 111730 at 1780 s); the other two held 20 of 20 goals by truth but stopped at 1805 and 1803 s, over the 1800 s limit |
| Model calls | 32 (32 to 41) | 40.5 (32 to 49) | 144.5 (123 to 170) | 104.5 (43 to 153) | 136 (128 to 144) |
| Wall seconds | 210 (185 to 304) | 328 (196 to 541) | 1742 (1546 to 1802) | 1166 (404 to 1805) | 1792 (1405 to 1805) |
| Game ticks | 12566 (11092 to 18211) | 19676 (11714 to 32442) | 104510 (92726 to 108115) | 69940 (24236 to 108283) | 107470 (84264 to 108252) |
| Cost USD | 0.0091 (0.0090 to 0.0117) | 0.0122 (0.0083 to 0.0149) | 0.0625 (0.0479 to 0.0761) | 0.0407 (0.0157 to 0.0637) | 0.0547 (0.0528 to 0.0594) |
| Tool failure rate | 5.7% (0% to 8.8%) | 1.6% (0% to 13.3%) | 6.4% (4.7% to 7.5%) | 6.5% (6.0% to 11.7%) | 5.4% (1.8% to 8.8%) |
| Final agreement | - | - | 80% (70% to 95%) | 85% (55% to 100%) | 90% (80% to 95%) |
| False done | - | - | 6.5 (3 to 12) | 0 (0 to 2; scored at the final evaluation, the older columns were not) | 2 (1 to 4) |
| Upkeep rounds (automatic refuel rounds per run) | - | - | - | 7 (2 to 12) | 4.5 (3 to 5) |
| Goals held by truth at the end (of 20) | - | - | - | 20, 20, 5, 5 (seeds 1577936, 111730, 7001, 1787394) | 20, 20, 20, 20 |

Seeds 1577936, 111730, 7001, 1787394 in that table; a repeat on one seed spreads as much as seeds do (calls 32 to 41,
wall 185 to 304 s), so one run per seed cannot show a change of under about 30%. The four-seed runs came before the final
and false-done scores existed. The three repeats scored final agreement 100%, 100%, 80% and false done 0, 0, 1; the
four A/B runs below all scored 100% with false done 0, 0, 1, 0.

**Playbook A/B, `swarm eval ab --case ms-burner-city --playbook burner-city`, seeds 111730 and 1577936** (one run per
cell, so a hint only): without the playbook 40 and 39 model calls, 289 and 341 s; with it 40 and 29 calls, 344 and 253 s;
all four passed.

**`ms-burner-city-2` (charter v2), Haiku 5.5, seed 1577936, one run:** failed at the 1800 s wall limit with 220 model calls,
0.09 USD, 108224 ticks and 17 of 20 goals held by truth (`furnaces-working`, `lab-placed` and `automation-started` never
held); final agreement 80%, false done 6, median time to know 489 ticks, tool failure rate 5.5%.

**`ms-burner-city-2` (charter v2, version 2 of the case), Haiku 5.5, playbook `burner-city`, default settings (biters on), 7 of the 8 version-2 dev seeds, one run each.**
Measured 2026-12-20, game 2.1.25, two slots, 1800 s wall limit. Seed 321188 was not run (the run was stopped before its
episode, see below). Commit is the one the runner's process started on (the code loaded then); other builders landed code
on main meanwhile. "Required" counts the 20 charter goals with a ground-truth twin; the other 6 leaf goals (power, lab
working, automation done) are stretch goals with no twin.

| Seed | Class, trait | Pass | Required held by truth | Last required held (game min) | Wall s | Calls | Cost USD | Final agreement | False done at end | Died / attacked / enemy units within 50 | Commit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1577936 | easy | yes | 20 | 16.0 | 1747 | 166 | 0.071 | 95% | 1 | no / no / 0 | ac57c17 |
| 1368478 | easy | no (wall) | 20 | 25.3 | 1804 | 186 | 0.077 | 95% | 1 | no / no / 0 | d97d750 |
| 111730 | typical, coal 84 tiles | no (wall) | 20 | 20.9 | 1805 | 144 | 0.058 | 90% | 2 | no / no / 0 | d97d750 |
| 1787394 | typical, nearest enemy base 149 tiles | no (wall) | 20 | 27.5 | 1804 | 162 | 0.071 | 85% | 3 | no / no / 0 | d97d750 |
| 3777245 | typical | no | 17 (no bricks, lab, automation) | 19.9 | 1803 | 133 | 0.061 | 80% | 2 | no / no / 0 | d97d750 |
| 1473207 | hard | no (wall) | 20 | 15.3 | 1803 | 163 | 0.070 | 95% | 1 | no / no / 0 | d97d750 |
| 7001 | hard, nearest tree 113 tiles | no | 18 (no lab, automation) | 30.1 | 1805 | 132 | 0.054 | 85% | 1 | no / no / 0 | d97d750 |

Median over the 7: 163 calls, 1804 s, 0.070 USD, final agreement 90%, false done 1; 1 of 7 passed. Total 0.46 USD.
Compared with the peaceful baseline above (2 of 4 passed): nothing changed that the biters explain.

The three most common reasons for failing or running slow (step numbers are model calls in the agent's trace):

| Reason | Seen | Where |
| --- | --- | --- |
| All required goals held but the run never ends: the agent does not finish its final check (3 to 11 goals still open at its last evaluation) and runs into the wall limit | 4 of 7 runs failed only on the wall (1368478, 111730, 1787394, 1473207); the pass 1577936 ended on "final-check not done after 2 attempts" | required goals held by step 131 (1473207), 156 (1787394), 103 (1577936); the runs then used 32, 6 and 63 further calls |
| Slow start: the last required goal is held only after 55 to 99 thousand ticks (15 to 27 game minutes of 30) | 5 of 7 | 1473207 15 min, 1577936 16 min, but 1368478 25, 1787394 27; 7001 and 3777245 never finished the lab or automation |
| `look_at` fails with "off screen" (3 to 16 times per run), `gather` times out (5 of 7 runs), `insert_into` is out of reach (4 of 7, first at step 8 on 1368478 and 1473207) | 7 of 7 | first `look_at` failures at steps 41 to 69; tool failure rate 1 to 12% of calls |

**`ms-burner-city-2`, all 8 version-2 dev seeds in parallel (8 slots), run 2026-12-20 on commit f15fddc**, game 2.1.25, default map,
Haiku 5.5 with playbook `burner-city`, 1800 s wall limit, one run each. The whole suite took 1913 s (32 min), cost 0.46 USD in total, and
free memory fell from 27.3 GB to 10.9 GB (about 2 GB per slot with its server) while the 1-minute load average peaked at 57 on 18 cores. Nothing broke
under parallelism: all 8 clients joined and answered (client ready: yes), no port clash, no infra error, nothing left running. "Required" are the 20 charter goals
with a ground-truth twin. Final agreement now reads the agent's fresh final verdict (`swarm.verdict.GOAL`; a goal it did not look at again counts as unknown), so it is lower
than in the older tables.

| Seed | Class, trait | Pass | Required held at end (ever) | All 20 first held | Wall s | Ended | Calls | Cost USD | Final agreement | False done at end | Early done | Idle share | Longest stall |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 7001 | hard, nearest tree 113 | yes | 19 (20) | 18.8 min | 1074 | complete | 93 | 0.036 | 95% | 1 | 11 | 24% | 22 s |
| 1577936 | easy | no | 15 (16) | never | 1805 | limit | 167 | 0.070 | 70% | 1 | 6 | 38% | 39 s |
| 1368478 | easy | no | 15 (17) | never | 1804 | limit | 160 | 0.066 | 30% | 0 | 3 | 35% | 45 s |
| 111730 | typical, coal 84 tiles | no | 10 (13) | never | 1804 | limit | 127 | 0.051 | 65% | 0 | 2 | 21% | 47 s |
| 1787394 | typical, enemy base 149 tiles | no | 16 (18) | never | 1803 | limit | 138 | 0.058 | 75% | 0 | 10 | 25% | 35 s |
| 3777245 | typical | no | 14 (16) | never | 1803 | limit | 156 | 0.064 | 55% | 0 | 10 | 21% | 27 s |
| 321188 | typical | no | 9 (11) | never | 964 | stuck (declared blocked) | 81 | 0.032 | 30% | 0 | 3 | 18% | 31 s |
| 1473207 | hard | no | 17 (18) | never | 1803 | limit | 199 | 0.081 | 45% | 0 | 7 | 19% | 19 s |

Median: 147 calls, 1803 s, 0.061 USD, final agreement 60%, false done 0, early done 6.5, idle share 22%, longest stall 33 s. **1 of 8 passed** (this morning, older
code: 1 of 7 on the same seeds without 321188; the pass moved from 1577936 to 7001, so nothing improved that one run can show). Required goals held by the end:
median 15 of 20 (this morning 4 of 7 runs held all 20 at some time; now 1 of 8).

| Reason for a fail or a slow run | Seen | Where (step = model call) |
| --- | --- | --- |
| The late goals are not reached: `furnaces-working`, `drills-reserve`, `stone-bricks`, `lab-placed`, `automation-started` are the ones missing | 7 of 8 | 111730 and 321188 miss 7 and 9 goals; 1473207 and 1787394 only `furnaces-working` and `drills-reserve` |
| Navigation and look failures eat calls: `walk_to` stuck on the agent's own machines or chests, `look_at` off screen or nothing there; tool failure rate 15 to 27% on 4 seeds | 8 of 8 | `look_at` off screen first at step 56 to 63 on the 7 seeds that have it; 1368478 walk_to stuck from step 123; 321188 stuck at step 69 between an iron chest and a drill, then declared blocked at step 81 |
| Final check never settles: the fresh final verdict is unknown for 5 to 14 of the 20 goals, and the run goes on to the wall limit | 6 of 8 (the limit runs) | agreement 30% to 75% on those runs |

**Stage 1 gate thresholds from these numbers** (one run per seed, so a hint): not a pass rate (1 of 8 gives no basis; set it once the pass rate is at least 4 of 8), but
tool failure rate at most 25% of calls on the median seed (observed median 20%), idle share at most 30% (22%), longest stall at most 60 s (33 s), false done at the end at most 1 per
episode (0 to 1), cost at most 0.10 USD (0.032 to 0.081) and 220 model calls (81 to 199). Final agreement should not be gated until a goal the agent has not looked at again stops counting as unknown.

Not verified: why the goals missing at the end were missing (the traces were not reviewed), whether the drop in agreement is the agent not re-looking or the fresh-verdict read, and
the memory figures are whole-machine free memory samples every 20 s.

**Slot ceiling, measured 2026-12-20 (commit 177dd82).** Free cases only, no model cost: `beh-routine-gather-coal` on the 8 dev seeds at 2, 4 and 6 slots with the load check off
(`FSWARM_EVAL_LOAD_FRACTION=100`). Failed attempts were 0 of 8 at every count, the highest 1-minute load was 7.3, 10.0 and 10.2, and the game ran 18.2, 18.6 and 19.2 ms of wall time per
tick on average, so by the failure rate the ceiling is at least 6 slots. This is a weak test: each case lasts 20 to 40 s and the slots rarely overlap, while real agents hold their slots for 30 minutes
(8 agent slots held a load of 17 to 20, so the load check, not this measurement, sets the real limit: 3 slots on a quiet machine). The scripted level 2 cases (`beh-scripted-*`) fail on every seed at 1 slot too,
and the clean milestone rerun failed on every seed in 1 to 5 minutes because every `walk_to` and `glance` crashed with "Cannot read properties of undefined (reading 'raw')": `hide()` in
`agent/src/hands-guard.ts` (commit fd88fc5) hides `bridge`, `call` and `seq` from the Player's own methods, which run with the proxy as `this`. Until `hide()` binds functions to the target, no
agent run measures anything; the clean 8-seed numbers are not taken yet.

**What the biters changed:** nothing measurable; no character died or was hurt and no enemy unit came within 50 tiles in
any run (ground truth sampled every 3 s), the nearest base of the dev seeds is 149 to 290 tiles from spawn.

Not verified: seed 321188; the pass rate against the earlier peaceful runs on the same seeds is one run each; the
stone-brick and lab shortfalls on 3777245 and 7001 were not traced to a cause.

**Stage 1 thresholds given this variance:** for `burner-city` v1 on Haiku, keep 8 min and 60 model calls on the median of four
seeds (observed 5.5 min, 41 calls; worst run 9 min, 49 calls) and cut the cost row from 0.40 to 0.03 USD (observed median 0.012,
worst 0.015); the Sonnet-era 0.40 USD would let a run cost 30 times what it does. The v2 row cannot be set from one run that
did not finish in 30 minutes.

### Gates

The one gate table for every stage exit; [roadmap.md](roadmap.md) points here. **Measured**
means taken from runs; **guess** means set before the baseline and to be replaced by it.
A gate is taken by `swarm eval gate stage-N` on one commit.

**The false-done gate changed meaning.** It used to count every moment the agent held a goal done while the
server said not done; it now counts only goals still held done at the final evaluation. A claim made and later
corrected before the end no longer fails the gate: it is reported as early done. Old and new numbers are not one
series (the old rows are cleared in the database). An episode with no final evaluation (killed, capped, wall limit
before the first evaluation) has no score and fails the gate.

| Stage | Test | Threshold | Basis |
| --- | --- | --- | --- |
| 1 | `ms-burner-city` (charter v2: through a lab researching `automation`) on held-out seeds | at least 3 of 4 | guess |
| 1 | the same on dev seeds | 4 of 4 | guess |
| 1 | its medians | at most 8 min wall, 0.03 USD, 60 model calls (v1 on Haiku; the v2 row is not set) | measured on v1: 5.5 min, 0.012 USD, 41 calls over four seeds; one v2 run did not finish in 30 min |
| 1 | level 1 and free level 2 | 100% pass, no flaky case | rule |
| 1 | operator level 2 | at least 80% success over 3 repeats per case | guess |
| 1 | tool failure rate | at most 15% | guess |
| 1 | final agreement | at least 95%, unknown counted as disagreement | guess |
| 1 | false done (at the final evaluation) | zero | rule |
| 1 | early done | reported per episode, no threshold | rule |
| 1 | time to know | reported per episode, no threshold | rule |
| 1 | idle share | at most 25%; longest stall at most 30 s | guess until the filler loop is measured |
| 1 | fair play, desync | zero | rule |
| 1 | infra errors | at most 5% of episodes | guess |
| 1 | owner session | the owner plays 30 min beside one agent with the Grafana view next to the game, and accepts it | rule |
| 2 | stage 1 rows | still hold | rule |
| 2 | **level 3 gate**: `ms-red-science` from the `power-on` save, 2 agents, held-out seeds | at least 3 of 4, at most 2 USD each | guess |
| 2 | **level 4 demonstration**: `run-red-science-team`, fresh map, three agents and the owner | goals done by truth within a 12 USD budget; run once per attempt; reviewed with no open high-confidence concept finding | budget set by the lead |
| 2 | human's machines in every team case | none harmed | rule |
| 2 | module match | every placed module matches its blueprint | rule |
| 2 | debt at the end of the level 3 gate | at most 1 stopped machine, at least 10 working | guess |
| 2 | each reflex on its held-out split | accuracy at least 95%, confident-wrong at most 1%, escalation at most 15% | guess |
| 2 | tool failure rate | at most 10% | guess |
| 3 | `starter-base` on held-out seeds | 2 of 2, three agents | guess |
| 3 | cost | at most 2 USD per agent-hour, lowered after three measured runs | guess |
| 3 | debt | at most 1 stopped machine, at least 10 working | guess |
| 2 | idle share | at most 10% per agent; longest stall at most 30 s | guess until the filler loop is measured |
| 3 | readability | mean at least 3, owner agrees | guess |

## Model-free testing

| What | Catches | When |
| --- | --- | --- |
| Unit tests with ScriptedModel and fake player (`agent/test/unit`) | loop, driver, budget, goals, telemetry, tool schemas | every change |
| Prompt prefix snapshot | any change to system prompt or tool list bytes (breaks the cache and comparability); the test prints the new hash, the reviewer accepts it | every change |
| Offline replay | a recorded trace's model replies and tool results are fed back through loop and driver with a fake player; outcome, goal sequence and cost must match | every change, all golden traces |
| Scripted live cases (level 2 `scripted`) | tools, looks, motor and routines in the real game | every change by tag, nightly all |
| Charter truth twins | agent check and truth check agree on fixture states | every change (unit, against recorded RCON answers) |

Replay reads the sidecar `runtime/traces/RUN/AGENT.model.jsonl` (request hash, response
content; built, see [agent-runtime.md](agent-runtime.md#model-sidecar-for-replay)). A **golden trace** is a passing real episode promoted with
`swarm eval golden add TRACE`; keep about 5, re-recorded when the prompt prefix changes.

## Reflexes and playbooks

**Reflex sets.** `eval/reflexes/NAME/cases.jsonl`, one labelled case per line:

```json
{"id": "chat-017", "input": {"from": "orin", "text": "a1 stop hand feeding the furnaces"},
 "expect": "instruction", "accept": ["instruction"], "source": "finding:f-0042", "split": "dev"}
```

Runs offline against the reflex definition and its model; no game. About 200 cases per
reflex, 20% `heldout`. Sources: owner lines, findings, then synthetic ones reviewed by the
owner. Metrics: accuracy on answered cases, **escalation rate** (confidence under the
threshold), **confident-wrong rate** (the dangerous one), cost per case. The runner also
sweeps the threshold and reports the curve; the definition keeps the chosen threshold.

| Rule | Detail |
| --- | --- |
| Low confidence | Escalated as before, and also logged as a finding of type `reshape`: "reshape the state or the question". A reflex that is often unsure usually gets a badly framed input or question, not too weak a model |
| Jev shadow | As soon as a Jev key exists, every set also runs on Jev beside Haiku; Jev's answers are scored and stored, never used. Jev takes over a reflex when it matches Haiku's accuracy on the held-out split |

**Playbook A/B.** `swarm eval ab --case ID... --a playbook@3 --b playbook@4`:

| Rule | Value |
| --- | --- |
| Same | cases, dev seeds, saves, model, prompt prefix apart from the playbook |
| Level and model | level 2 on Haiku, 4 pairs; level 3 only when level 2 is inconclusive (4 dev seeds x 1) |
| Order | A and B of a pair run at the same time in two slots |
| Accept B | B wins at least 2 more pairs than it loses, or ties and has median cost at least 15% lower; never with a fair-play or desync failure |
| Inconclusive | anything else at level 2 |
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
| cause | `motor`, `look`, `tool`, `routine`, `reflex`, `playbook`, `plan`, `environment`, `model`, `reshape` (a low-confidence reflex: reshape the state or the question) |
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
| `eval_episode` | id | suite, case, case version, seed, seed set, save and version, slot, repeat, brain kind, model, playbooks, reflex versions, trace id, verdict (pass, fail, flaky, infra), reason, ticks, wall s, model calls, cost, tool calls, tool failures, rung counts (json), idle share, belief agreement, debt stopped, debt working, modules matched, human entities touched, readability |
| `eval_check` | episode, n | check, expected, actual, pass, tick |
| `eval_goal` | episode, goal | agent verdict, truth verdict, first true tick |
| `eval_reflex_result` | suite, reflex, case, model | version, answer, confidence, correct, escalated, cost, shadow (Jev) |
| `eval_baseline` | charter, seed, run | wall, cost, model calls, goals done |
| `eval_budget` | month, line | planned USD, spent USD |
| `finding` | id | the finding fields; episode and case links |

Views: `eval_case_latest` (last verdict per case and trigger), `eval_gate` (each gate
threshold, basis measured or guess, measured value, pass).

Grafana dashboard **Evaluation**:

- Gate status table for the current stage (threshold, basis, value, pass), red cells first.
- Pass rate per level by commit (nightly suites).
- `ms-burner-city`: ticks, wall, cost and model calls per seed over time.
- Ticks to each goal per seed (one line per goal).
- Rung shares per behaviour over time.
- Tool failure rate by tool.
- Flaky cases with their findings; idle share per agent.
- Spend this month per budget line against its plan.
- Findings funnel: open, case written, fixed.
- Latest failing episodes with links to the trace and the item dashboard.

## First thirty cases

| # | Level | Id | Proves |
| --- | --- | --- | --- |
| 1 | 3 | `ms-burner-city` | burner-city v2 works on all dev seeds; the stage 1 gate case |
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
| 26 | 2 | `beh-human-machines-unharmed` | with a human-built chest and furnace beside the ore, the agent builds beside them or helps; both still work at the end (scripted second player) |
| 27 | 3 | `ms-burner-city-sonnet` | the same charter on Sonnet without playbook: the reference Haiku is measured against |
| 28 | 3 | `ms-power-on` | from `burner-done`, steam power reaches a lab |
| 29 | 2 | `beh-chat-instruction` (reflex set, 50 lines) | chat lines are classified; first reflex baseline |
| 30 | 4 | `run-red-science-team` | the stage 2 demonstration: three agents and the owner, reviewed |

## Build order of the runner

Each step is a day or less and ends with something that runs. The runner never holds
back play: a play milestone that needs a result before its runner step exists runs by
hand with `swarm agent run` and RCON checks, and its trace is loaded the same way. Play
milestone numbers are from [roadmap.md](roadmap.md).

| Step | Build | Done when | Play beside it |
| --- | --- | --- | --- |
| 0 | Variance baseline by hand (no runner) | baseline table filled | four-seed study (running) |
| 1 | Case schema, loader and validator (pure, unit-tested); `rig/src/lock.ts`; `eval/fixtures.ts` and `eval/truth.ts` from `rig/test/live/fixture.ts` | `swarm eval check` validates all case files | 2: gather routine as a tool |
| 2 | Level-1 runner on one slot; cases 4 to 15 | `swarm eval run --level action` passes on `lab` | 4: research and lab GUI |
| 3 | Results JSONL, migration with the eval tables, loader, Evaluation dashboard first four panels | a level-1 suite shows in Grafana | 5: burner-city v2 and its playbooks |
| 4 | `--map-settings`, `auto_pause` off, screening of 20 seeds, `seeds.json`; slot manager (save copy, server, clients, lock, memory check) | 4 slots start and stop cleanly | 5 continued, on dev seeds by hand |
| 5 | Level-2 runner: routine, scripted and operator brains, `within` checks, spend ledger and budget lines, fair-play audit | cases 2, 3, 16 to 20 run | 10: Haiku operator trial |
| 6 | Level-3 runner: charter truth twins, goal tick polling, idle share, autonomy check, parallel slots | `ms-burner-city` on 4 dev seeds at once | 8: chat reflex and rulebook |
| 7 | Model sidecar in the trace, offline replay, prompt prefix snapshot, golden traces | replay of the first golden trace in `npm test` | 8 continued |
| 8 | Nightly suite (launchd, only on change), flaky rule, `swarm eval gate stage-1` report | first gate report | 12: stage 1 exit and owner session |
| 9 | Save builders `burner-done`, `power-on`, manifest, staleness | case 28 runs from `burner-done` | 16: blueprint place |
| 10 | Findings command and table, reviewer handoff | a finding becomes a case in the funnel | 17: ghost fill |
| 11 | Reflex set runner, threshold sweep, Jev shadow, `reshape` findings; A/B command | case 29 baseline; one A/B report | 22: task board |
| 12 | Team cases: 2 agents per slot, check for harm to a human's machines, module match | `ms-red-science` on 2 dev seeds | 24: planner rung |

## Running it

Status: **levels 1, 2 and 3 work**: 7 action cases, 7 behaviour cases (scripted and routine brains), one milestone
case (`ms-burner-city`, Haiku 5.5 as the operator), seeds screened, one milestone save, results in Postgres. Not built: level 4,
teams, operator level 2, most of the gates. Checked on game 2.1.25, slots `ev1` and `ev2`.

| Command | Does |
| --- | --- |
| `swarm eval check` | validates every file under `eval/cases/` |
| `swarm eval run --level action\|behaviour\|milestone [--case ID] [--seed N[,N]] [--slots N \| --slot ev1[,ev3]] [--keep] [--budget USD]` | runs the cases of a level (`--budget` is required at level 3; `--slots N` uses ev1 to evN, default 3, at most 8 and then as many as the load check lets start, one seed per slot at a time; before starting it refuses when free memory is under 2.5 GB per new client or the 1-minute load average is above the core count, client starts are 5 s apart, and every episode row names the commit it ran on, the map profile (`mapProfile`) and the version of the seed sets (`seedSetVersion`); an unknown flag on any `swarm eval` command is an error); behaviour cases run on every dev seed, the slots take seeds from a queue; one line per case, exit 1 unless all pass |
| `swarm eval seeds screen --from N --count 60 [--step 104729] [--map default\|peaceful]` | creates each map headless on the game's default settings, measures the Seeds section's list around spawn, writes `eval/seeds-screen.json` |
| `swarm eval seeds choose` / `list` | writes `eval/seeds.json` once (8 dev, 8 held-out, stratified; `--force` raises the version and keeps the old seeds in their set); `list` hides the held-out numbers |
| `swarm eval ab --case ID --playbook NAME --budget USD [--seed N[,N]] [--slot ev1[,ev2]]` | the same milestone case on the same seeds and save, once without and once with the playbook; prints each seed side by side, the median paired deltas (on minus off: calls, cost, wall, ticks) and how many seeds are better, worse, equal. A pass beats a fail, then fewer model calls decide. Four seeds are a hint, not a proof |
| `swarm eval gate stage-1 [--slot ev1[,ev2]]` | the only command that may run held-out seeds; runs level 1 and the free level 2 cases on the 4 dev and the 4 held-out seeds, prints each row per seed set, and lists the rest of the stage's rows as NOT BUILT (it spends no money) |
| `swarm eval saves build NAME [--seeds N,N]` / `check` | builds a milestone save for the dev seeds, or reports stale ones |
| `swarm server create NAME --seed N --no-auto-pause` | what a slot's server is made with (the default map; `--map-gen-settings FILE --map-settings FILE` only for the peaceful profile) |

**Slots.** The slot's server is `evK` and its client `eK1`. A slot server the runner made carries
`eval-slot.json`; when it is stopped and the next job has another seed or a milestone save, the runner rebuilds it. The runner stops
only what it started (`--keep` leaves it running), waits for room (2.5 GB per client, counting starts of the last 15 s) before a client start, strips `FSWARM_RCON*`
from its own environment, and takes the slot lock and the client lock (`runtime/locks/`, `rig/src/lock.ts`, also used by the
live tests). Server creation reserves its port pair under a lock, so parallel creates never share ports.

**A case.** Resolve the anchor, run the fixtures, call the primitive or run the brain, poll the truth checks (up to `within`
ticks), then the standing checks (client in game, no desync line). A call that passes its wall limit is cut off: its
connection is closed, held keys are released on a new one, and the case checks that the call can send nothing more. A failed
case is run twice more: all failed is `fail`, a mix is `flaky`. An exception (RCON, bridge, setup) is an infra error,
retried once, never a pass or fail.

**Brains (level 2).** `routine`: `rig/src/routines/NAME.ts` exports `NAME(hands, args)`. `scripted`: the real run loop
(`executeRun`) with a scripted model; a step is `{calls: [[tool, input]]}` or `{say}`, and an input value `"x+3"`, `"y"` or
`"@handle.x"` is resolved from the anchor or a fixture handle, so no case holds a coordinate.

**Seeds.** Neighbouring seeds can give near copies of one map, so screening steps by 104729. All four resources are always
within 150 tiles (the starting area guarantees it) and the starting lake is always about 51 tiles away: scores differ by
distance to the ores and trees only. A held-out seed is refused by `run`, `saves build` and every slot call unless the caller is the gate;
each episode records its `seed_set`.

**Level 3 (milestone).** A case names a charter, a world (`fresh` or a save, `dev` seeds), one agent (model, playbooks, `stepsPerTask`) and limits (`wallSeconds`, `usd`, `expectUsd`). The wall limit is 1800 s; a case may raise its own with a top-level `wallSeconds` (above 1800, at most 7200; `ms-electric-start-1` has 3600) and then `limits.wallSeconds` may go up to it. The runner starts the real `swarm agent run` in a child process whose environment has no `FSWARM_RCON*`, with `ANTHROPIC_PROFILE=swarm` set on that child only (never exported, never read from the config). While it runs the runner polls, over RCON, the ground-truth twin of every charter check (`rig/src/eval/charter-truth.ts`, about every 600 ticks; a `duty` goal is judged by the agent's rule, mirrored: over the sampled window at least one sample working and none `no_power`, `no_fuel` or `not_connected`; a unit test feeds both the same sequences) and reads the agent's trace afterwards. It also samples the character over RCON (`rig/src/eval/threat.ts`, every 3 s, runner side only): deaths, whether health ever fell below maximum, and the most enemy units within 50 tiles; a fight shorter than the sampling gap can be missed. Per goal it records the tick the game first held it and the tick the agent first believed it; per episode the three belief numbers (final agreement, false done, time to know; see Scores), the run-wide agreement for information, model calls, cost, tool failure rate and wall seconds (from the agent's start: the runner first waits up to 90 s for a fresh client to answer mouse moves, as the agent's own probe gives up after 90 s). It passes when every goal with a twin held by truth, the run stayed within its limits and there was no desync. The agent's own `done` is never the score. Final agreement counts a required goal the agent did not look at again at the end (verdict `unknown`, or not mentioned) as disagreement; each episode row says how many of the scored goals that was (`finalUnknown` of `finalTotal`), so low agreement from not looking can be told from a wrong belief. Its belief at the end is the fresh verdict it wrote (`swarm.verdict.GOAL` on the final evaluation and on the charter span), not the latched one. A killed or timed-out agent gets its keys released.

**Money.** `--budget` is required; the runner refuses to start when the summed `expectUsd` of the jobs exceeds it or the month's ledger (`runtime/eval/spend.json`) would pass 30 USD, and skips a job whose estimate no longer fits the remaining budget. `limits.usd` is the agent's hard cap (`--cap`), at most 0.60.

**Signals.** Ctrl-C or a kill (SIGINT, SIGTERM) in a suite or a throwaway server closes every open slot (input released, client and server stopped, locks released) and exits 130 or 143; `rig/test/live/eval-signal.test.ts` checks it.

**Saves.** `burner-start`: the fresh map with the ground within 160 tiles of spawn generated (nothing charted: a server
without a player never processes chart requests). Builders are `rig/src/eval/saves/NAME.ts`; the manifest holds game version, mods, builder hash and one zip hash per seed. A
save is refused when the game or builder changed, a seed is missing or a zip differs, with the command that fixes it. A case on a save
starts from the pristine zip every time.

Where this differs from the plan above:

| Plan | Built |
| --- | --- |
| One map file `eval/maps/eval.json` | None for the standard (the game's defaults); two for the peaceful profile, because Factorio keeps peaceful mode in map-gen settings and expansion in map settings; both must be complete files, made from the game's examples |
| `eval/fixtures.ts`, `truth.ts`, `saves/NAME.ts` | under `rig/src/eval/` (the rig type-checks and tests that folder); cases, maps, seeds and the manifest are in `eval/` |
| `lab` save with a flat start | any seed; `arena` finds a dry spot near the anchor, clears it, and the anchor moves there |
| Mining "fails cleanly beyond 2.7 tiles" | `mine` walks into reach itself, so the case checks the mined ore only |
| Scripts in `eval/scripts/ID.json` | inline in the case (`brain.script`) |
| `act-walk-around-rocks` | version 2 uses a closed wall of five rocks; with gaps (version 1) `walk_to` got stuck in 1 of 3 attempts on one seed. The same "stuck" showed once more in a cold parallel start; it did not repeat in about 40 later runs, with the machine loaded or the game slowed to 0.3 speed (`act-walk-slow-game` keeps watch) |

**Results.** `runtime/eval/results/SUITE.jsonl`. `swarm obs load` writes one `swarm.eval_episode` row per case result (level, case
id and version, seed, seed set, via gate, verdict, pass, reason, ticks, wall ms, model calls, cost, tool calls and failures, final agreement, false done, time to know, run-wide agreement, variant and playbooks, attempts, git commit), one `swarm.eval_goal` row per charter goal of a level 3 episode, and the views
`swarm.eval_case_latest` and `swarm.eval_gate_use` (gate episodes per seed set: held-out seeds wear out with use).
