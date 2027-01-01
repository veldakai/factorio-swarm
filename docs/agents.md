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
| 4. Operator | Runs one task end to end by choosing routines; handles the unexpected inside the task | Claude Haiku 5.5; Sonnet 5.6 for the owner's first jobs and goals that failed before | cents per task |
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
which versions it used. A game agent reads a playbook listed only by title with the tool
`open_playbook` (whole text, once per task). Off Nauvis, the task message names the
planet's `PLANET-base` and `PLANET-ground` playbooks that are not loaded. They are filed by
planet and job; folders and loading are in [playbooks/README.md](../playbooks/README.md).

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
- **Memory and goal progress survive a restart** of the agent process in the same game (`--resume`, on for
  `--stay` runs; see "Reload" in [play.md](play.md)). The file keeps the original game ticks, so
  freshness windows apply unchanged; a different map or an earlier tick is not resumed. The file is written at
  most every 30 s when something changed, and at stop; a hard kill loses up to the last 30 s. The newest 300 screen
  looks per surface are kept, and any older one that shows an entity or ore patch no newer look shows. Latched goals
  of the same charter name and version stay done; fuel-like goals are still read fresh.
- **Memory travels between tasks.** Each task prompt of a charter run lists what the agent
  built and looked at (entity, position, what it feeds, age of the look; stale and nearest
  first, at most 12), and a goal that is unknown names the positions to look at. Only the
  agent's own looks and placements go in. A burner base is fuelled by the `refuel_round`
  routine (every remembered machine, hovered in the same visit), not machine by machine.

Screenshots are for us: reviewing and debugging what an agent did.

The first senses in `rig/src/senses.ts` predate this rule (for example `resources()`
reads the whole charted map in one go). Tying them to gaze is the first agent-side task.

**A report that gives up for want of an item** (`finish_task` blocked, or `board_done` failed on an order) is not
taken at first when the robots' store holds the item or what it is crafted from: the answer gives the `bag_request`
and `craft` calls to make. It is taken on a repeat, after two refusals in 10 minutes, and, for `finish_task`, in the
last 2 steps of a task (`agent/src/store-check.ts`; unit-tested only). The store check on a blocked `finish_task`
follows `waits_for`: its item only; a place, ship state or rate is not checked. A reason or `waits_for` that speaks of a rate is never refused for what lies in store or in an unopened chest or machine.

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

A goal with `sustainMinutes` is an achievement: once it has held its full window, it stays
done for the final check (recorded with the tick it held) and is not asked for a new window.
Lasting end states (fuel, items held) are looked at again in the final check.

**How long a look is good for a goal.** A goal asks about the thing, not the look, so the
age of a look matters only for what can change (working, built; code: `agent/src/goals.ts`,
ages in `rig/src/memory.ts`).

| Goal asks | A look is good for |
| --- | --- |
| Exists (`seen_at_least`), position, ore, drop target | Placed or hovered by this agent: until a later look around shows the spot empty or a tool took it back, or a look_at of that spot found nothing there (a teammate's removal is noticed only then). A drop target or ore a tool marked stale (rotated, re-aimed) is unknown until looked at again. Seen only in a look around: 10 game minutes |
| Fuel (`has_fuel`) | The hover as shown for 2 minutes, then by reckoning: fuel F at tick T holds "at least N" until T + (F - N) x seconds per item at full burn (game data: watts, fuel joules) x 60, at most 15 game minutes. A look a tool marked stale is not reckoned. The reason says "by reckoning from looks 3 and 6 minutes ago" |
| Final check | Reckoned fuel counts only with 2 items to spare; else it asks for a look |
| Working, contents, sustained windows | 2 minutes, as before. A window needs per machine two working looks 2 minutes apart and the newest fresh: two tours of the base, not one short window |
| Research done / started | Never stale once seen (a finished technology stays finished; started is latched) |
| Inventory | 30 seconds, as before |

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

### Research that nothing can feed

When nothing startable is left with the science packs to be had, the team gets one line,
on the board and in one model's prompt, again every 20 minutes: `no research left with red
and green: 29 labs idle; next pack: chemical (opens 14 technologies), military (6)`. The
science line and job name that pack as the step. The packs counted are those seen in the last
10 minutes or hour, else the last known ones; while held, the production window is looked at
every 30 s, so research starts soon after a new pack appears. A technology name the screen's search did
not find is not typed again for 20 minutes by anybody.

### A topic that waits for a scarce pack

The speed of a topic is the smallest value, over its packs, of supply a minute divided by
the packs it needs per unit. Supply is what the production window shows as made in the last
10 minutes, plus a tenth of the packs any agent saw in labs and chests in the last 30
minutes. A lab's content is remembered only after an agent moved something in or out of
it, also when it was empty. Until the team has that of one lab seen in the last 30
minutes, a pack neither made nor seen in a chest is unknown, not 0: no line says it is
missing, but its topic counts as slow, and a topic whose packs are made or in stock may
go first, 10 minutes after the last switch at the earliest. No screen is opened while an
attack alert is on or an urgent line or a new first job waits.

| When | What happens |
|---|---|
| The current research moves at under half of what the labs could do for 50 s | The production window and the technology screen are looked at |
| A startable topic is at least twice as fast | One agent gets the job: put the fastest ones first (`first: true`). Within 10 minutes of the last switch only if the current one stands at 0 |
| Every startable topic stands at 0 | One line for the whole team, at most every 20 minutes, naming up to two packs there are none of |

The team opens the screen for this once in 6 minutes (one look more in between, at most 12
an hour); a failed look holds nobody back for more than 90 s. The record is in
`research.json` beside the board and survives a restart. With a research goal, only topics
on the way to it are put first.

A pack is at 0 when the store holds none and under 10 a minute are made: the duty and
`start_research` put no such technology first, unless nothing else can run and some is still
made. One put back comes forward 10 minutes after the switch at the earliest, with more than 20
in store or twice that rate, unless a human orders it again. A pack found belt-fed (store 0,
plenty made) is not checked again by the team for 30 minutes.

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

A teammate's report is knowledge, as when a player says "power is up, the plant is at the
lake": a unit a teammate finished on the board counts as done for this agent by that word, with
the places it built, until this agent's own look says otherwise (working, unit-tested, not yet
seen live; details in [agent-runtime.md](agent-runtime.md)).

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

## Flow

An agent should move through the game like a veteran: always doing something, asking a model only
when a real choice is open. Status: measured on recorded runs with `swarm flow`; step 1 of the design below
(`wait_until`, the filler) is **built and measured once** (table at the end of this section); the
asynchronous operator call is **not built**. Numbers are the four ms-burner-city-2 traces of 2026-12-20 (Haiku 5.5 operator,
about 30 minutes each, run ids 20261220-001436, -001437, -003820, -004436; game time equals wall
time, 60 ticks per second); "guess" marks a target nobody has shown to be reachable.

### Where the time goes

Idle means the character does nothing visible: a model call is pending, an explicit `wait`, or
harness time between spans. A harness wait (`team_wait`, `stuck_wait`) is idle and listed with
its reason. A final sequence or upkeep round counts as active only for the time its span
covers; an upkeep span has no length, so it covers the time
back to the previous span, at most 90 s. Walking, mining, hand-crafting (queue time from the recipe, a lower
bound), GUI gestures, looks and the coded fuel round all count as active. A routine's own time
is active: `gather` mines at hand speed (2 s per ore), `refuel_round` walks, so no routine
waits internally. Waiting for a model answer costs little because the operator is quick; the
explicit `wait` is what stops the hands.

| Measured, per run | Four runs | Target (guess) |
| --- | --- | --- |
| Idle share | 44 to 46% (mean 45%) | at most 20%, later 10% |
| of which explicit `wait` | 32 to 34% (13 to 15 waits of 10 to 60 s; 28 of 56 are 60 s) | none longer than 10 s |
| of which waiting for the operator model | 11 to 13% | below 5% (hidden by filler work) |
| Model call latency, median, p95, max | 1.2 s, 2.5 to 3.6 s, 4.8 to 11.5 s | no change needed |
| Game seconds per model call | 10 to 14 | 10 to 14 |
| Longest stall (idle in a row) | 62 s, 62 s, 122 s, 122 s (one or two 60 s waits and the calls around them) | 15 s |
| Time until the operator is next asked anything, at a random moment | median 13 to 19 s, p95 65 to 80 s | p95 at most 5 s |
| After a failed tool: time to the next tool, median, p95 | 1.4 to 3.9 s, 2.1 to 48 s | 1 s, 5 s |
| Actions per minute (looks excluded) | 3.2 to 5.0 (looks 3.5 to 4.3) | 10 (guess from play) |

The time until the operator is next asked is also the time a chat line waits for a decision: a
reflex (0.2 s) can classify the line at once, but nothing acts on it before the running `wait`
or routine ends. No chat appears in these traces, so the chat reaction time is this number plus
the reflex, not measured directly. Idle share has one definition everywhere, the one used here ([evaluation.md](evaluation.md) gates: stage 1 at most 25%, stage 2 at most 10%, longest stall at most 30 s; guesses until the filler loop is measured). Two runs of 2026-12-20 morning (-073811, -074017) were
still being written when read: idle 27% and 34% with waits of 13% each; not in the table.

### What the operator decides

Each operator call is sorted by rules from its shape (not by a model): `wait` if it calls
`wait`; `after_failure` if the step before had a failed tool; `look` if every call is a
look; `plan` if it acts at the first step of a task, chains three kinds of tool or argues for a
new approach; `next_obvious` if every position it uses was in what it had just seen or done;
`pick` for the rest. 544 calls; one labeller (the author) agreed with the rules on 36 of 40
random calls, and the four disagreements were all between `next_obvious` and `pick`, so
treat the split of those two as plus or minus 10 points; their sum (52%) is firm.

| Kind | Share of calls | Model seconds per run | The decision |
| --- | --- | --- | --- |
| next_obvious | 30% | 67 | place, insert, take, walk to what it just saw |
| look | 29% | 46 | verify: hover or open what it just acted on |
| pick | 22% | 45 | which resource, recipe or spot |
| wait | 10% | 23 | wait for smelting, crafting or drills |
| after_failure | 7% | 13 | 15 retries, 23 other ways |
| plan, done | 1% each | 3 | a real change of approach; ending a task |

98% of calls are small decisions; real plan changes are about one in a hundred. Together all
operator calls take 12% of game time, so even a free, instant operator would lower idle from 45%
to about 33%.

### Jev against Haiku on these decisions

Four reflexes (`next-tool`, `look-next`, `get-next`, `after-failure`; definitions in
`reflexes/`, cases in `reflexes/cases/`), 60 cases each, built by `swarm flow` code from 52
recorded burner-city-2 runs: the input is the goal, the last tool results, the bag and the
known patches; the label is what the operator then did, kept only when all its calls worked.
No relabelling by hindsight. Wording not tuned: one run over all 60 cases, threshold 0.7.
Measured 2026-12-20; plus or minus 6 points is noise at this size.

| Reflex (kind) | Most common answer | Jev accuracy | Haiku accuracy | Jev confident, right | Haiku confident, right | p50 Jev, Haiku | Cost per 1000 Jev, Haiku |
| --- | --- | --- | --- | --- | --- | --- | --- |
| next-tool (next_obvious) | 33% | 33% | 32% | 30%, 44% | 33%, 35% | 155, 512 ms | 0.037, 0.062 USD |
| look-next (look) | 35% | 45% | 33% | 78%, 45% | 82%, 35% | 156, 561 ms | 0.035, 0.056 USD |
| get-next (pick) | 30% | 40% | 35% | 67%, 50% | 58%, 40% | 153, 636 ms | 0.039, 0.063 USD |
| after-failure (after_failure) | 47% | 43% | 47% | 53%, 66% | 48%, 62% | 154, 604 ms | 0.036, 0.059 USD |

Reading: neither model beats "always the most common answer" by more than noise, so neither can
take these decisions from a summary. Jev matches Haiku at about a quarter of the latency and
60% of the cost. The label is weak (the operator's choice is not the only good one) and the goal
text is the one the task started with, so the test is harsh; but it also says that these
decisions need the operator's full context, or a code rule, not a typed guess.
The chat-line reflex (96% on held-out lines, [reflexes.md](reflexes.md)) is where Jev already
works. Not measured: "keep waiting or do something", "is the agent stuck", "refuel now or later".

### Decision order

Code first, then Jev, then Haiku, then larger models. Operator decisions of the kinds
next_obvious, look and after_failure move to code. Jev answers chat and alarms. The `wait`
tool becomes a filler loop. The four decision reflexes (`next-tool`, `look-next`, `get-next`,
`after-failure`) and their case sets are **unused**: kept as measured negative results.

### Proposed design

**Decisions moving down, in order of time saved per run (measured seconds, then the guess)**

| # | Decision | Today | Moves to | Saves per run |
| --- | --- | --- | --- | --- |
| 1 | Waiting for smelting, drills, crafting | 570 s idle in `wait` | Code: `wait` becomes a filler loop with a condition and a cap of 10 s idle | up to 570 s; guess half is usable work |
| 2 | Verify what was just done (look 29%) | 46 s of model calls, a step each | Code: the routine that acts also performs the paired look and reports it | 46 s and a third of the steps |
| 3 | Next obvious action (30%) | 67 s | Code: chains such as place, fuel, look; take plates, craft | 67 s, and fewer steps |
| 4 | After a failed tool (7%) | 13 s, up to 48 s | Code table from reason to remedy ("carry 0 coal": fetch coal) | 13 s; p95 stall gone |
| 5 | Chat line classification | operator reads it | Reflex on Jev, interrupt at the next slice | reaction from 65 s p95 to a few seconds |
| 6 | Pick | 45 s | stays with the operator; retry Jev once the goal text is fresh | not claimed |

Jev is not the lever here: it saves at most 10 points of idle in the best case, and only where
it is accurate, which these tests do not show.

**Hands busy while a model thinks.** The operator call becomes a pending promise; the loop runs
safe filler slices until it resolves.

| Part | Rule |
| --- | --- |
| Filler queue, in order | Fuel round when a machine is under 60 s of fuel (exists as upkeep); collect output from remembered furnaces and chests on the way; gather the resource the open goals need most (coal first), in slices of at most 10 s; walk toward the next remembered work site; hand-craft intermediates from the bag |
| Slice | At most 10 s, ends with no key held, no GUI open, nothing on the cursor |
| Interrupt | The pending answer, a chat line the reflex marks as for me, or a fuel alarm. The running slice finishes (at most 10 s), then the operator's calls run |
| Hand-over note | The next prompt gets a line like the upkeep one: what the filler did, what the bag holds, where the character stands |
| Cap | Filler seconds and gathered items per task; no filler while a GUI the operator opened is the point of its next call |

What can go wrong: the hands are one resource, so two actors must share one lock around the
input ops and never overlap; the operator's answer was written for the world it saw, and the
filler moved the character, emptied a chest or spent the coal it meant to burn (the note and
the memory invalidation of everything the filler touched are the guard, and an operator call
that places or inserts starts with its own walk); filler can fight an instruction from a
human (interrupt rule); filler gathering competes with a goal's carry counts; a bug in a slice
stalls the hands, so every slice has a timeout and a test with a sense that throws.

**Cheapest experiment, built.** The `wait` tool became `wait_until`: the model names a condition and a maximum,
the driver runs filler steps and ends the wait when the condition holds ([routines.md](routines.md#wait_until-the-filler)).
No concurrency: the hands stay still while a model call is in flight.

Measured once, 2026-12-20, burner-city-2 v2, playbook burner-city v6, Haiku 5.5, seed 1577936 on default map
settings, one client; one game each, so plus or minus several points is noise. "Before" is the earlier run on this seed
and the four studied runs.

| | Before | wait_until, first try | wait_until, final code |
| --- | --- | --- | --- |
| Idle share | 44 to 46% | 22% (see note) | 34% |
| of which explicit wait | 32 to 34% | 6% | 22% |
| of which waiting for the model | 11 to 13% | 16% | 13% |
| Longest stall | 62 to 122 s | 5 s (see note) | 42 s |
| All required goals held, by server truth | 1405 s | 987 s | 995 s |
| Model calls, cost | - | 117, 0.049 USD | 93, 0.037 USD |
| Desync lines in server and client log | - | 0 | 0 |

Note on the first try: it counted the no-op probes of the filler (a step asked and found nothing due, 41 s of the run) as
visible work, and a walk loop from machine to machine used all 60 walks; both are fixed (a probe is not visible, walking
stays put when a known machine is within 15 tiles). The final column is the honest one. Idle fell 10 to 12 points, not the
15 the plan asked for: the model asked for plain seconds in four 60 s waits (the 2-minute working window and a fuel
check), where the filler had nothing left to do (all goal items held, fuel not due), and those waits are idle by definition.
Next: a wait condition for "this goal's window holds", and fillers for the gaps that remain (hand-mining ore to carry,
placing what the bag holds).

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
  run on the owner's Claude subscription ([play.md](play.md#billing-and-plan-limits)).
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
| **Team** | Chat heard and answered; owner rulebook; agents help on human builds as teammates | Task board with area claims; coordination variant A, then experiments | | Blueprint proposals and co-design |

Notes on order:

- We start with one agent, but we do not wait for "no model calls" before adding more.
  Several agents and a human on one map come as soon as one agent can get through the
  burner city with a model's help. Team problems only show up in a team.
- What multi-agent play does need first: looks tied to gaze, tracing, and a spend cap,
  so that several model-driven agents stay watchable and affordable.
- Codifying runs alongside play, fed by what play shows.
