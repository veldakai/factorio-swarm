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

A goal has one record: `{ now, everDone, age }`.

| Kind of goal | Example | Counts as done when |
|---|---|---|
| Milestone | a lab was built, automation researched | `everDone` |
| Condition | the drill feeds a furnace, the boiler has fuel | `now` is done |

One function, `standing(goal)`, applies this table. Nothing else reads the latch.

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

## Blocked goals

Goals are evidence of progress, not gates.

- After 3 failed attempts a goal is blocked, with its reason. The agent does other work.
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
| 2 | One belief record | todo |
| 3 | One model turn, one wait | todo |
| 4 | Pure `decide`, driver reduced to a short loop | todo |
| 5 | Tools and routines can be cancelled ([how](routines.md#stopping-a-call)) | done |
| 6 | Body with an intent queue | todo |
| 7 | Upkeep and filler work while the model thinks | todo |
