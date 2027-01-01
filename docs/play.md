# Play session: you and the agents on one map

One command starts a local server on the game's default map, a few AI agents (each in
its own hidden game client) and keeps watch while you play with them.

Status: the start, the agents' play, status, stop and reload work (smoke run: two agents, five
minutes, no human). **Not verified:** a human actually joining (the pause and the
resume are unit tested and the pause was tried by hand).

## Before you start (once)

| Check | How |
| --- | --- |
| The rig is set up | `./swarm setup` has run (game copy and bridge) |
| Claude sign-in for the agents | `claude auth login` with your Claude subscription; see [Billing](#billing-and-plan-limits). Only with `--billing api`: `ant auth login --profile swarm` (lasts some weeks; a 401 means repeat it) |
| Your game is the same version | The server runs Factorio **2.1.25** with Space Age (your version is shown in the main menu). Another version, or no Space Age, is refused when you press Connect |
| Your in-game name | The name in your Factorio profile. The command asks for it and never guesses it. It may hold letters, digits, `-` and `_` only; if yours has other characters (a space or a dot), change it in your Factorio profile before you play, or the command refuses it |
| Grafana (optional) | `./swarm obs up`, to watch the agents |
| Jev key (optional) | See below |

Check everything without starting a game (versions, free memory, ports, key variables by
name, the Claude login; no model call):

```sh
./swarm play start --owner YOUR_NAME --dry-run
```

## Start

```sh
./swarm play start --owner YOUR_NAME
```

The terminal stays open and prints the address. Ctrl-C stops everything it started.
About a minute later the agents are at work.

| Option | Default | Meaning |
| --- | --- | --- |
| `--owner NAME[,NAME]` | required | Your in-game name; only you can give the agents rules. Letters, digits, `-` and `_` only, up to 40 |
| `--password-env VAR` | generated | With `--bind lan`: the variable that holds the game password |
| `--agents 2` or `ada,bo` | 2 (mira, kit) | How many (1 to 4) or their in-game names |
| `--seed N` | random, printed | Map seed; the map has the game's default settings (biters on) |
| `--pick-map [N]` | off | Try up to N random seeds (default 3, at most 6) and keep the first [map report](#map-report) that passes; contradicts `--seed` |
| `--bind local\|lan\|IPV4` | local | Who can reach the server (below) |
| `--no-auto-pause` | pause when nobody is online | Keep the game running without you |
| `--playbook NAME` (repeat) | burner-city | Playbooks every agent loads in a stage whose charter lists none; a charter's own `playbooks` list replaces them (a file `NAME.md` must exist in a folder of `playbooks/`, else the start is refused naming it); give all you want, for example `--charter burner-city-3 --playbook burner-city --playbook burner-power` |
| `--planner` | off | The planner (starter intent) sets the goals instead of the burner-city-2 charter |
| `--agent-cap`, `--session-cap` | 1.00 per hour, 3.00 | USD limits per agent and for the session |
| `--strong-cap` | 0.60 per hour | Sonnet's own limit per agent; 0 plays on Haiku only |
| `--billing subscription\|api` | subscription | Who pays for the Claude calls, see [Billing](#billing-and-plan-limits) |
| `--max-share PERCENT` | 50 | The agents stop when this share of a window of your Claude plan is used, by them or by you |
| `--no-jev`, `--no-team` | on | Jev shadow mode, the shared team board |
| `--ownership MODE` | `norm` | `open` or `norm`, see below |
| `--stream` | off | Clients in the watch profile (capturable) and the stream control server for OBS and the Stream Deck; `--stream-profile stream` for full quality. See [streaming.md](streaming.md) |
| `--name play` | play | Names the session and its server; the same name reuses its map |

Every agent plays on Claude Haiku 5.5 with the burner-city playbook. Two kinds of task go to
Claude Sonnet 5.6 at low effort: a task that carries an order from you (a `NOW NAME:` plan,
see [team.md](team.md): as a first job, as the order's own task, or after it cut another task
short) and a goal that failed before (`agent/src/two-models.ts`). Sonnet has its own limit of
0.60 USD per agent and hour; when that is used up, or a call to it fails, Haiku goes on in the
same task.

**Jev (optional).** Shadow mode asks Jev beside Claude about each chat line the agents
hear, only to compare; Claude's answer is the one used. It sends those lines, with the
speaker's name, to TypeSafe. It is on only when a key variable is set in the shell that
runs the command. The command never reads the `.envrc` file; you load it for that one
command:

```sh
( set -a; . ../.envrc; set +a; ./swarm play start --owner YOUR_NAME )
```

`CLAUDE_CONFIG_DIR` names the login the agents use. Leave it as it is in the shell where your
subscription login works; without it the default `~/.claude` counts. The start refuses a login
that is not a subscription.

## Map report

Right after the server is up and before any client joins, the start reads the map by
operator RCON (read-only; it generates 320 tiles round the spawn, 441 chunks, in about 1 s on
a fresh server) and prints one line, also shown by `./swarm play status`:

```
map       water 62 tiles E, coal 35 NW, iron 48 N, copper 71 S, stone 90 W, trees 12; nearest enemy base 310 NE
          map looks fine for the burner and power stages
```

A map is hard when water is over 150 tiles from the spawn, coal, iron, copper or stone is
over 150, or an enemy base (spawner or worm) is under 120. "Not within 320" counts as too
far. The verdict then names the reasons and says to start again or use `--seed N`.

With `--pick-map` a hard map is stopped (before any client joined), its save deleted and
the next random seed tried, each printed with its line. The first map that passes is kept.
If none passes, the one with the fewest problems, then the nearest water, is made again
from its seed and the output says so. If the scan fails, that server is kept and the start
goes on with no further tries.

The scan only reads generated terrain by operator RCON, charts nothing for the players, and
is skipped on an existing game (a saved world, same `--name`): the start prints
`map       not checked (existing game)` and shows the report stored in the session file, if
there is one. `--pick-map` on an existing server is refused before anything starts.

The scan has one attempt and 20 s for connect plus scan. When it fails or times out the
start prints `map       not checked (REASON)` and goes on (only a reply that was not JSON is
asked for once more).

`./swarm play map --seeds N,N,N` prints the same lines without a session: a throwaway
server named `pm` per seed (about 3 s each), removed afterwards, also on Ctrl-C or kill.

The report lives in the session file under `runtime/play` and the start output. It is
operator-only: no agent prompt, board, chat or file carries it.

## Join

Factorio, Multiplayer, Connect to address, type what the command printed (also in
`./swarm play status`):

| `--bind` | Address | Who can join |
| --- | --- | --- |
| `local` (default) | `127.0.0.1:PORT` | This Mac only |
| `lan` | `127.0.0.1:PORT` here, `LAN-IP:PORT` from another machine (printed) | Anyone on your network who has the game password |

`local` has no password. Any other bind always has one, because the server does no
account check: without a password anyone on the network could join under your name and
give the agents rules. The password comes from the variable named by `--password-env VAR`,
else it is generated and printed once in the terminal (it is saved only in the server's
settings under `runtime/`, never in the repository). Type it when Factorio asks. macOS
may ask once to allow incoming connections. While no human is online the game pauses (10 s after
the last one left, and not in the first 30 s) and the agents are put to sleep with it.
When you join, both run again. With `--no-auto-pause` it never pauses. Autosave stays on
(every 10 minutes).

Agents treat you as a teammate. They may fuel, empty, fix, extend and help take down what you
built, as you may with theirs. They know where you are and what you built only by looking, or
from chat: the supervisor asks the server for the names of the players online (for the pause),
never for positions.

| `--ownership` | Agents on your things and each other's |
| --- | --- |
| `norm` (default) | They are told to play like a good teammate ([team.md](team.md)): help, fix obvious mistakes, leave enough in shared chests, ask before removing something large you are working on. A change to your build is said in chat |
| `open` | No such text, nothing said in chat |

Every touch of another's build is recorded on the board in both modes. A session started with a
mode that no longer exists goes on in `norm` after a reload.

Post an agreed build for the agents with `node agent/src/board.ts play plan YOUR_NAME "text" [X1 Y1 X2 Y2]`:
it shows in every agent prompt, and placing complementary pieces along your work there is expected.
Not built: making a plan from game chat, or marking one of your chests shared by chat.

See [team.md](team.md#what-an-agent-may-touch).

## Talk to the agents

Type in the game chat. Only the names given to `--owner` can give rules. Address an agent
by name ("mira, ..."), everyone ("everyone, ..."), or nobody: then one agent takes it and answers
([team.md](team.md#what-the-owner-says-to-nobody-by-name)).

| You type | What happens | Works today |
| --- | --- | --- |
| `mira, put a wooden chest next to the furnace` | Stored as a rule, shown in every later prompt; mira replies "Understood"; her operator is told it is top priority, ahead of the current goal | Rule, reply and priority note: unit tested. Whether the build succeeds depends on her hands |
| Work for nobody by name: `[gps=25,158] there's mixed belt, clean it` | One agent, the best placed, gets it as an order and says "On it, NAME: ...", and "Done, NAME: ..." when it is done; the others see on the board whose it is | Unit tested; not yet seen in the game |
| A wish for how things are done: `let's start using substations for power`, `everyone, always keep coal in the furnaces` | A rule for all agents in your own words, whole, also after a restart and for an agent that joins later. One agent answers "Noted, NAME, a rule for all of us: ..." | Unit tested; not yet seen in the game |
| A long message that holds both | The work goes to one agent, the rule to all; one answer | Unit tested; not yet seen in the game |
| The same words again within 10 minutes of game time, or in quotes | Not done twice; one agent says that it is on it or that it was done | Unit tested |
| `stop`, `wait`, `stop building at the lake`, to nobody by name | Every agent gets your words, each time you say them; one answers "Understood, NAME: ..." | Unit tested; not yet seen in the game |
| Pings without words, then `mira, last two pings are for you` | The places go with the line. A ping nobody explains is looked at by one agent after 20 s | Unit tested |
| A question or a remark to an agent or to everyone | A question, an order or a line naming an agent reaches its model; chatter between humans ("lol nice") does not. To everyone: the first agent by name answers at once, the others after 4 s and only add what is new. At most one chat turn per 10 s per agent. A human client directory does not make the agents deaf to it (`swarm play` passes `FSWARM_AGENTS`) | Unit tested; live table in the report |
| A place: `mira, build furnaces here [gps=10,20]` (Ctrl+Alt-click the map or ground inserts the tag) | Stored as a rule with your raw words; the agent's operator also gets the position (10, 20) as data to walk to or look at. Several tags and a surface (`[gps=3,4,vulcanus]`) work; a broken tag stays plain text | Parsing unit tested; typing the tag verified live |
| Any line, while an agent is in the middle of a long action (gather, fuel round, wait) | The action stops at its next safe point and the agent reads the line: 1 to 4 s measured on a background client; building actions (power, belts) finish first. A line is never lost: a failed model call offers it again, 3 failures drop it with a chat reply | Verified live once; see [routines.md](routines.md#chat-interrupts) |
| A line from someone who is not an owner | No rule; the agent replies "I take orders only from NAME" | Verified live |
| A line the model is not sure about | The likeliest reading counts. With no reading at all, the next stronger model is asked once; after that one agent reads the line itself and answers | Unit tested |

Agents write places the same way: the chat tool takes places as a list of {x, y} objects (a single place, [x, y] pairs and "x,y" strings also work; an unreadable one gets an example back) and prints `[gps=x,y]` with rounded integers, and a plain "at 12,-4" is converted. In the game you click the tag to open the map there. Item and entity names the agent holds or hovered show as `[item=...]` and `[entity=...]` icons. The tag rules are in `rig/src/chat-text.ts`.

Not working yet: orders that need what the hands cannot do (belt routes, trains,
combat), taking back a rule by chat (edit `runtime/agents/NAME/rulebook.json`), voice.
An instruction becomes a note and a rule, not a new goal in the charter: the charter
check for the old goal still runs.

## Watch

| What | Where |
| --- | --- |
| State, goals, spend | `./swarm play status` |
| The live page, one card per agent | http://127.0.0.1:3030/d/swarm-live |
| OBS pages | [observability.md](observability.md#stream) |
| Streaming with OBS and a Stream Deck | [streaming.md](streaming.md) |
| Agent output | `runtime/play/NAME/agent-NAME.log` |

## Agents keep playing

Agents run with `--stay`: a run does not end while goals are open. Units the team board marks done by an
earlier run (a restarted session) are checked against what the agent's senses show and reopened when they do
not hold. When every goal holds, the agent plays on (working, unit-tested, not yet seen live): one agent (the
first by name) says "All planned work is done: I keep improving the base; tell me if you want something else" once in chat.
Then it keeps fuel upkeep going and takes a free-play turn at most every 90 s, or at once for a chat line: it keeps
research going, widens smelting, automates what is still hand-made, defends, stocks the shared chests, and says in
one short line what it starts (at most one per 3 minutes). After 5 turns in a row that moved or placed nothing it
takes one turn per 10 minutes until a chat line, a teammate's new request, a unit done or an upkeep warning comes. A goal that stops
holding is worked first. Worst case per agent and hour: 40 turns, about 600 model calls, $0.30 at 0.0005 USD a call.
The hourly cap (`--agent-cap`) is checked in the agent loop before each model step; the session cap is enforced by the play supervisor (`rig/src/play-run.ts`), which stops the agents. Both apply to these turns.

The session cap counts all money spent since the start, also over reloads, agent restarts and
crashes: the sum of each agent's `runtime/agents/NAME/spend.ledger.jsonl` (never pruned;
`spend.json` keeps only the hour the agent cap needs). `play status` shows the total, the last
hour, and when the cap is reached at that rate. A reload with the total at or over the cap starts
no agent. A session started by older code is seeded once,
at its next reload, from the model calls in its agents' traces, and a note line says with what
sum; until then `play status` reads the traces, and the running supervisor still enforces the
old count.

A goal that cannot be done does not stop an agent. It works everything else that is open first, then
tries the blocked goal again after 2, 5, then every 10 game minutes, sooner when the research or the
finished units changed or the bag holds something new for that goal, and never gives it up. Once nothing else is left it says so in chat
(typed directly, no model turn), for example "Stuck: "Drills with 8 coal each" does not hold (0 of 1). I
will look again in a few minutes; tell me if you see why.", and improves the base meanwhile. A chat line
gets its own model turn at once; when the agent did more than answer it, the blocked goals are tried
again right after. When the charter has a next stage, a goal blocked for 5 game minutes no longer holds
the agents back: they say "Moving on to ..." and keep it as an open duty. Rules and measured
calls: [agent-runtime.md](agent-runtime.md#blocked-goals). Without `--stay` stuck still ends the run.

If the model does not answer (a provider error or a timeout of a model call; a bad key at the start still ends
the process), the process stays: it says "My AI is not answering, I keep the base fuelled and
try again.", keeps upkeep going, and asks again after 30 s, 60 s, 120 s, then every 120 s. When it answers it says
"My AI answers again, back to work." While it lasts, `play status` shows
`model failing since 21:02 (4 min): connection: Connection error.` in place of `running` (the agent prints one line per
failed call, the supervisor keeps when it began; unit-tested, not yet seen live; "up" is printed at the first model call that answers). After 15 minutes without a successful call the process ends and the
supervisor restarts it. These waits are not attempts. Known gap: each failed call counts as an offer of a waiting chat line, and the chat reader drops a line after 3 failed offers (about 3 minutes of downtime). If an agent process exits anyway, the supervisor starts it again after 5 s (then 10, 20,
40, 80 s) for the first 5 restarts in an hour, then every 2 minutes for as long as the session runs (an agent never stays
dead for the rest of a stream), logging the exit summary line; `play status` shows
"restarted N times", and while a start is pending its time and reason (`client not ready, next try in 90 s: player juno: ...`).
When an agent's hourly cap is spent it says "My AI has used up its allowance for this hour. I keep the base fuelled, and
answer you when it is back." (when your Claude plan has no room: "My AI has used up its share for now and is back at 18:05. I keep the
base fuelled, and answer you then.", with the day when it is not today), keeps upkeep going and looks again every 2 minutes; your chat lines are kept and answered then.
A request the model refuses costs one failed attempt and a 30 s wait. The supervisor does not restart an agent on session
stop or when the session cap is reached.

## Lost clients and logout

A client this session started that stops running (a crash, a macOS logout, or `swarm client stop`) is started again by the
supervisor with the same profile, size and server. Its agent is ended when the loss is seen and started again once the
client is in game. A client counts as lost after two misses in a row, so one failed process check stops nothing.
A start refuses while the old process may still be there: a failed `ps` counts as unknown, not as gone.

Seen live (2026-12-22, Factorio 2.1.28, one agent):

| What happened | Result |
| --- | --- |
| Client ended with SIGTERM (it leaves the server properly) | Loss seen after 8 s, in the game after 16 s, agent running after 18 s |
| Client killed with SIGKILL, started again at once by hand | Refused (the server still lists the name) and failed after 3 s; in the game 29 s after the kill on the next try |

Not yet seen live: the supervisor's own retry after a refused connection, and a recovery on a busy machine.

| What | How |
| --- | --- |
| Pauses before each try | 5, 15, 30, then 60 s for as long as the session runs; one client at a time; one log line per try |
| Connection refused | The start fails at once (no 120 s wait) and is tried again after 5 s, for the first 4 tries |
| Not enough memory | The try fails and counts in the pauses above. The CPU load is not checked here, only at a first start |
| What status shows | `client NAME NOT running since ..`, the tries, the last error; the agent shows `waiting for its client` |
| Agent restart counts | The wait for a client uses none |
| Game paused (no human online) or spend cap reached | The client is started; its agent waits for the game, or stays stopped at the cap |
| While stopping or reloading | Nothing is started. A reload is allowed while a client the session started is missing (the new supervisor starts it again), not while one it did not start is missing, or while a client start is under way |
| A client somebody else started | Never started by the session |

**After a logout.** Seen once: the server and the supervisor lived on and the game clients were gone. A client needs a
logged-in desktop, so tries fail until somebody logs in. Also seen once: agents started by a supervisor from the old login
session could not resolve `api.anthropic.com` after a reload, while `swarm play stop` and `start` from the new login
worked. The cause is not proven. Whether an old supervisor can start clients in a new login is not tried either. The remedy
after logging in again: `./swarm play stop`, then `./swarm play start` with the same name (the saved map continues).

## Orders and loading into a running session (lead engineer)

| Command | What |
|---|---|
| `./swarm play order --name S AGENT TEXT [TEXT ...]` | `NOW AGENT: TEXT` orders, worked in the order given; replaces the agent's open ones (`--add` keeps them). `--alarms "X1,Y1,X2,Y2"` (several with `;`, so in quotes): while the order lasts, alarms call the agent only there ([team.md](team.md#orders-that-name-where-alarms-count)). A text that begins with `URGENT` keeps the agent from far attacks ([team.md](team.md)). One order per job: up to 900 characters, line breaks allowed; lists show the first line. A longer text (the error names its length), or more than 14 open orders, changes nothing |
| `./swarm play order --name S AGENT TEXT --check` | Places in a text (`x,y`, at most 12, on the planet the text names, else the agent's) are shown one line each, always: what is there (with the filter of an inserter or splitter, [why an inserter stands](agent-runtime.md#why-an-inserter-stands) and why a chest's request is not filled), a warning when it is not what the text names, worms and spawners near, and who touched it in the last 5 minutes. `--check` sends nothing. A worm that covers a place holds the order back unless `--anyway`. Read through a client, for the lead only; charted land, else "not seen" |
| `./swarm play order --name S --draw TEXT [TEXT ...]` | A drawing or plan without an agent |
| `./swarm play orders --name S` | Open orders per agent: id, age, status, reports and the last note (up to 600 characters each; the agents' prompts show 200) |
| `./swarm play unorder --name S ID` | Removes one |
| `./swarm play zone --name S on\|off` | Switches zones on or off: each agent looks after its own area of a wide base ([team.md](team.md#zones-on-a-wide-base)). Off by default |
| `./swarm play zone --name S [AGENT "x -150..-40, y > 100" \| AGENT off]` | Sets or takes back the area of one agent, only while zones are on; without an agent, shows the switch and the zones |
| `./swarm play role --name S [AGENT combat\|off]` | Gives one agent the combat role or takes it back; without an agent, shows the holder and its phase, as `swarm play status` does ([team.md](team.md#the-combat-role)) |
| `./swarm work loadable ITEM yes\|no` | The reviewer's mark. It covers what main holds at that time, not later fixes |
| `./swarm play candidate --name S [--without ITEM ...] [--allow BRANCH ...]` | Builds main minus the uncleared items, runs `tsc` and the unit tests (not again when the last landing passed them with the same files), prints what is new, what was left out and the hash. A failed run leaves no hash to load |
| `./swarm play reload --name S --to HASH` | Moves the session's worktree to that candidate and reloads. Only the hash the last `candidate` passed. A failed reload puts the worktree back before agents restart |

A commit belongs to the item named like its branch (or the item the branch name extends
with `-...`), as recorded by `swarm land`. A landing of no item is not cleared: `candidate`
stops until `--allow BRANCH` names it. Commits made directly on main are loaded and listed.
`swarm work phase ITEM accepted` says whether a landed item is marked loadable.
A revert conflict stops the candidate and names the file. Status: unit tests on a scratch
repository; not yet run against a live session.

## Reload (new code, same game)

```sh
./swarm play reload [--name play] [--agent-cap USD_PER_HOUR] [--session-cap USD] [--strong-cap USD_PER_HOUR] [--max-share PERCENT] [--to HASH] [--agents NAME,NAME] [--stream | --no-stream]
```

New limits given here hold from the reload on; without them the session keeps its own.
`--stream` makes the session a streamed one and `--no-stream` takes that back; without them it stays as it is
([streaming.md](streaming.md#all-day-with-nobody-at-the-machine)).

Puts changed agent and supervisor code into a running session. The server and the game
clients are not touched, so you stay connected (and streamed) and the map and the agents'
files are kept. Status: working. Seen live (two agents, no stream, no human, a local server): two normal reloads, two reloads where the new supervisor was killed after it had started an agent, and `swarm play stop` afterwards.

**Restart after a reload.** A reload stops the agents with SIGTERM. A stopped agent puts its client back to the plain game view (map and windows closed, keys released), and a new agent that still finds something open closes it before it starts ([agent-runtime.md](agent-runtime.md#neutral-state-start-and-stop)). The research screen and the game menu have no window type, so they are read from the widget tree and closed with Escape, and only while one is seen. If it cannot, its log (the last line of `agent-NAME.log`) says what is open (`player mira not ready after 4 s: still open: the map (chart_zoomed_in) after 3 tries to close it`); each failed start counts as a crash for the restart policy above.

**What the agents keep.** A restarted agent (reload or crash) carries on in the same game. Each
agent writes its memory of the world to `runtime/agents/NAME/memory.json` at most every 30 s
when something changed, and at a stop (a hard kill loses up to the last 30 s): looks with their game tick, placements, ore patches, and the
last task with its note. Screen looks are packed (each seen entity stored once, under
`looks`, those of other planets under `surfaceLooks`; the newest 10 also plain under `facts`; the
newest 300 per planet are kept, and older ones that show an entity or ore patch no newer look shows). An older version loads such a file, but
knows only those 10 looks and drops the rest at its next save. On start it loads the file only when it is the same game (server address and
map seed equal; the board name too when there is one), the game tick has not gone backwards
and has not run further than the wall time since the save allows (60 ticks a second plus 10 %
and 600 ticks; game speed above 1 is not used in play); a new map, an older save or a
corrupt file is ignored with one log line. Facts keep their ticks, so an old look is stale as
if the process had lived on. The first prompt says one line: resumed, game seconds away, what
it was doing. On for session agents (`--stay`); `swarm agent run --resume` / `--no-resume`
overrides. Stages follow each other: `--charter electric-start-1` plays both stages. A session that plays a chain of charters (`next` in the charter, see [goals.md](goals.md#stages)) resumes in the stage of its saved latch; `swarm play status` shows `[stage 2 of 2: science-line-1]` after the agent's goal. Goal progress is kept too: the driver's latched goals (done once: placed things, held
windows), the tries used per goal (a restart leaves every open goal at least 2 tries and all its look turns), for the same charter name, version and goal
hash (another version, or any edited goal whose former hash the charter does not name in `was`, seeds nothing and the resume line says so). The first prompt says how many goals are carried as done.
Goals that can stop being true (fuel, working machines, output, rates) are still read fresh
and re-checked at the final check. In team play the agent goes back to the unit the board
shows as its own. A goal that used all its tries before the restart gets one more try. Not
kept: the board and ownership records (already on disk), the plan.

| --- | --- |
| 1 | Refuses with one line when no session of that name runs, when it still starts, or when it was started by code from before reload existed (stop and start that one once) |
| 2 | Checks that the code on disk loads and that the server and every client run; then the running supervisor asks for the agents' Claude login ([below](#billing-and-plan-limits)). Nothing is touched if one fails |
| 3 | The old supervisor stops the agents (the usual stop: grace 30 s, not counted as a crash, no restart) |
| 4 | It saves the game (operator RCON, never the agents) and waits until the save file is written (60 s limit) |
| 5 | It stops the stream control server if it runs it, and starts a new supervisor from the code on disk. The new one adopts the same server and clients (same pids), the same session file (owners, caps, spend, options, restart counters, a "reloaded" note) |
| 6 | The new supervisor starts the agents with the same arguments, 3 s apart. With the stream option it then reuses or starts the stream control server and puts hidden clients into the watch profile (at most 30 s; a failure is a note). Then it reports done |
| 7 | The old supervisor leaves only when the new one reports done (120 s limit) |

**Node replaced by a package update.** A running session then starts its agents, the new
supervisor and the login check with the `node` on PATH (or in `/opt/homebrew/bin`,
`/usr/local/bin`), and logs `Node at OLD is gone (package update?): starting children with
NEW`. A start that fails anyway reads `could not start NODE_PATH: CODE` in the login check.

Every wait prints a line at least every 10 s: what it waits for, how long it has waited, the most it will wait, and how long the whole reload has left. The whole reload has one limit of
**180 s** from the signal; after that the fallback below runs, whatever step it is in.

Each step prints with its seconds. Measured with two agents: both agents were away 1.1 s and
4.2 s (the second waits for the stagger); the whole command took 7.8 s.

If a step fails, the 180 s are used up, or the new supervisor crashes or is not done in 120 s (also after it
adopted), the old supervisor kills it. It then ends the agents the new one already started
(continue, terminate, wait up to 35 s, then kill; found from the session file and from the
process list, so also when the new one died before it wrote them) and **only then** takes the
lock back, starts its own agents and the stream control server and resumes the watch. Never
two agent processes drive one client. If a stray survives the kill, the old agents are not
started and the command says so (`swarm play stop`, then start again). The command says what
happened. The server and the clients are never stopped by a failed adoption.

**Worst case.** Up to 180 s in the reload, then the fallback: kill, stray agents up to about
40 s, the stream control server a few seconds, the agents 3 s apart: about 230 s with two
agents, plus up to 40 s of the check before it (the command waits 5 min after that).

**Ctrl-C or SIGTERM during a reload** does not tear anything down at once. The old supervisor
prints `reload in progress: stop with swarm play stop --name NAME when it has finished`, and the
stop is carried out when the hand-over ends: by the old supervisor after a fallback, by the new
one once it is ready.

**`swarm play stop` during a reload** records the request (`runtime/play/NAME/stop-request.json`),
then in every turn reads the session file again and signals the supervisor that is current. Whoever
is in charge when the hand-over ends stops the session itself (agents, clients, server). Only if
none does within 120 s (270 s while a reload runs) the command kills the supervisors and stops
agents, clients and server from the fresh session file, in that order.

**The first terminal.** After a successful reload the terminal that ran `swarm play start`
returns to the shell and Ctrl-C there stops nothing. Its last line says so: the session
continues under supervisor pid N, its log is `runtime/play/NAME/supervisor.log`, and you stop it
with `./swarm play stop --name NAME`. `./swarm play status` shows a line
`reloaded  N times; last HH:MM:SS (S s ago)`.

**Tested.** With fakes (`rig/test/unit/play-reload.test.ts`): refusals; each step failing and the
put-back order; a crash after adopting; the lock taken back from a killed new supervisor (a real
process); a stray agent that outlives SIGTERM (the old agents start after it is gone), one that
never dies (SIGKILL, then start), one that survives SIGKILL (no old agents started); strays found
by session file and by process (only children or orphans of the dead new supervisor that carry its `--supervisor PID` argument, never a
manual `agent run` of the same name); a step cut off by the limit is waited for before the old agents
start; `swarm play stop` during a reload that succeeds, that falls back, and that nobody answers; SIGINT/SIGTERM during the hand-over; the 180 s limit and
the progress lines. **Seen live:** a normal reload (server and client pids unchanged, agents back)
and the new supervisor killed with SIGKILL after it had started an agent: the stray agent took
20 s to stop, the old supervisor started its agents after that, never more than one process per
agent, server and clients keep their pids. **Not seen live:** the 180 s limit, a stray that needs
SIGKILL, a signal during a real hand-over, a failure at the save step, `--stream`.

`FSWARM_TEST_HOLD_DONE=1` in the environment of `swarm play start --name rl` makes the first new
supervisor wait 25 s before it reports done (a window to kill it by hand or to run `swarm play
stop`). It works only for the session named `rl` and is removed from what the agents and later
supervisors inherit. Test only.

Not done: a line in game chat before the reload, restarting clients for a bridge change,
what the agents remember across the restart. A paused game stays paused. With `--stream`
the control server restarts and its engine looks at OBS again. Unit test
(`stream-reload.test.ts`, fake OBS that already shows the windows): it sends reads and
one write per overlay page, `SetInputSettings` on `swarm-overlay-SCENE` with a new cache-busting
URL (`.../overlay?scene=SCENE&v=STAMP`), so each of the five pages reloads once. It creates,
removes or re-points no `feed:NAME@WINDOW` input and changes no scene; only the capture of a
window that is gone is replaced. Not measured against a real OBS. Not verified: a live reload with `--stream` or `--no-stream`, a paused
game, a human connected during the reload.

### Add or remove an agent

```sh
./swarm play reload --agents mira,kit,juno,otto   # the whole new list: otto is new
./swarm play reload --agents mira,kit --remove juno,otto   # juno and otto leave
./swarm play reload --remove juno                  # juno leaves, the others stay
```

Status: working. Seen live once, with the first version only (commit fd522cbd: add, plain
reload, remove; local server, no human, no model calls): the new agent ran 30 s after the
command began, the other agent was away 1.2 s. `--remove` and the refusal of an incomplete
list are tested with fakes only.

| | What happens |
| --- | --- |
| Refused, nothing touched | A list that leaves out a playing agent without `--remove` naming exactly those who leave (the refusal gives the command; `--remove` may repeat or take a comma list). `--agents` or `--remove` with `--to` code that does not know them. An owner's name, a name whose client already runs, too little free memory (2.5 GB per new client) or too high a load. At most 4 agents |
| Adding | The reload runs and the others play on. Then the new client starts (session's profile, parked, never in front), joins, and its agent starts with the session's options, billing and limits. The command waits and says how it went |
| The client does not come up | One try. The agent is dropped, the command fails with the reason, the session goes on as before. A client that also would not stop stays in the session without an agent until a later reload or stop ends it |
| Removing | Its agent and its client are stopped, only if this session started them. Its tasks and claims go back to the board. Its spend still counts for the session cap. A client whose folder is already gone counts as stopped |

A paused game starts the new agent when it runs again. The team board keeps a removed name for a
few minutes: a shared task or an order to all may wait that long for it.

## Stop

Ctrl-C in the terminal, or `./swarm play stop` from another one. Both stop the agents,
their clients and the server this session started, by name, and nothing else. A server
that was already running is left alone. Your own game keeps running; it loses the
connection.

## Billing and plan limits

Status: working. Seen live with one Haiku agent; Sonnet and the planner (Opus) were not called this way yet.

| `--billing` | The agents call Claude through | Paid by |
| --- | --- | --- |
| `subscription` (default) | the installed `claude` program with its login | your Claude plan; nothing is billed |
| `api` | the Messages API, profile `swarm` | API credits |

The choice stays over a reload and is shown by `play status`. The agents never change from one to
the other by themselves. A login that is not a subscription, or an API key in the
`claude` program, stops the start with a line that says so.

**Limits.** The program reports with its answers how much of the 5 hour window and of the week is
used, by you and the agents together.

| The plan says | The agents |
| --- | --- |
| `--max-share` of a window is used | make no call until that window resets |
| near the limit (a warning) | play at half pace; at full pace when `--max-share` is 90 or more |
| limit reached, or the next call would use paid extra usage | make no call until the reset |
| `--max-share` of a limit that one model has to itself is used | make no call to that model until its reset; the others play on. When it is the stronger model, the everyday model does its tasks |

While they wait they keep the base fuelled, as at a spent cap. `play status` shows the shares and
until when (`billing ... STOPPED: ... no calls until 18:00`). The week counts too: with 51 % of it
used, the default of 50 stops the agents until the weekly reset. Give a higher share at the start
or with `play reload --max-share 80`. The last report is kept in `runtime/claude-plan.json` for
all agents; before the first call nothing is known. The program reports with the first answer of
a process and then whenever a number changes, so an agent that calls knows of every full percent.

The line under `billing` says what became of the week since the agents play on the plan:
`week: 52 % at 12:14, now 55 %: 3 % since then (report of 13:02; your own use is in it)`. The
reports are whole percentages and do not say who used them.

**Pace.** So that the windows last until they reset, an agent on Haiku compares before every
task the share of each window used with the share of its time gone:

| Level | When | The agents |
| --- | --- | --- |
| 0 | otherwise | as usual |
| 1 | at this pace the window would pass 95 % before its reset (looked at once 5 % of its time is gone or 10 % is used) | use the strong model only for urgent orders (`NOW ...: URGENT` or `POWER`), the owner's own orders and goals that failed |
| 2 | 90 % is used and more than 20 minutes are left | use only the everyday model for tasks, at low effort |

The highest level of all windows counts. In the last 20 minutes of a window only 95 % used counts
(level 2). A level is left 5 percent below where it began. `play status` shows it in the `pace`
line, and an agent notes a change in its trace. The planner and the second ask about an owner's
chat line keep their models. To switch it off without a restart put `{"on": false}` in
`runtime/games/NAME/pace/settings.json`. Proven with made-up reports only.

**Effort.** To change how hard the models think while the session runs, put for example
`{"everyday": "high", "strong": "high"}` in `runtime/games/NAME/effort/settings.json`. Each key
is optional; the values are `low`, `medium`, `high`, `xhigh` and `max`. A missing file or key,
or any other value, means the built-in effort (everyday `medium`, strong `low`). An agent takes a
change at its next task. Pace at level 2 still lowers the everyday model to `low`. The planner,
reflexes and look back keep their own effort. `play status` shows the setting in the `effort` line.
Proven with a fake model program only.

**Limits of single models.** The plan may give some models a limit of their own. The program
names it by an id only; the agents learn from a model's own answers which one is its. Until then
`play status` shows `a limit of models the agents have not used 25 %`. Proven with made-up
reports only: no answer that counts toward such a limit was seen yet.

**The login at a reload.** The agents use the login of the environment the session was started
in, not of the shell that reloads. The running supervisor asks for it before it stops an agent.
Without a login the reload is refused, says which login it looked at, and the old agents play on.
The reload prints the `billing` line for the limits it was given, and warns when they mean a stop.

**What is sent.** The agents' prompt, the game tools and what they see in the game. The program
adds one line ("You are a Claude agent, built on Anthropic's Claude Agent SDK."), its version and
the ids of account, device and session. Your real name, email address, folders, date and git state
are kept out: [agent-runtime.md](agent-runtime.md#claude-through-the-subscription).

**Dollars.** All amounts and caps are computed at list price. On the subscription they are nominal:
nothing is billed, but the caps still stop the agents.

## Cost

Measured on 2026-12-22 in a live game, about 300 model calls per agent and hour:

| | Haiku 5.5 | Sonnet 5.6, low effort |
|---|---|---|
| Cost per call | 0.001 USD | about 0.01 USD, the first call of a task about 0.11 |
| An agent-hour | 0.33 USD | about 5 USD if it did everything (calculated) |
| Time per answer (median) | 1.8 s | 3.2 s (first 10 calls) |

With the mix an agent costs at most about 0.93 USD per hour. The agent cap (1.00 per hour each) and the session cap (3.00) stop
them earlier. When the session cap stops the agents and no human is online, the game pauses
too (also with `--no-auto-pause`), so biters do not find the base unguarded. Jev adds about 0.04 USD per
million input tokens: next to nothing.

## Known limits today

- The agents play the burner stage and early power only (drills, furnaces, a lab). Nothing
  beyond.
- The default map has biters and the agents do not fight. They can die.
- They can idle or fail a task and retry; a run is not smooth yet.
- The team of agents is new: two agents may still work on the same patch.
- Nothing but the prompt keeps an agent from taking down something you still want. Tell it in chat.
- With `--planner` the agents get the board and the ownership mode but not `--team`: team mode cuts a fixed charter into units
  and the planner rewrites the goals during the run, so there is no unit list to complete.
- A long pause (hours) with the agents stopped was not tried; after a pause they can fail a
  call that was in flight and carry on.
- Version or DLC mismatch of your game: the refusal is Factorio's own and was not tried here.
