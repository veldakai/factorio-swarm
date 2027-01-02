# Team: the shared board

Several agents on one map without stepping on each other. Working and measured with two
scripted agents (no model calls) on a peaceful server, and played once with two model-driven
agents (below). Not yet tried with a real human building.

## What it is

| Part | What it does | Code |
| --- | --- | --- |
| Board | Tasks, area claims, messages, one folder per game: `runtime/games/SERVER/board.json` plus `events.jsonl` (append-only log of everything) | `agent/src/board.ts` |
| Guard | Refuses a world-changing tool inside an area claimed by someone else, names the owner, counts it | `agent/src/board-tools.ts` |
| Hands guard | Checks other agents' claims and records touches of others' builds, at the hands every consumer uses | `agent/src/hands-guard.ts`, `agent/src/ownership.ts` |
| Tools | `board_list`, `board_claim_task`, `board_claim_area`, `board_release`, `board_done`, `board_message` | `agent/src/board-tools.ts` |

Several processes share one board safely. An operation that changes something takes the rig's
cross-process lock (`rig/src/lock.ts`, atomic takeover of a dead owner's lock) after an in-process
queue, then reads, changes and writes the file in one step. Tested with four parallel processes, also
with a lock left by a dead process (no lost write of any kind, one winner per task and per area).

| What keeps it quick | How |
| --- | --- |
| Reads | No lock and no write: the file is replaced whole, so a read sees one state. The caller gets a copy. A read that finds a claim or plan run out goes under the lock and removes it. A read comes after the writes its process asked for before, unless one has waited 0.2 s for the lock: then it answers from the file at once, and its sign of life is written later |
| Sign of life | A call that changes nothing else writes when its agent was last seen at most every 5 s (`BEAT_MS`), so an agent can count as absent up to 5 s early |
| Parsing | Only the fields an operation uses are parsed and written anew (`agent/src/board-file.ts`). The file stays one JSON object |
| Waiting | A waiter looks again after 10 to 30 ms, more often once it has waited 0.3 s. After 10 s it tries once more; then the tool answers that the board is busy and this was not written on it |
| Notes after an act | What the hands did stands. A note about it that finds the board busy is kept and written when this process next gets the lock, in order (`agent/src/after-act.ts`; at most 50, for 2 minutes), and once more when the run ends (3 s). It carries the time of the act and leaves what is newer alone. The trace shows `note_late` and `note_dropped` |
| Loss list | `board.losses(agent, f, { read: true })` for a caller that changes nothing |

`node agent/test/sim/board-bench.ts BOARD.json [OLD/agent/src/board.ts] [--pause MS]` measures it on a
copy of a board with four processes.

| List in the file | Ends |
| --- | --- |
| Requests | One hour after they were made, met or not (prompts show open ones for 10 minutes) |
| Tasks "recheck UNIT #window" | One hour after they were done. Units, reviews and failed tasks stay |
| Projects | A day after they were done, the latest 40 of a surface at most |
| Losses | One hour after the thing fell, beside a nest too once it is done; 600 at most |
| Messages, removals, turrets, lasers, chests | By number, oldest first |

## On another planet or aboard a platform

Working: unit tests, a simulated half hour with four agents, and one client moved by RCON. Not yet
tried with a model or on a real journey.

A place counts only on the surface it is on. Everything stays as it was while all are on Nauvis.

| What | How it is kept apart |
| --- | --- |
| Board: attacks, losses, claims, requests, chests, turrets, fuel, positions, zones | One page per surface in `board.json`. Nauvis keeps the old fields, the others are under `surfaces` (`agent/src/board-surface.ts`) |
| Tasks | Shared; an agent is shown the open tasks of its own surface |
| Plans, messages, research | Shared. A message from elsewhere begins with its surface ("On vulcanus: ..."), a plan names it |
| An order by name | Its agent's to do wherever that agent is. Its places and alarm areas are on the surface the agent was on when the order was given, and also on any surface its text names ("fly to Vulcanus and build at 10, 20"). On another surface the task text says so; when the order names no planet, it says that the planet of its places is not named and that the agent asks or looks first |
| An order to all | One for Nauvis. It is closed when all who are on Nauvis have reported it; with everybody away, when all have |
| Memory of the agent | Per surface; the bag, crafting and research go along (`rig/src/memory.ts`) |
| Files beside the board (owners, directions, what cannot be built) | `NAME@SURFACE.json`; a file without a surface is of Nauvis |

| Where the agent is | What it does |
| --- | --- |
| Leaves Nauvis | Lets go of its claims, tasks, jobs, open requests and attack calls there; a task for all, an order to all and the end of a stage do not wait for it |
| On another planet | Answers attacks and rebuilds losses there. No goals, fuel, science or belt duty of the base at home. One model turn on arrival, then at the stand-by pace (5 minutes). After two stand-by turns in a row that did no work (only looks, board calls and finish_task) the next one comes after 30 minutes; a new or changed order, a chat line, a board message to it by name or an attack ends that wait at once, and any other turn or a turn with work brings back the 5 minutes |
| Aboard | No duty that walks or builds. Waits without model calls until a chat line, a new order, or the platform comes over a planet: then an open order that says to travel, or names the platform or the planet, gets a task again, once per flight. An order whose last task aboard got something done [goes on](#an-open-order-goes-on) |
| Aboard, reports an order to travel to a planet as done | The order stays open once and gets one more task that says the journey ends on the planet. Said again, it counts |

The model reads where it is only when that is not Nauvis (`agent/src/whereabouts.ts`).

Limits: goals have no surface of their own. An agent on another planet works no charter goals there.
`swarm board` shows the page of Nauvis. A death that is only noticed after a respawn on another surface
is told as one on the new surface. A character that died on Vulcanus came back on Vulcanus (lab server, once).

## What the owner says to nobody by name

Working: unit tests with a team, a real board on disk, the real run and a fake model. Not yet seen in
the game. Code: `agent/src/owner-words.ts` (the record), `agent/src/ears.ts` (hearing and answering).

Every agent hears the same chat line. In a team (`--team`) such a line of an owner has one record on the board
(`words` in `board.json`), so it is sorted, taken and answered once.

| Step | Rule |
| --- | --- |
| Sort | The first agent to hear it asks the model; the others wait for its answer. If that agent has gone silent, another asks after 45 s |
| Model calls | One for the whole team. A second, of the stronger model, when the first gave no answer, or a doubtful one that would leave the line undone. One more for a line over 160 characters: does it hold work, a rule, or both |
| Work | A `NOW` order in the owner's name for one agent: on the surface of the place, not fighting, not the attacker, without an open order, then the nearest. If all have one, it is `URGENT`. "Everyone, come here" is no order for one: each does it, one answers |
| Stop | A line that starts with stop, wait, halt, freeze, pause or hold on, also after a call ("everyone, please stop ..."), is for each agent, in the owner's words, with no order and one answer; also without a model, and every time it is said. A bare "stop" (also "everyone, stop") means all work; "stop building at the lake" only what it names. "Wait, the pump is broken, fix it" is work for one agent; "wait, get out of there" is for each. While a full stop holds, an agent gets no turn on its build job (Carried again and again), keeps it, and the turn the stop ended is no try |
| Release | While a full stop holds, a line to nobody that says go on ("go on building", "you can start again", "ok go", "back to work", "move on", "unstop", "go back to your stuff") ends that owner's full stops for every agent, without a model: one answer, no order, no rule. What it asks for beside that ("go on building the wall") is sorted as any line. A doubtful one ("start the smelters again") releases all when the model takes it for an order, else nobody. "Go on when I say so" releases nobody. "Stop building at the lake" stays. "Kit, go on" releases kit alone and also ends "kit, stop" |
| Order of stop and release | The order of the records on the board, not the game tick: an older save sets the tick back. An agent that was away during the release takes it from the board. One that was away during the stop does not learn of it there |
| Stop for 10 minutes | One agent that waits too says once that all still wait and that "go on" ends it. An agent stopped alone ("kit, wait") says it once for itself, also over a restart |
| Attack on a nest | A full stop ends the fighter's tank_nest at its next safe point (back between its turrets) and clear_nest once it is out of reach, and its walk to a tank parked far off at once; the combat role begins no attack while the stop holds. Self-defence goes on |
| Rule | In every agent's rulebook in the owner's own words, also for an agent that starts later. A wish ("let's start using ...") is a rule even when the model calls it an order |
| Answer | The taker says "On it, NAME: ..."; for a rule alone, the agent that sorted it says "Noted, NAME, ...". Silent for 40 s: a teammate answers for it, also from the middle of a long routine |
| Taker gone | No act on the board and no position note of the taker for 3 minutes: its open order goes to the best placed agent present, once, and the old one is closed with a note |
| End | The taker's report on the order is said once: "Done, NAME: ..." or "I could not do it, NAME: ...", unless the model said it itself |
| Question | One agent answers; silent for 40 s, another takes it over. A question to all of them directly ("everyone there?") is answered by each |
| Ping without words | One agent looks after 20 s, unless the owner says what it is about; thanks and other chatter do not count as that |
| Said again | The same words, or the same in quotes, within 10 minutes of game time are the same wish: one short answer, no second order. Not for a stop |
| Kept | The last 60 lines, and at most 30 rules with 12,000 characters in all. Past either the oldest rule leaves the board and every rulebook, and one agent says so in chat |

A line put to an agent ("kit, ...", "hey kit", "... kit") is that agent's alone, as before; a name in passing
("the wall kit built is broken") changes nothing. Without a model (the plan's share is used up) a line that
says itself that it is a rule is still kept as one, and a stop still reaches everyone; any other waits for the agent that has it to read it.

## What an agent may touch

Agents play as teammates of humans and of each other. Who built a thing never refuses an act: an
agent may fuel, empty, fix, extend and take down what a human or another agent built. Only
another agent's area claim stops an act, so two agents do not build on the same spot.
`--ownership` sets how agents go about it, whenever a board is present (always in a play session):

| Mode | On another player's build |
| --- | --- |
| `norm` (default) | The norm below is in every prompt. A change is said in chat. Every touch is recorded |
| `open` | No norm in the prompt, nothing said in chat. Every touch is recorded |

**The norm** (`TEAMMATE_NORM` in `agent/src/prompt.ts`):

- Help where someone is building or taking down.
- Fix an obvious mistake (missing pole, wrong direction, wrong recipe, blocked belt) and say so in one line.
- Take what you need from shared chests and leave enough for running machines.
- Empty a full output for anyone.
- Before removing or rebuilding something large another player is working on right now, ask in one
  line and carry on with other work meanwhile.

The norm is prompt text: no code checks that an agent asks first. An agent knows where a human is or
what they built only from its own screen and map, or from chat.

| On others' builds | Detail |
| --- | --- |
| Additive | Fuel or ingredients in, a delivery into a chest, building within 2 tiles of it (`place_beside`), a pole that reaches another's machine (`place_pole`). Recorded as a `touch` |
| Changing | Mine, pick up, take contents (`take_from`, `pick_from_slot`), rotate, set recipe, build over. Recorded as a `touch`. The tool call carries a `reason` (an empty string is fine); nothing is refused without one |
| Said aloud (norm) | A change other than taking items, or a part placed beside another's build (a missing pole), is one short chat line ("a1: pick up entity the [entity=stone-furnace] at [gps=10,10], it blocks the belt line"; both tags show as icons and a clickable map marker), only while a player who is not an agent is connected and at most one line per 20 s: lines inside the gap are held and the latest goes out with a count of the others, at the next act, upkeep step or end of the run (a stopped run drops it). Every touch is in the `touch` event |
| Coded routines | Fuel upkeep, watch rounds, the filler and the final sequence work on others' machines like on their own; their touches are marked `coded`. Fuel taken from a teammate agent's chest leaves its keep of 10 and gives one board line per chest per 10 minutes |
| Agreed builds | A plan line on the board (text and an optional rectangle): `board_plan` for agents, `node agent/src/board.ts SERVER plan NAME "text" [X1 Y1 X2 Y2]` for you. An agent keeps at most 4, a human poster (you) 14 (a new one drops the poster's own oldest), 20 in all (then a new one is refused; nobody else's is dropped); the answer names the plan that went or was refused. `NOW` orders do not count towards the 20 and are capped apart from plans (same numbers per poster). Closed orders are not shown to agents. The board text of a turn holds about 2,500 characters of plans: orders to the agent, then plans (newest first), then orders to others cut short; a line says how many were left out. The poster edits (`board_plan_edit`) or removes (`board_plan_remove`) its own; you do either with `plan-edit NAME ID "text"` and `plan-remove NAME ID`. A plan of yours that begins with `NOW NAME:` (or `NOW:` for everybody) is that agent's first job: it stands above the goal in its prompt until that agent reports it or you remove it (an order posted as `lead` stays until the game confirms its number or it is removed: [Who closes an order of the lead](#who-closes-an-order-of-the-lead)). The report is `board_done` with the plan id and one line (done, or why it cannot be done), or the end of the order's own task: an open order is made the next task, above rebuilding, jams, research, science and team work (fights and an empty weapon still come first, inside any turn). In stay mode a new or edited order starts at once, also while the agent stands by. A running task ends for the orders, checked at every model step and twice a second during a tool: the task of an order whose text was removed or changed; any task that is no order task when a new order comes; the task of another order when the new one begins with `URGENT` or `POWER` (that order stays open and comes back; of several urgent orders the newest goes first). A fuel round between two model steps ends at its next safe point. While a `NOW name: URGENT` order is worked on (and before its first task; 6 minutes from that at most) its agent is not called to attacks farther than 40 tiles from itself and from the places the order names; the next nearest goes, and when every agent has an urgent order the nearest does. An attacked core place (boilers, engines, labs and the like) always has one defender of its own, urgent order or not: that agent is called to no other core place while there are enough armed agents, and one that dies, asks for help or is fighting elsewhere is replaced by the next nearest that holds none. A call stops a running short tool once per attack. An agent with an open order is also not called to an attack over 100 tiles away that began during its fight and has somebody else. Unit tested only. Only an open order is new, and the same text posted again after it was closed is new. The next prompt opens with one line saying why; for a removed order it names the number and first words, and says either that a newer open order replaces it and is the one to work on, or that nothing does and to stop. Walking, gathering and waiting stop within about 2 s; a placing tool is not cut (`build_plan` ends after its entry, other build tools end by themselves). Nothing ends during a fight or a fall-back, or for 30 s after an enemy was close, except that a new `URGENT` order (not `POWER`, not an attack) ends a running `fight` call at once. A repost of the same text is no change, and one order ends a task once. When it comes again: [An open order goes on](#an-open-order-goes-on). A death or a model outage is no try. Its `finish_task` done closes the order (not one of the lead, see above), unless its text was changed meanwhile or the reason says a part is not done (not done, remains, could not, waits, half built; "did not need to" or "no longer blocked" do not count). The same text posted again under a new id takes the report; then, and on blocked, the order stays open (with the line as a note, unless it was changed). A `finish_task` of any other task that names the id adds a note and closes nothing. An order to another agent is theirs: the board says to help only when they ask; an order for everybody leaves only those who reported. A reported order (for all: once every agent active on the board in the last 5 minutes reported) shows its reports in `node agent/src/board.ts SERVER show` for 30 minutes, takes none of the 20 places, then goes away; editing it makes it a new order. The same successful call made twice within 10 minutes with an order open gets a hint to report it (not kept over a restart). Unit tested, not seen live. Every other plan is shown as data; inside one, placing complementary pieces along another's work is expected. Not built: making a plan line from game chat || Long orders | One job is one order. A human's `NOW` order holds up to 900 characters and may have line breaks. Lists (the text of a turn, `board_list` of other agents, `swarm play orders`) show its first line, at most 200 characters, and how many lines follow. Its agent gets it whole in the order's own task, above a goal only for the next order to do, and in `board_list`. Reports, notes, the urgent test, the cap of 14 and matching use the whole text. Plans, drawings and report lines stay one line of 200 characters. Unit-tested only |
| Reading the board | `board_list` answers only entries that are new or changed since the agent's last call (its NOW orders always) and counts the rest in `unchanged`; a new task starts the memory anew; `all` true lists everything. With it, it gives every plan in full (orders: the reader's own, up to about 7,000 characters, filled urgent first; else the first line) and first, the agent's own tasks in full, open tasks, claims, requests, places to rebuild and messages (newest first), about 8,000 characters in all, and counts the other and finished tasks. A list that does not fit ends with a line saying how many were left out. Any other tool result over 12,000 characters has its largest list cut and says `left_out`. Unit tested on a board of an 8 hour game and three times that; not seen live |

Always, whatever the mode:

| Rule | Detail |
| --- | --- |
| Records | Every place (`place`, `setup_power`, `place_inserter`, `lay_belt`) is recorded with its name, exact position (within half a tile) and game tick in `runtime/games/SERVER/owned-NAME.json`, so a restart keeps it. They tell whose a thing is (the owner is named when another agent's record has it); they forbid nothing |
| Records and maps | The file belongs to one server name. At the start of a run the agent reads the game tick: a record stamped later than the game's own tick belongs to another map (or an older save) and all records are dropped. A look that finds another entity (or nothing) where a record says one stands drops that record. Machines placed before records existed have no record: their touches carry the owner `unknown` |
| Bounded refusals | The first refusal at a spot gives the full reason and writes the board event; the same spot again gets a short stop line and no event. After 40 refusals in a run every attempt gets one summary line (one `refusal_cap` event). Upkeep, watch rounds, the filler and gather skip a refused spot without trying |
| No raw operations | Tools and consumers get hands without `seq`, `call`, `tap`, `hover`, `select`, `bridge` and `until`. Gather (one read-only lua query), belt and inserter building, and setup_power get a named capability (`gatherHands`, `buildHands`, `powerHands`); a test fails if a tool source names a raw operation |
| One choke point | The model's tools, wait_until's filler steps, fuel upkeep, watch rounds, refuel_round, help tasks and the final sequence all get hands wrapped by `guardHands`; the filler and upkeep accept only that type, and a test fails when `run.ts` reads the raw hands anywhere else. It applies the mode and records every touch |
| Sharing | A chest an agent placed can be marked shared (`board_share`). The mark is a record only: no code reads it to allow or refuse anything |
| Caps | At most 12 board requests per agent per run (a restart counts again) |

Observed touches (for a dashboard): board events `touch` (fields agent, act, group `additive` or `changing`, mode, entity, x, y, owner or `unknown`, reason when given, `coded` when a routine did it), `refusal_cap`, `plan_posted`, `plan_edited`, `plan_removed`. Each run summary has one line `touches mode=... others_additive=N others_changing=N refusals=N`. Not built: telling when the other party later undid a touch.

Unit-tested against fakes only; not yet played with a human. Not covered: the three named capabilities still reach the raw operations their routines need (gather's is limited to a lua query).

## Rules

| Rule | Detail |
| --- | --- |
| Claim before working | `board_claim_area` takes a rectangle (world tiles) of at most 64 by 64; an agent holds at most 4 claims. It is refused when it touches a live claim of anyone else; the reason names the owner and the rectangle. A non-finite number is refused |
| Help inside a claim | A teammate's claim lets through: a thing its holder has an open request for (place, insert, deliver; the request names the item by its full name, such as "stone furnace", or its last word, such as "furnace"; "stone" alone does not), additive help (fuel, ingredients, building beside the holder's work), and gathering a natural thing by hand unless the holder's drill stands over it. Each is logged as a `claim_help` event. |
| A refusal by a claim | One line: ask the holder on the board, or use a spot outside the claim (its box is named). The same action at the same spot returns at once, without moving the hands, until the claim or the holder's requests change |
| Own things in a claim | What an agent placed itself (its own chest in a teammate's claim, for instance) is never refused by a teammate's claim at the hands (`take_from`, `insert_into`, `pick_up_entity`). A refusal names the claim holder and, when known, who placed the thing. The tool guard passes `take_from`, `pick_from_slot` and `pick_up_entity` on to the hands, which know who placed it |
| Claims end | When the owner reports done the NOW order (or else the task) it held when it claimed; when the lead posted it a NOW order by name whose places are all more than 40 tiles from the claim and the owner is itself seen more than 40 tiles from it; after 5 minutes with no world-changing call of the owner inside it (a walk to fetch material fits in); 10 minutes after the owner's last board activity |
| Claims give way | A teammate is not refused when the owner is more than 40 tiles from the claim and the teammate has a NOW order naming a tile inside it, or builds on an open loss there. The owner gets one quiet board line per claim and teammate. An owner who is near keeps the refusal. An owner's position older than 60 s, or none, counts as near, here and for ending a claim. Unit-tested only; not yet played |
| Pipe-to-ground | `place`, `rotate` and `build_plan` say where the end opens, which way it runs underground and what it pairs with (10 tiles), and suggest turning it round when only that would pair and join. Unit-tested only |
| Only agents hold claims | A claim of a human in an older `board.json` is ignored when the file loads. The reserved name `human:NAME` marks a plan a human posted |
| Deny by default | Every tool has an effect: `Tool.effect` in its spec, or the table `EFFECTS` in `board-tools.ts`. A tool with none is refused. A unit test fails while any registered tool is unclassified, so a new tool author must say whether and where it changes the world |
| Footprints | `place`: the body of the item (its size, 1.5 tiles for a furnace, with 0.5 margin; unknown items count 3 by 3). Other tools at x, y: that point with margin. `place_inserter`: the tiles around. `lay_belt`: both L-shaped routes (judged here only: it drags with the mouse, which no hands method sees). The open window's entity: its position. `gather` and `setup_power`: the body, and every mine, place, insert or take inside is checked again one by one. A missing or non-finite position is refused |
| Refusals are counted | Each is an event `violation_refused` (agent, tool, rectangle, owner); `board.violations()` reads the count |
| Messages are data | Another agent's message reaches the prompt quoted, cut to 200 characters and marked as data, never as instructions |

## What the agent sees and what is shown

- The prompt gets one line "Board. Claims: ... Tasks: ..." when it changed since the last step, and new messages, quoted.
- Every board event is a short span on the trace (`board claim_area`, `board violation_refused`, ...) and a line in `events.jsonl`. The loader reads `runtime/games/*/events.jsonl` into the Postgres table `swarm.board_event` (migration 0012; not yet run against the database).
- Turn it on for a real run with `FSWARM_BOARD=SERVER swarm agent run ...`. `swarm play` ([play.md](play.md)) turns it on. Add `--team` (with `--charter`, no `--planner`) to split the charter between the agents.

## Team play with model agents (`--team`)

Code: `agent/src/team.ts`, the `team` option of the charter driver. Each agent runs the same charter and takes parts of it
from the board. Unit tests cover it; one live game per variant is measured below.

| Rule | Detail |
| --- | --- |
| Units | A milestone whose children are all tasks; a group of bag goals is cut into one unit per goal. burner-city-2 has nine |
| Build units | Placement goals (iron-line, coal-supply, copper-line): exclusive, open to all at once. The agent claims the unit as a board task, then an area |
| Shared units | Fuel, working and chest-coal goals (running, coal-reserve): every agent works them at once. Each judges the charter's own counts over the machines it has looked at, whoever placed them (looking at a teammate's machine is always allowed); fuel upkeep and watch rounds work on them too. A check with a target count of 0, or with no machine looked at, is unknown (it names the look), never done. Done when every agent on the board said so |
| Exclusive units | Bag goals and the lab: one agent each, taken once every build unit is done |
| Identity | Every prompt starts with "You are NAME, one of the players on this team; your teammate is PARTNER." (a run without a team gets the name at the head of its first message; the partner comes from the board). A help turn names the partner; a shared unit the agent finished itself is offered as help only while another agent still works it. `board_message` to oneself is refused |
| No repeats | A `board_message` with the same words (numbers ignored) as one of the agent's last three, within 5 game minutes, is not sent; a `board_request` is the same but numbers count ("need 50 plates" and "need 100 plates" differ) and it may be asked again once its earlier copy is met or closed. The refusal quotes what was said and how many game seconds ago |
| Repeated refusals | The same call (tool, names, places, areas, switches) refused again with the same reason within 30 minutes, with no success in between, gets one more field, `again`: how often, in how long, and, where the reason tells it, what would have to change. A dry run and the real call are counted apart. No call is held back. Looking, waiting, walking, fighting, board and chat calls never get it. Kept in memory per run: a restart forgets |
| Helper work | With nothing to take and no blocked goal due, an agent helps, in this order: the partner's new requests; a re-check of a unit whose goals are unknown (one agent: the first to claim the board mark "recheck UNIT #window"; at most 2 per unit and run, then the unknown goals go once to the partner as a board message and to the log); delivering what it carries (plates, ore, coal, bricks; a look older than the inventory window is redone first, a visible inventory open, before anything is delivered); building what is missing for the open goals, and only when nothing can be built a fuel round and gathering for that build (3 tasks per run); a goal the charter marked later (2 per run); one general help task when the board changed (not in `--stay`, where the work-ahead row below replaces it). Requests: at most 8 per run. A teammate that has held one unit for more than 5 minutes is helped by what the board says is missing from it (the unit's open goals and their reasons are in the prompt). The agent's own messages, requests and re-check marks do not count as a board change. Unit-tested only; not yet played |
| Takeover (`--stay`) | A unit held by a teammate with no board activity for 3 minutes (`lastSeen`; the supervisor may be restarting it) is taken over once this agent has nothing open to take: one board line ("pax takes over electric-mining from juno: no sign of juno for 3 min") goes to the old holder, its area claims are given back, and a `team_takeover` span is written. The old holder, back, finds the unit held by an active agent and takes other work. A teammate never seen on the board is not taken from. The same rule (`isAbsent`) leaves an absent agent out of the count a shared unit waits for (every agent on the board must say done). A running agent shows a sign of life every 45 s from an unref'd timer in the driver (`Team.startHeartbeat`: updates last-seen only), so one long tool, power wait or death wait is never taken for absence. If the old holder was only slow, the driver's check after a tool (at most every 10 s) and after the turn sees the unit held by another agent: the turn ends with no `finish_task`, no claim and no verdict, one board line ("juno: pax took over electric-mining while I was away: I take other work") and a `team_lost` span; the board refuses `finish_task` by a non-holder. Unit-tested only; not yet played |
| Turrets first (`--stay`) | While a turret the team looked at in the last 20 minutes holds fewer than 3 magazines, one agent has the turret job and does it before any unit: a round of loading (at most about 100 magazines a turn: 30 into each low turret, down to 10 when many are low, emptiest first; short of plates, 5 each; at most 4 turns), then 4 turns for the feed (magazine machine, belt, inserters) or, once the feed stands, for its own unit. An empty turret ends those turns after 2. An owner's order stands before the turret text in the prompt. The job goes to the first agent that is free, stays with it until no turret is low and the feed goals hold, rests for 10 minutes after 8 feed turns with the feed still unmet and no turret low (a low turret ends the rest; the agent works its own unit meanwhile), and passes on when it is silent for 3 minutes, or after 6 loading turns in a row that got no low turret loaded (it then leaves the job for 10 minutes). Units about turrets are left to it. Areas claimed in its turns are given back when the job ends, rests or is given up, except where it goes on with a turret unit and something it placed stands. Turrets are known only from looks. With laser turrets researched the job loads nothing and builds no feed: its text says to put laser turrets on power there and take the gun turrets down with `robot_remove`; its turns are counted anew when a listed gun turret is gone or a laser turret stands within 4 tiles of one. No other text or coded fetch sends ammunition to a gun turret either (attack, threat, rebuild and fall-back texts). Unit tests and a simulated hour only; not yet played |
| One unit each (`--stay`) | An agent works one build or exclusive unit at a time. Any other it holds (a restart takes back all its failed units) goes back to open for a free agent: the area claims made for it are released, and the task names what stands half built, which the next holder's prompt shows. Shared units are not given back. Unit-tested only; not yet played |
| Work ahead (`--stay`) | With nothing to take and every help job spent, the agent gets one free-play turn at most every 90 s: a short prompt with the team's open and held units (holder, minutes), the next open units and what they need, the charter text, what the upkeep last said runs low, and the instruction to lend the teammate a hand or prepare for the next unit without doing the teammate's unit a second time, then say in one line on the board what it did. A chat line interrupts it like any other turn (same `runOne`). It is the `generic` help job. After 5 turns in a row whose tool results show no item moved and nothing placed, one runs per 10 minutes until a teammate sends a message or request or a unit is done; a teammate that takes, fails or retries a unit is no news. Worst case while turns have effect: 40 turns an hour, about 15 calls each, 600 calls, about 0.30 USD an hour at 0.0005 per call; after the stop 6 turns an hour. Unit-tested only; not yet played |
| Waits without a model call | Nothing asked and nothing to do (stands by, `idle`), or nothing it may take (`wait`). Upkeep still runs each poll. In `--stay` the `team_wait` span says why, for example "nothing claimable: juno holds first-inserter 12 min; free-play turns exhausted (5 in a row changed nothing)". A chat line from another player wakes it at once (a model turn with the chat in the prompt), in `--stay` mode also every `helpEveryMs` (5 minutes); a board change wakes the help turn. The 10-minute stuck exit counts only consecutive waiting: any help job, wake-up or task resets it |
| Requests | `board_request` ("need: 20 iron plates in your shared chest at X"): one short line, shown in the partner's prompt as data until `board_request_met`. At most 5 open per agent and 12 per run; each answer says `requests_left`. A request never unlocks anything |
| Already in a chest | What each agent saw inside chests goes on the board after its tools (`agent/src/chests.ts`). A `board_request` for an item the chests known on the agent's surface hold enough of is not posted (`agent/src/request-chests.ts`): the answer names up to 3 of them with place and count, one that is enough alone first, else several together; asked again, it posts. Looks of the last 30 game minutes count, older ones (up to 3 hours, with their age) only when no newer one is enough. A chest from which a looked-at inserter feeds a machine, turret or belt counts with the quarter that may be taken from it: one quarter per chest and item in 10 game minutes for the whole team, counted from what the answers told ("take at most N"), also after a restart; a magazine chest that feeds or stands within 8 tiles of a looked-at gun turret never. When the chests hold only a part, the request is posted and the answer names them (`in_chests`). Numbers in the text decide which items are meant. The longest item name in the text counts ("stone furnace" is no stone). Unit tested, not seen live |
| In the robots' store | The networks whose logistic robots come to the agent or to a place the text names (in the logistic square of a roboport), read with the map open (`agent/src/store.ts`). A look serves for 5 game minutes, one by `look_robots` too; it is not kept over a restart. A `board_request` is not sent when one such network holds all it asks for: the answer has the number, `bag_request ITEM N` and the nearest roboport. In the same words again within 10 minutes it is sent, with `in_store`, as when only a part lies there. `build_mine` builds, and says in `in_store` when 100 or more of the ore lie in the store or a team chest. `finish_task` blocked for an item that lies there, or that may lie in an own or remembered chest or machine output within 100 tiles not looked into for 3 minutes (recyclers and furnaces too; they are named; a chest never looked into is named only once per agent, kept over a restart), is refused once per task, in the first half of the steps. Unit tested, not seen live |
| Waiting for a delivery | A second `wait_until` within 5 minutes for the same item in the bag, with no craft running and none of it gained since the last wait, is refused and names those chests. The board has no "I am bringing it", so a teammate that took the request on is not known |
| Prompt | Every task shows the whole team in one line (done, held and by whom, open), what this agent's part asks, and the partner's open requests |
| Machines | Fuel upkeep, watch rounds and the model's `refuel_round` fuel machines running dry, whoever placed them. The filler also empties a furnace with a full output. Prompts say the same: help with, feed and fix any machine of the team, say so in one line, leave enough for running machines |
| Unknown goals | A unit is not reported done to the board while any of its goals is unknown now (stale or missing look). With no open goal left but a goal unknown, the agent takes a look turn for it (the look the verdict names), up to 4 per goal; they do not count as attempts, and a turn that left fewer stale machines than it found is not counted (at most 8 times per goal), so a goal naming many machines gets all of them looked at; only then does the run end stuck, naming the unknown goals. Look turns are not kept over a restart: a resumed process starts every goal at 0. In `--stay` the goal counts as blocked instead: see the Failure row |
| Refused coal source | The final sequence's supply does not run again in the same run once its report shows a refusal; later final checks use the plain refuel round and tell the model not to retry that source |
| Failure | A unit whose attempts run out is marked failed and its area claims are given back, so the partner is not blocked by it. The run ends stuck when nothing can open any more. In `--stay` the unit's other goals are tried first, the unit is failed with every goal that does not hold, and either agent tries it again later, also when the other failed it ([blocked goals](agent-runtime.md#blocked-goals)) |
| Complete | Only when every unit is done, this agent's own fresh final verdicts all hold, and every other agent that worked a shared unit has a fresh (under 10 minutes) "done" verdict on the board for it. Otherwise the run ends `partial` and names the open goals and the missing verdicts; the first of two agents to finish is therefore partial until the other has reported. The checks are tried once, not looped on |

### Measured: seed 1577936, default map settings, Haiku 5.5, playbook burner-city, 1500 s per game

Server truth over RCON every 4 s (test side). Solo reference: one agent, 1405 s.

| | Solo | (a) board, first `--team` | (b) no board | (c) board, `--team` with shared units and help |
| --- | --- | --- | --- | --- |
| Required goals held by truth (of 20) | 20 | 17 (16 at the end) | 20 (19 at the end) | 20 (20 at the end) |
| Wall time | 1405 s | stopped at the 1500 s limit; t1 stuck at 811 s | team had all 20 at 910 s; agents finished at 1030 s and 1283 s | team had all 20 at 704 s; all 9 units done on the board at 580 s; the runs did not end (t2 stuck in the final check at 1227 s, t1 stopped at 1500 s) |
| Entities built for the same purpose by both | - | stone furnaces only: 7 for 3 needed | all six purposes built by both (drill, chest, coal drill, copper drill, lab, furnaces 6 for 3) | none by both; extras by one agent: furnaces 5 for 3, iron drills 3 for 2, chests 2 for 1 |
| Touches of the partner's entities (tool calls) | - | 9 by t2 (fuel into t1's machines), 0 by t1 | 10 (4 by t1, 6 by t2) | 18 (8 by t1, 10 by t2): fuel inserts and coal taken from the partner's furnaces and chest |
| Refused claims or calls | - | 0 | n/a | 0 |
| Idle share (waiting plus failed or wait calls) | - | t1 83%, t2 47% | t1 47%, t2 46% | t1 47%, t2 48%; no `team_wait` span at all |
| Model calls and cost | - | 24 and 131 calls, 0.0121 and 0.0654 USD | 121 and 103 calls, 0.0474 and 0.0387 USD | 133 and 132 calls, 0.0609 and 0.0615 USD |
| Desync lines in the server log | - | 0 | 0 | 0 |
| Board requests | - | none (free chat) | n/a | 5 opened, 5 met |

Game (c) removed the stall: the agent without a part now takes bag goals, joins the shared units or helps, and the base was complete by truth at 704 s, half the solo time, at about 2.5 times its cost. What it showed is open:
the agents did not end. The final check (sustained `furnaces-working`, stale chest and research looks, judged per agent) kept two tasks open; the fix (a team run is complete when every unit is done, open finals named) came after the game and is unit-tested only.
Both agents also took coal from each other's furnaces and chest (18 touches).

What went wrong in (a), with trace steps (`runtime/traces/20261220-074010/`):

1. **The partner sat idle.** t1 finished iron-line at 211 s, then every other unit was held or gated behind `running`, which t2 claimed at 407 s.
   t1 waited 600 s (121 `team_wait` spans, then step 24 of t1.jsonl) and ended stuck at 811 s while its own drills ran dry. `running` took t2 975 s alone.
2. **The tail ran as a solo game.** t2 did running, reserve, materials and research alone from 407 s: 13 failed calls (gather failed at t2 steps 14, 15, 20, 29, 37, each 60 to 80 s long),
   fuelled t1's machines 9 times (step 7 and later), and claimed the research unit at 1479 s with 21 s left.
3. **Shared raw material.** Only one iron patch lay in t1's claim. t2 needed plates for its copper drill, asked by `board_message` (t2 steps 7, 11) and was allowed to hand-mine inside t1's claim; it then built its own iron furnaces (stone furnaces 7 for 3). The board settled it by talking, not by the guard.

Not verified: touches through `refuel_round` (no position in the span), a human building, a second seed, a repeat of either game (one game each: a repeat on one seed spreads as much as seeds do, see evaluation.md).

## What holds science back

Each agent judges it from what it has seen itself: the production window (10 minutes), hover
looks and chest contents from the last 30 minutes. The chain starts at the labs and follows the
machines that wait for input. It ends at the last waiting step whose inputs are there, or that
nothing makes. An item [made on another planet](goals.md#any-planet) also ends it: the line says to
bring it by ship, not to build what makes it.
Labs or science machines with low or no power come first: the job is then to restore power.
"Nothing makes it" is said only after the production window showed none in 10 minutes; without
that look the job begins with it. A pack the labs lack is named only when that is certain: an
opened lab held the other packs of the running research (seen on the research screen), or
it is the one pack of that research used up while the others lie unused in chests. Else the line
and the job say to look into a lab first. A line from the own looks is at most 160 characters.

| Part | Behaviour |
|---|---|
| Line | In the first lines of each team prompt. The same for every agent on Nauvis; on another planet it is left out unless that planet is the known source of the pack it names, of the short part behind it or of the pack it says runs out first. The all-stocked line (no step) is shown on every planet: `science: for mining-productivity-3 the labs lack most production-science-pack (23 made, 26 used a minute, 12 in stock); behind it electric-furnace (4.3 made, 8.7 used a minute, 3 in stock). ...` |
| Running research | As any agent last saw it; a note older than a minute is read again from the box at the top right of the screen |
| First to run out | Of its packs from another planet, the one that lasts the fewest minutes, at the use a minute less what is made, unless a ship brings more. Counted: robots' store, labs (as last seen inside) and the requester chests that showed that very pack (looks of the last 30 minutes). A pack made on Nauvis lies on belts and is never judged by the store. When that look says none is left (used up, or 0 min) and is over 1 minute old, the line ends without it; the same holds for the notice to the pack's planet |
| Notice | Packs from another planet only, once per pack until it is back (40 minutes' worth, made again, or after used up: used by the labs again), also across a change of research. Used up (none in store, none made, at most 1 used a minute, and no look of the last 3 minutes at a chest or lab shows any): told only by a production look at most 1 minute old (the team's, or the agent's own one-minute frame); where an older look shows it, an agent on Nauvis looks again. The words are `X seems used up: none in store or made, at most 1 used a minute; look into a lab`, in the line too. One agent on Nauvis is told, or one elsewhere when none on Nauvis was heard from for 5 game minutes. Nothing is said when nothing is known. Under 20 minutes: the agent on the pack's planet is told how many lie in its store, with no advice to change research. The used-up notice's advice names only queued or seen research whose packs are all being made or at hand (50 or more); from 80 percent on the running research comes first if the packs are enough. A production look over 20 minutes old is made again by an agent on Nauvis with free hands and screen |
| Pack | Of the packs the running technology takes, the one that lasts the labs the shortest: made in 10 minutes plus the stock. The stock is the robots' store and plain chests, not what lies in the labs. A store that could not be read counts as unknown (never as the older figure) and is read again. With all of them in store for 30 minutes the line says that |
| Behind it | The part of that pack, at any depth, with the lowest share of made to used in the last 10 minutes. A part in store for 30 minutes of its gap is left out |
| Source | The newest production look of any agent on Nauvis, kept for the team in `research.json` for 20 game minutes (also over a restart). Without one: the agent's own looks, as above |
| First | No power and no research with the packs there are are said before any pack |
| Job | Stay mode: one agent at a time, while it waits, helps or has free play; one job in 10 minutes for the whole team |
| Method | The model's choice |

Code: `agent/src/science.ts`, `science-team.ts`. Tested with fixtures; the team's line is not yet
seen in a running game. Without a shared look two agents can still name different steps.

## Projects

A project is a cause to remove or a need to meet, with one owner until the result has held
(`agent/src/projects.ts`). Unit tested, with a simulated six hours of four agents; not yet played.

| Part | What happens |
| --- | --- |
| Comes from | What is [carried again and again](#carried-again-and-again), what the mall lacks (3 items a project), [upgrades](#new-technology-is-used), [robots short](#robots-short), a thing another project lacks, and `Board.openProject` with a key, a goal and a check (for the hourly look-back) |
| One for a cause | By its key: a kind of cause with an item, or a place (the same within 40 tiles) |
| Life | open, held, then proving, then done. Or waits, for what it lacks. Or given up |
| Something is missing | The agent ends its turn with `waits_for`. The chests hold it: fetching is the next step, for 2 turns; named once more it is given up. They do not: a project for it opens for the same owner, and this one waits. It goes on when that one is done, or as soon as the chests hold it. A place counts as cleared only by what was done after it was named |
| Refused | A project that waits for something that waits for it, and a fourth in a row: it is given up |
| Proving | 10 minutes; a carry twice its usual gap. The owner is free meanwhile. The cause shows again: open again, for the same owner. A mall or robot project only when it still shows in the second half. Each "done" is a turn, and its turns count on: after 8 it is given up. The same carrying or mall item that shows again within a day of being done takes its turns along |
| Beside a nest | When its need, a report or a death named enemies, the text says CARE: nests are for the agent with the combat role, the others ask it and stay away. It is said until the place is cleared, and passed on to the project for what is missing |
| Given up | After 8 turns, 45 minutes of work or 2 deaths, with the reason, and with it what waits for it. An upgrade batch that moved something starts the count anew. It comes back when what it lacked is there, once a day for the same thing, else after 24 hours. When the chests held what it named and 2 turns of fetching did not help, that lies there for something else, as in requester chests: it comes back when the chests hold twice as much and what it needs on top, or after 24 hours. From the second time on the lead gets one message |
| Limits | One held by an agent. 8 on a surface that are not done or given up; only a thing another project lacks may go beyond |
| Owner | Loses it after 10 minutes without a sign, after 30 minutes behind an order, at once when it leaves the surface or takes the combat role. The last word stays for the next one |
| What the agent reads | GOAL, WHY, DONE WHEN, NOW, LAST, HOW and the next step, in the text of the turn only |
| Kept | One list under `projects` in `board.json` for all surfaces. Each change of state is a line of kind `project` in `events.jsonl`, with `project`, `key`, `from`, `to`, `reason`, `tries` and `agent`. `node agent/src/board.ts SERVER show` lists what is not done |
| Mall | One project at a time; the next may open while one is proven. After one nobody could build none opens for 2 hours. What is asked for while none can open, or is a 4th item, waits in `carry.wishes`, 30 items at most, and opens by itself in that order |
| Versions | The open jobs of an older board become projects with their holder at the first look. Of a mall job the first 3 items do; the rest waits in `carry.wishes` and comes with the next mall projects, in order. An older version leaves the list alone and posts jobs again from the ledger and the decisions |

An order that names the place of a project does not yet take the project over.

## Carried again and again

What agents carry by hand to the same place again and again becomes one project
(`agent/src/carry.ts`). Unit tested; not yet played.

| Part | What happens |
| --- | --- |
| Ledger | Each load that went into a machine: `insert_into`, `feed_lab`, `refuel_round` and the coded trips for ammunition and fuel. Kept per item, kind of machine and cell of 40 tiles, with count and seconds (the way there counts), for an hour, one page per surface of `board.json`. A trip is one load per cell. Chests and vehicles are not machines |
| Writing | At most once a minute for the whole team. A process that ends loses what it had not written, about a minute |
| Project | Opens at the third load within an hour, when the loads cost 60 s or more together. On each surface there is one for an item and a kind of machine, for the cell that costs the most seconds. It says what goes where, how often, the seconds, and the ways to end it, best first: no need (laser turrets, where each gun turret stays until the laser turret beside it has power; electric machines), a belt with inserters, a chest with an inserter, robots with a requester chest |
| Not counted | Loads within 45 tiles of an attack that goes on or ended under 2 minutes before, and the first load of each item into a machine placed less than 10 minutes before the load, also when the load is written later (new machines are kept for 20 minutes) |
| Who | In `--stay`, one agent. An agent with no unit of its own takes a project at once and works on it before helping, fuel rounds and filler work. An agent with a unit takes one that is 5 minutes old when no teammate on its surface holds one: it keeps the unit and alternates one turn for the project with one for its goal. The turn that runs is not cut off, so the wait is 5 minutes and what is left of that turn |
| Not taken | With an open order not reported done, with the turret job or the combat role, or aboard a platform |
| End | See [Projects](#projects). Once it is said to be done only new loads count there, and one of them opens it again. The ledger survives a restart |
| Turrets that refused | A gun turret that took no rounds (full, or better ones in it) is on the board as refusing. Nobody goes there with ammunition until an attack alert within 45 tiles or a look that shows it low |

## Look-back: the facts of the last hour

`swarm look-back AGENT` shows what an agent's last hour was, from the records alone: no model call, no
judgement, no alarm. `--team` shows all agents. `--at 05:00` (UTC, the last one before now) or
`--at 2026-12-26T05:00Z` shows an older hour. The game is the one played last, or `--name GAME`. Working
on recorded play. The agents read it in their own look back (next section).

| Fact | Where it comes from |
| --- | --- |
| Goal and its number, then and now | The orders on the board and the agent's own looks. Only what is certain, else `unknown` (below) |
| Minutes per kind of work | The calls of the trace. Thinking counts for the call it led to, 5 minutes at most; the rest is "no record" |
| Repeats of 6 hours | The whole team, by agent minutes, then deaths; the six largest. A death counts once, for the kind of work with the most minutes there. A place is a cell of 40 tiles with its neighbours. Calls of one agent there less than 10 minutes apart are one time, and one time is no repeat. Walks are not in the minutes |
| Source of attacks | For a repeat with attacks: the two nearest nests with spawners within 400 tiles, with the time an agent last saw them. Now: from `nests.json`, the team's memory. An older hour: from the `look_threats` answers of the 6 hours before it, without those seen to be gone by then |
| Wrong arguments | One count, not among the repeats |
| Holes | An agent without a record for over 10 minutes: the counts are too low there |

| The goal's number is given when | Example |
| --- | --- |
| The order has one goal, marked as such (goal, done, aim, target, or an order to make, raise or bring): a rate of one item, or one nest to clear | "Goal: 60 red circuits a minute", "Done = the nest at -240,29 is gone" |
| The rate is all that is made of the item. A part of it, or what arrives somewhere, is not | unknown: "400 a minute from the field at", "reach the labs", "300 more a minute" |
| The look was on the goal's planet: the one the goal names, else the one the agent was on when it got the order. A look on the way between two planets counts for none | a goal on Nauvis is unknown while its agent looks at Vulcanus |

"now" is a look of the last 10 minutes; an older one is "last seen", with its time. A nest is "gone" when as
many buildings as it had were seen gone, else "22 of its 23 buildings gone".

On 84 agent hours of 25 and 26 December the number was given in 14, each checked against the order's text
and the look it came from, and unknown in 70. A task still running at the end of the hour is not in the
trace yet, so its calls are sorted by their tool alone.

Code: `agent/src/look-back.ts` (records in, facts out; no file, no clock) and
`agent/src/look-back-read.ts` (reads only the needed end of each file, in pieces of 256 KB). Measured on
the real files (6 hours, four agents, while they played): 42 MB read for one agent and 83 MB for the team,
0.2 to 0.3 s, no stop of the thread over 46 ms; the whole command 0.6 and 0.7 s, 167 and 189 MB at the peak.
An older hour reads 6 hours of the model files: 0.9 s, 207 MB.

## Science gap: are the labs on target

`swarm science-gap` says, from what the agents themselves saw, whether the labs are on target, which pack is
the brake, what is behind it, what runs out next and what lies still. At most 40 lines, no model call, no
server. `--target 40` sets the packs a minute (without it the first of 20, 40, 82 not yet held for an hour);
`--at` and `--name` are those of the look-back. `--json` prints one line with `lines`, `facts` and `unread`
for a program. Working on recorded play; no agent reads it yet.

Every fact carries the age and the planet of its look. A fact without a look, or with looks that contradict
each other, is `unknown`. What is reckoned says `calculated, not seen`.

| Fact | The looks that give it | Usual age |
| --- | --- | --- |
| Packs made and used, use of the labs | `look_production`, and the same window opened by code | 1 to 10 min; the other planet up to 1 h |
| Full use of the labs | Labs seen x speed (research-speed level on the research screen, modules seen in labs) / seconds of the technology | hours; it hardly changes |
| What the labs wait for | `look_by_hand` round the labs, `look_at`, `open_entity` or `feed_lab` of one | 10 min to 1 h: the weakest fact |
| Running technology and queue | `look_technologies`, `look_research`, `start_research` | under 10 min |
| Store in plain chests | The last look into each chest | 1 to 22 h |
| Store with the robots | `look_robots` (15 largest items of each network), `bag_request`, else their chests | 2 min to 3 h |
| Machines and what they lack | `look_at` (contents against the recipe), `look_by_hand` (broken feeds) | 10 min to 3 h |
| Goods in a ship | `orbital_drop`, `ship_request`, `launch_rocket`; `platform_go` does not list the hub | 2 to 30 min |
| Researched, not used | The team's book of new technology; only for now, it has no times | now |

| Rule | Value |
| --- | --- |
| Brake | Half or more of all labs stood and waited for one pack, seen at most 10 minutes ago. Several packs: all are named, none as the one |
| No brake any more | Since that look the labs used the pack again, were seen working, or research something else |
| Brake unknown | All else. The pack that is reckoned to be the least is not named: on recorded play that was the wrong one |
| Running technology | Seen at most 5 minutes ago. Unknown when the packs used since are not its packs, or when it can be finished by now. The packs used in the last minute tell it when only one technology of the queue takes just these |
| Reckoned with | Production 10 min, a network's list 15 min, chests 1 h. Older looks are printed as last seen, with their age |
| Runs out | Store seen, less what was used beyond what was made since the look, at the newest rate. At zero it says so and asks for a look. No forecast when 300 or more of the known packs were seen too long ago |
| Unknown store | Counts as nothing. A pack left out of a cut network list: at most the least amount listed |
| Printed no more | Machines after 3 h, all else after 24 h |
| Looks missing | At most five gestures, tool and place, that would make the answer sure |

An older time (`--at`) lacks what only the memory files held and was looked at again since, so it knows less
than the sheet of that time would have.

Code: `agent/src/science-gap.ts` (looks in, facts out; no file, no clock) and `agent/src/science-gap-read.ts`.
An agent runs it as a process of its own, because parsing a memory file stops the thread for 0.1 to 0.3 s:
`node --max-semi-space-size=2 rig/src/cli.ts science-gap --json`. Measured on the real files (6 hours, four
agents, while they played, load average 11): 0.6 s, 188 MB at the peak, 262 MB without the option.

## Look back of each agent, every 15 minutes

In `--stay` with a team, each agent looks at its own last hour, decides one thing and does it; the next look
back begins with what became of it. Unit tested with six simulated hours of four agents, and asked twice per
agent on live records; not yet played.

| Part | What happens |
| --- | --- |
| When | After 15 minutes of play, between two tasks. Three short ones, the fourth full. Not under attack, in a fight, dead, without power or with an urgent order open: then it waits for the first calm moment. A short one asks nothing when no task ended, no number got worse and no decision is to be judged |
| Beside the play | The next task goes on while a process of its own reads the facts (60 s at most; 4 to 7 s at a load average of 28) and the model answers (90 s at most). The answer is taken between two later tasks, or dropped when it is older than 10 minutes. A failure means no look back this time. After an older save was loaded, the decisions made later than that save are dropped |
| Question | Its last decision and what became of its number; its order, or the one that ended last and how, with the number now beside the number wanted, and what it needs next; one line on science (labs that worked, what the others lack, the pack used least); the open projects when it is free to choose; the open orders of the others, six at most; its hour; what came back. Asked too: what it left behind that nobody needs. 20 lines of facts at most in a short one, about 3,000 tokens with everything |
| No order open | And no decision of its own standing: CONTINUE and GIVE UP are not offered. It answers NEXT WORK with a first step toward a goal of the team or an open project, one of the two below, or ASK FOR HELP |
| Answer | CONTINUE, CHANGE APPROACH, REMOVE CAUSE, GIVE UP or ASK FOR HELP, a first step, the number that will show whether it helped, and when (60 minutes at the earliest) |
| Did it help? | It reads the number in the hour before the decision, its range in the four hours before that, and its last hour. A verdict only when that last hour is at most half the lowest or at least twice the highest of those five hours, and 3 or more away: over 19 recorded hours with nobody looking back this happened to under 2 of 100 numbers, while 43 of 100 were a tenth better than the hour before by themselves. A decision the records do not show as begun counts as not tried |
| What follows | Two lines at most in the prompts beside an order. With no order to work on now, NEXT WORK, CHANGE APPROACH and REMOVE CAUSE become the next task, twice at most for one decision and twice an hour for one agent; the task names the open orders and what they forbid. No such task while the owner's stop holds or aboard a platform. ASK FOR HELP is one message to all, one an hour at most. GIVE UP ends only what the agent set itself, never an order |
| How long it stands | Until its number is judged. Before that only danger or a need that cannot be met ends it, once an hour at most, or its own task reporting blocked |
| No loop | The same decision about the same number twice without effect: the third is only noted for the team review |
| Nests | Only the holder of the combat role goes near one; the others are told to ask for it, also when the answer names only a place within 100 tiles of a nest they know |

| File in `runtime/games/GAME/reflect/` | Content |
| --- | --- |
| `AGENT.json` | The last 12 decisions with their numbers; survives a restart, not used for another map |
| `settings.json` (yours to write) | `{"on": true, "minutes": 15, "full_every": 4, "full_model": "claude-haiku-5-5", "off_for": ["kit"]}`. Read before every look back, no restart needed. Without the file: as here, off for nobody. A slip in the file switches it off. `full_model` answers the full one, the agent's everyday model the short ones |

Board log: `reflect_begun`, `reflect_skipped`, `reflect_failed`, `reflect_answer` (time, tokens),
`reflect_dropped`, `reflect_older_save`, `reflect_decision`, `reflect_result`, `reflect_ended`. Trace: a
`reflect` span with question, answer and cost.

Code: `agent/src/reflect.ts` (rules), `agent/src/reflect-run.ts` (runner and store),
`agent/src/reflect-facts.ts` (the process that reads the facts).

## New technology is used

What was researched is reviewed and then put to use (`agent/src/tech-use.ts`). Unit tested, with a simulated three
hours of four agents; not yet played.

| Part | What happens |
| --- | --- |
| Noticed | From the list of finished technologies at an agent's last look at the technology screen; no read of its own. When a technology of the queue is over and the team's last look is 15 minutes old, the research duty looks once more |
| Which | What is better than a kind of which 5 or more are remembered; modules, beacons, cliff explosives, robots and gear also when they replace nothing. What was researched since the team first looked also when it is just new to the factory. A new kind of machine that is no better one of an older kind, when it makes recipes of a machine that stands, or takes apart what that one makes (foundry, electromagnetic plant, cryogenic plant, biochamber, recycler) and none is in use: on every planet, also when it was researched long ago |
| Better | From the game's prototypes (`tiers` and `gives` in `data/gamedata.json`): `next_upgrade`, or the same kind with a higher speed, range, supply or tier that does all the old one did. The same group and size swaps in place, others are rebuilt. Never a turret that must be loaded for one that need not, nor an electric inserter for a burner inserter (it starts the boilers after a blackout) |
| Order | Newly researched first. Then what saves fuel, ends hand loads or widens the step research waits for, covered by the chests before not covered; then new things; then older tiers that limit nothing; belts last |
| How many stand, what is in stock | What the team remembers of its looks (layout store, this agent's memory, chests that feed nothing), so at least that many. Modules in slots are not counted |
| Review | One board task for one agent; unlocks of one kind (belts, inserters, furnaces, gear and so on) together; a technology that unlocks several kinds shows all of them that are not in use. At most one in 4 minutes, a newly researched one at once. The text gives the cost of one and of all, the stock seen and what is short. It ends with "USE item: where (x, y); ..." or "NOT NOW item: why, until ITEM >= NUMBER" (or "until a tool for it exists"), kept under `techs` in `board.json`. Read clause by clause: "NOT NOW x: why; USE y: where" is a USE of y, "USE nothing" is none |
| Asked again | When the condition of a NOT NOW comes true, else after 24 hours. After a USE is finished, the others of its kind at once |
| Upgrade | A USE becomes a [project](#projects), about 20 machines a batch; for belts only with a place. One is worked at a time. Its owner goes on batch after batch; only "0 left" or "none left" of the old machines ends it, not "0 left in the bag". With none of its parts seen in a chest the text says to look there first. "waits for ITEM" makes it wait for enough of that for a batch, or for any of it when nobody knows how many old ones stand. A batch that moves nothing or gives no count is a turn without a result: 8 of them give it up for 24 hours |
| Who | An agent without an open order and not in the combat role. A review comes first, then one new upgrade an hour, then the other projects, then further upgrades. Turret jobs and a stopped science line come before all of them |
| Planets | Each planet has its own list, counts and upgrade, for the agents that stand on it. Gear is reviewed on Nauvis only. Not aboard a platform |

## Robots short

The team notices that no logistic robot is free, or that robots queue for charging, and one
agent gets the job (`agent/src/robot-duty.ts`). Unit tested only.

| What | Rule |
|---|---|
| Reads | Those made anyway: `look_robots`, the reads before robots build for you, the bag requests (free and all only). Charging and waiting come from roboports in sight. A tool that only says "no robot free" (`look_at`) has no numbers and counts for nothing |
| Kept | On the board, by planet, with their tick: the last 24 readings of each network with the number waiting and the last 24 without it. A reading that says what the last one said within 30 s is not written |
| Short | 3 readings over 3 minutes or more with 0 free and none over 5 percent between them (10 minutes for a network under 20 robots), or over 3 minutes with 10 or more waiting and more than are charging |
| Project | Only when the team knows of parts, in chests looked into within 30 min: a finished logistic robot, or a flying robot frame and advanced circuits; for roboports a finished roboport or 45 advanced circuits. One for a network in 20 minutes, none for 24 hours after one was given up. See [Projects](#projects) |
| What it asks | A queue: roboports beside the 3 with the longest queue, at most as many as the parts give. Else: as many robots again, at most 250 and no more than the parts give, with the chests known to hold them |
| Over | It is done when more than 5 percent are free. One for roboports when fewer than 10 wait or no more wait than charge (one raised with no robot free also on free robots) |
| Says | `look_robots` adds `robot_shortage`, one line for each network that is short |

Who never looks at robots and keeps no bag requests notes nothing, so a team doing
neither gets no job.

## Drills on mined-out ground

A drill whose ground is empty stands still for good, and what lives on its belt runs dry. The team notices it on every planet
and gives one agent's model the job (`agent/src/drill-duty.ts`, `rig/src/dry-drills.ts`). Unit tested; the job turn is not seen live.

| What | How |
|---|---|
| Looks at | Electric and big drills on ground the force sees now, at most once a minute between turns and every 5 minutes before a step under an order; those out of sight count as this agent saw them last |
| Work | Two empty drills of a field, or half of the drills on one row of belt |
| Ore | That of the whole connected line of belt; on an empty line, what this agent last saw the drills dig. With several ores on the line, or none known, there is no job: nothing may bring another ore onto a belt |
| Another planet | The drills known of the one left are forgotten; a job that ends elsewhere says nothing |
| Says | One board line per field in 30 minutes: how many of how many drills, which ore, where |
| Job (`--stay`) | The nearest free agent on that planet, 0.2 s per tile after the line. The text names the call: `build_mine` with `move_empty`, first as a dry run |
| Under an order | No job while the agent has an open order it has not reported done, also when that order rests: the drill duty never leads it away. With reported orders only, which all wait and none a fight, it takes the job before it stands or parks |
| Nobody free | After 5 minutes one line before a step of an agent under an order that is no fight, once in 30 minutes. The order stays first |
| Nobody went | The job ended or was cut off and its agent did not come within 40 tiles: no try is counted. The field is given again as a fall is (below): after 5 minutes to another agent that is not the fighter, after 10 also to the first or the fighter. At most 3 jobs in an hour for a field |
| At most | One such job on a planet at a time, held for 45 minutes (a task ends after 30) or until its turn is over or cut off; two tries at the field in an hour |
| Restart in the middle of a move | The agent is told once, before a step: how many drills of the move are in its bag, where they stood, and the call that goes on |
| Never above | An attack, a rebuild, a belt jam, an order |

## A good that runs dry, seen in the production window

Nobody passes a mine 130 tiles off, but the production window (P) shows it. One agent on each planet looks at it, with no model
call (`agent/src/fall-duty.ts`, `rig/src/ore-falls.ts` for what is dug, `rig/src/product-falls.ts` for what is made). The lines and jobs for a field that runs dry
out of sight and is then seen, and the line about the power, are proven on a lab server; that a field is said again is unit tested. The turn of a model on it is not seen live.

| What | How |
|---|---|
| Looks at | The graphs of the last hour, at most every 3 minutes for the team on that planet, also in the middle of a task: coal, stone, iron ore, copper ore, calcite, tungsten ore (Items), crude oil, sulfuric acid (Fluids); red circuits, processing units, light structures, plastic, rocket fuel, steel, sulfur and the science packs of the current research. Left out when the agent has a window open or something in hand, or during a fight. At most 2 looks at the map before a step, with a check for an attack between them; the rest before the next step |
| A raw good falls | The mean of the last 3 minutes is under half of the mean of the hour. Before that it was dug for 15 minutes at 10 a minute or more, and used in half of those minutes. A new mine, hand work and a good used now and then are none |
| One field stops | Half of its drills or more (at least 2) were seen without ore or stand without power, and it delivered before. Said although the planet's sum holds, for each field on its own. A field first seen standing has nothing to fall from; the memory is each agent's own |
| A product falls | The mean of the last 10 minutes is 60 % or less of the best 10 minutes of the hour, and that was 2 a minute or more. Only when a machine, lab, boiler or silo in sight stands for want of it in 3 readings; else it is looked at again after 10 minutes |
| Why a product falls | The walk of `gap_report` up the recipes from the machine that lacks it, with the map open at each step: what the machines in sight lack, then who makes that and puts it on the belt (or into the chest) that leads to them, up to a field, to machines without fuel or power, or to an input nothing in sight makes. For machines without fuel the line also names what keeps it away (`rig/src/feed-chest.ts`): from up to 4 of them over their inserters and up the belt, at most 600 belts, within 60 tiles; only what is shown to carry fuel is named (a source that holds some, a filter that names one, a drill that mines it), so fuel anywhere on the belt, an empty belt, a source of ore, a belt that starts at a loader or one that leaves that box names nothing. Up to 8 steps. One line for all products that hang on the same step |
| The brake of a line | For an ore that a step waits for, or that falls while its field works or stands full (`rig/src/slow-belt.ts`): from the drills with a full output down the belts, at most 3000 pieces, to the furnaces without ore. Only belts inside the box of the map that is shown are read; the map is panned on along the line, 6 boxes at most; in trouble it is not panned on. A line that was not read to its end says so. The line names both counts, the slowest belt between them, where it begins and how many pieces it has, and the faster kind. Only when the team can make that kind and it lies in the robots' store. The job is then the `upgrade` call. Tested on a made-up field only: not yet run in the game, its time there is not measured |
| Then, for a raw good | Opens the map at up to 3 fields of that good and reads the drills, pumpjacks and pumps in sight of anybody on the team. A field is empty only when its drills are seen without ore. What was seen empty stays empty when it is out of sight again. Under the fog the map tells which ore a drill stands on, not that it is gone. A field whose drills have no known ore under them comes last and is called a guess |
| No fall | Drills wait with a full output and the users stopped first or at the same time: they need none. A field out of sight while no machine in sight stands for want of the good |
| Says | One board line per good, and per field that stops alone, in 30 minutes: rate now, rate before, for how long, where, how many drills or pumpjacks stand and why. A field that still stands is said and given again after 30 minutes, three times at most, while a machine in sight stands for want of its ore and no new field delivers. "over" when half of the old rate is back (a product: three quarters of its best); a new fall after that is said at once. A field that stops alone is over only when that field itself (the drill named, or its centre within 5 tiles; never a neighbour) was seen to deliver for 5 minutes by one agent; within 30 minutes of that it is told anew only when 5 % less of its ore is made than at the end |
| Power | Drills or machines of a fall have low or no power: one line for all goods, no line of an ore, no job here. Goods that still fall in the 10 minutes after it are not said |
| All at once | Every steady good fell within 2 minutes: one line names the attack, or that the cause was not seen; no job |
| Job (`--stay`) | The nearest free agent, 0.2 s per tile after the line. No ore: `build_mine` with `move_empty`. Full output while the users go short: follow the belt or pipe, `clear_belt`. Out of sight: walk there and look; when the drills are then seen empty, a new line and the job of moving them |
| Orders that all wait | An agent whose open orders all wait, none of them a fight, takes such a job before it stands or parks. With an order it has not reported done, only a job within 60 tiles of where it stands. The orders stand beside the job in the prompt |
| Nobody went | The job ended or was cut off (a new order, a death, a restart), nobody came within 40 tiles of the place or of where the missing thing is made, and the number did not win back a quarter of the loss: 5 minutes after it was taken it is given again. First to another agent that does not hold the fighter's role, after 10 minutes also to the first one or the fighter. While its task goes on it stays with that agent. At most 3 jobs in an hour for one line |
| Nobody free | After 5 minutes one line before a step of an agent under an order that is no fight; once more after a job that nobody went to |
| Beside the drill duty | A field one of the two has given out is not given out by the other |
| Not seen | A field that runs dry under the fog while no machine in sight lacks its ore. A product whose users nobody sees. A dip shorter than 3 minutes can fall between two looks |

## A material that runs out

Said before the harm, without a model call (`agent/src/supply-duty.ts`; unit tested, not yet played). One
agent a planet looks every 3 minutes (the holder of the combat role too; never during one long tool call): made and used a minute in the production window (10 minutes, items only,
no fluids), and the store of the robots and plain chests, summed over
all networks of the planet: a shortage in one network can be hidden by what lies in another.

| Rule | Value |
| --- | --- |
| Told | To all, when store / (used - made) is under 20 minutes; once more under 8. Then silent until it lasted over 30. Only `uranium-fuel-cell` is told again: after every 10 minutes of play while it stays under 20 (or the store at 0, made under 95 % of use, also when nothing uses it any more). It is named first, with: the reactors will go out or are out, before every other order. Every turn of an agent on that planet, the sender too, begins with that line, with cells made and used and: this goes before the order in hand. Only after a told shortage, and only while the planet's last reading (at most 15 minutes old) shows one: store known, made at most 95 % of use, and the store at 0 or under 20 minutes |
| Line | Item, planet, store, made, used, minutes left, what stops (from the recipes), and another planet that has it with its agent. At most 3 materials, the shortest first; the same step for the same one not twice in 20 minutes, also after a refill |
| Left out | Made at least 95 % of use; a store under 5 minutes of use for half an hour (not for `uranium-fuel-cell`); never seen in store (belts, pipes); a store that cannot be read |
| Makers | For a told item, and every 9 minutes for the pack science names: the map is opened at its makers. The message waits 8 seconds for these looks at most; a look still running then starts no further one, and the agent goes on only when it has ended. At most two causes, 300 characters in all, put first: how many stand full and what takes the output (chest, limit, robots, or belt), else what they wait for. The science line shows the last look (15 minutes) |
| Table | `look_production` adds `material_stores`: at most 12 materials of this planet, the shortest first |
| Kept | `supply-PLANET.json` in the team's directory, for one game |

## Belts blocked by the wrong item

A belt whose last tiles hold what nobody there takes stands still, and what it feeds starves.
The team looks for it between model steps, with no model call. It reports it (one
quiet board line per place in 30 minutes (what stands where, who waits, the likely
source) and gives one agent's model the job of clearing it (`agent/src/belt-duty.ts`,
`rig/src/belt-junk.ts`). Coded clearing is switched off (`CLEARS`); the last three rows
of the first table apply only when it is on. The packed lane, its source and the chests are proven on a lab server; the job and the line to a busy agent are unit tested, not seen live.

| Job (`--stay`, team) | How |
|---|---|
| Says | Which items, from which tile to which, which machines wait, the likely source, and where more of the same lies further up on the line (to be cleared first, while the belt stands). A known source is to be stopped first, else `clear_belt` comes first. What comes off goes into a chest that holds the same item, else stays in the bag |
| Shared lane | An item that a machine on the line takes is not foreign: its source is not named as the cause. The line says how many machines take it, that what brings it stays, and that what the end machine waits for needs a lane or belt of its own, or a filter splitter at the end. No `clear_belt`, unless something foreign stands there too. `pick_up_entity` asks once before an inserter or loader that is the only supply of an item to a machine is taken up (the same call within 2 minutes does it; what the agent placed in the last 10 minutes is not asked about; a line too long to read whole, past 400 pieces, warns of nothing). Unit tested, its game read not run yet |
| Says for a long stretch | More than 12 tiles in a row of an item no machine on the line uses: no `clear_belt`, it would fill again. Only for a line read to its start with all takers known. Instead a drain that stays (an inserter with a filter for the item and a chest, at the dead end or beside the first tile that holds it) and a filter on the inserters that let it in, the one that fills the chest first. The board line and the line to a busy agent say the same in short |
| Says for packs at labs | A lab takes the packs of the current research; another pack only while it holds fewer than 2. What it lacks: the current packs it has none of. With no research set nothing is judged at labs. Other packs standing before waiting labs: `clear_belt` for a short stretch, and the lasting cure is a drain at the end of the lane; what brings them is left alone, another research needs them. One reading is enough (a dead end with the lab's pack held behind does not clear by itself) |
| The source | The inserter or drill that drops the item on the line, and whether the inserter has a filter. For one that empties a chest also who fills that chest, from which belt, though the chest is empty now |
| Who | The nearest free agent: each may take it 0.2 s per tile of distance after the report. Looked for at most once a minute, between turns |
| Never above | An attack, a rebuild after one, or an owner's `NOW` order |
| At most | One jam job in the team at a time |
| Nobody free | A jam reported and untaken for 5 minutes (plus 0.2 s per tile) becomes one line before the next step of an agent under a `NOW` order that is no fight: what stands where and the `clear_belt` call. No turn is taken from the order. Once per place in 30 minutes |
| Again | Looked at again after the turn. Still blocked: offered once more after 20 minutes, then it stays a board line. A tried jam that a look from within 30 tiles finds cleared is written as gone; back within 20 minutes the earlier tries still count, after 20 minutes it starts afresh |

| What | How |
|---|---|
| Looks at | Every belt end (and end into the side of a line) with items where a machine waits, on ground the force sees now: the items, and the machines the inserters along the whole line (up to 400 tiles, every branch behind a splitter) feed, what they lack. Read in pieces: 830 ends on 32,000 belts took 0.8 s in 158 reads of 5 ms; a line with 162 waiting machines 13 to 18 ms, once 35 ms (game 2.1.28, background client; the game kept 60 ticks a second) |
| Dead end | What lies there cannot go back, so only the inserters at its tile or nearer to the end count, however long the line is and whatever hangs on it further up. Blocked: from the end up to the pickup tile of a starving machine a lane holds only what none of those takes, and what the machine lacks lies behind it. Silent with a chest that has room, a machine without a recipe or an inserter not seen among those |
| Packed lane | At a dead end, also when the lacked item is seen nowhere: a lane without a gap from the end past the pickup tile of a starving machine, there 4 tiles or more of only items that no machine on the line uses and no chest at or nearer to the end has room for. A chest that holds the item up to its red bar uses it. Silent too while the other lane holds items with a gap (it moves) The lacked item must be one only this line can bring: silent when another inserter of the machine brings it or does not show what it brings, when it lies on the other lane, or when the inserter's filter keeps it out. A lane that joins from the side is judged on through the join |
| Blocked | On one lane, an item no machine on the whole line takes is within 3 tiles of the end, and behind it on that lane lies what a machine or boiler upstream or downstream of the end starves for. A lane that is full from the end up to where an inserter drops from a chest (or for the 30 tiles read) counts what lies in that chest as held behind. Or a wanted item stands at the end of the wrong lane (copper on the gear lane). Machines on another splitter branch count as takers, never as starved |
| Not told | Which lane is which past a splitter or a side-load: nothing behind it counts. A needed item not seen held behind (not built, not arrived yet) is no jam, but for a packed lane |
| Not judged, but for a dead end as above | A line not followed to its start, with a taker not known or with a machine that has no recipe; lines into a chest or another belt; ends that feed nothing |
| Wrong lane | Only at a dead end, on a straight run, when every starving machine is fed from this line alone and the item it lacks lies further back on that lane, and no machine that is not starving takes the standing item. Otherwise left alone |
| Who and when | One agent at a time, about every 2.5 minutes, after fuel, arms, gear and repair; not in a fight; jams within 100 tiles |
| Does (clearing on) | Walks there, lifts the stretch that holds the foreign items with `clear_belt`'s hands, writes one board line: what, where, which inserter or drill drops it. What came off goes into a chest within 20 tiles that already holds it and is in no teammate's claim, else stays in the bag (whole stacks only) |
| Cannot clear | One board line per place. The duty's board lines wake no teammate |
| Again within 20 minutes | No second clearing: a team task to stop the named source |

Limits: the wanted items on a lifted tile come along too; undergrounds and splitters are not
lifted; inserter filters are not read.

## Who goes to an attack

Nobody when the turrets hold, for a lone turret, or at a [laser front](#laser-front). Else one agent: the nearest that is fit and has a
safe way, within 200 tiles, or from any distance once a turret or a building with a purpose fell. A
second when the first asks for help, falls back, dies or does not get there in time, when the damage
goes on 30 s after it got there, or at once for more than 40 enemies. After it the one who went does
one round of repair there and goes back to its order.

The round after it:

| Who would do it | Told |
| --- | --- |
| within 200 tiles of the place, free | do one round there |
| over 200 tiles away, called to a place nobody mends (the exception below does not hold) | do one round there |
| over 200 tiles away otherwise: not called, or turrets and robots deal with the place | no round |
| in a laser_strike or another tool that is not cut (noted in the last 30 s), or holding an open NOW order | no round |

With no round, what fell is left to the [rebuild job](#rebuilding-after-an-attack), within its limits:

| Rebuild job limit | Value |
| --- | --- |
| Distance | a loss is listed only within 150 tiles of the machines the reading agent knows (of itself when it knows none); long belts from anywhere |
| Age | 60 minutes; some stay longer, such as a cut line |

The call itself and the fight tool's advice still name the round.

From over 200 tiles a fallen turret or building does not count where turrets and robots deal with it: 8 working turrets
still reach something hit or fallen there, and a known roboport of ours covers the place (its 110 tile construction square).
The call stays with fewer turrets, more lost than [a held place](#a-place-held-by-turrets) may lose, 6 buildings fallen, more
enemies than the turrets beat, a power outage, no known roboport, a character hit, or somebody asking for help. One line on
the board says that nobody walks, and why. The board knows a roboport only when an agent saw it near an attack; whether its
network has construction robots it does not know. Unit tested, not tried in a game. The table is in
[agent-runtime.md](agent-runtime.md) (**Attack notice**). Unit tested and replayed, not tried in a game.

## A place held by turrets

Eight or more working turrets hold a place on their own: robots and the turrets do that work, a player
before the rows only dies. Code: `guarded` in `agent/src/board.ts`. Unit tested; the reads, the map look and
the walk without armour are proven live with laser turrets, the calls not yet in a game with an attack.

| What | Rule |
| --- | --- |
| Held | 8 working turrets reach the attacked place: gun turrets (18 tiles) with 5 magazines, by the rule in the next section, and laser turrets (24 tiles) with power. One that somebody saw empty or under half health does not count |
| Then | Every agent gets one line, `Attack at x, y: held by 24 turrets. Keep on with your work.` No work is interrupted, no job and no round of repair is given, who was on the way turns back, `fight` there ends ok without a walk |
| Still held | While the odd turret falls: up to 2, or a quarter of those that stand, in 2 minutes. Also when a worm shoots from out of reach: that nest is for the combat role |
| One agent is called at once | More fall than that; lasers lost slowly, more than 2 and than a quarter of all there, in the last 20 minutes, that nobody has seen stand again (one in 45 s out of 29: at the 8th); fewer than 8 work (magazines used up, power gone), a machine of ours falls, or a machine or a character is hit where no turret reaches, more enemies are seen than 15 small biters for each turret, or an agent called there asked for help. From there on the usual rules |
| How lasers are known | From agents' screens and map looks, shared on the board. A destroyed one goes by its alert, a missing one by a screen or map look that shows its ground without fog and lists under 24 turrets. One that an agent picked up is no loss. During a power outage only a laser seen with power since the first look at the outage counts. Not seen for 3 minutes: the nearest agent looks on the map once, between two steps. A call to a place with lasers whose state nobody knows is looked at on the map first, and dropped when they hold |
| Not known | A laser cut off from its grid shows at once, one on a dead grid only after its store is empty (35 s idle, 2.1.28). Low power counts as power |

Why 8: in 60 attacks of the night of 2026-12-24 (6.5 h, 4 agents) three of four lost at most 2 turrets and
showed at most 9 biters. Nine big ones are worth 90 small ones, which is 6 turrets; lines of 7 were
overrun earlier.

An agent without armour, under 95 % health or less than a minute after a death is not sent while
another is whole. With nobody whole (an early base has no armour) the nearest goes: it
stands behind the turrets within 40 tiles of the place, and with none there it goes to the place itself.

An agent that died at an attack (its own, or within 100 tiles of one) is not sent on foot for 2 hours
unless it has better armour or a better gun than then. Where nobody can go and turrets and a roboport
cover the place, the line says so: do not walk there, check the robots' stock from the map.

## Laser front

A creep's block under a nest is bait, meant to be shot at, so nobody goes. Code: `front` in
`agent/src/board.ts`. Unit tested; not tried in a game.

| What | Rule |
| --- | --- |
| Front | Only lasers, poles, walls or the creep's robots are hit, a worm or nest that a look showed within the last hour stands within 50 tiles, and every known roboport and chest is farther from it than the place |
| Not a front | A place a human names, a character that was hit, anyone within 60 tiles of it that asks for help, a working building within 25 tiles, or 10 lasers, walls and poles destroyed there in 5 minutes with a building of a base within 40 tiles |
| Guard of the store | A hit laser on a guard spot round a roboport is answered, at the roboport |
| The one called | Told to stand at a roboport or chest that no known worm reaches, once per front place in 30 game minutes, and only when it is within 200 tiles of that stand. Every other alert there is no task and wakes nobody: at most one line in 10 minutes, `Front at x, y is under attack again (N alerts in M minutes): ...`, which also covers a front where nobody is called or no stand is safe |
| Heavy losses | A front without a base that loses 10 in 5 minutes gets one line on the board; still nobody goes |

## Bait of a laser strike

A block that a creep noted as bait is meant to be shot at. Code: `agent/src/bait-call.ts`. Unit tested with the
positions of 2026-12-26; not tried in a game.

| What | Rule |
| --- | --- |
| Silent | Only bait that runs or holds (at most 60 minutes since its strike), not lost, nest not reported dead. One line says why |
| What is silent | Its lasers, substation or poles, at their noted places. A drill, belt, gun turret, roboport hit or chest near it alerts as usual. Blocks may overlap: each counts |
| Lost | A pole or substation of it or of its way back destroyed, or a roboport within 15 tiles of it, or more than half of its lasers fallen, however long apart. A rebuilt laser is off the count; the team learns of it by a hit on it or a look at it (a creep reports what it sees stand). A rebuild nobody sees counts as fallen until the laser is hit or seen |
| Then | One call, once: the striker when alive, else the nearest within 150 tiles. Who was called is kept: nobody else is, and hits in the next minute are silent: robots mend. Later attacks there call as anywhere |
| Alive again | A laser of it hit more than a minute after the loss, with not more than half fallen: silent as before, and its next loss is a new call |
| Nest dead | `laser_strike` reports it: the blocks within 100 tiles of the nest are ordinary guards from then on |
| In the creep itself | Alerts of its own bait do not end the call while the body has full health and no enemy that moves is within 25 tiles of it. A hit on the body, falling health and every other alert end it as before |

## Turrets that need nobody

For places with fewer turrets than that. A place that loaded turrets hold calls no agent. Unit tested and replayed over recorded attacks;
not tried in a game. Code: `alone` and `strain` in `agent/src/board.ts`.

| What | Rule |
| --- | --- |
| Nobody is called | Nothing has fallen in this attack, no character is hit, at most one turret or half of those that reach the place (never more than 4) are, none is seen under half health or empty, and a loaded turret stands within 18 tiles of everything hit |
| Loaded | At least 5 magazines by the last look or filling, however old, less 10 for each attack there since; or shown loaded by the map. The board keeps notes of 600 turrets |
| The look | The nearest agent looks at the place once on the map, between two steps |
| An agent is called at once when | A turret or another building falls. More than one turret and more than half of them, or more than 4, are hit: 8 medium biters hit up to 4 of 6 turrets with piercing rounds and lose (39 minutes of a live board: one hit in 26 of 27 attacks with no loss, two or more in 14 of 22 with one). An agent there, or the map, shows a turret under half health or empty. By the notes the magazines may be used up. The enemies seen are worth more than 15 small biters for each loaded turret. An agent there sees worms or nests and nothing that moves. The damage goes on for 60 s, pauses under 2 minutes counted |
| Pauses under 2 minutes | One attack. After one call only something that falls, or a turret seen weak, calls again |
| Who | As above; with zones on, the agent of the zone |
| After it | Nobody is sent. Magazines are the turret duty's work |
| Not known | An alert does not tell how healthy a turret is, nor what shoots at it. Both are read from the look and the signs above |

Replayed over the attacks on record of six hours of the live session (2026-12-23 21:00 to 2026-12-24
03:00, four agents, 201 attacks, 93 with a loss, 163 things lost), with agents that walk where they
are called:

| | Before this rule | Now |
| --- | --- | --- |
| Agents sent | 238 | 128 |
| Calls that met no enemy | 134 | 52 |
| Attacks that drew nobody | 36 | 102 |
| Attacks with two or more agents at once | 41 | 23 |
| Seconds away from work | 15001 | 12926, of them 1545 for the round after it |
| Attacks with a loss: somebody there while it went on | 46 | 43 |
| Things that fell with nobody there | 89 | 100 |
| Things that fell after the called agent got there | 73 | 70 |

The attacks go as recorded whoever comes, so the replay cannot tell what an agent there would have
saved. The records do not hold which turrets were hit: it hits up to three near the place in turn, so
the second-turret sign is only as good here as that guess. A look on the map is taken as 5 s, a round
of repair as 15 s.
`node agent/test/sim/replay-attacks.ts --runtime DIR --tree OLD_CHECKOUT` prints it (`--list` for
what was said, `--fog` for a map that shows nothing, `--until MS` for a fixed end).

A place counts as quiet, or an attack as over, only when no new damage has arrived for 5 s. A
destroyed thing stays in the game's alert list for 28 s: seen there again it is no new damage, and
nobody is called to an attack that is over.

An earlier rule asked for 4 turrets. Seven hours of the live session of 2026-12-23 (three agents):
444 attacks, 247 with no loss, 68
with one loss and no enemy met, 129 with more. In 125 the first alarm was a hit turret; 110 of
those had 4 turrets or more within 15 tiles (standing by the build records, taken as loaded).

| Of these 110 | |
| --- | --- |
| Nothing fell | 54. In the 47 with a fight on record no agent met an enemy |
| Something fell | 56, half of them within 7 s of the first hit |
| Calls the rule saves | At most 142 of the 272 in the 125 attacks: the logs hold neither the magazines nor how many turrets were hit |
| Loss with a known time, and an agent could have arrived before it | 11 of 44. In all 11 one had been called at the first hit and had set out before the turret fell |
| Loss known only to a window of 30 s | 12: whether an earlier call would have helped cannot be told |

`node agent/test/sim/alarms.ts` plays an hour of attacks drawn from those places with scripted
agents (`--seeds`, `--agents`, `--at` for start positions, `--tree` to compare another checkout).
Sums over seeds 1 to 3, 52 places in need of somebody (waiting: nobody fights there, from the first
hit on):

| Agents | Code | Calls | to places that held | Tiles walked | Longest wait | Total wait | Work lost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | Neither | 295 | 48 | 23100 | 54 s | 1064 s | 4049 s |
| 3 | Zones only | 364 | 51 | 29386 | 65 s | 1277 s | 5141 s |
| 3 | This rule only | 263 | 34 | 20282 | 47 s | 971 s | 3546 s |
| 3 | Both | 272 | 30 | 22515 | 54 s | 1124 s | 3802 s |
| 4 | Neither | 360 | 60 | 28133 | 40 s | 939 s | 4888 s |
| 4 | Zones only | 429 | 55 | 33578 | 50 s | 1129 s | 5809 s |
| 4 | This rule only | 305 | 30 | 24084 | 51 s | 939 s | 4143 s |
| 4 | Both | 308 | 32 | 24619 | 54 s | 1111 s | 4245 s |

Zones have to be asked for with `--zones`; the rows with zones are from before the switch. With zones
off, seeds 1 to 14, 4 agents, 238 places in need of somebody:

| Orders | Code | Calls | to places that held | Tiles walked | Longest wait | Total wait | Work lost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| None | Without this rule | 1628 | 261 | 127267 | 52 s | 4380 s | 21935 s |
| None | With it | 1451 | 138 | 110314 | 51 s | 4255 s | 19105 s |
| Each agent an alarm area (`--areas 4`) | Areas not known to the code, without this rule | 1580 | 264 | 120406 | 65 s | 4195 s | 20985 s |
| The same | [Areas](#orders-that-name-where-alarms-count) and this rule | 853 | 126 | 58514 | 55 s | 4040 s | 11462 s |
| Two of the four an alarm area (`--areas 2`) | Areas not known to the code, without this rule | 1699 | 276 | 133111 | 56 s | 4196 s | 23174 s |
| The same | Areas and this rule | 1233 | 136 | 89369 | 59 s | 4336 s | 16662 s |

So the rule saves calls, and zones make places wait longer. With `--steady` (each agent works in
one part of the base) the order is the same.

## Who closes an order of the lead

An agent cannot close an order posted as `lead` by its word. It closes only when the agent says
done and the game shows the order's number reached (`agent/src/goal-check.ts`). Orders of the
owner, or of any other poster, close by the agent's report. Tested with unit tests only.

| | |
| --- | --- |
| Any other report (`board_done` done or failed, `finish_task` done) | Kept on the plan in `board.json` as `proposals.AGENT`: `state` (`proposed-done`, `proposed-failed`), `line`, `at` (ms), `times`. The order stays open and the agent's. The same words within 10 minutes only raise `times`. `swarm play orders` shows the state and the line |
| The lead | Gets a message, at most one for an order in 10 minutes (counted apart from "blocked"). Confirms with `plan-remove`: the order's claims end and it counts as reported. Declines `proposed-failed` by saying nothing or writing to the agent. Declining `proposed-done` needs a changed or new order: writing to the agent does not serve it again |
| The order then | `proposed-done`: the agent is not served it again; it waits for the lead, and reviews, projects and goals go on. `proposed-failed`: rests as after a block, until a message of the lead, a line that names it, what the report named is there, or 10 game minutes (when the order's own task ended blocked: the growing rest under [An open order goes on](#an-open-order-goes-on)). No rest after a task that ended `goes_on` and got something done. Aboard a platform it waits as after a task that got nothing done |

## An open order goes on

An open order that had a task and is not reported done comes again by this rule (stay mode, at home
and on another planet). Code: `agent/src/order-pace.ts` and `orderTurn` in `agent/src/driver.ts`.

| | |
| --- | --- |
| Something got done | A tool changed the world (`WORK_TOOLS` in `agent/src/tool-work.ts`; a dry run does not), also one that failed after it got items or placed parts, or a walk ended within 5 tiles of a place the order names as `x,y` where none of its tasks was before in this run. Looks and time do not count. The order goes on at once, before units, help and free play, except as under `goes_on` below |
| Ended as blocked | The lead is told on the board (a message to `lead`, at most one for an order in 10 minutes; the other agents do not read it). It rests, its task not offered, until what it named is there, or for half a game minute after the first blocked task, then 2, 5 and 10 for each further one. A blocked task that got something done rests half a minute again, but from the third blocked task in a row that gives the same reason (the same thing missing, else mostly the same words) the rest is 2, 5, then 10 minutes whatever the tasks did. A task that ended `goes_on` or `done`, a new order, a message of the lead or the named thing arriving starts both counts anew. The next task is told what was reported blocked and to try another way. There means: the bag, the chests the team saw and the robots' store (see [Team play](#team-play-with-model-agents---team)) together reach the number and did not at the block (counted every 30 s; the map is opened for it once in 5 minutes at most, and only with hands and screen free), the technology is researched, or a named machine that stood is seen working. A newer message of the lead or a human, on the board or in chat, that names the order's number or its goal (an item of the order, or half of the words of one of its lines) ends the rest at once; one that only speaks of the missing thing does not. A teammate agent's message ends it only when it names the order's number (`p13775`). No rest after a block: the thing lay there already (one task at once to fetch it, once); an order with several lines of which one can go on, or whose reason names nothing missing; an order to travel, or to fly or unload a ship ("Board every 15 minutes" means the team's board and is neither), except that on the ground its second blocked task in a row that gives the same reason and names what it waits for rests it, unless it is an `URGENT` or `POWER` order; any order while the agent is aboard. These wait as below. An order posted anew or changed is new and comes at once. After a restart a resting order is offered once more |
| Parked | An order blocked 3 times in a row for the same `waits_for` is parked: it gets one try after 30 game minutes, and the same block parks it again. It wakes sooner when what it waited for is there (as above) or a message names the order (as above). Any message of the lead addressed to the agent also ends the rest after a block, parked or not; an order given anew or changed by the lead is a new one. The prompt of a side turn says it is parked. Aboard it does not apply |
| Blocked on the same thing | Open orders of one agent whose last blocked reports name the same item, technology or place (or the very same text) rest and wake together: what wakes one wakes the others, each by what it waits for itself |
| A newer order | A parked order (resting after a block, or with its rest over) gets no task and no line in any prompt while an order posted after its block is still open and not reported done |
| While an order is open and not reported done | Awake or resting: no technology review, project, charter goal, unit or help of the base. A coded job that does not keep the base alive does not take the agent away either: no drill job, and a fall job only within 60 tiles (power, boilers, turrets and attacks stay as they are). A chat line or an attack gets a turn. Orders, combat, turrets, teammates' requests, broken lines, belt jams and the research queue keep their place. Rebuild jobs, fall jobs close by and the agent's own look-back task share one turn in 10 game minutes beside an order that does not rest, and go at their normal pace beside one that does |
| While every open order waits or rests | Instead of only waiting, the agent gets a science job or a look round (away: its usual turn there) at the same paces as above. A look round also comes at once when an order begins to rest, or to cool while the last look round did not come back without new work. After a look round that took at least 20 s and did new work (a work call not made before in this run, counts aside) the next comes at once, 3 times in a row at most. It is told that this is other work while the order rests: nothing of the order is to be done or reported (a `finish_task` there is not recorded on the order), and keep this work within 150 tiles of where the rest began (else of where it stands). The order's own task has no such distance. The task ends when an order may go on. Else it waits without a model call |
| Reported done, but the board kept a note | A `done` whose words read as unfinished ("nothing built") leaves the order open: the lead is told once, and the agent is not given it again until the lead writes to it or the order changes. Kept for this run only |
| While all its orders rest | Turns that do come (turrets, a teammate's request) say which order is blocked, that it is still open and when it is its task again, and that an attack and guns without magazines come before it |
| Nothing got done, no rest after a block | Again after 1, 2, then every 5 game minutes. After 5 such tasks in a row it rests 10 minutes, out of every prompt |
| That wait ends early | What the last report said was missing is there, and was not at the end of the last task: a new item in the bag, or a new product in a machine or chest looked at before. Also a teammate's message that names it or the order's id. The next wait is the longer one all the same when that task got nothing done. The 10 minute rest does not end early |
| Aboard a platform | After a task that got nothing done or was blocked only an arrival, one of the above, or another task in between brings it back, not the time |
| Between two of its tasks | A broken line, lost buildings, a belt jam, an empty research queue or low turrets get their turn first. An attack, chat and an `URGENT` order reach it inside the task |
| Teammates' requests | After the needs above, open requests of teammates get one turn between two of its tasks: at once for a new one, again after 4 more order tasks for one that was not met (also when it is made again in the same words). After 2 turns that met nothing within 8 order tasks there is none for anybody until the older one is 8 tasks ago. On another planet or a platform only what was asked there counts. The cap of 8 help turns for requests does not count these, and no unit is taken |
| Several orders | Those without a task yet, then urgent ones, then the one whose last task is longest ago. One that waits does not hold up the others |
| What its next task hears | The last three notes on the order (what its tasks reported), not to repeat what is done, to begin with the lines not begun, and to work another line while a machine needs time |
| Reported done, and its goal is a rate | "Goal: 20 ITEM a minute used on Nauvis, held 10 minutes" (`agent/src/goal-rate.ts`): the agent opens the production window over that time (10 minutes, or the hour when it is to hold longer) and the mean is compared: used for used, else made (`agent/src/goal-check.ts`, no model). Below the number the order stays open, the words become a note with the number, and `board_done` answers with it. Reached: closed, the number in the report. Closed with the mark `not checked`: another planet, arriving goods, a fluid, a number that is not clear, a window that does not open, or a second report (`board_done` or the end of the order's task) that says why the goal or its number is wrong or cannot be reached. The note of a refused report says so first. `failed` closes as before. Unit-tested only |
| It waits for something | A task that ends `blocked` names it in `waits_for`: an item with a count, a machine, a technology or a place to be cleared (only a spot with a word such as clear, free or remove at it; other coordinates just say where something is); without the field it is read from the reason. The next task is told to get that first: from a chest the team saw it in (up to three that make the count together; from 250 tiles on by `drive_to`), else to ask, make it or build what makes it, or have it sent from the planet whose line makes it. Power and fluids: to end the lack. Nests: only the holder of the combat role clears them, the others ask it. No ok is waited for over an agent's own build: `finish_task` blocked on clearing a spot, or on an ok or a decision, is refused once per turn unless another agent is on record there (or, with no spot, the lead, the owner or a teammate is named). A report that names terrain (water, wetland, cliffs, trees, rocks), an enemy, or a refusal of the game or a tool passes at once; one that gives a spot and names nothing built is asked once what stands there, by name (a bare name of something built given as `waits_for` in answer is read as the thing standing there). Once it passes with nobody else on record or named, the next task is told to take up, move or rebuild it itself, and to ask only if a human player built it. When as many as asked for came into the bag since, or the technology is researched, the order itself goes on (this ends a wait too) |
| 3 tasks that named a need | The same one or several in turn, also with `goes_on`, and no change (none met, none more in the bag or the chests, no fewer lacking): the lead and the team get one message, and the agent is told to work another part of the order, until a chest holds it. Every 30 minutes one task is told to get it again, without a message. A new message comes only for another need, or after this one was met |
| Done before and not reported | An acting call answered ok is kept on the board, on the order whose task it was made in and on each open order whose text speaks of it (a place it names, or the tool; a flight plan by its planets). The next task for that order says so: at most three calls with their time, a newer flight plan or ship order, and to check before repeating. Nothing is closed by it (`agent/src/order-work.ts`) |
| `finish_task` `goes_on` | Not finished, but nothing stops it: a note stays and after a task that did work the order goes on at once. After one that did no work it waits 1, then 2 game minutes, sooner for a new order, a message of the lead or to the agent, or a named item arriving; it does not rest for that. It ends what the order waited for, unless `waits_for` names it or the task was told to work another part |
| `finish_task` blocked too early | Refused once per task when the order has several lines, less than half of the steps are used, and the reason leaves lines out or calls one not begun without saying what it waits for. The answer lists the lines and says to do the next step that can be done: blocked is for when no step can |

What an order waits for is kept with it on the board (`needs`, one for each agent; rules in
`agent/src/needs.ts`), over a restart too; the same order posted anew starts without. Each end
that leaves one writes `order_waits` with the count to `events.jsonl`. The other
counts and waits are kept for one run, not over a restart. A platform that arrives over the planet
the agent stands on is not noticed. A simulated
hour with an order of one line that can never be met (6 calls a task, a teammate writes of the missing
item), when a blocked order was tried again after 1, 2 and 5 minutes and now that it rests. The other
tasks take a minute and 4 calls:

| Where, length of its tasks | Before: order tasks, others, calls, idle | Now |
| --- | --- | --- |
| At home, 30 s | 12, 42, 240, 12 min | 6, 49, 232, 8.5 min |
| At home, 90 s | 12, 33, 204, 10 min | 5, 44, 206, 9 min |
| At home, 60 s, no other task moves or builds anything | 12, 14, 128, 34 min | 6, 17, 104, 37 min |
| On Vulcanus, 30 s | 12, 5, 92, 49 min | 6, 17, 104, 40 min |
| On Vulcanus, 90 s | 12, 3, 84, 39 min | 6, 16, 100, 35 min |
| Aboard, blocked at each arrival | 8, 0, 48, 56 min | 8, 0, 48, 56 min |

A teammate asks at minute 3 of a long order that goes forward; minutes until the request is met by a
turn of one minute, in 120 simulated minutes:

| Length of the order's tasks | Without the turn for requests | Now |
| --- | --- | --- |
| 90 s | 16 | 1 |
| 360 s | never | 4 |

With one request nobody can meet, made again every 10 minutes, the order keeps four of five tasks;
with a new one of that kind every 10 minutes 79 % of them. Each agent decides for itself: two on long
orders may serve the same request.

The table of the simulated hour was measured before other work ran beside waiting orders. With it, an
order that is never met gets at most 9 turns in the hour and about 22 side turns.

Unit tested and simulated, not tried in a game.

## Orders that name where alarms count

`./swarm play order --name S kit "guard the west" --alarms -150,100,-40,200` keeps kit from alarms
elsewhere. Several areas are separated by `;` (then quote the list). It works with zones on or off.
Unit tested and simulated, not tried in a game. Code: `barred` in `agent/src/board.ts`.

| What | Rule |
| --- | --- |
| Inside | The attack, or anything hit in it, lies in one of the areas: the usual rules |
| Outside | The agent is not called, also not for a call for help; others go by the usual rules, however far. With nothing fallen and nobody else free, nobody goes |
| Except | Something has fallen there and nobody who may answer there can come: dead, without ammunition, busy with another attack, under an `URGENT` order, sent back, died there, asked for help, or called and not there in time (45 s plus the walk). The walk there with the `fight` tool counts as coming. Then one agent from outside is called and stays called, and the next only if it does not get there in time |
| Which one from outside | One over 150 tiles from the place, or over 100 from all its own areas (it is travelling), only when no nearer one is left; one under an `URGENT` order only when nobody else is |
| What it is told | That the place is outside its area, and why it is called: nobody whose area it is can come, or it is in nobody's area |
| Itself hit | An alarm for a character within 40 tiles of the agent calls it anywhere |
| How long | While the order is open for its agent: not after it is reported, replaced or removed. It is kept on the board, also over a reload. With several such orders open the areas of all count |
| Shown | To the agent as one line in the text of its turn; to you by `swarm play orders` |

The simulated hour with an area for all of four agents, one of them going to and fro between the
base and an outpost 500 tiles off (`--travel`; `--uncovered` leaves its share of the base in
nobody's area). Seeds 1 to 14, 238 places in need. "Before" is the code that took an agent on its
way with the `fight` tool for one that fights elsewhere:

| Areas cover | Code | Calls | out of area | to the traveller | Its work lost | Work lost, all | Longest wait | Total wait | Never cleared |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| The whole base | Before | 1193 | 269 | 92 | 1982 s | 17720 s | 57 s | 4572 s | 0 |
| The whole base | Now | 970 | 32 | 7 | 139 s | 13282 s | 74 s | 4760 s | 0 |
| All but one share | Before | 1023 | 528 | 118 | 2133 s | 15398 s | 161 s | 4726 s | 0 |
| All but one share | Now | 766 | 259 | 25 | 378 s | 10626 s | 164 s | 4758 s | 0 |

The 84 places in need that lie in nobody's area were all cleared, with a total wait of 2212 s
before and 2224 s now. The scripted agents do not die, so the table says nothing about deaths.

## The combat role

One agent can be told to clear nests: `./swarm play role --name S a2 combat`, `a2 off` takes it back.
It is kept on the board, also over a reload; giving it to another agent moves it. The holder
attacks without an order of the lead: code picks the nest and starts `tank_nest`, and the model
gets a turn only to fetch what is lacking (`agent/src/combat.ts`, playbook `combat`). Unit tested
with fakes, not tried in a game. Once a look at the research screen showed laser turrets and
construction robots researched, no tank attack starts: the holder takes the team's work and its
prompt says the nests are for `laser_strike`. With artillery researched too, the border is its
standing duty (table; `agent/src/border.ts`). Failure counts, the pause between kit turns and the time the kit
has been short are lost at a restart; rested nests, the place of its tank and what it held are kept.

| Matter | While an agent holds the role |
| --- | --- |
| Phases | `scout`, `prepare`, `attack`, `rest`; `swarm play status` shows the holder and the phase |
| The border | Goal: no spawner in the pollution cloud nor within 100 tiles of its edge, by artillery, before the cloud arrives; `laser_strike` only for what no gun can reach |
| The border, looks | One map window a look (at least 320 tiles to each side), the first round the middle of the base, then beside it until our machines, roboports and guns, the cloud and 100 tiles round them were seen: every 2 minutes until then, every 10 afterwards, the oldest window first, the one with the place last given sooner. Where windows overlap the newer one counts |
| The border, its turn | While the count is above 0 and no order is due now (one that rests or waits does not hold it back): both numbers with their age, one gun with nests in range or one place for the next gun (beside a roboport, nearest nest 80 to 115 tiles off, most spawners without a gun within 220; the ground is not checked), the rule of protection before shells and one first step. The next gun or place each time; the place given before is named, to be finished first if its protection is begun. A gun whose range was not seen for 10 minutes is looked at first, and gets no turn when its nests are gone. Repeated after 10, 20, then 40 minutes unless the count falls below its lowest so far (a rise over 10 percent sets that anew), and within 30 model calls an hour in any case |
| The border, limits | Sides not looked at are named, and 0 is not called safe while there are any. For a nest with such ground within 224 tiles and no gun seen that reaches it, the cover is called not known and no place or roboport is proposed; with only such nests there is no turn yet. While roboports and guns of a window could not be read, no place is proposed either. A gun or roboport more than 100 tiles from the cloud and from all else of ours may still be missed. Nests under fog count only when one of the team saw them. The windows and the places given are lost at a restart. Shells in a gun and range research are not read: 224 tiles are taken. Each look is a `border` line in `events.jsonl` |
| Alarms, attacking | Not called, as under an `URGENT` order, unless no other agent on that planet can go |
| Alarms, other phases | The last to be called, unless it stands at the place |
| Broken lines | Mended by the others |
| Team units, turret job | Given none; gives back what it holds as soon as it has the role. Shared units and stage ends do not wait for it |
| Orders | By name as ever. While it attacks, only an `URGENT` order ends the attack; a plain one is done right after it |
| Chat | While it attacks, only a human's line that names it ends the attack; other lines are answered after it |
| Base work | No science job, no timed wake or free-play turn; a chat line is still answered |
| Turrets left out | An attack that left turrets standing goes back there next, also after a restart |
| Short kit | The dry run opens the map every 4 minutes, or at once when the kit in the bag or the tank changed (of fuel only: enough or not). The kit turn names the chests, machines and belts that were seen with what is lacking or with its ingredients |
| Own tank | Where it was left and what it held is remembered (`agent/src/own-tank.ts`) and counts for the kit; the kit text names its health. The minute check only sees whether it still stands there; what it holds is read after `drive_to`, `insert_into` and `take_from` on it, and by `tank_nest`. Kit whole and the tank far off: code walks there; after three walks that fail the model gets the way as its job, and after 3 minutes the team's work beside it. Forgotten once its place is seen empty |
| Kit no nearer for 3 minutes | The holder takes units and duties like the others, told to stay within 200 tiles of its tank, until the kit is whole. Then it gives them back and attacks. A wait in a kit turn lasts at most 60 s, one in the team's work as long as ever |
| Alone on its planet | Nothing is dropped, and it is called to everything |

## Zones on a wide base

Off by default: `./swarm play zone --name S on` switches zones on, `off` switches them off, and the
switch survives a reload. While they are off nothing is computed, and zones still on the board,
also those the owner set, count for nothing: every agent answers everywhere. In the simulation
above they make places wait longer.

Switched on, on a base wider than 250 tiles with two or more agents, each agent looks after its
own area, so that several attacks at once do not send everybody to and fro. Unit tested and
simulated, not tried in a game. A smaller base or one agent: no zones, everything as above. Code:
`agent/src/zones.ts` (geometry), `agent/src/board.ts` (who is called).

| What | How |
| --- | --- |
| Dividing | The places with gun turrets the team has looked at are cut into one area per agent, of about equal weight, through wide gaps. A place attacked more often weighs more. A single turret far out does not count. The areas are given out so that all agents together are nearest to theirs |
| Stable | Kept on the board, also over a reload. Computed again when the agents have been others for 1 minute (a newcomer, or one dead or silent for 3 minutes), once an hour, and at once when the owner sets or takes back a zone. The old ones stand until then |
| Alarm | The zone's agent answers. One attack at a time: the next in its zone is told when the first is over |
| Others are called | Only when the zone's agent is dead, without ammunition, sent back, fighting elsewhere or held by an `URGENT` order, when it died there or asked for help, or when the damage goes on for 30 s with somebody fighting there. They come from within 200 tiles, with their own zone quiet for 30 s and no `NOW` order open in it (or one that names no place). For a second agent, a death, a call for help or a zone agent held by an `URGENT` order that order does not count, and with nobody free within 200 tiles the nearest free one comes from farther |
| `URGENT` orders | A zone agent under one is not called to a place over 40 tiles from itself and from the places the order names, also not to a core place, while another agent can go. All under `URGENT` orders, or the others on attacks of their own: the nearest goes |
| Is somebody there? | Within 40 tiles of the place counts who fights there. Who comes to defend it, or stands there with no attack to answer, counts for its first 45 s without fighting (20 s once a turret has fallen there), also when it sees no enemy and the damage goes on. Who is assigned to another attack does not count |
| Overdue | Nobody there (as above) for 45 s of the attack, 20 s once a turret has fallen there, whatever the reason: the nearest other agent is called from any distance, also under an ordinary `NOW` order. If nobody gets there either, the next one, after 45 s (20 s) plus the walk of the one before. An `URGENT` order, an attack it answers already, or having been sent back from there keeps an agent out of it. A place its turrets hold, or one written off, is never overdue |
| Who was called stays | Until the attack is over (no damage and no enemy for 10 s, or seen quiet with no new damage for 5 s) or its own zone is attacked: also when it sees no enemy for a while and the damage goes on, or when the zone's agent can answer again. If it walks off meanwhile, or comes free after an attack at home, it hears the call again |
| Work | Refilling after an attack and loading turrets: each agent in its own zone. Lost buildings: the zone's agent first, anybody after 10 minutes. Fuel rounds go to the nearest agent, as before |
| The agent sees | One line on the board text of its turn: `Your zone: x < -161. ...`. It forbids nothing: an agent may still help |
| The owner sets them | `./swarm play zone --name S kit "x -150..-40, y > 100"`; `kit off` takes it back, also for an agent that has left the session; without an agent it shows them, as `swarm play status` does. A set zone wins until removed, on a small base too; agents without one share the rest. While zones are off, setting one is refused |

With zones these rules of [agent-runtime.md](agent-runtime.md) (**Attack notice**) give way, so that
agents stay near their work: the second agent, the next nearest when nobody answered in time, one
more for a call for help, and a defender of its own for every core place. Each of them picks only among the agents the table above allows. So a place can
wait up to 45 s for its own agent before anybody else is called, and longer when all others answer
attacks of their own.

## Rebuilding after an attack

Working: a small line destroyed by RCON came back as it stood (live, peaceful). Not yet seen after a real biter attack.

| Step | What happens |
| --- | --- |
| Notice | Each agent's "destroyed" alerts go into one list on the board: name, place, time, and the direction and recipe from a ghost or an earlier look of any agent. Losses over 150 tiles from the base are left out. |
| Not rebuilt | A turret `clear_nest` put down and did not pick up (once; the spot is forgotten on pick-up, or 30 s after the call ends, so one the base builds there later counts). A turret or wall with no drill, pumpjack, furnace, machine, chest, belt, inserter or flamethrower turret (standing or lost) within 40 tiles; poles do not count, unless the turret covers a needed line (see Needed places). Own buildings on screen near the place count, remembered or not. It is judged only while its place is on the judging agent's screen, never once such a building was known there, and is named once before a model step. |
| Left alone | `agent/src/losses-nests.ts`. No job is given for: a loss within 60 tiles of a known spawner or a worm's range plus 10 (a worm never seen on a screen counts as a small one); a thing rebuilt twice and destroyed twice within 15 min, until no attack came there for 20 min; one single part more than 30 tiles beyond the outermost turret, unless an order names the place, it is part of a line or something of ours needs it. A turret of ours over the place (see In reach of a nest) lifts the nest rule. `board_list` says why. The team gets one quiet line for each nest when belts, pipes, poles, drills or needed turrets are lost to it, and one when a thing is not built a third time. |
| Robots only | No rebuild job holds a lost part within 60 tiles of a known nest, or whose straight way passes that near, unless the agent stands within 10 tiles of it; the rest of its group is built, and one quiet board line names the part left. This holds also with a turret covering the place. `rebuild_losses` called by hand goes by the rules above |
| Needed places | The rules on nests and on two falls do not hold where something of ours works: a drill, furnace, assembling machine, chemical plant, refinery, pumpjack, lab, boiler or steam engine seen working within 15 tiles, or a belt, pipe or pole whose line has one on both sides of the gap, other gaps in between or not, or a gun or flamethrower turret within 18 tiles of a part of such a line, lost or standing (by what one agent remembers). A flamethrower turret, lost or standing, counts as such a machine for its crude pipes, and it and every gun turret within 18 tiles of it are needed. A spur to a dead place is not needed. The place is built at while a loaded gun turret or a powered laser turret of ours stands within 18 tiles, and never with biters in sight there. Without the turret it is left and the reason says so. |
| Ghosts at a nest | The same check holds for `build_ghosts`: such ghosts are skipped and the others built, the gap job never takes them, and `rebuild_losses` sends nobody to them. The answer (also of a dry run) says how many, where and why, and the next step once, then one short line; they are no open job for 30 min. |
| Ghosts at other dangerous places | `build_ghosts` alone also leaves out ghosts where one of the team was killed by biters in the last hour (30 tiles, shrinking) and within 24 tiles of a thing destroyed in the last 20 min, unless a loaded gun turret or a powered laser turret stands within 18 tiles or something of ours within 15. |
| In reach of a nest | No second call and no order builds there (`build_ghosts`, `rebuild_losses`). Built, needed or not, once a loaded gun turret or a powered laser turret of ours stands within 18 tiles (laser: had power at the last look). A machine alone does not open it. The refusal names this |
| Called all the same | Places left for another reason. An order of the lead or a player that names the place (within 16 tiles): `build_ghosts` builds at once with a warning in the answer, `rebuild_losses` at the second call. Where a machine of ours works the second call builds. `build_ghosts` also builds when a call within 10 min of the warning names a place at most 10 tiles from a ghost it left; a dry run is no warning |
| Ghosts under fire | `agent/src/under-fire.ts`. While enemies are seen within 30 tiles of a ghost, or something within 15 tiles was hit in the last 8 s, and for 10 min after one of the team was killed within 30 tiles, `build_ghosts` does not build it: no second call and no order passes this. For the same 10 min `rebuild_losses` does not build listed losses within 30 tiles of the death; the others of the call it builds. Calm ghosts of the same call are built. A hit alone holds up no ghost with at least 3 loaded turrets within 18 tiles (on the screen or fresh on the board): a held line is rebuilt while it is hit. Laser and flamethrower turrets do not count. Enemies and deaths hold whatever turrets stand there. A hit near what is left, and not held so, ends a running call. The running call looks for enemies and hits twice a second, and for deaths on the board every 10 s. The answer says why, where to wait (behind loaded turrets out of the fight, else on land 40 tiles from the enemy, with the direction), when to call again, and that a single one within reach can be set with `place`, which does not wait. A nest that only stands there is judged by the rows above. A mate's death counts when its body or its place is on the board. The line for an open plan leaves such places out, 60 s longer than the attack. Unit-tested only. |
| The way there | Coded walks to a loss or ghost, short ones too, keep clear of known nests (`goClear`, the distances of [Long walks](routines.md#long-walks)). No way round, or a way point that cannot be reached: the place is left. |
| Tried | Left alone, needed places, ghosts and the way: unit-tested, and replayed on the calls of one recorded session. Not tried in a game. |
| Known nests | What agents' own looks have shown: `look_threats` (map) and fights (screen, 30 min), shared in `nests.json` beside the board (one file per surface). One a later look no longer shows is gone for the whole team, and its losses are a job again: any map read of its place in sight does that (a read cut off at its 600 entries drops nothing). Only a sighting of a later game tick (map, screen) brings it back. Before the nests refuse a trip or a `look_at`, or an agent is refused a walk into reach of one, the map is opened on them (a fogged one stays): each nest once in a trip, and not again for 5 game minutes (`long_belt` reads the map itself at every call). A walk under way never opens the map. The file also holds where one of the team was killed by biters in the last hour. All walks keep clear of both ([Long walks](routines.md#long-walks)). |
| After a death there | A walk into reach of a nest is refused however often it is asked and whatever an order says; it passes where loaded turrets of ours cover the place. A walk to a place outside every reach with no way round is refused once, then passes on the same call within 10 min or on an order. If this agent died in the last hour on the same surface within 80 tiles of the target or the nest, that takes 4 loaded turrets within 30 tiles of the target (seen loaded in the last 15 min). A tool that walks first (take_from on a body) is refused the same way. A target outside every nest's reach is not held back by an old death. An agent that cannot fight has stricter rules on the way ([walking](environment.md)): no second call passes there. A body in reach of a nest is not to be fetched on foot, and the death line says so |
| Asked for all the same | `rebuild_losses` there says the reason and the next step once to each agent, then one short line. Other losses in the circle are built; `left_alone` names the rest. |
| Take off | `board_list` shows the list; its `drop` (x, y, radius 1 to 30, reason; at most 30 in one call) takes entries off. |
| Leave the list | The thing, or another building on its tile, is seen on an agent's screen (its own, a teammate's or a human's work), or the team took it down. |
| Spot taken | An agent's later look, or the refusal of `rebuild_losses`, shows another building covering part of the spot: closed as replaced by NAME (same thing or a better tier) or built over. Remnants and corpses are not buildings. Water or a cliff: closed as not possible; no ore under a drill too, but only when no character stood on the spot. Looks and refusals of a `build_plan` typed by the model close nothing by themselves. Unit-tested only. |
| Failed tries | Only lasting refusals count (`LASTING` in `agent/src/losses.ts`: the game does not allow it, another end or recipe stands there, and so on). After tries of two different agents the loss rests 30 min, gets one more try, then stays a line on the board and is offered no more (a [cut line](#cut-lines) is). |
| Passing refusals | Everything else (bag short, no path, somebody in the way, uncharted, death, recipe not set or researched, unknown reasons) is no try. The loss is not offered for 2 min, then 10, then 30 each time. |
| Full list | At 600 entries the oldest go in this order: done, at places written off, belts and pipes (one entry stays per 5 x 5 tiles), other things, and last machines, power things, turrets, inserters and drills. Unit-tested only. |
| Ghosts | `rebuild_losses` with nothing on the list but ghosts in its circle says so with counts, says to call `build_ghosts` and that the job is not done. Of ghosts under fire it says instead that they wait. Unit-tested only. |
| Given up | A loss offered no more comes back when its place is destroyed again, or when `rebuild_losses` is called there. |
| A broken line | Belts, undergrounds, splitters, pipes, pumps, poles, drills, pumpjacks and inserters of the base are mended at once (`agent/src/losses-line.ts`, stay mode). 15 s after the last loss, hit or biter near the place (hits do not count while 3 loaded turrets stand within 18 tiles), or 2 minutes when robots reach it and their network holds the item, the nearest agent is called that is not fighting, dead, holding the combat role, unable to fight (no heavy armour or better, or no loaded gun) unless a loaded gun or powered laser turret stands within 18 tiles of the line, no known nest reaches the straight way there and no enemy was seen within 40 tiles of the line in the last 10 minutes (else it says once on the board why the line is left), or at `launch_rocket`, `platform_build`, `platform_go`, `orbital_drop` or `pad_request` (never cut; the same for 3 min after a dry run of a launch that went well, until the real call). An agent with an open `URGENT` or `POWER` order of the lead or owner (until reported), or an order of theirs posted less than an hour ago (also once reported), or whose order names a place nearer than the line, is called only within 60 tiles or when an order names the place. Nobody is called for a walk that would be refused: farther than 150 tiles (not for a cut that stops machines, below), into the reach of a known nest or with no way round one (remembered nests do not hold back a cut that stops machines and has stood 90 s: the walk looks at them on the map). While a connected agent stands within 80 tiles of the line, nobody farther off is called for 5 minutes after it fell. A walk refused or failed for a nest, a spawner, a worm or for want of a way closes the place, and every broken line within 60 tiles of it or of that nest, to every agent for 30 minutes, said once on the team board; a walker's own trouble (stuck, enclosed, walled in, a body in its way) closes nothing. A cut line that stops machines and has stood 90 s also calls the nearest of these, at any distance and past the 60 and 150 tiles of the coded walks (by car beyond 150 when it has one), once the free agents have had their turn. When one call is too short for that way and the agent got 100 tiles nearer, the same agent goes on, at most four times. When all are so busy the call waits. The running tool of the called one ends (a short one may finish), coded steps craft the parts, walk there and build the line, without a model call and without its turrets. One line tells the model; its ordinary order goes on. Takes it no notice, the next nearest may go after 15 s. |
| Biters there | Looked for before setting off, on the walk and again right before building, by the rule of `rebuild_losses` (enemy within 30 tiles, a hit in the last 8 s). Then nothing is built and the call is given back, which counts as nobody's failure: the place rests 15 s, 1 min, 5 min, 15 min after the fourth, then 45 min, and the nearest free agent is called again. |
| Who can mend it | Before a call each agent looks, without a walk and without opening the map, whether it could mend the place now: the parts are in its bag, can be crafted by hand from it, or lie in a chest within the rules below, and the trip rules allow the way ([routines.md](routines.md)). One that could build no piece of the group is not called and its tool is not cut; with at least one piece to build it is called. An agent reads its bag, the chests and the screen for this at most once in 30 s, one time for all places; a place new in between is judged by that look. When none can, the place is left to the job below and one model gets a line with the missing parts and the place, at most once in 10 minutes for a place. Unit-tested only. |
| Not too often | A call that mended nothing rests the place 15 s, then 1 min, then 5 min; after the fourth it is left to the rebuild job. One agent is called out at most 3 times in 10 minutes, unless the cut pole or belt stops machines now ([cut lines](#cut-lines)). The count lives in the process: a restart begins at none. When every agent has had its 3, the place is named to one model like one nobody can mend. For the whole team at most 6 calls in an hour cut a tool and mend nothing: after that a call waits for the step to end, until the oldest of the 6 is an hour old, and one board line says so and names the cuts that stand open. Kept in `line-calls.json` beside the board, so it survives a restart. A call cuts one tool: a cut tool says `a broken line at X, Y calls you`, and the other calls of that model step run before the agent goes. Unit-tested only. |
| Its parts missing | What the bag lacks and cannot be crafted is fetched from the nearest chest known to hold enough of it: within 60 tiles, or where it makes the way at most 15 tiles longer (no chest that feeds a machine). Else nobody walks when nothing can be built. The line names what is missing and the nearest chest known to hold it (so does `rebuild_losses`); another agent is asked next. A failed call rests the place 15 s, 30 s, 1, 2, 5 min; after six it is left to the job below. Biters at the agent or a new urgent order end the call. |
| Still broken | After 3 minutes one line in the game chat with the place, once for the team (kept on the board). Tried live with one agent and belts destroyed by RCON (70 tiles away: mended 12 s after setting off; parts from a chest; a call given back after a hit 2 s before). Unit-tested only: the choice between several agents, the tools never cut, biters in sight. |
| Wait | A group for the job below (losses within 8 tiles of each other) is left until 45 s after its last loss, attack alert or biter seen within 24 tiles. |
| Remember | What an agent builds or looks at (direction, recipe, underground end) is kept for the team in `runtime/games/SERVER/layout.json`: 2500 things (under 100 KB). When full, the oldest goes first in this order: things with no recipe or direction that matters, plain belts, the rest, things with a recipe, written at most every 10 s by each agent. A recipe set with `set_recipe` is remembered too. Filters, mirroring and chest contents are not kept. |
| Job | One agent gets the nearest group as a model turn before its goal, as counts and a place: "destroyed 14 transport-belt, 1 assembling-machine-1 (iron-gear-wheel) round 13, 160". Parts of a line come first: belts, pipes, pumps and poles, then drills and pumpjacks, then inserters (how many machines hang on a line is not looked up). Then a turret of a defence line (turrets within 12 tiles) that lost more than half of them; then turrets open 3 min, the longest first; covered newer turrets last; the machine known nearest (within 32 tiles) is named as probably standing still. Outside the loaded turrets it is for an armed agent: see [routines.md](routines.md). |
| Rebuild | `rebuild_losses` (x, y, radius) builds them back in one `build_plan` (a pipe-to-ground opening the side it did; a part whose facing nobody knows is named with what stands beside it, never built facing north; wrecks say nothing), crafts what the bag lacks, leaves what stands as it faces, marks them done, and names what is missing or unknown. It refuses while an enemy is on the screen within 30 tiles of a lost thing or something of ours there was hit in the last 8 s, saying what and how long to wait at most. |
| How it stood | The ghost at the place goes before the team's note: direction, recipe and underground end are taken from it, and the game puts its mirroring, filters, red bar and requests on what is built over it. With no ghost the note gives direction, recipe and underground end; `settings_not_known` names the logistic chests, chemical plants and refineries whose other settings are lost. The place is looked at first: on the screen, else on the map opened there. When neither knows the direction, the next things of the same name side by side with it (past lost ones, at most one tile between two) give it if they agree and one runs; what stands opposite does not count, and belts, splitters, pipes and inserters are never guessed. `guessed` says so; without such a neighbour the part is named under `unknown` and not built. That holds for all that must face the right way: boilers, engines, pumps, drills, machines with fluid sides or a fluid recipe, tanks, gates. |
| Lasers for gun turrets | `agent/src/losses-lasers.ts`. Once the agent's research screen showed laser turrets, a lost gun turret comes back as a laser turret when one is to be had (bag, a chest the team looked into within 30 min, a chest of a robot network in sight) and a pole proven to have power supplies the place, or reaches it with one small pole from the bag. The job names the chest to take them from; the call fetches what is still missing before it builds and never crafts lasers. The ghost goes only when the laser is in the bag, the power is still proven, the agent stands near and nothing attacks; the loss then stays on the list until something is built there, also past the hour. A chest that gave no laser (no way there, or empty) is left out for 30 min by that agent, also after a restart: the next job brings the gun turret. In every other case the gun turret is fetched without magazines and built, `lasers_missing` says what to do, and robots that can build it keep it. A turret with an inserter beside it, or one of an assault, stays a gun turret. The look for lasers lists 300 logistic chests at most (`look_robots`: 60): lasers in a further one count as not in sight, and the job says so. `build_ghosts` and the gap job can still set gun turrets from ghosts. Unit-tested only. |
| Laser without power | Looked at for 10 s after the build. Without power the loss stays open, `lasers_missing` and the next job name the place, and a gun turret is to stand beside it until then. It closes when somebody sees the laser with power. Unit-tested only. |
| Proof of power | A laser within 20 tiles that somebody saw with power, or an electric machine in the pole's square that this agent hovered and saw working; both in the last 15 min and since the power outage on the board began, since a pole within 20 tiles fell and since a laser within 20 tiles was seen dark. Without it the gun turret comes back and `lasers_missing` says what to look at. Unit-tested only. |
| Written off for lasers | A lost gun turret that no teammate has reserved, with 2 lasers within 18 tiles that somebody saw with power in the last 15 min, since it fell and since the power outage on the board began, none of them on the loss list, and no laser there without power. Its ghost goes between turns or by `rebuild_losses`; one that does not go is tried again after 2, 10 and then every 30 min, 12 times in all. When those lasers are seen dark or fall within the hour, or an outage begins, it is a loss again. A ghost that belongs to no written-off loss is never taken away. Unit-tested only. |
| Looked at afterwards | `not_as_before`: a recipe, filter, request or mirroring the ghost had and the built thing lacks. `not_running`: a rebuilt boiler without water or fuel, an engine without steam, after up to 25 s of waiting, with why and the next step (see [fix_power](routines.md#fix_power)). `not_checked`: what could not be looked at. Live: `agent/test/live/rebuild-direction.test.ts`. |
| A cut line | See [Cut lines](#cut-lines): first of all jobs and calls. |
| Reservation | A job or a `rebuild_losses` call reserves its losses. It ends when the call returns or is called off, after 60 s in which the holder neither comes 4 tiles nearer nor fetches or crafts (take from a chest, mine, gather, craft, wait, the coded trip to the stocks), after 4 min in all (a running call aside), or when the holder has been there, is over 60 tiles away and is not fetching. An agent with a human's order naming a place within 16 tiles takes it over at once. A refusal names the holder and for how long. Unit-tested only. |
| Belt directions | From the team's memory; else from the belts that stand (seen now or remembered) where one answer fits. Otherwise the job says the direction is unknown and which belts stand beside it. |
| Limits | 3 turns for a group, a 10 min rest, 3 more, then offered no more (a [cut line](#cut-lines) is). Walls, poles, pipes and belts with nothing else of the base within 24 tiles get 1 turn, then a board message to `lead`. A silent holder (3 min) loses its group. Two groups joined by a new loss go to one holder. Entries last 1 h, a cut line until it is built. |

### Cut lines

Working with one agent on a lab server: two destroyed pipe-to-ground and one missing pipe in a
crude line were named with the refinery behind them and mended, and the text went. Not yet tried
in a whole agent run or with several agents.

A cut line is a pipe, belt, underground or pole line with a lost or missing piece and the same
line on both sides (`rig/src/line-cuts.ts`, `agent/src/line-cuts.ts`).

| What | How |
| --- | --- |
| Look | One look at the map, at most every 3 minutes for each agent (after 1 minute for a lost piece nobody has looked at), with free hands and no biters or fresh hits within 40 tiles. It goes to a loss of a line, or to a machine seen standing still in the last 10 minutes. |
| Look with no reason | One agent of the team every minute looks at the next 320-tile square of the base for ghosts of small gaps. So a piece counts also when nobody saw it fall. Every third look is of this kind, also while a cut is open. |
| Something works behind it | It counts only when a machine stands still behind it or before it, or boilers, steam engines, reactors or refineries hang on it, or it split the power net. Any other cut, such as an abandoned belt, gets no mark, call, text or reservation. One that had a machine standing still stays a cut until it is built, also when a later look sees none. |
| No ghost | One missing pipe, belt or underground end counts when the two open ends face each other. It is found from a machine that stands still behind it, not by the look with no reason. |
| Order | First a cut in a line to boilers, steam engines, reactors or refineries, or a pole that split the net. Then other cuts, then all other losses. |
| Text | At most 200 characters: "Pipe line cut at 48, 25 (2 pipe-to-ground gone): 1 oil-refinery at 66, 22 stands still without crude-oil since just now." A quiet board message to all, first in `to_rebuild` of `board_list`, and `cut_line` in the answers of `look_at`, `open_entity` and `read_opened` for a machine behind it. |
| Mended | By the call for a broken line above: one agent, the same claims. The gap job below leaves it alone. |
| Never given up | When its calls and its 3 job turns are used up, or a third try failed for good, it rests 10 min and is offered again, until it is built. This holds too for a piece given up before the cut was found. |
| Bare places | A place the board wrote off ("Nothing of ours works at ...") does not hide a cut: what stands still for it is elsewhere. Walls and turrets there stay written off. |
| Nests | A cut near a nest is named with the reason why nobody goes. The rules of the tables above hold, from the moment the look puts it on the list. |
| Cost | 4.3 to 5.4 ms in the client for a read that follows 1000 pieces, its limit, on 4000 pipes and belts; 0.4 ms for the ghosts of the box (2.1.28, background profile, machine under load). The gesture with the map takes about 2 s. |

### Small gaps first

Unit tested against a fake, not tried in a game (`agent/src/ghost-sweep.ts`, stay mode, team play).

| What | How |
| --- | --- |
| Look | The map, panned over what the team knows of the base: ghosts of poles, belts, undergrounds, splitters and pipes. At most every 5 minutes for the team, and again when a fight is over. |
| Order | Pole ghosts joining two networks of which one is dark (read from the standing poles and power icons on the same map), then pole ghosts beside machines with no power or not connected, then breaks of 1 to 5 belts with items on the belt before and an empty one after, then other small groups. Big groups are left (a drawing). |
| Job | One agent for each place, the nearest that has the parts or can hand craft them, ahead of rebuilding; one job a place in 30 minutes. Only the same place or group is held back, not one beside it. |
| Given up | A place given out as a job twice and still there (a line on the way does not count) is left out for 3 hours or until its ghosts or what stands beside them change, and named once on the board. Removing what blocks it is not seen by this read. |
| Cannot be built | A drawn thing that `build_ghosts` fails twice for a lasting reason (no ore, water, cliff) is left by the whole team for an hour (`unbuildable.json` beside the board): no job, no open-job line, one game chat line. `build_ghosts` tries it once more at once when the order of the lead or a player that the agent's current task is for names its place (`x, y` or `x=.. y=..`, within 5 tiles; or a range that holds it), or when it was seen gone and is drawn again; the team gets one such try per ghost in 10 minutes. Missing parts and enemies do not count. |
| Bag | The remembered bag decides. The inventory is opened only when a place is about to be offered and that memory is older than 2 minutes, and never over an open window. |
| Under an order | A gap within 40 tiles needing at most 5 parts is one line: close it on the way. |
| Never | During a fight, or with an enemy on the agent's screen. Enemies at a place off its screen are not seen. |

It runs in stay mode with a board (`agent/src/losses.ts`, `rig/src/losses.ts`). The game keeps
a "destroyed" alert for 30 s, so a timer in the agent process reads them every 10 s, whatever
the agent is doing (and along with the combat reads, at most every 5 s). The timer presses
nothing and ends with the run. Each kind of failure leaves one `losses_failed` trace span.

## Telling who built a thing

| Question | Answer |
| --- | --- |
| Can the agent see who built an entity? | Not with our looks. The hover panel look returns name, type, status, health, contents, fuel, ore amount: no builder. One exception: the game names the last user of a car (the hover panel has the line "Last user"), and `drive_to` reads it to tell the agent's own car from a teammate's |
| What is not possible fair-play | Telling a human's lone entity from an agent's by looking: the agent does not need to, it knows what it recorded placing, and it may work on the rest too |

## Measured

Server `dev-b` (seed 4242, peaceful), clients b1 and b2, game 2.1.25. Both agents get the
same script: claim a task and an area, place a burner drill on the iron patch, a furnace at
its output, fuel both. Ground truth from RCON (`last_user`, positions, chests).
Test: `agent/test/live/team-board.test.ts` (skips without the clients; passed on cold clients after the guard rewrite).

| Case | Drills | Furnaces | Touched the other's entity | Refused calls |
| --- | --- | --- | --- | --- |
| A. board on | 2, each in its own claim | 2 | 0 | 0 (the overlap was settled at claim time) |
| B. board off | 1 (the other agent's drill stayed in its pocket, its `place` still said ok) | 1 | 1 | n/a |
| C. board on, a human's chest and furnace beside the work | not run yet | | | |

Open points: `place` reports ok when a machine of that name stands at the spot even if
another player built it (found by case B; the rig owns it). Walking more than about 8 tiles
to build was unreliable in the test ("stuck"), so the scripted areas are 7 tiles apart.
