# Playbooks

Written know-how the game agents load: one Markdown file per job. The loader finds a
playbook by its file name in any folder here, so names are unique across folders and
moving a file changes nothing else. This README is not a playbook.

## Folders

| Folder | Holds | Playbooks |
| --- | --- | --- |
| `early/` | The burner and first electric stages | burner-city, burner-power, electric-start |
| `nauvis/` | Building and running the base at home | automation, build-standards, mall, nauvis-metal, oil-and-blue-science, robots, scale-up, science-line, smelting-array, uranium |
| `combat/` | Fighting and defence | combat, defence |
| `vulcanus/` | Vulcanus | vulcanus-base |
| `fulgora/` | Fulgora | fulgora-base |
| `gleba/` | Gleba | gleba-base, gleba-carbon-fiber, gleba-eggs, gleba-ground |
| `aquilo/` | Aquilo | aquilo-base |
| `space/` | Rocket, platforms, flying, the way to the edge | road-to-the-edge, rocket-and-platform, ship-flight |

## What is loaded when

| When | What | Set by |
| --- | --- | --- |
| In every call, by charter stage | The stage's `playbooks` list (without one: the `--playbook` books, default burner-city): those of `space/` and `combat/`, `mall` and `robots` in the system prompt | `charters/*.json`, the session |
| In the task message, on Nauvis | The list's other books of `nauvis/` and `early/` | code |
| In the task message, on a planet | `PLANET-base`, `PLANET-ground`, and the list's books of that folder | code |
| In the task message, aboard a ship | The books of `space/` not in the system prompt | code |
| In every call, combat role holder | combat | code |
| On demand | Anything else, named with its `short` line in one index line; `open_playbook NAME` | the agent |

The planet is the one the body stands on at the start of each task. The system prompt is the same on every planet.
Switch back to loading the whole list in the system prompt, whatever the planet: `{"by_planet": false}` in
`runtime/games/GAME/playbooks/settings.json` (read before every task, no restart).

## Size budgets

| Kind | Target, characters |
| --- | --- |
| `PLANET-base` | 8,000 |
| Role (combat) | 6,000 |
| One topic | 6,000 |

Several playbooks are over these today. Tests enforce some limits, among them
`gleba-base` (13,000 characters) and `gleba-ground` (2,500).

## Add a playbook

1. Write `FOLDER/NAME.md` with the front matter `name` (the file name), `version` and
   `description` (when to open it) and `short` (the same in at most 12 words, no `,;().`: the
   index shows it); `applies` is optional. Format:
   [agent-runtime.md](../docs/agent-runtime.md#playbooks).
2. To have it loaded in a stage, add `NAME` to that charter's `playbooks` (planet books load by folder).
3. Follow the writing rules in the
   [playbooks skill](../.claude/skills/playbooks/SKILL.md).
4. Run `node --test agent/test/unit/playbooks.test.ts`.
