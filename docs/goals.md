# Goals and charters

A **charter** says what one run is for and holds a tree of goals. Each goal has a check
that answers done, not done, unknown or late. Status: the file format, loader and
evaluator work and are unit-tested. `swarm agent run AGENT --charter NAME` drives a run from one (see below).

Code: `agent/src/goals.ts`. Charters: `charters/NAME.json`. First one: `burner-city`.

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
| event | name, where (optional field match) | A list of recorded events |
| rate | item, perMinute, windowMinutes | Not evaluated yet: needs the production statistics look |

A state check reads only what the agent remembers having looked at. A fact that is stale,
or was never looked at, gives **unknown**, and the result names the look that would settle
it (`look_inventory`, `look_around`, `look_at`). A state check describes now, not history:
stone spent on a furnace no longer counts as carried. So never use a state check for
something its own milestone consumes; check the outcome (placed, working) instead.

A node that is still unknown past its deadline is reported late, not unknown.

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

## Use

```ts
const charter = loadCharter('burner-city');
const results = evaluate(charter, { memory, events, tick });   // Map of id to {status, reason, look?}
const goal = next(charter, results);                           // first leaf not done, depth first
```

Loader errors are one line: missing file, bad JSON, duplicate id, unknown check kind or
state word, name not matching the file.
