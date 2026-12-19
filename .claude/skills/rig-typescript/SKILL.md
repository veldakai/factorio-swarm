---
name: rig-typescript
description: Conventions for TypeScript work in rig/ (bridge client, senses, motor primitives, routines, CLI). Load before writing or changing any file under rig/.
---

# Working in rig/

## Stack rules
- Node 26 runs the .ts files directly (type stripping). So: no enums, no parameter properties, no namespaces, no decorators. Relative imports end in .ts.
- ES modules. Zero runtime dependencies. Dev dependencies only for type checking.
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
- Nothing seed-specific: no fixed coordinates, no assumptions about the map.
- Every wait has a timeout.

## Before you report done
- npx tsc --noEmit -p .
- npm test
- For anything that touches the game: the live tests (see the live-game-testing skill).
- Update the doc that describes the behaviour you changed, in the same change.
- Remove scratch files you made (experiments, probes) or keep them outside the repository.
- Commit your work once the checks pass: stage only the paths your brief gives you, by explicit path (never git add -A or git commit -a: others work in the same tree), one short subject line saying what the change does, ending with the attribution line from your brief. Do not push. Commit review fixes as a further commit.

## Report format
What changed (files), evidence it works (commands run and their results), what you could not verify, anything you noticed outside your brief. No claims without evidence.

End with "Suggestions": anything in this skill or in your brief that was missing, wrong, or made you waste effort. One line each, or "none".
