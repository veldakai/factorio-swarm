---
name: rig-typescript
description: Conventions for TypeScript work in rig/, agent/ and obs/ (bridge client, senses, motor primitives, routines, CLI, agent runtime, observability loader). Load before writing or changing any TypeScript file in this repository.
---

# Working in rig/

## Stack rules
- Node 26 runs the .ts files directly (type stripping). So: no enums, no parameter properties, no namespaces, no decorators. Relative imports end in .ts.
- ES modules. Zero runtime dependencies. Dev dependencies only for type checking.
- The zero-dependency rule is for rig/ and obs/. agent/ may use the Anthropic SDK; nothing under rig/ imports it. agent/ reaches the game only through Player primitives and Looks.
- Small, plain, readable. A short comment at the top of each file saying what it is for. No speculative options or abstractions.

## Fair-play rules (never break these)
- Agent-side code (senses, player, routines, anything an agent calls) acts only through bridge input ops: key, text, mouse_move, mouse_button, mouse_wheel, seq.
- Agent-side code never imports rcon.ts and never reads server files.
- Lua sent through the bridge is read-only: no property writes, no create/destroy/teleport/insert, no storage writes, no event registration, no printing. A write desyncs the client.
- A sense returns only what this player could learn from its screen, map or GUIs: own surface, charted chunks, own force.
- Look, then know: a fact is read together with the visible gesture a human would make (open the map and pan there, hover the entity, open the GUI). Cache what was looked at with an age; do not reopen GUIs repeatedly.

## Shape of a motor primitive or routine
- Check preconditions through senses first; fail early with a reason.
- Act through input. Verify the effect through senses before returning.
- Return {ok: true, ...} or {ok: false, reason, ...} for expected game situations. Throw only for programming errors.
- Leave no key or mouse button held on any exit path.
- Nothing seed-specific: no fixed coordinates, no assumptions about the map. Tests too: a live test finds or builds what it needs (a lake, an ore patch) by fixture.
- Every wait has a timeout.

## Before you report done
- npx tsc --noEmit -p .
- npm test
- For anything that touches the game: the live tests (see the live-game-testing skill).
- A new or changed Lua read is done only after ./swarm sense smoke passed on a real client (add it to READS in rig/src/sense-smoke.ts).
- A failed read is never swallowed silently: say what could not be read.
- Update the doc that describes the behaviour you changed, in the same change.
- Then record, commit and report as the delivery skill says.

## Rules that came out of reviews
- Diagnose before you repair. When something fails for a reason you have not measured, measure it (one small probe, the real values) and report the cause; do not add retries, heals or timers around a guess. If the brief asks for a repair and you cannot find the cause, stop and say so.
- Build the least that meets the brief. Prefer a manual command and a clear status line over automatic recovery.
- For anything a person sees or hears, your report states what was observed in the real thing, or says "proven against a fake only".
- Unit tests with fake hands do not prove the agent can play. A change to how tools, routines or the driver reach the game (agent/src hands, guards, tools, driver, loop; rig/src/player.ts, bridge.ts, senses.ts) needs one live smoke before landing: a scripted behaviour case or a short agent run, with walk and look succeeding. A wrapper around the real Player gets a test that drives the real Player class through it.
- When a policy or wording changes, grep playbooks, charters, reflexes and prompts for the old wording.
- Do not add a restriction on what game agents may do unless behaviour was observed that needs it: prefer recording what happens. The owner decides such rules from facts.
- Code that sends a secret to a URL refuses anything but https, sets redirect to error, and never puts the secret in an error, log, trace or test fixture. Nothing leaves the machine unless a flag asked for it: a key in the environment alone sends nothing.
- An environment switch tests for a value (= 1), not for non-empty, and is documented where the other variables are.
- Never send a real person's name or handle to an outside service: fixtures use invented names.
- Every refusal, retry or re-plan loop has a cap for the whole run, not only per goal.
- A path that abandons running work (a signal, a timeout race) is traced for double side effects, such as a second span or a second click.
- Use the narrowest existing sense for a fact (senses.tick for the tick, not self()).
- A cap, limit or remembered state: say and test whether it survives a process restart.
- Fail on missing external credentials or configuration before touching a live client.
- A test that no key stays held must make the sequence fail in the middle and assert the release; clicking again afterwards proves nothing.
- A comparison such as >= gets a test at exactly the boundary value.
- An existing test that fails after your change is a finding, not an obstacle: changing its fixture or expectation (or deleting it) means behaviour changed. Do it only when the brief asks for that change, and list each such edit with its reason in the report.
- Cleanup after abandoned work (a stop, an abort, a timeout) gets a test that late input from the abandoned step cannot arrive after the cleanup.
- A look returns exactly the fields the game UI shows for that gesture, and its test asserts the absence of anything else.
- A tool that changes game state marks every kind of remembered fact it can make untrue as stale, also when it fails.
- Development-only files (examples, fixtures) live under a test directory, never where a real run would load them.
- A routine or primitive never lets a sense or motor error escape: it releases input and returns ok false with a reason and what it achieved. Test it with a sense that throws mid-run (a dead character does this).
- A primitive that cannot read back the state of the window it drives (research screen, pickers, game menu) gets failure-path tests: already open at the start, chat box open, target not found. No blind toggling keys.
- Before clicking an entity, wait until the entity under the cursor is the intended one by name and position; a stale hover opens the neighbour.
- Text typed by a player is data: it reaches a prompt only quoted, truncated and marked as speech, and only named owners can create rules. Any code that puts chat into a prompt gets a test with a non-owner and with a line posing as system text.
- Anything that starts processes handles SIGINT and SIGTERM and has a test that it leaves nothing of its own running.
- A check that can be true for a moment (fuelled, working) says whether it is latched or sustained.
- When a brief names recorded evidence (a trace, a results file, a log), open it before coding the cause and quote file and line in the report. A cause taken from the code alone is a guess: say so. Tool results are in runtime/traces/RUN/NAME.jsonl (spans named "tool NAME", with ok and reason); NAME.model.jsonl holds prompts and tool descriptions and is the wrong file to grep for failures.
- A sense read is bounded by what the player sees at that moment (the screen box from the view sense, an open window, the map area just looked at) and paired with that gesture. No radius reads beyond the screen. Filter to the box before any limit, count or 'not found' decision.
- A new option or flag is wired through its real caller (run.ts, the tool entry, the driver) in the same change, with a test at the caller. If the caller is outside your files, say so at the top of the report, not under Escalations.
- Text an agent types into game chat is read by humans on a stream: plain words, no internal ids (charter names, unit or request ids, run or task terms), and no leading own name. A coded chat line gets a test of its exact text.
- State saved per agent (runtime/agents/NAME) belongs to one game: key it by the game identity that resume uses, and test a start on another game and a first poll or read against a long history.
- A rule that treats a teammate as absent, stuck or done names its liveness signal and the longest silence a healthy agent can have, with a test at that boundary.
- Advice inside a tool's answer ("Next: ...", pick up, join, call again) acts like code: name only a call the plan has verified, never advise lifting or joining something that may belong to a working line, never offer a way round the tool's own refusal. Test the advice against a full barrier, a working foreign line and the real refused case the brief names.
- A new field on an existing tool is optional in effect (zeroWhenMissing): a call without it behaves as before, with a test.

## Report format
What changed (files), evidence it works (commands run and their results), what you could not verify, anything you noticed outside your brief. No claims without evidence.

End with "Suggestions": anything in this skill or in your brief that was missing, wrong, or made you waste effort. One line each, or "none".
