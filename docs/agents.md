# Agent harness: design

Status: one model-driven agent plays the burner city through the runtime; the team, Planner
and codified routines are not built yet. The environment (see [environment.md](environment.md))
is the foundation this sits on. This page is the plan we build agents against and the
place to change when we learn better. Everything here is open to revision, including
the roles and the ladder itself.

## What we are building

Several AI players that join a Factorio game next to human players and are useful
teammates: they pull their weight, build factories a human can read and maintain, follow
the owner's instructions, and explain themselves.

Seven rules shape everything below.

1. **Play like a player.** Every action is keyboard and mouse in the agent's own client.
2. **Look, then know.** An agent may query its client for facts, but only together with
   the visible gesture a human would make to learn them (see "Attention").
3. **Goals are checkable.** Every goal, from "win the map" down to "feed this furnace",
   has a test that says done or not done.
4. **Cheapest brain that can do the job** is where we end up, not where we start (see
   "How a behaviour matures").
5. **Never idle.** Waiting is a chance to remove a bottleneck.
6. **Everything is recorded.** What an agent did, why, with which model, at what cost.
7. **Humans can read the result.** Modular, labelled, regular builds; no spaghetti.

## The decision ladder

Work is done at the lowest rung that can do it. Higher rungs cost more and run less often.

| Rung | What it is | Runs on | Typical cost |
| --- | --- | --- | --- |
| 0. Bridge | Input, pixels, state | native code | free |
| 1. Motor | `walkTo`, `mine`, `place`, open a GUI, click a slot; each verifies its own effect | code | free |
| 2. Routines | Fixed procedures with parameters and pre/postconditions: "build this blueprint here", "set up mining on that patch", "refuel the burner line" | code | free |
| 3. Reflexes | One typed answer with a confidence: "is this chat line an instruction for me?", "which of these 5 spots?", "fight or retreat?" | Jev, or Claude Haiku 5.5 | ~nothing |
| 4. Operator | Runs one task end to end by choosing routines; handles the unexpected inside the task | Claude Sonnet 5.5 (Haiku for routine tasks) | cents per task |
| 5. Planner | Owns the goal tree; turns goals into tasks; replans on big events | Claude Opus 5.5; Fable 5.2 for rare hard calls | cents to dollars, a few times an hour |

**Escalation.** A rung that cannot proceed hands a short, structured problem report to
the rung above (what I tried, what I observed, what I need). A low-confidence reflex
escalates too. Every escalation is logged with its reason.

### Three kinds of know-how, all of which evolve

"Skill" means two different things in this field, so we use separate words.

| Name | What it is | Used by | Improved by |
| --- | --- | --- | --- |
| **Routine** | Code | rungs 1 and 2 | Scenario tests |
| **Reflex definition** | The typed question, its allowed answers, examples and a confidence threshold. A reflex is only as good as its wording. | rung 3 | A labelled set of cases per reflex; accuracy and escalation rate |
| **Playbook** | Written know-how a model loads when relevant (an LLM skill): how to run a phase, a role, a planet, a speedrun category, a build standard | rungs 4 and 5 | Episode results and reviews |

All three are versioned files in this repository, and every decision in the log records
which versions it used.

### How a behaviour matures

A new behaviour usually enters high on the ladder and moves down as we understand it.

1. **Model-driven.** A capable model plays it through motor primitives, with a playbook
   if we have one. Slow and costly, but it happens in the game today and shows us what
   the behaviour really involves.
2. **Described.** What we learned becomes a playbook, so a cheaper model can do it.
3. **Codified.** The stable part becomes a routine; the judgement that remains becomes a
   reflex.

We do not codify before we have watched the behaviour work. We also do not leave
something expensive that repeats: the share of decisions per rung is a headline metric
and should drift down for each behaviour over time. The balance to keep: visible
progress in the game now, against time spent on tests and tooling that pay back later.

Routines must work on any seed: they take what they need from what the agent has looked
at, never from fixed coordinates.

## Attention: look, then know

Agents do not parse screenshots to find things. They query their client. But a query
must come with the gesture a human would make, so that a viewer sees the agent looking
and the agent learns nothing a player could not.

| To learn | The agent visibly | Then reads |
| --- | --- | --- |
| Where ore is | Opens the map, pans and zooms across the area like a person scanning it | Patches inside the part of the map it is looking at, charted chunks only |
| How rich a patch is | Hovers the patch in map view | Its amount |
| Why a line is slow | Walks there or opens map view of it, hovers belts and machines, opens a machine | Belt contents, machine status, the opened machine's GUI |
| What it carries | Opens its inventory | Inventory contents |
| Production rates | Opens the production statistics window | The rates shown |
| What to craft | Opens the crafting menu and clicks the recipe | Queue |

Two consequences for the design:

- **Senses are tied to gaze.** A sense takes the place being looked at (the map viewport,
  the hovered entity, the opened GUI) and answers only for that. Code that needs a fact
  asks for a *look*, which performs the gesture and then the query.
- **Agents remember.** What was looked at is kept with its age. An agent does not reopen
  its inventory every few seconds; it trusts a recent look and refreshes when the fact is
  stale or something changed it. Each kind of fact has a freshness window.
- **Memory travels between tasks.** Each task prompt of a charter run lists what the agent
  built and looked at (entity, position, what it feeds, age of the look; stale and nearest
  first, at most 12), and a goal that is unknown names the positions to look at. Only the
  agent's own looks and placements go in. A burner base is fuelled by the `refuel_round`
  routine (every remembered machine, hovered in the same visit), not machine by machine.

Screenshots are for us: reviewing and debugging what an agent did.

The first senses in `rig/src/senses.ts` predate this rule (for example `resources()`
reads the whole charted map in one go). Tying them to gaze is the first agent-side task.

## Goals

A run has a **charter**: what this map is for. Goals form a tree under it, and the
Planner owns the tree.

```
charter: "Win Space Age, base stays readable, prefer trains"
  milestone: 60 SPM starter base on Nauvis
    task: automate red science          check: 60/min sustained 10 min
    task: mall for belts and inserters  check: listed items buildable without hand-crafting
  milestone: first rocket               check: rocket launched
  milestone: Vulcanus export            check: 30/min metallurgic science arriving on Nauvis
  ...
```

Any goal carries a check and optional limits and preferences.

| Kind of check | Examples |
| --- | --- |
| Rate held for a window | 60 SPM for 10 minutes; 1M SPM |
| Event | First locomotive placed; first logistic network; rocket launched; a named in-game achievement |
| State | All machines in the science block are legendary; no debt older than 30 minutes |
| With a deadline | Any of the above within N game hours (speedrun categories) |

Charters differ a lot: a speedrun of one achievement, an any-percent win, a base that
only needs to sustain 60 SPM and win, a million-SPM train megabase with everything
legendary. The structure stays the same; the tree and the standards change.

**The charter travels down the ladder** as a short run profile: speed or scale, build
standards, preferences (trains, quality), what counts as acceptable debt. Lower rungs
use it to choose between variants of a routine. A speedrun places the fastest thing that
works; a megabase run places the module that tiles.

### Rate goals and troubleshooting

For a goal that is a rate, the rest can be derived:

```
target rate -> calculator (recipes from the game's own data dump, so mods and versions just work)
            -> machines per recipe, belts, furnaces, miners, power
            -> build list in dependency order
            -> gap report: measured rates vs required
```

- **On track?** Compare measured and required rate for every item in the tree.
- **Why not?** Walk the recipe tree from the goal down to the first item whose supply is
  short while its own inputs are fine. That is the bottleneck. This is code; the agent
  then goes and looks at that spot.
- Rates are measured over at least a few minutes and re-measured after each fix.

## Game phases

A phase bundles entry conditions, a checkable exit, the practices allowed in it, and the
playbooks and routines that apply. Phases are **not fixed**: the Planner lays out the
phase sequence from the charter. Understanding a phase is mostly judgement, so each
phase is a playbook first; parts become routines as they stabilise.

Example sequence for a scale-oriented run:

| Phase | Exit when | Allowed here, not later |
| --- | --- | --- |
| Burner city | Electric power on, red science automated | Hand-feeding, hand-crafting, character as carrier |
| Starter base | Target SPM held, a mall builds all common items, bots available | Small manual top-ups; little hand-crafting |
| Scale-up | Rocket launched; trains and outposts supply ore | Nothing manual; every hand-fed link is debt |
| Per-planet phases | Each planet's export target met | Planet-specific rules |
| Mega base | Target SPM | UPS-aware designs only |

A speedrun of "first locomotive" would have two short phases and allow hand-feeding
throughout. Instructions from the owner are stored with the phase they apply to.

"Debt" is anything that works only because a character keeps doing it by hand. Debt is
listed, has an age, and gets priority once it is older than the phase allows.

## Roles

A role is a hat: playbooks, standing duties and priorities. It is not a separate
program. Any agent can wear any hat, several hats, or swap during play. The list will
change as we learn.

| Role | Standing duties |
| --- | --- |
| Lead | Owns the goal tree, assigns tasks, answers humans. May be a human. |
| Builder | Main-base production modules |
| Outposter | Ore patches, rail, remote supply |
| Quartermaster | Mall, logistics network, power headroom |
| Defender | Walls, turrets, ammo supply, clearing nests |
| Scout | Map exploration, patch survey, expansion sites |
| Troubleshooter | Runs the gap report, fixes bottlenecks and debt |

**Never idle.** Each agent works down this list: assigned task, standing duties of its
role, top bottleneck from the gap report, oldest debt, scouting. A wait is a state with a
timeout and a filler task picked from that list.

### Coordination: open, to be found by experiment

Humans already split into those on voice chat and those who only use the game, and no
single answer is right. Too little in game chat separates agents from humans; too much
floods it. We start simple and make the channel a setting we can vary:

| Variant | Agent to agent | Visible to humans in game |
| --- | --- | --- |
| A. Board + chat (start here) | Shared task board outside the game | Anything that involves or affects a human, plus short status lines |
| B. All in chat | Game chat only | Everything |
| C. Board + digest | Shared task board | A periodic one-line summary |

In every variant, all agent-to-agent messages are logged and shown on the dashboard, so
we and stream viewers can always read what agents say to each other.

## Working with humans

A chat line or ping is classified by a reflex: question, instruction, design, pattern,
or chatter; and who it is for. Instructions and patterns go into the **owner rulebook**:
the original words, the interpreted rule, and its scope (phase, area, role, permanent).
The agent acknowledges in chat what it understood. A rule is applied where its scope
fits: "no hand-feeding" binds from the starter base on, not in the burner city.

## Blueprints and designs

Builds come from a library. Each entry records who designed it, what it is for, its
measured throughput and footprint, and which charters it suits.

- Designs from the owner are preferred by default.
- Agents may propose their own, try them where the risk is small, and challenge an
  existing design or habit with numbers. A challenge is a message to the Lead or owner,
  not a silent swap.
- A human can ask an agent to help design a build to given parameters, live in the game.

Designing well is an advanced behaviour. We expect it to start model-driven, with the
calculator supplying ratios, and to mature slowly.

## Observability

Taken seriously from day one: it is how we steer the project and what the stream shows.

**What is recorded**

- **Traces.** One tree per agent: goal -> task -> routine -> action, with every model
  call as a span (rung, model, tokens, cost, versions of playbook/reflex/routine used,
  the reason). This is the "what is it doing and why" view and the drill-down.
- **Metrics.** Time series per agent, role and run: decisions per rung, cost, action
  success rate, escalations, idle time, debt count and age, goal progress, measured vs
  required rates, time to each milestone.
- **Events.** Chat heard and said, agent-to-agent messages, rule changes, failures.
- **Registry.** Runs, charters, goal trees, episodes, scores, reviews and findings, with
  links to the traces they refer to, and whether a record has been reviewed.

**With what.** Standard tooling rather than our own:

| Need | Choice | Why |
| --- | --- | --- |
| How agents emit data | OpenTelemetry (traces, metrics, logs) | One vendor-neutral format; LLM-call conventions exist |
| Metrics | Prometheus | Standard, simple, you know it |
| Events and logs | Loki | Same stack, queryable next to metrics |
| Traces | Tempo | Drill from a chart into the decision tree behind it |
| Dashboards | Grafana | Real-time charts, drill-downs, kiosk mode as an OBS browser source |
| Registry | A small SQL database (SQLite first), also shown in Grafana | Reviews and history need real records, not time series |

The stack runs in podman on this machine. The exact images are settled when we set it
up. If Grafana turns out too stiff for the live "who is doing what and why" panel, that
one view becomes a small page of our own on the same data.

**Starting KPIs** (to be revised as we test): decisions per rung by agent and role; cost
per hour and per milestone; time to milestone against a human reference; idle share;
first-try success rate of routines; escalations per task; debt age; how fast and how
correctly an owner instruction is applied.

## The improvement loop

Fast cycles at several levels, like unit, integration and end-to-end tests. We never
wait for a whole map to finish before learning something.

| Level | Unit under test | Example | Takes | Scored by |
| --- | --- | --- | --- | --- |
| 1. Action | A motor primitive | Click an inventory slot; place an entity next to a cliff | seconds | Pass or fail against ground truth |
| 2. Behaviour | A routine, reflex or playbook step under a specific condition | Mine a patch that is split by water; classify 200 labelled chat lines | minutes | Pass or fail, time, model calls |
| 3. Milestone | One sub-goal from a prepared save | Burner city; red science automated; chemical processing | tens of minutes | Time, cost, rung shares, debt left, readability review |
| 4. Run | A charter or a long milestone | First rocket; Gleba science | hours | Reviewed for concepts, not details |

How the levels feed each other:

- **Failures flow down.** A failure seen at any level is reproduced as a case at the
  lowest level that shows it, and stays there as a regression test. "The agent failed to
  mine a patch under condition X" becomes a level-2 case.
- **Reviews flow down too.** Level 3 and 4 are judged on outcomes and concepts; their
  reviews produce suggestions for the levels below, not line-by-line critiques.
- **Saves are checkpoints.** Each milestone reached leaves a save, so a level-3 episode
  can start there without replaying what came before.
- **Seeds.** A fixed set to develop on and a held-out set never tuned on. Episodes can
  run on several seeds, and with several agents, at once.

Who does what: reviewer agents on cheap models read traces and metrics and file findings;
the owner and the lead engineer (Claude, top model) decide what to fix; implementer
agents change a routine, reflex definition or playbook on a branch; the evaluation
levels above decide whether it merges. On our own servers the operator side may read
ground truth over RCON to score; agents never can.

## Runtime choices

- TypeScript, same as the rig. Claude through the official Anthropic SDK.
- We run the agent loop ourselves on this machine, because the tools are local (the
  bridge) and we want our own tracing and model routing.
- **Routines are the operator's main tools.** The operator chooses `gather`, `feed`,
  `fill ghosts` and the like, each running for tens of seconds without a model call.
  Single motor primitives stay available for the unexpected.
- The Planner runs on a fixed cadence (every few game minutes or on a big event) with its
  own dollar cap per hour, never once per action.
- Prompt caching for stable system prompts and playbooks; structured outputs for plans;
  a spend cap per agent per hour.
- **Cost target per agent-hour** is a design number, set in the stage gates of
  [evaluation.md](evaluation.md#gates) and lowered as runs are measured. The game agents
  run on the monthly API credit included in the owner's plan.
- The registry (runs, episodes, reviews, base registry, debt ledger) is Postgres, in the
  observability stack.
- Prices (per million tokens, in/out) that drive routing: Haiku 5.5 $0.10 / $0.50,
  Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20, Fable 5.2 $8 / $40; Jev about $0.04 in, no
  output charge. Jev runs in shadow beside Haiku until its scores match.

## Build plan

Parallel tracks rather than one sequence. Each stage ends with something to watch. The
order of work is in [roadmap.md](roadmap.md). Charters run with enemies off until stage 4.

| Track | Stage 1: one agent plays | Stage 2: a team plays | Stage 3: it gets cheap and good | Stage 4: later |
| --- | --- | --- | --- | --- |
| **Play** | One agent works through the burner city on a live map, then plays beside the owner | Two or three agents and a human on one map, with roles; Planner rung | Starter base at target SPM | Later phases and planets |
| **Hands and attention** | Looks tied to gaze; GUIs for chests, furnaces, assemblers, labs, research | Map-view work, blueprints and ghosts, production window | Mall upkeep | Trains, bots, planets, combat |
| **Know-how** | First routines as the operator's tools; first playbooks (burner city, build standards) | Role playbooks; blueprint library as examples and constraints; codify what held-out seeds show is stable | Rung shares drifting down per behaviour | |
| **Goals** | Charter and goal tree with checks; first filler task | Calculator, gap report, base registry | Debt ledger; bottleneck-driven filler work | |
| **Observability** | Tracing, the stack, dashboards, idle share, monthly credit | Live "who does what and why"; agent messages; stream views | KPI history, review status | |
| **Evaluation** | Level 1 and 2 cases; milestone saves made by scripts; held-out seeds at the gate | Level 3 episodes on several seeds in batches | Level 4 reviews | |
| **Team** | Chat heard and answered; owner rulebook; human builds are protected | Task board with area claims; coordination variant A, then experiments | | Blueprint proposals and co-design |

Notes on order:

- We start with one agent, but we do not wait for "no model calls" before adding more.
  Several agents and a human on one map come as soon as one agent can get through the
  burner city with a model's help. Team problems only show up in a team.
- What multi-agent play does need first: looks tied to gaze, tracing, and a spend cap,
  so that several model-driven agents stay watchable and affordable.
- Codifying runs alongside play, fed by what play shows.
