# Lessons from the previous project

`agentic-factorio` (the neighbouring repository) won Space Age with one Claude Opus
player over 25 days and about 451 in-game hours. These are the lessons we carry over.
They are starting points, not rules: each was true there and may be wrong here.

## What is different now

| Then | Now |
| --- | --- |
| A scripted character moved by Lua on the server | A real client per agent, driven by keyboard and mouse |
| State read from the server over RCON | State read inside the agent's own client |
| Needed control of the server | Works on any server the agent can join |
| One agent | Several agents and humans |

## Gameplay lessons

- **Automate early.** The agent became "a servant of its own machines": half its time
  went to refuelling and carrying. Keep the burner phase short.
- **Hand-fed links fail.** Boilers, coal, steel and whole outposts ran dry because they
  depended on the agent's rounds. Treat each as debt with an age.
- **Copper before red science**, and coal mining ahead of boilers. Seeds ran 45 to 55
  minutes behind a human at red science mostly for this reason.
- **Build for the next two milestones in one trip.** Placing two more furnaces now is
  nearly free.
- **Keep 25% power headroom.**
- **Use waits.** "Increase production instead of waiting for a long time."
- **Size science to demand**, per pack, on its own lane.
- **Late game is logistics.** Eight ships were lost to supply shortages, none to hull
  design. Count every consumable for the whole route.

## Agent lessons

- **Believe the game, not your notes.** The agent planned on 75 iron per minute from
  drills that had run dry. Re-read state before planning.
- **Trace bottlenecks backwards** from the labs to the ore, and measure rates over at
  least three minutes.
- **A step must not start a project.** A "research step" once started a production chain
  and starved the planner for minutes. Give the planner a turn on a fixed cadence.
- **Verify through the real path.** Admin-style placement ignores collisions, so tests
  that used it passed while real placement failed.
- **Alerts are observations.** Put them in front of the agent.
- **Codify what repeats.** The process that worked: play by hand at the top, write the
  lesson down, turn it into code once it shows up on several seeds.
- **Check a sub-agent's diff.** One "fixed and tested" report had no code behind it.
- **Notes grow without bound.** Lesson files passed 100 KB and became unreadable. Keep
  lessons short and prune them.
- **Cost was never measured.** This time it is logged per decision from the start.
