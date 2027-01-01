# Goals and charters

A **charter** says what one run is for and holds a tree of goals. Each goal has a check
that answers done, not done, unknown or late. Status: the file format, loader and
evaluator work and are unit-tested. `swarm agent run AGENT --charter NAME` drives a run from one (see below).

Code: `agent/src/goals.ts`. Charters: `charters/NAME.json`.

| Charter | Version | Status | Playbooks | Covers |
| --- | --- | --- | --- | --- |
| `burner-city` | 1 | superseded | burner-city | Burner base to the first research |
| `burner-city-2` | 2 | default | burner-city | Same, with fuel reserve goals |
| `burner-city-3` | 2 | trial | burner-city, burner-power | burner-city-2 plus steam power and a lab at work; lab-working stays done once the lab ran 12 s |
| `electric-start-1` | 5 | next: `starter-base-60`; **draft**, not played on main | burner-city, burner-power, electric-start | burner-city-3 plus electric mining drills, an assembling machine, an inserter (`inserter-working` is a duty goal); `drill-feeds-belt` also takes a wooden, iron or steel chest under the drill (v5); no rate goal (hand-crafting counts in the production window) |
| `starter-base-60` | 16 | **draft**, first played 2026-12-22 | road-to-the-edge, smelting-array, electric-start, defence, mall, oil-and-blue-science, rocket-and-platform, ship-flight, vulcanus-base | After electric-start-1: iron and copper plates, first turrets, the mall, turrets fed by belt, then 60 red and 60 green science a minute, by way of 30. A working build is checked with `runs_itself`, not by counting machines; rate goals, no layout prescribed |
| `automated-base-1` | 1 | follows `starter-base-60`; unit tested, **not played** | road-to-the-edge, robots, defence, mall, rocket-and-platform, ship-flight, vulcanus-base | A base with a rocket silo, robots and Vulcanus: labs fed with every pack from the landing pad and the stock chests, then plastic at 120 a minute on [any planet](#any-planet) with coal by belt and modules in its plants, and its arrival on Nauvis by ship and robots, laser turrets on the raided sides, the silo by robots, 6 mall machines in the human's robot cell (requester and buffer chest; the human's own count), limits on 40 chests that a machine fills and spent drills gone (more than 10 only after asking in chat), yellow and purple science, the ship to Fulgora and on |
| `science-line-1` | 3 | **draft**, trial (one 40 minute run, see below) | burner-city, burner-power, electric-start, science-line | Stage after electric-start-1 (started on a game where it is complete): second engine, a coal feed for the boiler (`boiler-feed`: burner inserter, chest of 100+ coal, inserter working as a duty goal), 7 electric drills into furnaces, a two-machine red line with a chest, 2 labs, red-only research (gun-turret, logistic-science-pack, steel-processing, military), 2 armed gun turrets, green science and military-2. Gaps: see [science-line-1](#science-line-1) |

## Stages

A charter may name the one that follows it, so a play session goes from stage to stage without a restart.
Status: unit-tested with fakes (`agent/test/unit/charter-chain.test.ts`); not yet played live.

| Part | Rule |
| --- | --- |
| Chain | `next` is a charter name. An unknown name, a bad name or a cycle fails when the charter loads, with the chain in the message. Now: `electric-start-1`, `starter-base-60`, `automated-base-1`; the burner charters have none |
| Entry | `entry` is a list of state checks. When one holds in what the agent remembers, the base is this far: with `--stay` play starts in this stage, or moves to it before the next task (one chat line), whatever earlier stages leave open. The same happens when a teammate plays a later stage. `automated-base-1`: a rocket silo was seen, or the way to Vulcanus is researched |
| `--stay` | When the final check holds and there is a next, the agent says one line (`Stage done: Electric start. Next: Science line.`, titles made from the charter names, first-named agent only, once per stage), loads the next charter and its `playbooks`, and assigns as at a session start. Free play after the last goal comes only after the last stage |
| No `--stay` | The next is ignored: an evaluation episode ends at the first charter's completion |
| Goals | The next stage has its own goals. The finished stage's goals are not checked again; upkeep goes on |
| Board | The units of the next stage are posted once (a unit is posted only if no task of that text exists), so two agents moving on together leave one set. Units of the finished stage stay on the board as done. An agent that enters a later stage, or starts in it, closes every unit and recheck of earlier stages that is still open, held or failed, also those of older versions of a charter: they read done by nobody, with the reason "the team plays a later stage" (event `task_closed`). Other jobs on the board stay |
| Two agents | Each agent moves on only when its own final check of its stage holds and the board's completion rules hold (a teammate's finished unit counts by word as before). An agent whose own look says the stage does not hold stays in it, and a teammate who needs its verdict waits. A shared unit one agent re-opens is joined again by the other (its earlier done mark no longer counts) |
| Stage end | Moving on, a *draining* goal (`has_fuel`, `holds_item`, `working_count`, `machine_status`, rate) that was done earlier in the stage and does not hold now does not block, nor does a `runs_itself` goal that held earlier and reads unknown now: it is left to upkeep, named in the result and a `stage_left_to_upkeep` span. Structural final goals (`output_into`) must hold now. The last stage and a charter without `next` keep the strict final check |
| Stage bound | Each final pass writes a `stage_final_pass` span (open goals, waiting, seconds since every goal first read done). Not closed 6 min after that: one board line and a span name what is open; the units are worked as normal goals. The clock restarts with the process |
| Restart, reload | The saved state names the charter of the latch: a restart in the same game resumes that stage with its latches. A new game has no saved file and starts at the first charter. Adding `next` does not change a charter's goal hash, so no version bump and saved latches stay valid. An edited goal does change it: name the former hash in `was`, or the progress is dropped; a goal added to a part that was done opens the unit of that part on the board again (`charter-was.test.ts` keeps the list of hashes and fails until it is named) |
| Trace | A `stage_change` span (`swarm.stage_from`, `swarm.stage_to`, `swarm.stage_seconds`) and a `charter` span per stage. `swarm trace goals` lists the goals of all stages of a run and reports "all done" for the last stage |

## science-line-1

Draft, not yet played on main. Start it on a game where electric-start-1 is complete; on a fresh map it works but the
agents first rebuild power and the lab, so it takes much longer. No check kind exists for these, so they are not goals:

| Not checked | Why (what the hover look lacks) |
| --- | --- |
| Recipe of an assembling machine | not in the hover; the packs in a chest stand in for the pack recipe, nothing for the gear recipe |
| Inserter chain gear machine to pack machine | `drop_target` is read for mining drills only |
| Ammunition count in a turret | `ammo` is read but `holds_item` ignores it; a working turret (not `no_ammo`) stands in |
| Turret near the base, walls | no distance or area check |
| Packs inside a lab, furnace fed by inserter | lab contents and inserter targets are not read |
| Boiler feed chest next to the boiler, inserter dropping into the boiler | no distance check, `drop_target` is read for drills only: the burner inserter working for 2 minutes plus the boiler holding 3 coal stand in; any chest with 100 coal satisfies the chest goal. Upkeep services no chest goal: see the feed note in the playbook |

Trial (version 1, continued game lab10, claude-haiku-5-5, two agents, 38 minutes, 0.22 USD): 22 and 23 of 32 goals done
per agent; the first done time of each goal was 82 s (second engine) to 2154 s (military-2). Two goals were true at second 0 and
were removed, and the drill working goal was unreachable for drills that drop into furnaces (a throttled drill reads
`waiting_for_space_in_destination`) and became a duty goal in version 2, which was not played.

## burner-city-2

Empty start to a small burner base and the first research. Order in the tree is the order of the work.
Status: unit-tested and live-smoked (the iron line, scripted model). One real run (claude-haiku-5-5, seed 20261,
no playbook, Factorio 2.1.25): all 21 goals not marked later done in 14 tasks, 228 steps, 0.069 USD, about 20 minutes;
RCON agreed on the drills (2 on iron into furnaces, 1 on coal into a chest), the lab and automation queued. Fuel and
working are "now" checks, kept by the latch: at the end of the run the server showed most machines out of fuel.
After the continuity changes (known list, `refuel_round`, coded final sequence; playbook burner-city v2) two runs, seeds 1577936
and 111730, claude-haiku-5-5, 1500 s limit: both passed the fuel and drills-working goals (before: stuck at drills-fuelled after
8 to 10 minutes, the looks went stale as fast as they were made) and stopped at the limit with 16 and 18 of 35 goal lines done,
0.04 and 0.05 USD, 10 and 3 refuel rounds, no refused or false blocked claim. Open: `furnaces-working` (sustained 2 minutes)
starts its count again at any look that finds one furnace idle between two ore arrivals, which took 5 to 10 minutes per run; the
final sequence ran live only in `rig/test/live/final-sequence.test.ts`, no run reached it.

| Milestone | Goals (check) |
| --- | --- |
| iron-line | 2 burner drills on iron ore; 2 stone furnaces seen; 2 drills on iron whose output lands in a stone furnace |
| coal-supply | a drill on coal; a chest seen (wooden or iron); a drill on coal whose output lands in the chest |
| copper-line | a drill on copper ore; a drill on copper whose output lands in a stone furnace |
| running | 4 drills and 3 furnaces fuelled; 4 drills and 3 furnaces working for 2 game minutes (sustained) |
| coal-reserve | 8 coal in every drill, 5 in every furnace, 10 in the chest (wooden or iron) |
| materials | 60 iron plates, 20 copper plates, 10 stone bricks carried (before the lab consumes them) |
| first-research | a lab seen; automation started (queued or current) |
| power-later (**later**) | offshore pump, boiler, steam engine, pole seen; lab working; automation researched |

The charter text tells the operator the expected build (which drill feeds which furnace, drills face north).
The base is not self-fuelling: a drill cannot fuel another one without inserters or belts, and `place` has no
rotation, so the reserve goals stand in for it. Power is later because there are no pipe or rotation tools, so the
hands cannot connect pump, boiler and engine. The lab is placed and the research queued, but nothing advances
until power exists.

## File

| Field | Meaning |
| --- | --- |
| name, version | Name must match the file name; version is a whole number |
| text | What this map is for |
| profile | Free-form: speed or scale, preferences, acceptable debt |
| goals | Tree of nodes: id, title, kind (milestone or task), check, deadlineHours, children |
| next | Optional. The charter that follows this one in a play session (`--stay`); see [Stages](#stages) |
| playbooks | Optional. Playbooks of this stage (the first one too), loaded in addition to the session's |
| was | Optional. Goal hashes this version had before goals were added or moved: progress a running game saved under them still counts, new goals are open. Only when every kept id still means the same; a new goal goes to the top level, for a finished parent hides it |

A node has a check, children, or both. A parent without a check is done when all its
children are done. A node with a deadline that is not done after that many game hours is late.

## Checks

| Kind | Fields | Answers from | Kept |
| --- | --- | --- | --- |
| state `inventory_at_least` | item, count | The inventory look | latched |
| state `seen_at_least` | entity (a name or a list: any counts), count | Looks around | latched |
| state `machine_status` | entity, status | Looks at a machine | final |
| state `output_into` | entity, into (names), count, on (resource, optional) | Hover looks: the entity the output arrow points at; with `on` the same entity must mine that ore | final |
| state `on_resource` | entity, resource, count | Hover looks: the ore the drill mines | latched |
| state `has_fuel` | entity, count, min (items, default 1) | Hover looks: items in the fuel slot | final |
| state `holds_item` | entity (a name or a list: any counts), item, min, count | Hover looks: contents or fuel of a chest or machine | final |
| state `working_count` | entity, count | Hover looks: status working | final |
| state `runs_itself` | entity, count, item (optional: what the machine makes), packs (optional, labs: only these science packs are judged; without it all packs of the current research) | `look_by_hand`, at most 2 minutes old and nothing changed since: every input arrives by itself, followed back to drills. A belt from outside the area counts for what is seen on it when a drill or machine at most 1000 belt pieces away puts it there, a requester chest for what its robot network holds (in buffer chests only when it is set to request from them), a landing pad for what it requests and holds, a chest with 1000 or more of a science pack for that pack. Machines whose supply still cannot be told make the goal **unknown**, not hand-fed; a larger radius is advised only when a belt or inserter takes from outside the area; when a task ends like that by fresh looks, the goal rests for 30 game minutes (per agent, a restart ends the rest). A goal that is unknown because the look got old, or building made it invalid, does not rest | final |
| state `has_modules` | entity, count, item (optional: what the machine makes) | `look_by_hand`, of any age: machines with a module inside | latched |
| state `limited` | entity (chests), count | Hover looks of any age: chests with a limit on their slots | latched |
| state `dead_at_most` | count | `look_by_hand`: at most so many drills on empty ore stand, and at least 60 drills were seen in the last 30 minutes; with fewer seen it is **unknown**, unless too many dead ones are known: then not done. A dead drill counts at any age until a look shows it gone. One look reads at most 6000 machines and belts and, when cut there, drops nothing it did not read: a large base needs several looks of radius 60 | final |
| state `research` | tech, state `started` or `done` | `look_technologies` (queue and finished list), `look_research` (HUD) | started and done: latched |
| event | name, where (optional field match) | A list of recorded events | latched |
| rate | item, perMinute, windowMinutes | `look_production` for the frame that covers the window (see Rate goals) | final |

A state check reads only what the agent remembers having looked at. A fact that is stale,
or was never looked at, gives **unknown**, and the result names the look that would settle
it (`look_inventory`, `look_around`, `look_at`). A state check describes now, not history:
stone spent on a furnace no longer counts as carried. So never use a state check for
something its own milestone consumes; check the outcome (placed, working) instead.

**Kept.** A *latched* check counts from the first look that shows it done, for the whole run.
A *final* check is true only now (fuel burns, machines stall, a queue entry can be removed): it
latches too, so the order of work holds, but before the run is complete the driver reads every final
check again from fresh looks (see Driven runs). A goal with `sustainMinutes` is done only when its check held
at every evaluation for that many game minutes (a not-done evaluation restarts the count, a stale one does
not count), and it is read again at the final check.

**Sustained working checks judge the window.** For `working_count`, every look at a machine (hover fact)
is a sample. A machine holds when its looks span `sustainMinutes`, the newest is fresh, at least two thirds
of them show it working, and it was never seen failed. Failed means `no_fuel`, `full_output`, blocked
output, or two idle looks in a row (idle: not working, for example `no_ingredients` between two ore
arrivals); a failure drops the machine's looks and the window starts again. The goal is done when
`count` machines hold. A goal with `"duty": true` (only with `sustainMinutes` on `working_count`) is for a machine that works in
bursts, such as an inserter (about 1 s in 10). It holds when its looks since the last broken one
(`no_power`, `no_fuel`, `not_connected`) span `sustainMinutes`, the newest is fresh and at least one look
read working; idle looks cost nothing. It latches like any sustained goal. Example, one furnace, 2 minutes: working at 0:00, `no_ingredients` at 1:00, working
at 2:00 is 2 of 3 working over 2 minutes, so it holds; `no_ingredients` at 1:00 and again at 1:30 does not.

Freshness windows (game ticks, `rig/src/memory.ts`): inventory 1800, around 600, hovered entity 7200,
research glance 600, research screen 1800, map 3600. A tool that changes a fact makes it stale at once. `mine`, `gather` and `place` stale only the hover facts they can
have changed: the inventory, and machines within 6 tiles of the target (what it feeds or is fed by). A mined entity's fact is
removed. A furnace far away keeps its fact.

The entity checks count the hovered entities of that name that meet the condition. Only fresh
looks count: a stale look that could still make the count gives unknown
naming `look_at`; a fresh look that fails gives not done. One entity is one fact however it was hovered
(it is stored under its own name and position, so a 2x2 drill hovered at two offsets is counted once).
A drill hovered shows its drop target (the entity on its drop position) and the
ore it mines (the output arrow and mining area the game draws); nothing is shown for a drill that drops on the ground.

A node that is still unknown past its deadline is reported late, not unknown.

A goal with `later` (the reason, as text) is checked and shown but never handed out, and it does not keep a run
from completing. Use it for a part the hands cannot do yet instead of pretending.

## Rate goals

A rate goal (`item`, `perMinute`, `windowMinutes`) is checked the way a player would: open the production
statistics window (P), pick a time frame, read the Items tab. Status: live-tested on a running assembler line
(one peaceful server, 1280x720, GUI scale 1.25, Factorio 2.1.25); the numbers match the server's flow statistics.

| Window of the goal | Frame the look uses |
| --- | --- |
| up to 1 minute | 1m |
| up to 10 minutes | 10m |
| up to 60 minutes | 1h |
| over 60 minutes | none: always unknown (the look reads 1m, 10m and 1h only) |

The frame is the shortest one that covers the window. The window averages over the whole frame, so a line that
started 5 minutes ago shows half its rate in the 10m frame: give goals a window of 1, 10 or 60 minutes.

| State | Answer |
| --- | --- |
| No look of that frame in Memory, or an older one | unknown; the reason says the frame and the age, `look` names `look_production FRAME` |
| Look is fresh, item made at `perMinute` or more | done (exactly the rate counts) |
| Look is fresh, item missing from the rows or below | not done, with the measured number (0 when the window lists no row); in a 10m or 1h frame the reason adds "possibly diluted" while the item was first seen less than a frame ago |
| Not done or unknown by the rows above, but nobody needs more | done, "not needed: 87 of 92 furnaces on full output" or "not needed: 19000 ... in the team's chests when looked at, about 18100 now" (rules below). Open again when neither holds. Unit tested only |

When nobody needs more:

| Evidence | Counts when |
| --- | --- |
| Machines on full output | More than half of all seen machines that make the item stand on full output, looks at most 10 minutes old. A machine counts as not full when nothing takes its output away (`look_by_hand`), and so does a furnace that never smelted. Those that ever made the item must be able to make `perMinute` together (modules and bonuses are not counted). No machine that uses the item may be seen waiting for goods without the item inside |
| ... with `sustainMinutes`, or only drills | Also the machines that use the item must be seen, and each works, is full itself or shows the item inside |
| Chests | Those any teammate looked into (the board's list, read at most every 30 s) hold more than 30 minutes of its use, looks at most 30 minutes old. Its use is `perMinute`, or what the newest 10m or 1h production look showed used when that is more; from each chest goes that use times the age of its look. A chest that feeds a machine or a turret is left out, except for science packs. Without a board only the own looks count, and none a tool marked stale since |
| Chests, for a `holds_item` goal about chests | The same, when a production look shows the item used, and they hold `min` x `count` or more |

- The rate is items **made** per minute, not net of use. The window also lists items used (`consumed`).
- A look stays fresh half its frame: 30 s (1m), 5 minutes (10m), 30 minutes (1h) of game time. A rate can stop, so
  the check is **final**: the driver looks again (`rateFrames(charter)` lists the frames) before it calls a run complete
  (`swarm agent run` makes that look itself, the gesture of `look_production`, and gives `gap_report` the charter's rate goals).
- For a rate that must hold, give the goal `sustainMinutes`. It is judged from the looks of the frame (kept in Memory,
  24 at most), not from evaluations: looks no more than a frame (plus 10 percent) apart, all on target, the newest fresh.
  Each look covers the frame before it, so two looks a frame apart cover two frames. A look below target restarts it;
  the reason says to look again within a frame. Whoever runs the charter must look at that spacing.
- Every goal uses one rule for on target: at least `perMinute`; `gap_report` uses it too (no tolerance).
- `gap_report` (tool) runs the calculator's `gap` on the charter's rate goals, or on one named `item` and
  `per_minute`, against the remembered look. It returns `bottlenecks` (the first short item whose own inputs are fine:
  go and look at its machines) and `unmeasured` (inputs the window listed no flow for). It makes no gesture; with no
  fresh look it says which `look_production` to make.

### Any planet

A `rate`, or a `runs_itself` or `has_modules` check with an `item`, is a goal about making that item, wherever that is
(`agent/src/planets.ts`). Not one with `sustainMinutes`, which is judged by looks on the spot. Unit tested; not yet played.

| Part | Rule |
| --- | --- |
| Known | The production window shows the planet the player is on, and an agent looks at no other. So each agent puts on the board what its own looks showed of the charter's items on every planet it was on, at most every 30 s |
| Rate | The sum over all planets. A look on another planet counts for 2 game hours, and as 0 once a newer look of any time frame there shows 0; the reason names each part and its age. A goal that was done stays done when only the age of that look speaks against it, until a newer look shows less |
| `runs_itself`, `has_modules` | Met when the machines of one planet meet it alone, looks of `runs_itself` at most 2 game hours old there; once done, an older look keeps it done as for a rate |
| Who works it | The planet whose line makes the most of the item, 10 a minute or more, by the newest look there in any frame, however old; a space platform is none. Agents on Nauvis are then not given the goal, nor its raw goods as a job; an agent on that planet with nothing else to do is given it, and is asked for a new look when the last one is over 2 game hours old. It is looked at again with the [blocked goals](agent-runtime.md#blocked-goals) |
| All other checks | About Nauvis, by what was seen there. `plastic-arrives` is one: a requester or buffer chest there holds plastic. That nobody put it in is in the title only: the check cannot tell |

What the window cannot tell: which machine is slow or why (it shows totals, not places), rates of an item that has
not flowed in the frame (no row), anything older than the frame, and net stock. Fluids, electricity and kill
tabs are not read.

**What is read.** The force's flow statistics, on the surface in view, for the frame that was *asked for*: the numbers the
window shows once that frame is selected. The look finds the frame button on screen, clicks it and reads only once it shows
pressed in. A window without a row means that nothing was made or used in the frame, and the look says so; the
statistics are not asked for then ([why](bridge.md#the-one-rule-for-lua)). Without the bridge's `gui` op the look fails with a reason.

## Calculator

`rig/src/calc.ts` derives what a rate goal requires from the game's own data dump
(`data/gamedata.json`, game 2.1.28, refreshed by `swarm data dump`). Working and unit
tested. `gap` takes the rates a production look measured (see Rate goals).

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

`agent/src/driver.ts` (`runCharter`) evaluates the charter from the look Memory, hands the operator the next goal not done, and repeats. A done goal stays done. After three tasks on one goal without it becoming done the run ends as stuck; with `--stay` the goal is set aside and tried again later ([blocked goals](agent-runtime.md#blocked-goals)). Details and trace spans: [agent-runtime.md](agent-runtime.md#charter-runs).

**Final check.** When every goal that is handed out is done, the driver runs the final sequence in code, not as a
model task: if a *final* check (see Checks) is open it runs the final supply (`upkeep.supply`: coal from a remembered chest if the bag
is short, then every remembered burner machine topped up and hovered; [routines.md](routines.md#refuel_round)), makes the production look for the rate frames, and evaluates (an `evaluate` span, always, also after a
failing step). A run whose finals hold is complete without a model call. What is still open goes to the operator in a
`final-check` task that lists it, the task ends by itself when they all hold after one of its looks, and the sequence runs
again after every task. Two such tasks that fail end the run as stuck (`limits.maxFinalAttempts`); with `--stay` they are tried again like any blocked goal.
A look inside any task (`look_*`) is evaluated at once: a goal that turns done is latched and its task ends there.

**Fresh verdicts** (`agent/src/beliefs.ts`, rules in [agent-loop.md](agent-loop.md#beliefs)). A latched goal serves progress during the run. A goal whose check can become untrue again (every *final* check)
is never reported from the latch at the end: the final `evaluate` span (`swarm.final` true) and the `charter` span carry
`swarm.verdict.ID` = `done`, `not_done`, `unknown` or `late` read from the fresh looks, with `swarm.verdict_age_s.ID` (age of the look behind it) when a look
exists, and `swarm.goal.ID` and the result's `goals` show the same. Goals that are latched kinds (placed, carried, researched) stay done.

**Watch rounds.** While a sustained working goal is open, upkeep tours the machines it names between model steps so the window
is sampled regularly, whoever placed the machine (rules in [routines.md](routines.md#refuel_round); span `upkeep` with `swarm.watch`, `swarm.watch_rounds` on the charter span).

**Fuel upkeep.** Before a task's first model step, and then at most every 30 seconds (before every step while watch rounds are wanted), the driver reads a fuel estimate per burner machine the agent has looked at
(the look's fuel less the burning since; a machine seen idle burns nothing for 5 minutes; see [routines.md](routines.md#refuel_round)).
When one has under 2 minutes left and the bag or a remembered coal chest can supply it, the driver runs the refuel round
itself (`agent/src/upkeep.ts`): walking to the chest and `take_from` it first when the bag is short, then walking, inserting
and hovering as the tool does, and tells the model in one line what it did and where the body now stands. Limits: one round
per 300 game seconds, 20 per run (a note that coal is missing, with the nearest charted coal patch, at most 10), never while
a window is open, a failure is a line to the model, never an exception. The caps live in the process: a restarted run
starts them again. While an `URGENT` or `POWER` order waits to be tried, or its own task runs, no coded
upkeep or final supply starts; one under way stops at its next step, and what it left undone stays due,
using none of the limits. A stopped round counts no machine as unreachable. An order given back or blocked
holds nothing back. While the agent only waits for its model (spent budget, outage), no order holds upkeep back:
none can be taken. Other orders change nothing (unit-tested, not yet seen live).
Spans: `upkeep` under the charter span, `swarm.upkeep_rounds` on it and `upkeepRounds` in the result.
Not yet measured against the real game apart from the run in [evaluation.md](evaluation.md#variance-baseline).
The run's cost includes the model calls of a task that was killed (summed from their spans).

**What a task prompt carries.** The charter, the goal and its verdict, and from Memory the list of what the agent has
built and looked at (`agent/src/known.ts`; entity, position, what it feeds, fuel, age of the look; stale and nearest
first, 12 at most). An unknown goal also names the remembered entities of its check whose look is stale, with positions.
Only the agent's own looks and placements are read; nothing else.

**A kill.** SIGINT or SIGTERM of `swarm agent run --charter` writes one last `evaluate` span and ends the run as
`stopped (interrupted)`, exit code 130 or 143; the task in flight is abandoned and the keys it held are released.

**Done detection.** The operator ends a task with the tool `finish_task` (status `done`, `blocked` or `goes_on`, and a
reason). The loop stops at that call. In a charter run the claim is recorded next to the check verdict taken right
after the task: a `done` that the checks do not confirm is told so in the next attempt, and `blocked` is one attempt (the next one is shown the reason; three on one goal end the run as `blocked`; with `--stay` see [blocked goals](agent-runtime.md#blocked-goals)), unless it denies that an entity kind exists (or says only one does) while Memory or a done goal holds it ("no drill spots left" does not count): that claim is refused once per goal, and the next attempt is shown the list of what was built (`swarm.claim_refused` on its `claim` span, `refusedBlocked` in the result). The same claim again stands when the list has not changed since; at most 3 refusals per run. In a single `--goal` task the claim is the outcome (`done: REASON` or `problem reported: REASON`).
A task that reaches `--max-steps` is recorded as capped; in a charter run it is one more attempt. `swarm agent run` exits 1 for a blocked or stuck charter and for any stop except the step cap, and prints
one line a script can parse: `summary outcome=complete goals=21/28 steps=228 cost=0.0690 seconds=1200`.

## Use

```ts
const charter = loadCharter('burner-city');
const results = evaluate(charter, { memory, events, tick });   // Map of id to {status, reason, look?}
const goal = next(charter, results);                           // first leaf not done, depth first
```

Loader errors are one line: missing file, bad JSON, duplicate id, unknown check kind or
state word, name not matching the file.

## Planner

Rung 5 of the decision ladder (`agent/src/planner.ts`). It owns the goal tree of a run: from the
charter's intent it builds the tree, picks the next tasks, and replans when something big happens.
Working, tested without network and with three real calls; off by default. Switch it on with
`swarm agent run AGENT --charter NAME --planner`; without the flag nothing changes. A charter for
it can be intent only (no tree): `charters/starter-intent.json`.

| | |
| --- | --- |
| Model | `claude-opus-5-5`, adaptive thinking, effort medium, JSON-schema output, system prompt cached |
| Cap | its own `Budget`: 0.50 USD per hour (guess), file `runtime/agents/AGENT/planner-spend.json` |
| Span | `chat MODEL` (a model span, so the Cost page counts it) with `swarm.rung=planner`, trigger, tokens by kind (both calls of a plan added), cost, goals after, `swarm.plan_outcome` accepted or rejected with `swarm.reason`; under the charter span |
| Hands | the system prompt (cached) lists every tool of the registry, sorted, with its first sentence, then a fixed list of what is not possible yet; built once per run from the registry, so it cannot go stale |
| Plan attributes | accepted plan: `swarm.plan_goals`, one token per goal `id:check<parent` with `!` for later (cut at 1500 characters); rejected answers: `swarm.rejected_N` (cut at 500) |
| Spend | added to its own file and to the agent's `spend.json`, so the operator's cap covers plans too |
| Rates | `look_production` is registered, so rate goals need not be `later` |

**Inputs** (one user message, all built by code): the charter text and profile; the active owner
rules; whether a rate check can be read; the goal tree with each goal's state; a world summary from the look
Memory only (each kind with its age, stale or never looked); calculator output for every rate goal
and for `profile.targets`; the last eight task outcomes (done, blocked with reason, capped); the
playbook catalogue; the budget left.

**Outputs:** the whole updated tree (flat list with parent ids, in priority order), `drops` with a
reason each, one to three next tasks with a reason and the playbooks to use, the looks that would help,
and a one-line note. Task reasons and playbooks reach the operator in its goal text; playbooks are
named, not yet loaded for the task.

| Event | When it runs |
| --- | --- |
| start | once, before the first task |
| milestone_done | a milestone turned done after a task |
| task_blocked, attempts_exhausted | the operator declared a goal blocked, or a goal used its attempts |
| owner_instruction | the owner's active rules changed |
| tick | at most every 10 game minutes (guess) since the last plan |

If the start plan is skipped, refused, rejected or errors, the tree stays empty and the run ends `stopped (planner)` with the plan's reason and a non-zero exit code; it is never called complete with no goals. A changed tree gives the goal fresh attempts. An unchanged plan costs the operator nothing. A run
asks for at most 30 plans.

**Guard rails (code, not prompt).** An answer is rejected, and sent back once with the reasons, when:
the tree has a cycle, an unknown parent, a duplicate or badly formed id, more than 60 goals or 4
levels; a leaf has no check, or a check the loader does not accept (the same loader a charter file
goes through); a rate goal is not `later` while rates cannot be read; a task is not a leaf, is done or
later, has no reason, or names an unknown playbook; more than three tasks; an unknown look; a goal
vanished without a reason in `drops`. Finished goals are read-only: they are shown to the model as context, left out of its answer and kept by code. Counts in open goals that the calculator knows (drills on a resource, furnaces, assemblers) must match its number within 20 percent (at least 1), or the goal says why in `countNote`. Fields a check does not read are cut, and a count of 0 is read as 1 (the model leaves it at 0
when `min` carries the meaning). No call is made when the hour's spend plus the worst case of one
plan (all output tokens) would pass the cap. A refusal, `max_tokens` or a model error leaves the
tree as it was.

**Cost measured** (Opus 5.5, 1.00 USD test budget, runtime/traces burner-city-2 run c1):

| Plan | Input / output tokens | Cost |
| --- | --- | --- |
| First plan, empty world | 1.4k / 1.7k (2.4k cached) | 0.04 to 0.05 USD |
| Replan, 28-goal tree (21 finished, not re-sent) and a real world summary | 4.5k / 2.0k | 0.06 USD |
| Replan after a blocked task | 2.4k / 1.7k | 0.04 to 0.05 USD |

At one plan per 10 game minutes and about 0.05 USD a plan, a run spends well under the cap. Before finished goals became read-only the replan cost 0.14 to 0.20 USD: the model re-wrote the whole tree (3.3k output tokens, thinking included) and a rejection paid for a second call. Not
measured: plans inside a live run, and how plans change play.
