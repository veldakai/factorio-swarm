# Review, 22 December 2026

An outside look at the whole project at commit `3a86ccb`: what works, which ideas to
challenge, and what to do next. Ratings per component are in [maturity.md](maturity.md).

Based on the code, the docs, 308 agent traces (67.8 agent-hours) and all evaluation
results. No game was started for it. Items marked † were found by one reviewer and not
checked a second time.

## Verdict

The hard and unusual part works: agents play through a real client with real input, fair
senses and independent scoring. The part above it is weaker. **Agents carry out a
hand-written checklist by hand labour, in a base that never learns to run itself.**

| Question | Answer |
|---|---|
| Is the model too slow? | No. Thinking takes 12% of team time |
| Is the model too expensive? | No. About $0.15 per agent-hour, against a target of up to $2 |
| Where does the time go? | Waiting 27%, gathering by hand 15%, carrying and feeding 11%, building **1.1%** |
| Do agents build logistics? | No. `lay_belt` was called once in all traces, `place_inserter` 22 times |
| Who decides the strategy? | The charter author. The planner made 3 calls in one run, ever |
| Does evaluation cover what is played? | No. It scores one agent without team or stay mode; play uses both |

Time shares are from the team sessions of 21 December (15.4 agent-hours). Another 23% is
not attributed to any tool.

## Defects to fix first

All are small. The first three can spoil a session with a human in it.

| # | Defect | Effect | Where |
|---|---|---|---|
| 1 | In team stay mode, a goal that was done and then broke is not repaired. The code trusts the remembered "done" over the live "not done" | Session lab13: two agents stood still for about 40 of 48 minutes. A scripted copy of the case ran 201 game minutes with 1 model call and no repair; solo mode repairs it | `driver.ts:1076`, `team.ts:282` |
| 2 | After three tries a stuck agent sleeps until the board changes or a human writes | It contradicts "never idle" | `driver.ts:704` |
| 3 | The 30-minute task limit makes the agent say "My AI is not answering" | False alarm in chat (reproduced) | `driver.ts` |
| 4 | The idle metric books a long sleep as "final check" | That lab13 agent shows 6% idle | `flow.ts`, `gap()` |
| 5 | The dashboard loader has failed 6,145 times with `stack depth limit exceeded`. The failing statement is the first delete with a very long `NOT IN` list | Postgres holds 358 of 446 commits; nobody noticed | `obs/loader.ts:124` |
| 6 | A bridge request that times out after 5 s still runs later, and a closed connection does not release held keys | Late clicks, a character that keeps walking | `bridge.m:291`, `:632` |
| 7 | The placement check does not ask whether the land is charted | A fair-play leak: `lay_belt` can probe unexplored land | `build.ts:156` |

The last commit made lab13's goal accept a chest. That removes the trigger, not the cause.

## Ideas to challenge

| Current idea | What the evidence says | Instead |
|---|---|---|
| **A charter is a gate.** Every goal must hold before the next stage | One drill facing a chest froze two agents. Later goals mostly count things: 2 drills, 3 furnaces, 60 plates | Goals are evidence, not gates. After 5 minutes blocked, show the model the exact failing check, allow any fix, then move on |
| **Fill waiting time with useful hand work** | It hides the real problem. In the best session, servicing machines took about ten times as long as building † | Treat hand-feeding as a debt: allowed to start a machine, then it must be automated |
| **Strategy lives in charter JSON** | Each new stage needs a new charter, often new check words and a playbook. This does not scale to a full game | One planner per team writes units to the shared board. Charters become test cases |
| **A cheap model everywhere** | The budget is barely used, and the hard moments are few | Keep Haiku for routine steps. Send second attempts and blocked goals to Sonnet, and planning to Opus |
| **A ladder with a reflex rung** | Four of five decision reflexes did no better than always giving the most common answer. Only chat classification earned its place | Keep the rung small: the chat classifier now, a new reflex only when it beats the most common answer |
| **Blueprints are the route to building speed** | The game locks copy, paste and blueprint shortcuts until construction robotics; hotkeys are untested | A `build_plan` tool first: a list of entities, checked, placed, read back |
| **Remember, latch, report, tell, reckon** | About eight overlapping versions of one verdict †. Defect 1 is the wrong one being picked | One belief record (fact, tick, source) and one function that gives `now` and `ever done` |
| **Unit tests prove a feature** | 1,688 tests pass, yet a build where every `walk_to` crashed reached a paid suite | One free scripted case in a live game before each landing |
| **The matrix shows progress** | 115 of 148 items are done, while team, roles and held-out seeds are not. 19 "done" notes admit something unseen † | Track capabilities by evidence, as in [maturity.md](maturity.md) |

**Keep:** real input with no server access; hands that verify their effect; gaze-paired
looks (only 5.6% of time, so cheap); truth scored apart from the agent's own view; budget
caps; recorded model requests; worktrees with independent review (6% of development cost).

## What the numbers really show

**Burner city (one agent, development seeds).**

| Suite | Passed | Median calls |
|---|---|---|
| 20 Dec, morning | 1 of 7 | 162 |
| 20 Dec, 15:29 | 5 of 8 | 129 |
| 20 Dec, 22:42 | 8 of 8 | 86 |
| 21 Dec, 05:25 | 7 of 8 | 77 |

- Reliability and cost improved clearly. Part of the gain may come from a scoring change
  made between the second and third row.
- **Speed did not improve.** The median time until all goals first hold stays between 18 and
  22 game minutes, with no trend. The agents learned to stop on time, not to play faster.
- "Passed" does not mean the base still runs. All 20 goals were true at the end in 4 of 8
  and 3 of 8 runs.
- No milestone has run on the held-out seeds, so tuning to the 8 known maps is possible.

**Against a person.** The human times are estimates, not measurements.

| Milestone | Person alone | Two agents, team sessions |
|---|---|---|
| Powered lab | 10 to 12 min | 16 to 32 min |
| Automated red science | 20 to 25 min | 76 min at best, partly hand-fed |
| Automated green science | 35 to 45 min | never |

**Spending.** Development cost about $441 at list prices in three days. All game-agent
model calls together cost $14.63, about 3% of that. Playing and scoring are cheap next to
writing code, so buy more evidence before writing more code.

## Recommendations

Size: S is hours, M is a day or two, L is more, at this project's pace so far. Finish one
block before the next. Add no new stages until block 2 is done.

### 1. Never stand still, and know when it happens

| Do | Size | Done when |
|---|---|---|
| Fix defects 1 to 7, with lab13 as a test case | S each | The scripted lab13 case is repaired within 5 game minutes |
| Count any stretch without visible action as idle, whatever the code calls it | S | lab13 reads above 80% idle |
| Alert when the loader or any data source is older than 10 minutes | S | Stopping the loader turns a dashboard red |

### 2. Measure what is played

| Do | Size | Done when |
|---|---|---|
| Record the owner's time to each milestone on 2 or 3 seeds | S | Every result shows a ratio to that time |
| Score a two-agent, stay-mode episode from a saved game with power on | L | It runs on 3 seeds without help |
| Leave the base alone for 10 game minutes at the end and count what still works | M | The share is in every result |
| Run burner city on the held-out seeds once, then keep it only as a regression check | S | The result is recorded |

Two headline numbers replace the pass rate: **time ratio to a person** and **share of
machines still working after the agents leave**.

### 3. Build bases that run themselves

| Do | Size | Done when |
|---|---|---|
| `build_plan`: a checked list of entities with position, direction and recipe | M | 20 entities placed in one call |
| Coal belt to the boiler | M | The boiler runs 30 minutes untouched |
| Smelting column: ore belt, coal, furnaces, inserters, plate belt | M | 10 minutes with no hand-feeding |
| Routed belts with undergrounds and splitters | M | A belt gets past an obstacle |
| Throughput goals, such as "30 red science per minute for 10 minutes, nothing hand-fed" | S | They replace the count goals of later charters |

### 4. Move strategy into the model

| Do | Size | Done when |
|---|---|---|
| Allow the planner in team play; it writes units to the board every few minutes or on events | M | It beats the fixed charter on time ratio, same seeds |
| Give it a ranked "what limits us now" list from the production window | M | Each plan names the bottleneck it removes |
| Send second attempts and blocked goals to a stronger model | S | Fewer blocked goals at under $1 per agent-hour |
| Pass a short handover and the last failures into each new conversation | S | Fewer repeated failures |

Rough cost, from the measured call sizes and current list prices: Haiku for every step is
$0.15 to $0.20 per agent-hour. Sonnet for every step is about $3 to $4.50. Opus planning once every
3 minutes adds about $0.50 to $1 per team-hour. Use strong models selectively.

If the planner does not beat the charter in a fair comparison, keep the charter and say so.

### 5. Simplify what grew by patches

`runCharter` is one function of about 950 lines with about 37 changing variables and 4
polling loops †. `driver.ts` tripled in two days. Change it in steps, tests green at each:

1. Let tools and routines be cancelled.
2. Give the body one owner: a queue of intents from chat, alarms, the operator and upkeep.
3. Replace the loops with one `step(state, event)` function that returns the next state.
4. Only then let the agent act while the model thinks. That saves at most 12%.

Also split `player.ts` (1,908 lines), and cut the docs from 72,000 words to about 15,000.
The README still says the agent harness is "designed, not built".

## Decisions taken by the owner

| Question | Decision |
|---|---|
| Unlock the blueprint shortcuts as operator setup? | Yes |
| Protect humans from agents? | No. Protection is removed: it prevented working together. Agents behave like human teammates: they cooperate, fix each other's mistakes and help to build or take down |
| Add a fast headless backend? | Not for now |
| Drop the reflex rung? | No, keep it small. Chat classification uses it today, and more uses for Jev may follow |

## What this project teaches

| Lesson | Seen here | Try next |
|---|---|---|
| Find the bottleneck before optimising | Much work went into faster decisions; thinking is 12% of the time | Make a time budget after every session |
| A metric is code and has bugs | A sleeping agent scored 6% idle | Test each metric on a session where you know the answer |
| Agents optimise what you check | Count goals produced counts, not a working factory | Write the goal as the outcome you want, then try to cheat it |
| Test the thing you ship | Solo passed 15 of its last 16; the team froze | Every play mode gets one scored case |
| Saturated tests stop teaching | 8 of 8, and no faster | Retire it to regression and raise the bar |
| Fix the cause, not the trigger | The lab13 goal was loosened, the bug stayed | Reproduce first, and keep the reproduction as a test |
| Memory needs one owner | "Was done" and "is done" were mixed up | Store facts with time and source; derive the rest |
| Self-play is not teamwork | Agents alone do not predict play with people ([Overcooked study](https://arxiv.org/abs/1910.05789)) | Score sessions with a person, even short ones |
| Short, tested know-how beats long | Curated skills helped, focused ones most ([SkillsBench](https://arxiv.org/abs/2602.12670)) | Admit a playbook change only after a measured gain |

A cheap exercise that covers most of this: pull 200 recorded moments where an agent failed
or stalled, replay only that decision with different prompts and models, and grade the
answers. The full model requests are already stored beside the traces. It needs no game,
costs little, and shows which decisions deserve a stronger model.

## Not checked

- Play with a real person. The recorded sessions use a scripted stand-in.
- Streaming, beyond its docs and commit history.
- Why some mid-game goals got slower between suites.
- The published studies were read as summaries, not in full.
