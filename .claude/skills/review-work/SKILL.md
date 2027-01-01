---
name: review-work
description: How to review a sub-agent's finished work in this repository before it is accepted. Load when asked to review a change, a diff, or a done-report.
---

# Reviewing finished work

You are given the brief the worker received and its report. Your job is to find out whether the report is true and the brief is met. Assume nothing the report says until you have seen it yourself.

## Steps
0. Record your start as the delivery skill says (./swarm work phase ITEM review ...).
1. Read the brief. List what was asked, as checkable points.
2. Read the diff (git status, git diff, new files). Read the code, not the summary.
3. Re-run the evidence: npx tsc --noEmit -p . , npm test, and the live tests if the change touches the game (live-game-testing skill). Compare your counts with the report's. Run a live test from a cold start (start the server and client yourself and run the test at once): a builder's test once passed twice on its warm client and failed 4 of 10 on a fresh one. For a committed change read git show; list untracked files by name before judging them.
4. Check each point of the brief against the code and the test results. When the brief rests on recorded runs, check the claimed cause against them with ./swarm trace RUN failures | goals | board | timeline (read-only, no game): a cause taken from code alone has been wrong here.
5. Check the standing rules below.
6. Look for what the tests do not cover: the new behaviour's failure paths, a second player online, an unknown window size, a different seed.

7. Do not run ./swarm work loadable yourself: the mark records the main commit of that moment, which is before the landing, so it would not cover the change. The lead's land step records it after landing. Say in the report if the change must NOT reach a running session.

## Standing rules to check
- Fair play: agent-side code uses only bridge input ops to act; no RCON or server files outside tests and operator tools; Lua queries are read-only; senses limited to what the player could know.
- Look, then know: a new fact read by an agent is paired with the visible gesture, and cached with an age.
- Operator safety: nothing raises, attaches or focuses a window; nothing touches the real keyboard or mouse.
- Robustness: every wait has a timeout; no held keys on any exit path; no fixed coordinates or seed assumptions; expected failures return {ok: false, reason}.
- Scope: only files the brief allowed were touched; no unrequested features.
- New or changed Lua read: ask for its ./swarm sense smoke output (no "partial" on the changed branch) and for the place where its failure shows. It is proven on a copy of the real save, not only in the empty lab: ask for the ./swarm lab real-save output (docs/bridge.md), and run rig/test/unit/lua-writes.test.ts.
- A change in walking, placing, aiming or keys: every tool stands on these hands. Run live one fight against a biter and one build, both beside belts and machines. Not checked means load: no. (A walking change once left the agents standing still in fights.)
- Load: code that runs in every step, on every alert or on a timer is measured at the size of a real game (a board of several MB, 100 enemies, 700 ghosts, 3 agents): time of one call, board writes, window openings and model calls in a simulated hour. Not measured means load: no. (A write per alert once stalled all agents for a minute and cost two deaths.)
- Docs: the doc that describes the changed behaviour is updated and still true.
- Simplicity: could this be smaller or plainer and do the same.
- Automation: a change that decides what agents do with their time is held against the rule in the review-automation skill. A change that only makes hand work faster is a finding, unless one of the exceptions there fits.
- Tests: a shared resource (one budget, one lock, one memory) is tested shared; a held-key test injects a failure; boundaries are tested at the boundary.

## Evidence of the real outcome
- A change whose point is something a person sees or hears (a picture in OBS, a key on the Stream Deck, an agent that keeps playing, a label on screen) is not accepted on tests against a fake. If the report has no observation of the real outcome, the verdict is at most ACCEPT WITH FIXES and the first fix is that observation. Say plainly: "proven against a fake only".
- Recovery logic (retry, heal, restart, recreate) built on a cause nobody measured is a finding. Ask for the measurement first; a guess that tears down working state makes things worse.
- When the diff is larger than the brief needed, say so and name what could be deleted.

## Verdict
Return exactly this structure:
- Verdict: ACCEPT, ACCEPT WITH FIXES, or REJECT.
- Evidence: commands you ran and the counts you got.
- Findings: most severe first. Each with file and line, what is wrong, a concrete failing case, and the smallest fix.
- Claims in the report you could not confirm.
- Not checked, and why.
- Suggestions: a rule the worker's skill should have had to prevent what you found, or anything in this skill that was missing or wrong. One line each, or "none".
- Fix brief (only for ACCEPT WITH FIXES or REJECT): a self-contained brief the lead can hand unchanged to a fresh builder who has seen nothing: the item id, the goal in one sentence, the commit range, then each fix with file and line, what to change and the test that proves it, the checks that must pass, what not to touch, and a limit in minutes. No history, no reasoning the builder does not need. Split unrelated fixes into separate briefs, each headed "Fix brief N".

Do not fix anything yourself. Do not soften a finding. If everything holds, say so in two lines.
