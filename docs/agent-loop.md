# Agent loop

How one agent decides what to do next. **Status: target design; being built in steps** (see
[Steps](#steps)). Until step 6 lands, `agent/src/driver.ts` is still one large function.

## The parts

```
chat, board, death, goals, research, fuel
              | events
              v
      decide(state) -> action          pure function, no waiting, no input
              |
   +----------+-----------+
   v                      v
 mind (model turn)     body (intents)  the only holder of the hands
   |  emits intents  ->   |
   +------ results <------+
```

| Part | File | Job |
|---|---|---|
| Beliefs | `agent/src/beliefs.ts` | What the agent holds true about each goal, and how old that is |
| Decide | `agent/src/decide.ts` | From a snapshot to the next action. Pure, so every rule has a unit test |
| Turn | `agent/src/turn.ts` | One model turn: hooks, cost, death, model outage. The only caller of the model |
| Wait | `agent/src/wait.ts` | The only place the agent waits; says what ended the wait |
| Body | `agent/src/body.ts` | Runs one intent at a time; can be interrupted at a safe point |
| Driver | `agent/src/driver.ts` | Snapshot, decide, carry out, record. Short |

## Beliefs

A goal has one record: `{ now, everDone, age }`, written by `evaluate(tick)`, which reads Memory once.

| Kind of goal | Example | Counts as done when |
|---|---|---|
| Milestone | a lab was built, automation researched | `everDone` |
| Condition | the drill feeds a furnace, the boiler has fuel | `now` is done |

One function, `standing(goal)`, applies this table. Nothing outside `beliefs.ts` reads whether a goal
latched. Three rules complete it:

| Rule | Why |
|---|---|
| A goal without a check derives from how its parts stand | A part and its goals can never disagree |
| A teammate's word counts as done with source `told` and its age, and is never written into the record | It can be withdrawn |
| When the stage can move on, a condition that drains (fuel, contents, working) and held once stands | Upkeep carries it into the next stage; the trace and the summary still say what holds now (`report()`) |

The order of work goes by `reached()`, what was done at least once: goals never done come before a
condition that broke.

## Actions

`decide` returns exactly one of these. First match wins.

| Order | Action | When |
|---|---|---|
| 1 | end | killed, budget used up, model gone for good |
| 2 | recover | the character is dead |
| 3 | answer | a person wrote in chat |
| 4 | work | a goal of mine is open and not blocked |
| 5 | look | a goal of mine is unknown and a look can settle it |
| 6 | unblock | a blocked goal is due for another try |
| 7 | help | a teammate asked, or their part can use a hand |
| 8 | advance | the stage is done, or only blocked goals are left |
| 9 | play on | nothing above: improve the base |
| 10 | wait | a named condition will come true by itself soon |

## Turns and waits

Every model turn, whatever it is for, goes through `modelTurn` (`turn.ts`) and ends in one word. Each
word means the same for every kind of turn:

| Result | Then |
|---|---|
| `done`, `claim` | checks are read again; a claim is recorded next to them |
| `capped`, `tool_timeout` | a failed attempt like any other. With `--stay` a refusal is one too, after a wait of 30 s that a chat line ends |
| `died`, `lost`, `model_down` | no attempt; the respawn or the wait is already over |
| `budget`, `stopped` | the run ends |
| `killed` | the run is over already |

With `--stay` these are waited out (unit-tested on a simulated clock, not yet seen live). Upkeep
goes on in all three waits:

| Cause | Wait | Chat |
|---|---|---|
| no answer, or a model error after the first step of the process | 30, 60, then 120 s; the run ends after 15 minutes of it | one line at the start; a new chat line ends the wait |
| hourly budget spent | 120 s, again and again until it is back | one line at the start; a chat line is kept and answered when the budget is back |
| refusal | 30 s, then a failed attempt | no line; a chat line ends the wait |

"My AI answers again, back to work." is said when a turn succeeds after the first two. A model error at
the first step of the process (a bad key, for example) ends the run at once.

Every pause goes through `waitFor` (`wait.ts`). It looks every 5 s, lets the upkeep work, and says what
ended it: `killed`, `chat`, `board`, `world` (a goal reads otherwise, something runs low), `due` or `time`
(30 s at most, but for the model back-off). A cause that is there before the wait may end it at once
3 times in a row; the next wait stands for 5 s, so no rule can make the agent spin.

`agent/test/unit/driver-sim.test.ts` plays random charters on a simulated clock and checks this: no
spin, every goal tried, chat answered in the next turn, no waiting beside open work.
`DRIVER_SIM_RUNS=50` searches longer.

## Blocked goals

Goals are evidence of progress, not gates.

- After 3 failed attempts a goal is blocked, with its reason. The agent does other work.
- With `--stay`, a goal that only needs research that is running or queued is set aside without a
  model call and without a chat line, also from a teammate, and comes back the same way. Its unit
  reads failed on the board meanwhile, with the reason. It becomes no open duty, so it holds the
  stage.
- Research counts as running only while it progresses. When two looks 2 game minutes apart show
  the same progress, the goal is worked instead: the job is to supply the labs, and the line
  names the packs of that research of which the production window shows none made in the last
  minute. The window is opened for it at most once in 2 game minutes; without a look, or with
  every pack being made, the line says the missing pack is not known. Kept for this process
  only. Unit tested only.
- It is tried again when something relevant changed, or after 2, 5, then every 10 game
  minutes. It is never given up for good.
- The unblock turn shows the exact failing check, the entities involved and the last
  failures, and allows any fix.
- After 5 game minutes a blocked goal no longer holds the stage. It moves on as an open
  duty of the next stage.

## Intents

The body runs intents from a queue. A higher one interrupts a lower one at the next safe
point: no key held, no window open, nothing on the cursor.

| Priority | Source |
|---|---|
| 1 | staying alive |
| 2 | a person's request |
| 3 | the model's tool call |
| 4 | upkeep (fuel) |
| 5 | filler while waiting or thinking |

Before an intent starts, the body checks what the intent expects to be true. If the world
moved on, the model is told so instead of the hands doing something stale.

## Steps

Each step lands by itself with all tests green.

| # | Step | State |
|---|---|---|
| 1 | Fix the stand-still; blocked goals no longer hold a stage | done |
| 2 | One belief record | done |
| 3 | One model turn, one wait | done |
| 4 | Pure `decide`, driver reduced to a short loop | todo |
| 5 | Tools and routines can be cancelled ([how](routines.md#stopping-a-call)) | done |
| 6 | Body with an intent queue | todo |
| 7 | Upkeep and filler work while the model thinks | todo |
