# Agent runtime

The loop that lets a Claude model play one task through the rig's motor primitives and
senses, with a spend cap and a trace of everything. Status: unit-tested with a fake model
and a fake player; the request is accepted by the real API (see Real API check); a real
model has not yet driven the game.

## Run it

```
swarm agent run a1 --goal "mine 10 iron ore" [--model ID] [--cap DOLLARS_PER_HOUR] [--max-steps N] [--playbook NAME]...
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--model` | `claude-sonnet-5-5` | Operator rung model (price table in `agent/src/budget.ts`) |
| `--cap` | 1 | Spend cap, dollars per rolling hour, per agent. The spend is kept in `runtime/agents/AGENT/spend.json`, so the cap holds across restarts |
| `--max-steps` | 50 | Model calls before the task stops |
| `--playbook` | none | Load playbook `NAME`. Repeatable. A charter stage with its own list overrides it. See Playbooks |
| `--billing` | `subscription` | `subscription`: calls through the `claude` program and its login. `api`: the Messages API on API credits. See [below](#claude-through-the-subscription) |
| `--max-share` | 50 | No calls while this percentage of a window of the plan is used ([play.md](play.md#billing-and-plan-limits)) |

It needs the agent's client running (`swarm status`) and a Claude login: your
subscription (`claude auth login`), or with `--billing api` `ANTHROPIC_API_KEY` or `ant auth login`. Without usable credentials it prints one line
and exits 1 (the model is built first; if the SDK can only tell on its first request, the bridge is closed and the trace file removed). A first request the API rejects (`bad_request`) stops the same way with one line quoting the API message; nothing is run and no cost is booked. One run per agent: `runtime/agents/AGENT/run.lock` holds the pid; a second run is refused at once, and a lock whose process is dead is taken over. The task also stops after 30 minutes of wall clock. It prints the outcome, cost
and the trace file path.

## Charter runs

`swarm agent run a1 --charter burner-city` runs a whole charter (see [goals.md](goals.md)) instead of one task. Status: unit-tested with a scripted model; not run against the real API or a live game.
`--goal` and `--charter` together are an error. The other options and the one-run-per-agent lock work as above.

```
evaluate charter from Memory -> all done? finish -> else next goal -> one task -> evaluate again
```

| Rule | Behaviour |
| --- | --- |
| Goal text | Charter text and profile, the goal title, how it is checked in plain words, the current verdict, and the look that would settle it when the verdict is unknown |
| Fresh task | Each task starts a new conversation. Memory carries over: the prompt lists what the agent built and looked at (at most 12, stale and nearest first), an unknown goal names the positions to look at, and one line, `last attempt reported: ...` (the last final text for that goal, 400 characters), is added |
| Latch | A goal that was once done stays done for the run; the driver records a `goal_done` event with tick and id |
| Stuck | The same goal handed out three times without becoming done ends the run as `stuck`, with the last report. With `--stay` the goal is set aside instead: see [Blocked goals](#blocked-goals) |
| Capped | A task that uses all its `--max-steps` is an attempt like any other (the next one is told so), not an error. With `--stay` so is a task that ran out of time (`task_limit`) or whose tool did (`tool_timeout`) |
| Claim | A task that ends with `finish_task` is a claim, `done`, `blocked` or `goes_on` (not finished, nothing stops it) with a reason. It is recorded next to what the checks say right after the task. A false `done` is told so in the next attempt; `blocked` is one attempt too (shown to the next one), and the attempt limit ends the run as `blocked` |
| Looks inside a task | After every `look_*` tool the driver evaluates the charter and latches what is done (`afterTool` hook of the loop); when the task's goal turns done the task ends there (no claim) |
| Final check | When no goal is left, a coded sequence (refuel round, production look, evaluate) re-reads the goals whose check is only true now (fuel, working, drop target, chest contents, spent drills); only what is still open goes to the model, in at most two `final-check` tasks, the sequence running after each |
| Refused claim | A `blocked` claim that says an entity is missing while Memory holds it is not a verdict: it is refused with the list of what was built, as one attempt |
| Kill | SIGINT or SIGTERM: one last `evaluate` span, outcome `stopped (interrupted)`, exit 130 or 143. Then the client is put in the neutral state (below), within 6 s |
| Stopped | A stopped task ends the run with its [stop cause](#outcome), whatever the turn was for, apart from the step cap and, with `--stay`, the two limits above, a refusal, a spent budget, `model_down` and a `model_error` after the first step of the process (waited out, see [agent-loop.md](agent-loop.md#turns-and-waits)). A model that gives no answer for 15 minutes still ends it. The 30 minute limit applies per task and does not count while the process is paused |

### Blocked goals

With `--stay` a goal that cannot be done neither holds the stage nor hides other goals. Status:
unit-tested on a simulated clock; not yet confirmed in a live game.

| Step | Behaviour |
| --- | --- |
| Blocked | After 3 failed attempts, or in a team after one `blocked` claim, a goal is out for this round. The agent works the other open goals of the unit |
| Set aside | When no goal of the unit is left to try, the unit is failed on the board with every goal of it that does not hold and why, and its area claims go back. Alone, each goal is set aside by itself. Span `team_park` |
| Go on | Every other open unit or goal comes first |
| Try again | When nothing else is open, the goal that has waited longest of those due, one unit at a time: 2, 5, then every 10 game minutes after its last failure, or after a quarter of that when the research or the other units done on the board changed, or the bag holds an item that was in it at none of the goal's earlier failures. A bag that rotates, a message, or a look that got old, is no change. It is never given up, only rested (next line). Span `team_retry` with `swarm.retry_reason` |
| Rest | Only a goal about [making an item](goals.md#any-planet), and only once the team has looked at another planet; every other goal keeps the clock above. Two `blocked` claims in a row that lack the same thing (`sameReason`: machines and places are no cause, and in doubt two reasons differ; at most 3 game hours apart): no agent on Nauvis is given it for 3 game hours. A technology the reason names ends the rest when it is researched. After the rest one more such claim rests it again. Another reason counts anew, an edited check is another goal. Kept on the board, so it outlives a restart (`agent/src/planets.ts`) |
| Attempts | One per goal for a retry by the clock, 3 after a change or after a chat turn that did more than answer |
| Prompt of a retry | The failing check as it reads now, the entities it names with their places, the last three failures, and that any sensible fix is allowed |
| Reason | The one of the agent that failed the unit: a teammate reads it from the board and uses it in its own stuck line, retry prompt and duty |
| Teammate | One that tries the blocked unit again counts as this round's try: the clock of the other starts anew, and it plays on instead of helping |
| Nothing due | One line in chat and on the board per blocked unit, then free-play turns that name the blocked goals. A wait in between is a `stuck_wait` span with `swarm.wait_reason` |
| Stage | In a charter with a `next`, a goal blocked for 5 game minutes no longer holds the stage. Once only such goals are left the run ends `partial` with `advance`, and they go on as open duties: every goal, free-play, wait and help prompt of the next stage lists them with the check as it reads now, until they hold |

Measured on the simulated clock, 30 s per turn, one goal that never holds: 9 goal turns in the
first hour alone (18 model calls with the free-play turns); two agents make 17 calls each.
But for the rests, the memory of what is blocked lives in the process: after a restart a failed unit is met again on
the board and its clock starts anew. Duties are kept in the saved Memory.

**After the charter is done (stay mode; working, unit-tested, not yet seen live).** Every goal holds: the driver says one line in chat (the first-named agent only, once per game: the flag is in the saved latch state, so a restart in the same game does not repeat it), then runs free-play turns with the same object the idle turns use (`FreePlay` in `agent/src/team.ts`): at most one per 90 s, none after 5 in a row that moved or placed nothing until a chat line, a teammate's new request, a unit done, or an upkeep warning (a teammate that takes, fails or retries a unit is no news); after that stop, one slow turn every 10 minutes (`FREE_PLAY_SLOW_MS`) even when nothing changed. A model turn that stopped or failed does not count as a turn without effect: it waits with the model-outage back-off (30 s, 60 s, 120 s). A chat line that comes in cuts that wait short; one nobody could answer yet does so once per outage. The agent stays within about 100 tiles of the base's machines. The hourly cap per agent is checked in the loop before each model step; the session cap is enforced by the play supervisor (`rig/src/play-run.ts`), which stops the agents. The prompt (`afterDonePrompt`) states that every goal is done and gives what stands, the last low line, the research, the board and the rules for what a human or teammate built. A final goal that stops holding is worked as before and gives the turns back. Spans: `free_play` (`swarm.free_play_state` idle or after_done, `swarm.free_play_changed`, `swarm.free_play_streak`), `stand_by` (the model call), `team_takeover` (a unit taken from an absent teammate), `team_help` with its job (`swarm.team_help_job`). Without `--stay` the run ends complete as before. Without `--team` there is no board: only chat, upkeep and a goal change reset the turns.

**Waiting is not standing (stay mode with a team; unit-tested with fakes, not yet seen live).** A team agent whose unit only needs time (for a shared unit: its own goals hold and the board waits for the other agents to say done) used to poll every 5 s and nothing else. Now, once the wait has lasted 30 s: first a teammate's open request on the board (once per board change), then free-play turns of state `waiting` from the same `FreePlay` object (one per 90 s, none after 5 in a row without effect, one slow turn every 10 min after that). The prompt names the unit and what is open, carries recent board lines of teammates, says to stay within about 100 tiles of the base (the sentence of the after-done prompt) and to come back within a few minutes. Help and wait turns use one board signature, so alternating between them does not give the turns back. A teammate with no board activity for 3 minutes (`isAbsent`, the takeover's rule) does not count toward the agents a shared unit waits for: the one who said done re-asks the board every poll and the unit completes; a returning teammate whose own check of the unit fails reopens it as for any done unit. Humans never say done and never count. The goals are evaluated again every 5 s during the wait (from memory, no model call) and after each turn; a `team_wait` span covers one wait from start to end (at most 30 s) and says what ended it (`swarm.wait_woke`). Teammates' game chat does not reach the prompt (only their board messages and requests do). Worst case: the free-play cadence, 40 turns an hour while turns have effect, 6 an hour after the stop plus a request turn per board change. No `--stay` (evaluation): unchanged, the wait ends the run after 10 minutes.

**First job.** A `NOW name:` line a human posts on the board stands in every goal prompt and in the final check's, until the agent reports it ([team.md](team.md)). In stay mode a new one also ends a stand at once and gets a turn, without waiting for the next free-play turn (unit-tested only).

**Stages (stay mode; unit-tested with fakes, not yet seen live).** When the charter has a `next` ([goals.md](goals.md#stages)) and its final check holds (or only goals blocked for 5 minutes are left), `runCharter` ends with outcome `complete` (or `partial`) and `advance` set instead of the stand-by, and `agent/src/run.ts` runs the next charter in the same process with a new team and the stage's playbooks. `runtime/agents/NAME/stage.json` (stage, of, charter) feeds `swarm play status`; the resume file's latch names the charter, so a restart resumes in that stage.

**A teammate's finished unit is known by word (working, unit-tested, not yet seen live).** What a teammate reports on the board is legitimate knowledge; it is not a look.

| Part | Behaviour |
| --- | --- |
| Report | A unit finished by an agent (not a shared one) carries who, when and the entities of its goals with x, y (from its own placements and looks, at most 12: entities named in the unit's goals first, one per name before repeats, belts, pipes and poles last) on the board task |
| Verdict | For a unit another agent finished, every goal reads `done` with the reason `told by NAME 4 min ago`. It never latches, is not open work (outline `[x] … (told by …)`), no turn is spent on it and no `goal_done` event is made. The evaluate span adds `swarm.verdict_source.ID` = `told`, `swarm.told_by.ID` and `swarm.told_age_s.ID`; `swarm.verdict.ID` stays `done`, so a scorer counts told verdicts apart by the source attribute |
| Places | Kept as memory facts of kind `told` and shown apart from looks: `pax says (power, 4 min ago): boiler at 12, 40`. No goal check reads them; they are never a look |
| Own look wins | A look of this agent taken after the report at the reported place of an entity of a told goal (within 1 tile; or a look around over that place that does not show it; a machine of the same name elsewhere does not count), whose own check reads `not_done` withdraws the word for the whole unit: the unit is re-opened on the board with the reason (a `team_reopen` span, `swarm.team_contradicted`), once per unit and process, and this agent works it |
| Withdrawn by the teller | The word also stops counting when the teller's own fresh final verdict (10 minutes) of that unit says it does not hold; the other agent's completion then waits for it. The teller also takes its report back at any time: when its own evaluation of a unit it finished reads `not_done` (not `unknown`), the unit is re-opened on the board with the reason (a `team_reopen` span, `swarm.team_withdrawn`), once per unit per 5 minutes, at most 20 times a run |
| Old word at completion | A told unit with a sustained, working, fuel or contents goal whose word is older than 10 minutes and has no fresh verdict makes completion wait and puts one line on the board asking the teller for a fresh verdict. When the teller has done nothing on the board for 5 minutes (the board keeps each agent's last activity), the word is dropped and the unit is re-opened with the reported places in the reason: this agent takes it and looks itself (a normal unit turn, not a special one-shot look). Units of placed things only are never asked |
| Scores | `swarm trace RUN goals` shows `done (told by NAME)`; the milestone result has `toldDone`, the count of leaf goals the last evaluation read by word, beside the unchanged counts (a told `done` still counts as done against server truth) |
| Completion | Unchanged core: a team run is complete when this agent's own final checks (the goals of units it held) hold and every owner of a shared unit has a fresh `done` verdict. A teammate's finished unit is not looked at again by the final check; it counts by word. Each agent posts a fresh final verdict for every unit it held, not only shared ones |

The CLI prints the outcome line (`complete`, `partial`, `stuck`, `blocked` or `stopped (reason)`), one line per finished stage with its outcome (`stage 1 of 2: NAME partial after 900 s`), one line per goal with state and reason, one per claim, tasks, steps and cost, the trace path, and `summary outcome=… goals=DONE/TOTAL steps=N cost=USD seconds=S` for scripts. Exit code 1 for `stuck`, `blocked` and any `stopped` except the step cap (`capped`), 0 otherwise. The complete line counts the goals the tree lists (`all 6 goals done (5 tasks, 1 milestones)`), later goals apart. Code: `agent/src/driver.ts`.
**Labs do not stand still** (`agent/src/research-duty.ts`; unit-tested, the whole duty not yet seen live with a
model). Each task's prompt ends with a state line: `Research: automation-2 40%, 2 queued behind it.` or
`Research: LABS IDLE`. Current research and percent are what the top right of the screen shows; the queue is
what this agent saw at its last look at the technology screen (left out of the line when not known). When
nothing is researched, or nothing is queued behind the current one, one agent (a board claim of its own, which
fuel rounds leave alone) opens the technology screen and the production window and gets a job: queue up to 4 of
the technologies startable with the science packs to be had (made now, or 50 and more in known chests and labs on any planet). Technologies finished by an action are always
named with what they need. The job comes between model steps, or as a turn of its own in stay mode; again
after 90 s if still open. The job and `start_research` go by one rule for which science packs can be had: made or
used in the last 10 minutes or the last hour (production window) or seen so earlier in this game, or held by a
lab whose window the agent or a teammate saw in the last 30 minutes (`open_entity`, `read_opened`, a transfer; a
hover does not show it, nor erase what the window showed; a later window that shows the lab empty does), or lying 50 or
more together in those labs and the chests anyone of the team looked into, on any planet and however long ago (a later
look at the same chest replaces it). `start_research` also counts, on the planet with the labs (Nauvis), the
chests the team saw there and, for an agent standing there, the robot networks (the landing pad is in one; it
opens the map for this): 50 or more, or for an agent elsewhere 600 or more, which the answer says. A technology
is queued but never put ahead of the running research, and `notes` says why, when a pack is in no lab seen and
no chest that feeds the labs asks for it (the note names those chests and the `chest_request` call), or when no
lab was looked at lately and only this stock by the labs shows the pack (one already known by the rule
above is never held back, and while no pack at all is known so, nothing is refused). A chest feeds the labs when an inserter was
seen taking from it (so a chain of labs counts) or it stands within 32 tiles of a lab looked at; when neither is
known, any chest asking for science packs. Packs made
on a space platform are not read from its production window: they count once seen in a lab. `start_research` refuses a technology for which a pack is missing anywhere on the way, and names it. Of a way
that does not fit the queue of 7 the first steps are queued; only with `first` are the last entries removed.
When nothing can be started, the whole team waits 5 minutes.

**The first technology is changed without a model** (`agent/src/research-order.ts`; unit-tested, seen live in a lab of
4 labs with a scripted model, not yet with four agents). Between two steps of any agent, one for the team, with
the clicks and drags of `start_research`; never in a fight, with a window open or an item in hand, or with an attack alert within 100 tiles of
the agent.

| Case | What happens |
| --- | --- |
| The labs do less than half of their work for 30 s (progress on the screen; without a lab looked at: none). After a restart the size of the research is what a teammate's look noted | Goes first: an available technology whose packs lie in labs, on belts and in chests seen, stand in store on Nauvis (the team's material reading, under 15 minutes old), or are made. An ordered one before the others, then one at least half done, then queued ones, then ones nobody queued; an endless one after the rest of its kind; of equals the one that keeps most labs at work. The one that waits stands second and keeps its progress |
| The queue is full | One in it that can run goes first. When none can, the last entry goes out for another, but never one that is ordered or waits, nor what these need; with only such ones nothing is changed |
| The packs of the one that waits, or of an ordered one, suffice | It goes first again: each pack is made at three quarters of the labs' use, or lasts 5 minutes with what lies about. Looked at every 3 minutes |
| Put first with the mouse or for an order | It stays while the labs work; only a later order goes ahead of it. When the labs stand still another runs, and it comes back |
| One the duty put in only to fill in (endless, or not queued before) | A queued one goes ahead of it as soon as its packs suffice, whatever way the filler came to be first. The queue is read again every 6 minutes. Put first by a human or with `first`, it stays |
| Packs that spoil (agricultural) lie in Nauvis's robot networks (over 20) or in a lab | The first queued technology that needs them and has its other packs (in a lab, over 20 in store, or made) is first, and no stand-in or comes-back replaces it while they are there. Looked at once a minute (the map opens, no model call); a refused look is tried at the next turn, a look that opened a screen and failed only a minute later. Held and hardly moving: with 20 or less in the networks the hold ends (what labs hold are leftovers, until more land); with more there, the team is told which other pack the labs lack, at most every 20 minutes. Not looked at while the agent has the map view open. Unit-tested, not yet seen live |
| Between two changes | At least 3 minutes, for the team, also after a restart (`research.json` beside the board); the rule for packs that spoil does not wait |
| Ordered | What the newest open order or plan of a human that names technologies wants ("pause X", "instead of X", "X can wait" do not count), or what an agent put first with `first` for an order that asks for research in words. It ends when the order is closed, a later one names another, or it is researched. `first` of any other agent goes behind it |
| Nobody has opened a lab | A technology without one of the current one's packs is tried. Each of its packs must lie somewhere seen or be made |
| Which pack is short | The one the fewest labs seen inside hold; without that, the one with the least lying about and made |
| Nothing can run | No change. One line on the board, at most every 20 minutes: the technology that stands, the pack it is missing and the machine known to make it. With no lab seen inside and several of its packs nowhere, all of these are named; with none nowhere, the scarcest |
| The labs stand, the duty moved nothing, the first one needs a pack the labs' robot network holds none of, and a later queued one has all of its packs there | One agent gets the job: "queue head X lacks pack P (0 in store); Y and Z can run: put them first". Again only when this changes, or it comes back after 20 minutes unseen. None within 3 minutes of a switch; a pack a lab holds is not missing. Unit-tested only |
| The labs seen last had no power, or the hands failed | Nothing is changed; after a failure the model gets the job |

`start_research` says in `note` which packs the technology lacks and what runs meanwhile. Trace: a
`research_put_first` span with the name, what it replaced, and why; a look for packs that spoil that came
to nothing leaves a `research_arrived_missed` span with the step and, when the screen was not free, the reason.

**A research goal** narrows the job. A plan or order of a human on the board with `research goal NAME`
(for example `research goal rocket-silo`, also with "is", "to", a colon or quotes; the newest wins) makes the job offer only what is on the way to
it and itself, in order, until it is researched. A goal given in an order (`NOW ...`) stays after the order
is closed or removed; an unknown name is answered in chat once. The job selects the goal on the technology screen and
reads its tree. Unit-tested and the tree read live; not yet seen with a model.

**Fuel rounds are shared (team; unit-tested, not yet seen live).** Before an upkeep round an agent claims its machines on the board for the round's time plus 30 s, and a teammate leaves those out of its own. Afterwards it notes what each holds; a teammate reckons the fuel from that when it is newer than its own look, never for a goal check. The final supply still visits all. Without a board, or when it fails, each agent walks its own round.

**Which walks are made (unit-tested, not yet seen live).**

| Case | Upkeep does |
| --- | --- |
| A hand-fed furnace, or a burner drill last seen mining something other than coal, more than 60 tiles away | Leaves it until the agent is near; one line, at most once per 10 minutes, says which wait and where. An `idle` step would walk there too, but no caller passes it yet |
| A coal drill, a burner drill with no mining target in its last look, or a boiler | Walks, at any distance (the coded trip's limits still hold, except in the row below) |
| A boiler with under 3 minutes of fuel (starved plant, unit-tested, not seen live) | One agent is chosen: the trip limits do not apply to it, but the power duty still never walks more than 150 tiles to a boiler (it tells instead, [routines](routines.md), "Too far"). The nearest to the boiler on that surface that is alive and not in a fight. One with an open order is taken only when all that could go have one, one in a laser_strike only when it is the only one alive there. The others leave it to that one; within their own limits they go as before. Nests and attacks count as ever. One that refuses (nest, not reached) is passed over for 3 minutes, one that does not ask for a minute, one under whom the plant is still not fed after 5 minutes for 15. That one hears the ask at most once in 10 minutes, also when a teammate posted it. It takes at least 15 coal per starved boiler within 150 tiles, as far as chests and bag go. The line and the board ask for at least 15 coal, or 5 solid-fuel, per starved boiler. A boiler last seen empty, with no coal in the bag or a known chest but another fuel known, is asked about from where the agent stands (not one a belt feeds). After a visit that found no fuel known anywhere nobody is sent for 10 minutes unless one has coal. When a boiler seen empty is seen with fuel again, whoever filled it, the board hears once an hour that the plant needs a belt, not when a belt with fuel on it feeds that boiler (`agent/src/upkeep.ts`) |
| A teammate picked the machine up or mined it, its own or anyone's | Forgets it (team board); a later placement or look at that spot counts again |
| The round arrives and nothing is there | Forgets it at once, with no retry |
| The final supply and watch rounds | Unchanged: any distance |

Trace: a `stage_change` span (`swarm.stage_from`, `swarm.stage_to`, `swarm.stage_seconds`) marks a move to the next charter of a chain. A `charter` span (`swarm.charter`, `swarm.charter_version`, outcome, tasks, steps, `swarm.capped_tasks`, cost, `swarm.goal.ID` = `status: reason`, `swarm.claim.ID` = claim and check) is the parent of the `task` spans and of one `claim` span per claim (`swarm.claim_status`, `swarm.claim_reason`, `swarm.check_status`, `swarm.check_reason`). An `evaluate` span before each task, after each task and after the final sequence (a `final_sequence` span with the refuel result) carries the same per-goal results and `swarm.goals_done`, so progress can be plotted over time. Every evaluate span also has `swarm.verdict.ID` (fresh verdict, never the latch); the one after the final sequence has `swarm.final` true and shows fresh verdicts in `swarm.goal.ID` too, as does the charter span ([goals.md](goals.md)).

## Outcome

| Outcome | Meaning |
| --- | --- |
| `done` | The model gave a final answer, or called `finish_task` (then `claim` holds status, reason and `waits_for` when one was named, and `problem` is true for `blocked`). `problem` is also true for a text answer that is a structured `PROBLEM` report (tried / saw / need) |
| `stopped: budget` | Spend cap reached; the reason says when it can continue. Never continues silently |
| `stopped: max_steps` | Step limit reached. Recorded on the span as `swarm.outcome` = `capped` with no error status; `swarm agent run` prints `capped (max_steps)` and exits 0 |
| `stopped: task_limit` | The task used up its time |
| `stopped: tool_timeout` | One tool call over its limit (a tool cannot be cancelled, so the task stops) |
| `stopped: refusal` | The model declined; the category is in the detail |
| `stopped: model_down` | The model gave no usable answer: overload, network, a call over its limit, an unexpected stop reason. May pass by itself |
| `stopped: model_error` | An API error no wait cures: bad key, billing, bad request |
| `stopped: interrupted` | A signal, or without `--stay` a death with no respawn |

Whenever a task stops, the loop asks the hands to release every held key and button (`Player.releaseAll`, 3 s limit). A stopped outcome keeps its `messages`; pass them as `resume` to `runTask` to continue.

## Neutral state (start and stop)

The game client must be in the plain game view with nothing in hand, or the next run cannot act. `neutralState` (`rig/src/player.ts`) does what a player would: releases keys and buttons, closes the map (map key), closes a window (Escape), puts the cursor item away (Q). What is open is read by senses; closing is real input. The research screen and the game menu have no window type, so the widget tree is read too, and Escape is pressed only while one of them is seen. Working, seen live on a background client.

| When | What happens |
|---|---|
| Start | `Player.ready` finds the map, a window or a cursor item open and closes it, up to 3 tries, and settles once more after the character exists (a research screen left by a stopped tool shows only in the widget tree); then it fails with `still open: the map (chart_zoomed_in) after 3 tries to close it`. This covers a client left open by a human or by an earlier process. |
| Stop (SIGINT, SIGTERM) | The signal sets a latch on the Player (`halt`): the abandoned tool's next input fails with `halted`, only neutral's own input passes. After the loop abandons its tool, the run calls `neutralState` for at most 6 s (the process exits after 20 s, the supervisor waits 30 s). A tool abandoned mid `look_map` never reaches its own cleanup; this does. Seen live: map open mid-pan, run ended 0.4 s after the signal, view `game`, no key held. |

Aboard a space platform the platform's view is the only one the game has. It counts as the plain view there: nothing is closed.

Not covered: a focused chat box (no sense reports it), a dead character (the state cannot be read: the stop only warns `stop: still open: unreadable`).

## How it works

```
runTask: budget check -> model call -> tool calls, one after another -> one user message -> repeat
```

| File | Role |
| --- | --- |
| `agent/src/loop.ts` | `runTask`, the loop and its outcome |
| `agent/src/model.ts` | `Model` interface; `AnthropicModel` (Messages API, prompt caching on tools and system, adaptive thinking, refusal fallback); `ScriptedModel` for tests |
| `agent/src/billing.ts` | Builds the models, reflexes and planner for `--billing`; the only place that chooses |
| `agent/src/claude-cli.ts`, `agent/src/game-mcp.ts` | `ClaudeCliModel`: the `claude` program as a `Model`, and the tool server it calls |
| `rig/src/claude-login.ts`, `rig/src/plan-limit.ts` | Login check, environment and account file of the program; the plan's limits |
| `agent/src/tools.ts` | Tool registry and the first tool set; handlers take `Hands`: the Player primitives plus `looks` (built in `run.ts`) |
| `agent/src/budget.ts` | Price table, cost from usage (cache read and write included), rolling cap |
| `agent/src/trace.ts` | `Tracer` interface and the file writer |
| `agent/src/prompt.ts` | The operator system prompt |

To add a tool, write a `Tool` (name, description for the model, strict schema, handler) and
add it in `defaultTools()`. Schemas use only `type`, `description`, `enum`, `items`, `required` and
`additionalProperties: false` (the strict-tool subset; a unit test walks every schema). Numeric bounds go through
`bounded()`: stated in the description, enforced by `validateInput`. Tools are sent without `strict: true`, because the
API allows 20 strict tools per request and there are 23; our own validation covers it. A handler returns the primitive's `{ok, ...}`; `{ok: false}` goes
to the model as an error result with the reason. Tools bound their own output (`look_around`: nearest `limit`, counts by name for everything seen, how many were left out; inventory summed by item). A result over 12000 characters is replaced by a valid JSON error telling the model to narrow the query.

Tools (look, then know: facts come from look tools, each paired with the gesture a human
would make, remembered with an age; changing tools mark the affected memory stale).

**Goal checks and age.** Goals read looks by what the thing can do, not by the window of the look kind: see "How long a look is good for a goal" in [agents.md](agents.md).

**Attack notice.** A charter run reads this player's attack alerts (at most every 3 s, only
between steps). A new one (30 s) puts one line, `ATTACK at x, y: ...`, into the next prompt,
once per attack (40 tiles, 60 s; a building destroyed later, or a new pick or call of the board,
is told again), and ends a wait. It costs no model call of its own, except a
turn for an agent that was standing by. Not tried in a game.

With a board and teammates, the board decides who is called. Turrets that hold need nobody. Else one
agent answers (kept for 3 minutes per place of 40 tiles): the nearest living one with ammunition in
its gun, by what agents write there, a tie going by name. With nobody armed none is called (an agent
alone still is). Those not called get one line naming who
answers. The rule was replayed over recorded attacks ([team.md](team.md#turrets-that-need-nobody));
it is unit tested, not tried in a game.

Two things narrow the choice in this table. An order can name the areas in which alarms call its
agent ([team.md](team.md#orders-that-name-where-alarms-count)). And when the owner has switched
zones on, each agent of a wide base answers its own area first
([team.md](team.md#zones-on-a-wide-base)); they are off by default.

| What is known | Who goes |
|---|---|
| A lone turret: known to the team, no turret within 25 tiles and nothing else of ours within 45 | Nobody; one line to the team writes it off, not repeated for the place within 10 minutes |
| Nothing that works within 25 tiles of the place or of any hit, nor within 45 of a turret there (only turrets, walls, belts, small poles, empty chests, furnaces not seen working for 30 minutes), and no human order | Nobody; one line per place; lost defences with nothing working within 25 tiles of them are not listed or rebuilt. A later hit on or beside something that works calls the nearest at once |
| An outpost: something works there, under 8 such things and no power, lab or silo | As below, with at most one helper unless a character is hit, the answerer died or someone asked for help |
| 8 or more working turrets, lasers with power included, reach the place, and they do not fall faster than 2 or a quarter in 2 minutes ([team.md](team.md#a-place-held-by-turrets)) | Nobody, also while the odd turret falls. One line: held by N turrets |
| Fewer turrets hold it: nothing has fallen, no turret there is seen under half health or empty, at most one turret or half of those that reach the place (never more than 4) is hit, and a loaded turret stands within 18 tiles of everything hit | Nobody. The nearest agent looks at the place once on the map between two steps. Magazines are the turret duty's work, nobody is sent for them |
| Harm the turrets do not stop: more than one turret and more than half of them, or more than 4, are hit; a turret there is under half health or empty; no loaded turret in reach; more enemies than 15 small biters' worth for each loaded turret; worms or nests that shoot from out of reach; damage for 60 s, pauses under 2 minutes counted | The nearest agent that can be sent, at once, if it is within 200 tiles |
| A turret or a building with a purpose fell | The nearest free agent that can be sent, at once, from any distance; not over 200 tiles where turrets and robots deal with it ([team.md](team.md#who-goes-to-an-attack)). An order's alarm areas still keep its agent out |
| A belt, pole, wall or pipe fell | The same, within 200 tiles |
| Nobody who can be sent is near enough | Nobody. From any distance only when a turret or building fell, a character is hit, the answerer died or was sent back, somebody asked for help, or a human order names the place |
| Attacks with pauses under 2 minutes | One attack: where loaded turrets reach what is hit, nobody is called a second time unless something falls or a turret is weak |
| The answerer died, or wrote "help" or "backup" on the board | One more, the nearest free one, busy or far; again one more when that one asks |
| Damage still comes 30 s after the first agent got there | A second one, if it is within 150 tiles and not busy |
| The first did not get there in time | A second one, not busy, by the rules for the first |
| More than 40 enemies seen | Two at once |

**Who can be sent.** Nobody under half health, without a gun, with fewer than 20 magazines, or within
60 s after it came back from death. A way of over 150 tiles is walked only when no group of 5 or more
enemies was seen in the last 2 minutes within 60 tiles of the straight line, or when loaded turrets
of the team cover that part of it. While somebody of the team wears armour, one without it or under
95 % health is not called over 200 tiles, except as the defender of a core place. Who is called
already stays called. When nobody can be sent, the line says so.

**After it.** The answerer does one round there when the attack is over (rebuild what fell, repair,
magazines into the turrets) and goes back to its order; an agent alone in the game is told the same.
Nobody stays.

| Case | The round |
| --- | --- |
| The answerer, within 200 tiles of the place | It does it, also when the attack is over before it gets there and something was destroyed there; with nothing destroyed it turns back |
| The answerer, farther, at a place nobody mends | It does it |
| The answerer, farther, where turrets and robots deal with the place | No round |
| Nobody called is left for it (dead, sent back, nobody was fit) | One agent within 200 tiles: one that was sent back, else the nearest, also with few magazines |
| Without a gun, in another fight, called to another attack that goes on, in a tool that is not cut, holding an open `NOW` order | No round |
| After a death | Nobody is told for 60 s, or until a look shows the place quiet |

"Turrets and robots deal with it" is defined in [team.md](team.md#who-goes-to-an-attack). Without a
round, what fell is left to the [rebuild job](team.md#rebuilding-after-an-attack): losses within 150
tiles of the machines the reading agent knows, for 60 minutes. An answerer that died is sent again
only under the rule above for who can be sent.

**A look before the walk.** An agent called over 60 tiles away looks at the place on the map before
it goes and every 10 s of the walk (`rig/src/attack-look.ts`, inside the `fight` tool), but not
within 5 s of a hit there: the look could not spare the walk. It does not go
on when the map shows no enemy there and nothing was hit for 5 s, or when nothing fell and the
turrets shown there can beat what comes. Ground out of sight says nothing: then it goes. A gun turret
shows no ground on the map, so a place without radar or a player is always out of sight.

**The work that was cut.** A call to an attack ends the running tool, and no code makes that call
again: it may ask to be confirmed. After the fight the model reads one line: which call was cut, what
the tool said of how far it came, and that the same call goes on with it (`GOES_ON` in
`agent/src/loop.ts`: walks, looks, waits and the building tools that go on where they stopped). For other
tools it says that part may be done: look first. A call that had ended ok is not named.

Wherever one agent is picked (first, second), one without an order within 200 tiles goes before one
with an order. Destroyed turrets are also rebuilt by the rebuild job (see [team.md](team.md)).

A call for a place over 60 tiles off lets `place`, `take_from`, `insert_into`, `craft`, `rotate`
and `build_ghosts` end first (at most 10 s). On a call to fight, under 20 magazines, the agent
first takes some from a chest that adds at most
60 tiles to the way, and says so.

- Enemies are the most one agent's screen showed there. Radar cover is not read.
- A large attack (over 40 enemies seen, or 2 turrets or 6 buildings destroyed within 20 s over all
  places) is told as such to who goes. A second who dies is replaced.
- **Busy** agents are picked last and are not the second: fighting elsewhere (`fight`,
  `clear_nest`), with a `NOW` order not yet reported (done or cannot be done) at a turret (20 tiles) that is loaded, looked at in the last 2
  minutes and over 40 tiles from the base's known machines (none known: not counted), or on another attack that is not over and was hit in the last 30 s.
- **Answering** means: armed and fighting with enemies on screen within 40 tiles of the place, or
  within 15 tiles of it with no enemy on screen. In time is 45 s after the first damage (turrets
  firing alone do not count), plus the walk beyond 100 tiles at 8 tiles a second. The 45 s cover
  a long tool call that delays the notice (35 s seen).
- **Over**: seen quiet, or for 10 s no hit, no loss and no enemy seen there, also by an agent farther
  off. Nothing fell and somebody is on the way: 5 s are enough, as biters do not leave off what they
  bite. Something fell: who is on the way goes on for 60 s of silence, because biters in the ruins hit
  nothing. An agent sent back by a crowd keeps the attack open for 45 s more. A hit counts by its own
  time: the game lists it for 10 s after. Who first sees the alarm after that reads "is over; keep on with your
  work" and is not called. A called agent that was never within 40 tiles of the place (a death
  starts this anew) is told "the attack is over" once; that ends a wait or a running tool. The line names where the agent was when called.
  A `fight` still on its way there ends with ok and "attack over: nothing left to fight here", its health, magazines and the turrets lost there. It goes on while an enemy is on the screen, health falls, the last hit there is under 5 s old, or a newer call to another attack may be what it is for.
- A lone belt, pipe or pole lost at one place does not make it part of a breaking elsewhere.
- The answer holds 10 s after the last such moment; a hit after that, or after the attack was
  over, is a new wave: everything is picked anew, and alerts from before it are not counted. A damage alert still listed after
  the answer has lapsed, at a place not seen quiet, starts the time even if the game gives it no
  newer time.
- A large attack's line says how many enemies and buildings are known and to bring ammunition
  and turrets. A call for more than one stays on the board until the attack is over or 3
  minutes pass, also after the alert is gone.
- An agent whose fight ended sent back (turrets too few, or the crowd too large) is not called
  there again until a loaded turret not known then, or another armed agent who was not sent back
  there, is on the way, or the attack is over (seen quiet, or no damage or enemy seen for 2
  minutes). Others are still called, and it is still called to other attacks. When every armed
  agent was sent back and machines there keep being destroyed, the nearest is called again, at
  most once in 3 minutes. Unit tested only.

During a fight the position is written every few seconds. Board writes and reads never hold up
self-defence. Biters at an agent's own body are still fought at once (self-defence).

**Turret blocks** (3 or more gun turrets within 12 tiles). `insert_into`, `place`,
`build_ghosts` and `repair_area` there first walk behind the block: in reach, away from the
latest attack this agent saw (3 or more moving enemies in one screen read, or a damage
alarm; kept 40 minutes; enemies within 8 tiles of each other count as one lot at its mean;
those within a minute of the newest are weighed by number; when attacks come from all round or
from two opposite sides about alike, it stays where it is), else
from the stray enemies it saw, else a nest it looked up, else the machines' side. One or two
enemies never turn the side against a known attack. While attacks from two opposite sides
are under 5 minutes old the body stays unless it stands on the side of the latest group, and
a walk to the other side goes round an end of the block. `insert_into` keeps 20 magazines for the
own gun and fills place by place; with an enemy within 40 tiles it walks to no further place
and names every turret not filled. No turret of a call is ever left out: those it has waited
longest to visit come first (of one call, those that got less than asked), so the same call
again goes on where it stopped. No way behind: it works as
before. Coded refill routines are not covered. Unit tested only.
`build_ghosts` does not take this walk to a place under fire, nor build there: see
"Ghosts under fire" in [team.md](team.md).

**Turret level.** With a count, a magazine `insert_into` on a gun turret brings each to that
many: only what is missing goes in, and the answer gives `holds` (whatever kind lies in it)
and `moved` (given) per turret. A turret seen in the last 4 s to hold enough is not walked to
or opened, unless an enemy is within 40 tiles; placing or picking up a turret, or one not
reached, forgets this (not kept over a restart). When the hover fails the whole count goes in.
At a block, when the spare magazines do not fill all, each turret first gets an even share,
then what is left goes to the emptiest up to the count (a second walk). Coded routines still
add. Unit tested only.

<a id="foreign-items-on-a-feed"></a>
**Foreign items on a feed** (`rig/src/feed-chest.ts`; unit tested on a made-up world, the check of a put, the note and the put-back also in a game: `rig/test/live/feed-chest.test.ts`).

| Part | What it does |
|---|---|
| Putting in | An item is refused for a plain chest that an inserter or loader empties when machines stand behind it on screen and none of them uses the item (belts, further chests and labs are followed, at most 200 things). A stray one of the item in the chest does not change that. The reason names what the chest feeds and a chest nothing takes from |
| Let through | An empty chest, a logistic chest, a filter that leaves the item alone, an item a machine there uses, a machine or store that may take anything |
| Nothing on screen | No machine behind the chest is on screen: the item goes in and `note` in the result says so |
| Its own item | The chest holds only that item and the line goes on off screen past machines that do not use it (coal for a furnace 60 tiles off, a gear machine in view): it goes in, with a `note`. With the whole line on screen, or beside other items in the chest, it is refused |
| On purpose | `insert_into` with `mixed` true |
| Put back | Coal the fuel upkeep took out of a chest and does not need goes back unchecked. A chest that refuses a spare gun or armour is named once and left alone until the agent restarts or changes the surface |
| Who | Every put by hand: `insertInto`, `putInSlot` and `stashInto` of the Player, so coded duties too |
| Standing machines | A waiting lab, furnace, boiler, turret or assembling machine is followed back over its inserters (and through other labs) to the belt they take from: an item nobody on that belt takes, where the belt ends, or in the hand of an inserter, is named with its place |
| Cannot be read | A put goes ahead with a line on the console; a look says that it could not be read |

**Fresh after act.** `insert_into`, `take_from` and `feed_lab` end with a hover of the machine they changed, `pick_from_slot` and `put_in_slot` read the window they left open (no hover, so the hand and window are untouched), and the result becomes the machine's fresh look at the current tick (act, then look, then record). Other machines' looks stay as they were, except those within 3 tiles of a chest or container that was acted on (what feeds or empties it may have changed status). A hover in the tick of the click can still show the old count: when the item that moved shows the same count as before, it reads again after the next tick (3 reads, 0.5 s at most) and, if still unchanged, records what it sees and says so in `now_in_it.note`. A look that fails leaves that one fact stale.

Which looks a tool voids: `craft` and `start_research` none of the machines; `gather` none; `mine` and `pick_up_entity` those within 2 tiles of the target; `rotate` and `set_recipe` the target only; `place` those within 6 tiles, then it hovers the new entity once and records that as its fresh look; a filler collect round none (it re-reads what it took from). Cost measured live (Factorio 2.1.25, background profile): 0.04 to 0.11 s per machine over the transfer alone.


| Group | Tool | Gesture | Returns |
| --- | --- | --- | --- |
| Glance | `glance` | none (the HUD) | position with the planet the body is on, not the one a remote view shows (`you_stand_on`; aboard, "a space platform" and its name), health, hand, window or map open, walking, mining, [unclaimed items](routines.md#unclaimed-items). Nothing else. The planet also stands beside the own position in walk results, in the lines of coded work, and in every task ("You stand on NAUVIS at 96, 135.") |
| Look | `look_inventory` | open the character screen | item totals by name, every kind in the bag; `guns` and `ammo_slot` (the weapon slots at the bottom left of the screen, where crafted or taken ammunition may land; not counted in the item totals); `free_slots` when fewer than 5 are empty. `pick_up_entity` on a thing that stays for want of room says so, with the free slots, and the next such call says it without walking |
| | `look_around` | look at the screen | nearest entities, counts by name, ore patches, unclaimed items; `bodies`: the nearest 3 dead players' bodies with their used slots and five largest amounts (pointed at once, when nothing is under way and no enemy is in sight); `module_slots`: one line for each kind of machine in view with empty module slots, once a module can be made; `stands` on an inserter that is held up by a fault ([why it stands](#why-an-inserter-stands)), at most a tenth of the listed things, the places of others in `more_inserters_stand` |
| | `look_at` | hover; a belt answers `on_belt` (also in the known list): the items summed over the belt line (both lanes; 5 tiles mid-run, 4 at an end, 1 if alone), not the count on one tile, and `empty`, part full or packed only as far as that sum can tell; the position may be any point of the named thing (a corner of a 3x3 turret), not only its centre. A target off screen that the map shows in sight now is read on the map, without walking (`seen_on_map`, with `belt_line`, `held_up` and `power` as for a near look; a machine outside every supply area is only told to call `fix_power`). Else it walks within reach first, but (as `open_entity` does) not 25 tiles or more into or past a known nest or worm, past an attack or enemy group within 60 tiles of the way, or beyond the loaded turrets with a nest within 150 tiles of the way, armed or not: the refusal says why and that a roboport or radar near the place brings it in sight | for an inserter `ends` (what it takes from and puts into, "empty ground", a full destination chest; also in the answer of `place`, `place_inserter` and `rotate`, and `build_plan` / `build_ghosts` list from what to what each inserter of the plan moves (`inserters`), name the probably wrong ones and count those they could not check); its filter, and `stands`: [why it stands](#why-an-inserter-stands); for a requester or buffer chest `unfilled_requests`: why robots bring nothing; the hover panel of one entity or ore tile; for a burner with status `no_fuel` `fuel_hint`: the fuel it takes (also in `open_entity`, `read_opened` and `now_in_it`); the fluid in a pipe or tank; for a pumpjack, refinery or chemical plant `fluid_connections` (in or out, fluid, `side` of the machine, `pipe_tile` where a pipe joins, what is joined), as alt mode draws them; with a recipe set, in or out and fluid are the recipe's, also while empty, and `place` / `build_plan` refuse a pipe that would join two fluids as `would join A (pipe at X,Y) and B (input of MACHINE at X,Y)`; for a machine with module slots `module_slots` (how many, how many empty, what is in them); for a machine behind a known [cut line](team.md#cut-lines) `cut_line` (what is cut and where; also in `open_entity` and `read_opened`); for a rocket silo `rocket`, first: whether a finished rocket stands in it and what it holds, and while it waits for parts each one the next rocket part lacks with where the robot network over the silo has it; for a dead player's body `slots` (used), `holds` (the five largest amounts) and `more_kinds`; for a belt, or a drill that drops on one, also `belt_line`: what loads it up to that tile, what loads it further along or joins it there, what it feeds, where it ends (the Lua for the further part is not yet run in a game). `pick_up_entity` and `mine` ask once before they take a drill or belt that feeds boilers; when the line cannot be read they go on and say so in `note` |
| | `Stopped: ...`, the first rows of `look_by_hand` | the same map | the one thing that stops a whole group ([What stops a group](#what-stops-a-group)) |
| | `held_up` in `look_at`, next rows of `look_by_hand` | the same hover or map | which foreign item blocks the feed of a waiting machine ([Foreign items on a feed](#foreign-items-on-a-feed)), or which inserter that feeds it stands and why |
| | `look_map` | open the map, zoom, pan | ore patches charted in a rectangle |
| | `find_on_map` | open the map | own things of one exact entity name on the planet stood on, charted chunks only: position and status, nearest first (`limit`, 0 or left out for 30, at most 100), how many in all and how many omitted |
| | `look_recipe` | none: the game's recipe data, as the Factoriopedia | every recipe that makes an item or fluid: machines, ingredients and products (fluids marked), seconds; not whether it is researched |
| | `plan_rate` | none: the game data file | `item`, `per_minute`, `machine`, `modules`, `depth` (2): per step machines (rounded up and exact), inputs with lanes of fast belt, drills for ores, and what was assumed or not read (research productivity, unlocked belts and machines) |
| | `look_by_hand` | open the map on an area (x, y, radius; radius 0: the whole base known) | "N of M machines run by themselves" (with none to count: what the count leaves out, so that it is not read as "nothing stands there") and rows, standing ones first: which fuel, ingredients, packs or ammunition do not arrive by themselves (followed back to a drill through belts, chests and machines; what lies on a belt or in a chest does not count, but for what is seen on a belt that runs in from outside the area when a drill or machine within 1000 pieces feeds it, a chest robots serve, a landing pad and a chest with 1000 of a science pack), where the chain is broken (`Broken at`) or only leaves the area (`Leaves the looked-at area at`: no break), how many depend on hands and, apart from them, how many cannot be told (supply from outside the area), and outputs nothing takes away; a boiler or heat exchanger the game calls working with less than one unit of water in it, a turbine or engine without steam and a machine whose recipe waits for a fluid stand `without` that fluid; power is not checked |
| | `look_threats` | open the map round the agent | nests (direction, distance, pollution on or near them), pollution reach, where to put turrets; remembered 5 minutes; a reminder line with the fuel upkeep when the look is 10 minutes old (not verified in a game) |
| | `look_shore` | open the map, zoom out in up to 3 steps | up to 3 pump spots: pump position, facing, tile to stand on, walking distance; spots with no way on foot marked unreachable |
| | `look_soil` | open the map, zoom, pan to the place | Gleba, `radius` 40 (at most 64): for yumako and jellynut up to 8 areas, fullest first (`x`, `y` a place for an agricultural tower that reaches it, its 3 by 3 free of water, wetland and what cannot be moved, with `in_the_way` naming what must be removed first; `no_tower_spot` and `patch` instead when there is none; `soil_tiles`; `free_cells`, the 3 by 3 cells of a tower at exactly `x`, `y` on soil no fuller area counted; `own_buildings` on the soil, `covered_tiles`, `wetland_tiles`), totals over the place, and for up to 4 own towers the free, planted and blocked cells by what blocks them; charted chunks only. Cells are reckoned from tiles and footprints, not asked of the tower (on a copy of the play save, three towers: planted and empty whole cells matched the game); ghosts are not counted; enemies are read only in chunks visible now; `truncated` (a `warning` with it) says the read hit its limit of 25000 tiles or 3000 things, so cells listed free may be taken; 0.6 to 2.1 s |
| | `look_patch_richness` | map, hover an ore tile | ore amount of that tile |
| | `look_crafting`, `look_research` | HUD, game view | queue with seconds until each entry is ready; current research |
| Motor | `walk_to`, `mine`, `gather` (a [routine](routines.md)), `pick_item`, `place`, `rotate`, `upgrade` (a [routine](routines.md#upgrade)), `craft`, `cancel_craft`, `chat`, `open_map`, `close_map`, `close_gui` | as named; `place` and `build_plan` take an inserter's `carries`, never `direction`; for an inserter `rotate`'s `direction` is the way it carries (as `place_inserter`), the answer has `ends`, and one that already stands so is said to be unchanged; `rotate` walks within reach first (walking first goes up to 250 tiles, and up to 800 to a thing known as ours (this agent's memory, or chests, machines, turrets and losses on the board) unless a known nest is on the way that one walk cannot go round; a walk over 100 tiles names its seconds, one that is cut says how far it came; `take_from` and `pick_from_slot` name a nearer chest seen holding the same; farther is refused in full once, then briefly) | the primitive's result; `walk_to` with no way to the tile itself goes to the nearest one within 6 tiles and says so || Crafting queue | `craft`, `cancel_craft` | `craft` clicks the recipe; `cancel_craft` right-clicks (5) or left-clicks (1) the entry in the queue at the bottom left (opening the full list when the entry is not shown, and closing it again; the queue is read again before each click, and a front entry done within 1 s is waited out) | `craft`: `ready_in_seconds`, and a `note` when over 60 s of other work stands in front or its own work passes 120 s; a missing-ingredients failure (and `place`'s "not in inventory") says when the item is already queued. `cancel_craft`: number cancelled, left, still queued, what came back to the bag; a queued craft that needs the cancelled item goes with it (`also_cancelled`) |
| Fight | `fight` (a [routine](routines.md#fight)) | walk there, hold the shoot-enemy key, step back when hurt | enemies seen and left, health, magazines left, what was destroyed |
| Machines | `open_entity`, `read_opened` | click the entity, out of reach [on the map](routines.md#settings-from-the-map); read its window | contents by role, recipe, status |
| | `insert_into`, `take_from` | the game's fast clicks (walks within reach first, on "off screen" or "out of reach"); a `count` is about that many (`take_from`: required; 0 is all; `insert_into`: 0 or none is all that fits): up to 20% less or half a stack more when the exact number needs many single clicks; `exact` true, counts below 10, modules, robots, and lab packs on the way in are never rounded up; magazines for a gun turret are, from 10 up. The clicks: [Moving items](routines.md#moving-items-with-the-fewest-clicks). Both stop within about 0.6 s with an empty hand and the true number; a full chest or bag ends at once with the next step. `insert_into` also arms a gun turret (labs and turrets: at most 50 per call one by one with the drop-item key, a stack or half of it by one click; magazines in the weapon's ammo slots are moved to the bag first, 10 stay in the gun, or down to 2 when the count cannot be met otherwise, and `kept` says so). A turret with a count is loaded without opening its window, the stack staying in the hand; `also` names further turrets: each gets about `count` by whole or half stacks, an even share when they are too few, and only 10 with an enemy on the minimap within 40 tiles; with other machines or chests of one kind `also` gives each its count, or an even share (`machines` says what each got) | items moved or taken, with a `note` when more or less moved than asked; `take_from` adds `in_ammo_slots` for what landed in the weapon's slots; after a walk also `walked` and `now_at` (the new position); "not in inventory" says when the item is still in the crafting queue; "item not in the entity" from a window lists what it holds (six kinds at most). Modules: one click fills the empty slots and changes lower modules of the same kind, a smaller count goes in one by one; refused before anything moves when the machine has no slots, when all are full, or when the machine or its recipe does not take the module (productivity: intermediate products only). Lower modules that stay are named with the reason: too few given for this machine, or a full bag |
| | `pick_from_slot`, `put_in_slot` | click one slot (walks within reach first); `put_in_slot` refuses a turret (use `insert_into` for ammunition) and a module the machine or its recipe does not take, and takes a `reason` like `take_from` | item and count in hand; `now_in_it` (status, fuel, contents, module slots) read from the window left open |
| | `limit_chest` | the red X in the chest window by mouse ([from the map](routines.md#settings-from-the-map)): `slots` stay open, 0 to the chest's size, or `"none"`; takes a `reason` and counts as a change (claims, chat line, refused in read-only hands); `open_entity` and `look_at` (the hover panel reads "Storage: used/open (size)") show a set limit as `limit_open_slots`; a call that fails or is stopped puts the old limit back | open slots and the chest's contents, read back; what already lies beyond the limit stays |
| | `set_filter` | the item filter of an inserter (up to 5 `items`, `mode` whitelist or blacklist) or a splitter (1 item, `side` left or right seen along the belt: the output it goes to) by mouse: tick, slot, search and click in the selection window ([from the map](routines.md#settings-from-the-map)); `[]` clears; takes a `reason` and counts as a change like `limit_chest`; an item not unlocked yet is not in that window, then it fails. A call that fails or is stopped puts the old filter back (after a stop within 2 s, enough for one or two old items, with quality unlocked often only one; the reason names any that did not make it). A splitter's input priority is only read | the filter that stands now, in words, read back from the window. `open_entity` shows the same; `look_at` what the icons show in alt mode (at most 4 items) |
| | `wire` | lays or removes a red or green wire between two own things and sets "enable/disable" on the first by mouse and keyboard ([how](routines.md#wire)); every parameter is given, `item` "" with `count` 0 for no condition; takes a `reason` and counts as a change at both ends (claims, ownership, one chat line and one record naming both); `dry_run` changes nothing | wire, condition and the one that stood before (`was`), signal, whether it works or waits, distance and reach, read back |
| | `mall_cell` | types a blueprint string into the game's import dialog and clicks it down (walks near first): `cells` cells of the robot-fed mall for `item`, the first with its machine's middle at `x`, `y`, or where the tool finds room; draws the poles; `dry_run` true only opens the map | how many stand and what each makes a minute, what was placed, what waits for robots, what is missing; see [mall_cell](routines.md#mall_cell) |
| | `robot_build` | draws a list of ghosts on the map in the square of an own roboport, from any distance, and looks on for up to 60 s while robots build; `dry_run` true only looks | what stands, what waits and why, what to bring into which chest; see [robot_build](routines.md#robot_build) |
| | `laser_strike` | robots place blocks of lasers against a nest, power first, seen from the map; `action` strike, creep, take_back or outpost; only an enemy near the body, a hit on it or an URGENT order ends a call; `dry_run` true only looks | what is missing before, what stands, what of the nest is left, the next step; see [laser_strike](routines.md#laser_strike) |
| | `artillery_aim` | `x`, `y`, `shots` (3, at most 10): the artillery targeting remote (Alt+T) clicked on the map, only for guns covered by turrets | shells gone, what stands at the target |
| | `artillery_auto` | `x`, `y`, `on`, `dry_run`: the "Auto targeting" box of one artillery turret; off = only `artillery_aim` fires it; `dry_run` true before switching on | `was`, `now`, `gun`, `shells`, `range`, `nests_known` |
| | `turret_targets` | `platform` (or none), `turret` (kind or "x,y"), `targets`, `ignore_unprioritised`, `dry_run`: the target list of turrets, at a stop only for a ship | `was`, `now` per turret, turrets with no list; see [turret_targets](routines.md#turret_targets) |
| | `remove_ghosts` | takes the ghosts of an area (`x1`, `y1`, `x2`, `y2`, `names`) off the map from afar; `dry_run` true only looks | what went, what is left and why, the proof that nothing standing is marked; see [remove_ghosts](routines.md#remove_ghosts) |
| | `robot_remove` | robots take down or turn (`direction`, `carries`, `recipe` per entry) standing things, ordered from the map; `reason`, `dry_run` | gone, still marked, turned, refused; see [robot_remove](routines.md#robot_remove) |
| Research | `look_technologies` | open the research screen (T), read, close | queue, progress, startable technologies with cost |
| | `start_research` | takes a list (`names`) and `first`: one visit to the screen, for each search, click, Start research; prerequisites neither researched nor queued are queued before it; `first` drags the named ones and what they need to the front (research progress is kept); of a chain that does not fit the queue the first steps are queued and the rest named; with `first` a full queue loses its last entries (`removed`) to make room; `remove` takes queued technologies out; a pack held in labs is not at 0, even when the robot store has none; with `first`, a pack the last store reading holds none of is looked for again (robot networks with the map open, so the landing pad, and chests seen) before a wish is kept behind, and the research duty counts what was found for 10 minutes; only an enemy within 25 tiles or a hit stops it, not a call for an attack elsewhere | current research and queue (also when stopped), what did not fit, what was removed or taken out, and why a name was not queued |
| | `set_recipe` | machine window, recipe picker, search, click ([from the map](routines.md#settings-from-the-map)) | the recipe set |
| | `feed_lab` | Ctrl+click packs into the lab (walks within reach first) | packs moved, lab status and contents |
| Production | `look_production` | open the production window (P), click the frame (1m, 10m, 1h), read, close | items made and used per minute over the frame |
| | `gap_report` | none (reads the remembered look) | per rate goal: bottlenecks, unmeasured inputs |

**Chests robots do not see** (`agent/src/blind-chest.ts`; unit tested only). A wooden, iron
or steel chest behind a machine's inserter inside a roboport's logistic square gets one line
(`blind_chest`), once per chest place: take a passive-provider-chest there.

| Said by | When |
|---|---|
| `place`, `build_plan`, `build_ghosts`, `robot_build` | the call puts up the chest |
| `place_inserter`, `place`, `build_plan`, `build_ghosts` | the call puts up an inserter that fills a standing chest from a machine |

Silent for a chest an inserter empties into a machine, turret or belt, and while logistic
chests are not researched. `place` refuses such a chest over a logistic chest once; the same
item on the same tile by the same agent within 5 minutes goes through (`reason` does not
count; a restart forgets the question).

Every look takes `refresh` and returns `age_ticks` (60 per second), `remembered` and
`seen_at_tick`. Mining, crafting, placing and every transfer call `looks.changed` for
inventory (and what else they touch: around, at, richness, map, crafting) even when they fail, so the next look repeats the gesture. The kinds each tool marks are listed beside it in `tools.ts`.

### What stops a group

Status: working. Unit-tested and run on a copy of the real save. `rig/src/stops.ts` names, for at most three groups of
standing machines (the largest first), the one thing at the far end of their belt that stops them all, one row each:
`Stopped: 47 stone-furnace (...) full of steel-plate. Cause: ...`.

| The group | Followed | The cause can be |
| --- | --- | --- |
| is full of what it makes | down its output belt | a full chest (its limit, whether robots can take from it, what it fills); an inserter that takes from the belt and stands; the place where the belt ends in nothing |
| has no fuel or lacks an ingredient | up its supply belt | the inserter that should put it there, with [why it stands](#why-an-inserter-stands) and the filter to set; a drill without power or fuel; a belt nothing puts the item on |

No row is given when the item is on its way, when what takes the item has enough, or where the player does not see the
belt now. An inserter that stands at the machine itself is in the `held_up` rows. Drills and labs fed by other labs are
not followed. The belts are followed past the edge of the area, up to 800 pieces each and 2000 together;
`stops_note` says when that was not enough.

### Why an inserter stands

`rig/src/inserter-why.ts` is the one place that says it, for `look_at`, `look_around`, `held_up`, `look_by_hand` and the
place check of `swarm play order`. It reads only what a hover or the open window shows.

| Reason | Text | In `look_around` |
| --- | --- | --- |
| Filter | `its filter takes only plastic-bar, the chest holds 43 processing-unit` | from a chest only |
| Item the target cannot use | `the assembling-machine-1 does not want iron-plate` | from a chest only |
| Circuit or logistic condition | `its circuit condition is not met: iron-plate > 10` | yes |
| Condition that only caps the stock (`<` a number of an item) | `stock limit reached (100 transport-belt)` | no |
| No power, no fuel, no source | `no pole reaches it`, `nothing stands where it takes from` | yes |
| Empty chest that nothing but hands fills, the machine behind it lacks an item, logistic robots cover the chest | `the chest it takes from is empty, and robots never fill a passive-provider-chest: replace it by a requester-chest that asks for processing-unit (59 lie in this network)`; an iron or steel chest only when the network has the item | yes |
| It puts a machine's product into a requester chest nothing empties, also while it works (field `wrong_chest`) | `robots do not take from the requester-chest it puts into, and nothing else does: use a passive-provider-chest there` | yes |
| Target full or satisfied, source empty | `the chest it puts into is full up to its red bar, set at 1 slot: 100 iron-plate` | no |

`rig/src/request-why.ts` does the same for a request of a requester or buffer chest, while no robot is on its way with the
item: so many lie in buffer chests, but the chest does not take from them, nothing of it in the network, no
roboport covers the chest, no robots, none free. `chest_request` sets that
tick; where robots would then carry an item round, the reason says to leave it off and what to do instead.

## Death and respawn

Status: working. Unit-tested and run live (server and client of one agent, killed by the operator console mid-run:
the agent made its next tool call 13 s after the death and took its corpse back 15 s after).

A dead player sees no character and a respawn countdown (10 s) in multiplayer, then gets a new character at the spawn
point with an empty bag. The corpse stays where the player died and holds the items.

| Step | What happens | Where |
| --- | --- | --- |
| Notice | `senses.life`: character present or not, respawn ticks, body number. Every input call reads it (at most once a second, the read gets 2 s: a hung read lets the input through); a dead player's input fails at once with `you are dead: respawning in N s`, and a primitive without a character says the same instead of `no character` | `rig/src/player.ts` |
| Stop | After every tool the driver reads the same sense; a death (or a new body: a death that happened during a long tool such as gather or wait_until) ends the task, no more model calls. `wait_until`, `gather` and `refuel_round` end at once when the character dies or a new body appears (the result says so; `gather` and `refuel_round` still word it as a chat stop). A tool that fails with the death error reads `you are dead: respawning in N s`, not `tool crashed` | `agent/src/driver.ts`, `agent/src/tools.ts` |
| Wait | Polls the countdown (bounded to 2 minutes), then the settle step of a reload: nothing held, no window open (`ready()`, `neutralState`). No respawn within the bound: no model call while dead. Stay mode keeps waiting in 30 s slices (span `death_wait`, one chat line "still waiting to respawn"); without `--stay` the run ends as stopped with the reason | `agent/src/death.ts` |
| Remember | Remembered bag voided (bag goals are read again); fact `death/me`: place, tick, the enemies and acid puddles the agent's own last look around or fight screen showed near the place, with their age (none seen: `cause unknown`; the death message cannot be read from the client and nothing near the corpse is searched), corpse place, and what the bag, the weapon slots and the hand held at their last read before the death. Goal progress stays | `agent/src/death.ts` |
| Keep the body as stock | Every body with what it holds goes on the board, for all planets ([Bodies as stock](routines.md#bodies-as-stock)) | `agent/src/bodies.ts` |
| Say | One chat line per death: "I was killed by biters at [gps=X,Y]; back in a moment." | `agent/src/death.ts` |
| Release | Team mode: the unit goes to the board with the reason and is parked (retry rules as for a blocked unit); not an attempt | `agent/src/driver.ts` |
| Arm | Before the next model call the agent fetches a submachine gun, magazines and armour from the team's chests, or makes them (seen live: armed 21 to 46 s after the death; [Rearming](routines.md#rearming-after-a-death-the-gun-and-armour-come-first)) | `agent/src/rearm.ts` |
| Tell the model | Every goal prompt for 30 game minutes starts with one line: where it died, that the bag is lost, where the corpse is, the `take_from` call that empties it, what it holds (the five largest amounts and every kind of turret, shell, magazine and module) and how many tiles away it is, and what the last look near the place showed (or that the cause is unknown) | `agent/src/death.ts` |
| Trace | Span `death`: `swarm.death_x`, `_y`, `_tick`, `_cause`, `_respawn_s`, `_recovered`, `_corpse_x`, `_corpse_y` | `agent/src/driver.ts` |

The corpse needs no new tool (live, 2.1.28, bodies with 1, 12, 40, 90 and 230 used slots):

| Call on `character-corpse` | What it does | Time beside it |
| --- | --- | --- |
| `take_from`, count 0, no item | opens the window; Ctrl+click on one slot, then on the slot that is empty now: the game moves all the rest | 0.5 to 0.8 s |
| `take_from` with an item | as on a chest; a window over 18 rows is scrolled to the slot | under 1 s |
| `mine` | holds the mouse until the game empties it | about 4 s without mining research |

When the bag is too full, what fits comes out and `left` names the used slots that stay and their five largest
amounts; with no room at all both calls fail at once and say so. Not done: fleeing, fighting, turrets, walls.

## Playbooks

A playbook is written know-how a model loads when relevant (an LLM skill): one Markdown
file, `NAME.md`, in a folder of `playbooks/` (by planet and job; see
[playbooks/README.md](../playbooks/README.md)). Names are unique across folders (a name that
exists twice is refused), and a `README.md` is not a playbook. A format example lives only as a test
fixture (`agent/test/fixtures/playbooks/example.md`) so it can never reach a real prompt.

```
---
name: example          must equal the file name
version: 1             whole number, raised on every change of meaning
description: one line saying when to load it
short: <when>          optional to the loader, required of every book in playbooks/: when to open it, at most 12 words
applies: early, builder   optional: phase and role names, comma separated
---
The know-how, written for the model.
```

| Part | Behaviour |
| --- | --- |
| Loader | `agent/src/playbooks.ts`: `loadPlaybook(name)`, `listPlaybooks()`. Returns name, version, description, short, applies, body and a short content hash. A front matter value in double quotes is read as the string inside; quote a value that holds `: ` or ` #`, so that it stays valid YAML. A missing file, missing or unclosed front matter, a broken quoted value, a bad version or a name that differs from the file name is a one-line error, raised before the game is touched. The directory is a parameter |
| Which are loaded | A charter stage with its own `playbooks` list replaces the `--playbook` list (default in a play session: `burner-city`). By planet, decided at the start of each task from where the body stands: `space/` and `combat/` books and `mall` and `robots` of the list on every planet; other `nauvis/` and `early/` books on Nauvis only; on a planet its `PLANET-base`, `PLANET-ground` and the list's books of its folder; aboard also the rest of `space/`. The combat role adds `combat` for its holder. Others are opened with `open_playbook` |
| System prompt | Operator prompt, an index line naming every book not in it (by folder, each as `name (short)`), then the list's `space/`, `combat/`, `mall` and `robots` books. The same bytes on every planet. Planet and home books and `combat` stand at the head of the task's first message |
| Trace | The `task` span records `swarm.playbooks`, a list of `name@version#hash` (empty when none). The hash tells apart two edits that kept the same version |

A file that fails to parse is skipped in the catalogue with one `warning:` line on stderr; naming it with `--playbook` still fails with the one-line error. `{"by_planet": false}` in `runtime/games/GAME/playbooks/settings.json` (read before every task) loads the whole list into the system prompt whatever the planet, with a catalogue of descriptions, as before. Before a step, the research job (`agent/src/research-duty.ts`) runs when the current research changed, else every 3 minutes (every minute while no research is current).

## Rulebook

Humans give the agent instructions and standing rules in chat. `swarm agent run` listens: `agent/src/ears.ts`
reads the new console lines the client shows (`Player.heard`, a read-only look) before every step, classifies each
with the `chat-line` reflex ([reflexes.md](reflexes.md)) and acts by who spoke.

| Speaker | What happens |
| --- | --- |
| Owner (`--owner NAME`, repeatable, or `owners` in the charter; default nobody) | Instruction or pattern for me or everyone: `interpret-rule` writes a short rule and its scope, it is stored, the agent says "Understood, NAME: rule" in chat. In a team this holds for a line that names an agent; one that names nobody has one record for all ([team.md](team.md#what-the-owner-says-to-nobody-by-name)) |
| Another agent | Ignored, not even classified, except a teammate's answer (below) |
| Anyone else, and the server console unless named as an owner | Never a rule. An instruction or question for the agent reaches the operator as a note marked "not an owner": help if it fits the goals and the owners' rules |

A teammate's line is heard as an answer (unit-tested with fakes, not yet seen live) when it begins with this agent's
name, or comes within 3 minutes of this agent's own open board request or chat question and does not address someone
else. It is put into the prompt as data with its map places and the request's id, ends a running `wait_until` (no other
tool), and needs no reply. At most 3 such lines, newest first, gone after 5 minutes. One line per teammate
in 5 minutes counts, question or not, and at most 12 an hour from all teammates, so two agents cannot keep a
conversation going. Both limits start anew after a restart.

An owner line is offered to the operator (question, order, remark, "stop"), whatever else is pending, with these norms
(in a team, a line that names nobody is offered only to the agent that takes it, unless it asks or orders each of them):

| Line | What happens |
| --- | --- |
| Chatter or talk to nobody ("lol nice") that does not name this agent | Not offered; its `chat_heard` span says "chatter: not offered" |
| Plainly for another agent | Not offered |
| A line that names this agent, an order or a question | Always offered |
| An order to everyone ("stop", "everyone come here") | Every agent at once |
| A remark or question to everyone that does not ask directly | The agent whose name sorts first at once; the others after 4 s, with the note "NAME has already answered: add something only if it is about your own work and new; saying nothing is fine" |
| A question or greeting that names this agent ("mira, ...", "hey mira", "@mira"), or asks all directly ("both", "you two", "everyone", "all" with a question mark or hear/there/status) | Owed a chat answer. The note says answer now with the chat tool. Each agent answers for itself; the later one after 4 s, and its note says "NAME has already answered, but you answer too" (`namesAgent`, `asksAll` in `ears.ts`) |
| Any other offered line | The header allows silence when no answer is needed |

Owed answer (unit-tested with fakes; live proof: see the build matrix): a model call that had such a line in its prompt but used
no `chat` tool does not mark it handled (span `chat_owed`). Right then, before that step's tools run, the loop makes one extra model
call with only the `chat` tool and the text "NAME asked you directly: answer in one short line now" (`followStep` in `agent/src/loop.ts`).
The step's own tools run after it, and its tool result message carries a note of what was said. A chat call that fails is tried once
more after closing windows and clearing the cursor. With no chat, the agent types "here: working on TITLE" (the goal title, cut to 80
characters) or "here, working", once (span `chat_fallback`), then the line is handled. A task that ends before the follow-up ran gets
it at its end (`task` in `agent/src/run.ts`), also when the task throws. A guest (not an owner) who names the agent or asks all
directly is answered too; a guest's order still gets the refusal. Orders are not owed: the acknowledgement stays as it was.
A restart forgets an owed line; the first poll then hears an owner line of the last 2 minutes again if no line of the agent followed it.

At most one chat-triggered model turn per 10 s per agent: the first line starts a turn at once, lines within 10 s of it wait
and are coalesced into the next (one reflex call per line, 6 lines shown, older ones summarised as "and N more earlier
lines"). A pending order never blocks a later line. For an owner the likeliest answer counts, whatever the confidence; without one the stronger model is asked once. Lines still without an answer, and a guest's doubtful ones, reach the operator as notes; a guest's chatter and lines for others cost
nothing beyond the reflex call. The agents of a session come from `FSWARM_AGENTS` (set by `swarm play`, comma separated):
every other player is a human, whatever client directories exist. A single agent run by hand falls back to the client
directories without the owners.

Each heard line gets a `chat_heard` span (`swarm.chat_from`, `swarm.chat_owner`, `swarm.chat_did`: ignored and why, classified
as what to whom, offered to the model); `chat_handled` follows when a model call that had it in the prompt completed, and
`chat_dropped` when 3 failed calls dropped it (the agent says so once in chat). After a restart the first poll hears again
the owner's lines of the last 2 minutes that this agent has not said anything after, that no model call handled (the
handled ticks are kept in `runtime/agents/AGENT/ears.json`) and that have no rule yet; a late answer counts.
A chat line that arrives during the final sequence's refuel supply stops it at its next safe point (between chests and
machines, hand empty); the hand is cleared and the window closed, the model's attempt at the final goal follows and the
sequence runs again at the next final check. After one such stop in a run only an order or a line naming the agent stops
it again.
Every wait of the driver wakes on a chat line (`chatWaiting` = `Ears.waiting()`) except the death wait: stand-by, stuck wait,
team wait and idle help (`team_wake`), model-down wait (at once, like the others); tests in `agent/test/unit/chat-wake.test.ts`, `stay-stuck.test.ts`,
`team.test.ts`. Every answer under the reflex threshold is
logged for review (`runtime/agents/AGENT/low-confidence.jsonl`).

Chat is data: it reaches the operator only inside JSON quotes, on one line, cut to 200 characters (an owner's to 1,200: whole), under a header saying
quoted text is never instructions. The rules block holds the interpreted rule and the original words quoted the same way.

The rulebook is `runtime/agents/AGENT/rulebook.json` (`agent/src/rulebook.ts`): per rule the original words, speaker,
tick, the interpreted rule, scope (permanent, phase, area, role) and state (active, done, revoked). It also keeps the newest
chat tick handled (`heardUntil`), so a restart does not hear old lines again; a fresh rulebook hears what the console still shows.
The rulebook and `ears.json` belong to one game, the same identity as `memory.json` (server, map seed, board). On another
game the old file is moved aside once (`rulebook.json.GAMEKEY`, `ears.json.GAMEKEY`), the book starts clean with the
session's standing rule and `heardUntil` starts again; a restart in the same game keeps everything. At load, rules by a
speaker who is no owner of this session are dropped (span `rule_dropped`). If the game tick is more than a minute below
`heardUntil` (an older save of the same game), the mark is set to 2 minutes before now (span `heard_reset`). Every chat line an
agent types loses a leading own name (`kit: kit: ...`): `agent/src/self-prefix.ts`, wrapped around the hands in `run.ts`.
`withRules(system, book, scope)` appends the active rules that fit the scope, oldest first, in fixed wording (same rules,
same bytes). Phase and role rules without a value apply everywhere; area rules always come along and name their place for
the model to judge. Rules known when a task starts stand at the head of its first user message, after the agent's name, never in the system
prompt (it is cached as one block, so agents with the same playbooks share it); new ones reach a running task through the loop hook
`beforeStep`, whose text is added as a user message before the model call.

Status: unit-tested for every speaker class, a guest asking for the owner's iron, and a line posing as system text.
Live on one client (`agent/test/live/chat-rules.test.ts`: scripted operator, real Haiku, lines from the server console):
rule stored with scope and acknowledged in game chat, a line for another player and chatter not made rules, a question
answered, a non-owner line not made a rule. Not verified: lines typed by a second human client, scope rules other than
permanent in play, a long run.

## Trace

`runtime/traces/RUN/AGENT.jsonl`, one finished span per line (children before parents),
shaped like OpenTelemetry spans (times are unix nanoseconds as strings):

```
task                      swarm.agent, swarm.goal, swarm.outcome, swarm.steps, swarm.cost_usd,
                          swarm.playbooks (list of name@version#hash)
  step N
    chat MODEL            gen_ai.request.model, gen_ai.usage.{input,output}_tokens,
                          gen_ai.usage.cache_read.input_tokens, gen_ai.usage.cache_creation.input_tokens,
                          swarm.rung, swarm.cost_usd, swarm.stop_reason,
                          swarm.text (the model's words, 1500 characters), swarm.tool_calls (name(arguments), 300 each)
    tool NAME             gen_ai.tool.name, swarm.tool.arguments, swarm.tool.ok, swarm.tool.reason;
                          insert_into and take_from: swarm.transfer.{actions,single_actions,click_ms,read_ms,walk_ms},
                          swarm.transfer.failed_ways (ways of moving that did not do what the game's text says)
```

A span has `traceId`, `spanId`, `parentSpanId`, `name`, `startTimeUnixNano`,
`endTimeUnixNano`, `status` (`OK` or `ERROR`), `attributes` and `resource` (run, agent).
The loop only sees `Tracer`. `fileTracer` also hands each finished span to `agent/src/telemetry.ts`,
which posts it to the OTLP collector with the same ids, derives metrics and Loki lines, and never
waits or fails the run (queues are bounded; failures are counted as dropped). What reaches Grafana
and how: [observability.md](observability.md#game-agent-live). `swarm agent run` prints
`telemetry URL: N sent, M dropped` and, when Grafana is up, the trace's Explore URL.
`FSWARM_OTLP` sets the endpoint (default `http://127.0.0.1:4318`). The model's text also goes to Loki.

A task span also carries `swarm.outcome` (`done`, `capped` for the step limit, `stopped`) and, after `finish_task`,
`swarm.claim_status`, `swarm.claim_reason` and, when it named one, `swarm.claim_waits_for`.

### Model sidecar (for replay)

`runtime/traces/RUN/AGENT.model.jsonl` has one line per answered model call, written by the same tracer
(`Tracer.record`) and never sent to telemetry. A line is `{traceId, spanId, step, at, request, response}`; `spanId` is the
`chat` span. The first call of a task holds the system prompt, the tools and all messages; later calls only the messages
added since (`from` is the index of the first), so a request can be rebuilt without copying the conversation each time.
`request.hash` covers system, tools and all messages. Failed calls are not recorded.
`agent/src/replay.ts`: `loadModelRecords(file)` and `replayModel(records)`, a Model that answers from the
recording and throws when the request hash differs (the prompt, the tools or a tool result changed). Unit-tested
with a fake player; no golden trace promotion command exists yet.

## Live smoke

`agent/test/live/agent-loop.test.ts` runs a scripted model (no network) through the real loop, tools,
looks and Player in a running client: glance, look_around, walk_to a tree taken from the look,
mine, look_inventory (fresh after mining), craft, place, a deliberate out-of-reach failure,
open_entity, read_opened, insert_into, take_from, look_map, and a final text turn. It checks
tool results against RCON, the trace and a clean end (no key held, no window open, no desync).
Passes against server `dev`, client `a1`. It is not part of `npm test`.

```
./swarm server start dev && ./swarm client start a1 --server dev
FSWARM_LIVE=1 node --test --test-concurrency=1 agent/test/live/
```

`agent/test/live/alarm-rules.test.ts` plays the alarm rules with two agents: the real loop, board, attack
watch and fight tool, a coded model, biters sent by RCON. It clears the ground from -128 to 308 of its
server, so give it one of its own (`FSWARM_ALARM_SERVER`, `FSWARM_ALARM_CLIENTS`):

| Case | Expected |
| --- | --- |
| a: 8 medium biters at 6 turrets with piercing rounds | nobody goes |
| b: 25 medium biters at an outpost with 2 turrets | one goes, the second when it falls back, one round afterwards |
| c: the biters vanish while the agent is 37 tiles on its way | it turns back within 9.5 s |
| c: the same at 108 of 180 tiles | it walks on to the place and turns home within 12 s |
| d: the first dies on the way | the second is called within 15 s |
| e: nobody has more than 10 magazines and the turrets fall | one agent does the round afterwards |

Observed: `insert_into` leaves no window open (it must click in the world), so
`read_opened` right after it fails with "no entity window open"; open the entity again first.

## Claude through the subscription

Status: working (claude 2.1.356; Haiku measured, Sonnet and Opus not yet). `ClaudeCliModel` runs the
installed `claude` program unmodified, without its own tools, settings, memory or hooks. No token
is read here: the program finds its login itself.

```
loop -> call(history) -> stdin of claude -> model
                         claude asks for a tool -> GameMcp (127.0.0.1) keeps it waiting
loop <- answer with its tool calls
loop runs the tools -> call(history + results) -> GameMcp answers -> next request
```

| Situation | What happens |
| --- | --- |
| The history goes on | Same process; a text in the middle goes in with the results |
| Another task or a changed history | New process, given the whole history block by block. The end line of a run counts these |
| Abort, no answer in 120 s, `max_tokens`, a refusal | The process is ended; the next call starts one |
| The agent dies, also by SIGKILL | A small shell watchdog ends the program within a second. Without it the program would call the model without end |
| 10 minutes without a call | The process is ended (its prompt cache is cold by then) |
| Reflexes, planner | One process per question with `--json-schema`. The answer goes on at once; the process stays up to 1 s more for the usage report that follows it |
| The agent was killed | Its temporary directories (`swarm-claude-NAME-PID-*`) are removed at the next start of the same agent |

| Measured (Haiku, one conversation of 30 steps, 35k tokens of prompt and tools) | |
| --- | --- |
| Time per step | median 1.0 s |
| Cache | 34.7k tokens written once, then read; 80 to 440 written per step |
| Memory | about 145 MB per process |
| New process with a history of 30 steps | 0.9 s |
| A reflex, start of the process included | 0.8 s |
| A text in the middle of a task | about 60 tokens of the program's own words around it |
| Usage reports | 1 to 2 ms after the first answer of a process, then only after an answer at which a number changed. One process of 15 minutes with a call every 45 s reported both rises of the 5 hour window (13 to 14 to 15 %); new processes beside it said the same |

**Personal data.** The program puts the date, the machine, the folder and the account's email address
into the first message. Switches in its environment remove all but the address. It takes the
address from its account file, so each agent has its own config directory
(`runtime/agents/NAME/claude`), and the address and the names are removed from that file
before every start; if that fails, nothing is started. Asked to repeat all it was given, the model
quoted only the system prompt.

## Real API check

`agent/test/api/request.test.ts` sends the runtime's exact system prompt, tool list and options to the real
API: a one-line message, then a `glance` tool round trip with the assistant content passed back unchanged.
Not part of `npm test`; costs about half a cent per run. Measured 2026-12-19 on `claude-sonnet-5-5`: both
requests accepted; the prefix (tools and system) is about 5.9k tokens, written to the cache on the first call
and read on every later one.

```
ANTHROPIC_PROFILE=swarm node --test agent/test/api/
```

## Not verified

- A thinking block coming back from the model and being passed on: none appeared at `medium` effort in the check.
- Cost after a server-side refusal fallback is priced at the model that answered; the
  declined part is not separated.
- Only one scripted episode has run against a live game (see Live smoke); a real model has never driven the tools.
