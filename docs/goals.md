# Goals and charters

A **charter** says what one run is for and holds a tree of goals. Each goal has a check
that answers done, not done, unknown or late. Status: the file format, loader and
evaluator work and are unit-tested. `swarm agent run AGENT --charter NAME` drives a run from one (see below).

Code: `agent/src/goals.ts`. Charters: `charters/NAME.json`. Two exist: `burner-city` (v1) and `burner-city-2`.

## burner-city-2

Empty start to a small burner base and the first research. Order in the tree is the order of the work.
Status: unit-tested and live-smoked (the iron line, scripted model). One real run (claude-haiku-5-5, seed 20261,
no playbook, Factorio 2.1.25): all 21 goals not marked later done in 14 tasks, 228 steps, 0.069 USD, about 20 minutes;
RCON agreed on the drills (2 on iron into furnaces, 1 on coal into a chest), the lab and automation queued. Fuel and
working are "now" checks, kept by the latch: at the end of the run the server showed most machines out of fuel.

| Milestone | Goals (check) |
| --- | --- |
| iron-line | 2 burner drills on iron ore; 2 stone furnaces seen; 2 drills whose output lands in a stone furnace |
| coal-supply | a drill on coal; a wooden chest seen; a drill whose output lands in a chest |
| running | 3 drills and 2 furnaces fuelled; 3 drills and 2 furnaces working |
| materials | 60 iron plates, 20 copper plates, 10 stone bricks carried (before the lab consumes them) |
| first-research | a lab seen; automation started (queued or current) |
| power-later (**later**) | offshore pump, boiler, steam engine, pole seen; lab working; automation researched |

Power is later because `place` has no rotation and there are no pipe tools, so the hands cannot connect pump,
boiler and engine. The lab is placed and the research queued, but nothing advances until power exists.

## File

| Field | Meaning |
| --- | --- |
| name, version | Name must match the file name; version is a whole number |
| text | What this map is for |
| profile | Free-form: speed or scale, preferences, acceptable debt |
| goals | Tree of nodes: id, title, kind (milestone or task), check, deadlineHours, children |

A node has a check, children, or both. A parent without a check is done when all its
children are done. A node with a deadline that is not done after that many game hours is late.

## Checks

| Kind | Fields | Answers from |
| --- | --- | --- |
| state `inventory_at_least` | item, count | The inventory look |
| state `seen_at_least` | entity, count | Looks around |
| state `machine_status` | entity, status | Looks at a machine |
| state `output_into` | entity, into (names), count | Hover looks: the entity's drop target, the thing its output arrow points at |
| state `on_resource` | entity, resource, count | Hover looks: the ore the drill mines |
| state `has_fuel` | entity, count | Hover looks: fuel in the fuel slot |
| state `working_count` | entity, count | Hover looks: status working |
| state `research` | tech, state `started` or `done` | `look_technologies` (queue and finished list), `look_research` (HUD) |
| event | name, where (optional field match) | A list of recorded events |
| rate | item, perMinute, windowMinutes | Always unknown: the production statistics look does not exist, so there is nothing to hold `rateRequires` against |

A state check reads only what the agent remembers having looked at. A fact that is stale,
or was never looked at, gives **unknown**, and the result names the look that would settle
it (`look_inventory`, `look_around`, `look_at`). A state check describes now, not history:
stone spent on a furnace no longer counts as carried. So never use a state check for
something its own milestone consumes; check the outcome (placed, working) instead.

The four entity checks count the hovered entities of that name that meet the condition. Only fresh
looks count (the hover window is 300 ticks): a stale look that could still make the count gives unknown
naming `look_at`; a fresh look that fails gives not done. A drill hovered shows its drop target and the
ore it mines (the output arrow and mining area the game draws); nothing is shown for a drill that drops on the ground.

A node that is still unknown past its deadline is reported late, not unknown.

A goal with `later` (the reason, as text) is checked and shown but never handed out, and it does not keep a run
from completing. Use it for a part the hands cannot do yet instead of pretending.

## Calculator

`rig/src/calc.ts` derives what a rate goal requires from the game's own data dump
(`data/gamedata.json`, game 2.1.25, refreshed by `swarm data dump`). Working and unit
tested; not yet wired to the `rate` check.

```
swarm calc logistic-science-pack --rate 60 --machines burner
swarm calc --tech logistics --upto        # packs and lab time
```

| Call | Returns |
| --- | --- |
| `plan(data, {item: perMin}, options)` | recipes with machine counts (exact and rounded), raw inputs, miners, belt lanes per link, electric and fuel power, boilers and engines, build order |
| `gap(plan, measured)` | required vs measured per item and the first short item whose own inputs are fine |
| `techCost(data, name, upTo)` | packs and lab seconds for a technology and optionally its prerequisites |

Options: `machines` (burner, basic, electric, or per category), `fuel`, `prefer` (item to
recipe), `raw`, `belt`. It refuses with one line when several recipes make an item and none is
preferred, on recipe loops (kovarex, cracking back into itself) and on infinite research.
Modules, beacons and productivity are ignored.

## Driven runs

`agent/src/driver.ts` (`runCharter`) evaluates the charter from the look Memory, hands the operator the next goal not done, and repeats. A done goal stays done. After three tasks on one goal without it becoming done the run ends as stuck. Details and trace spans: [agent-runtime.md](agent-runtime.md#charter-runs).

**Done detection.** The operator ends a task with the tool `finish_task` (status `done` or `blocked`, and a
reason). The loop stops at that call. In a charter run the claim is recorded next to the check verdict taken right
after the task: a `done` that the checks do not confirm is told so in the next attempt, and `blocked` ends the run as
`blocked`. In a single `--goal` task the claim is the outcome (`done: REASON` or `problem reported: REASON`).
A task that reaches `--max-steps` is recorded as capped; in a charter run it is one more attempt. Not done in
`swarm agent run`: it still exits 1 for a capped single task and for a blocked charter, and it does not stop a task as soon as its
goal's check turns done (the check runs between tasks, on looks the model made).

## Use

```ts
const charter = loadCharter('burner-city');
const results = evaluate(charter, { memory, events, tick });   // Map of id to {status, reason, look?}
const goal = next(charter, results);                           // first leaf not done, depth first
```

Loader errors are one line: missing file, bad JSON, duplicate id, unknown check kind or
state word, name not matching the file.
