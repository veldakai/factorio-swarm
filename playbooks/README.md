# Playbooks

Written know-how the game agents load: one Markdown file per job. The loader finds a
playbook by its file name in any folder here, so names are unique across folders and
moving a file changes nothing else. This README is not a playbook.

## Folders

| Folder | Holds | Playbooks |
| --- | --- | --- |
| `early/` | The burner and first electric stages | burner-city, burner-power, electric-start |
| `nauvis/` | Building and running the base at home | automation, build-standards, mall, nauvis-metal, oil-and-blue-science, robots, science-line, smelting-array, uranium |
| `combat/` | Fighting and defence | combat, defence |
| `vulcanus/` | Vulcanus | vulcanus-base |
| `fulgora/` | Fulgora | fulgora-base |
| `gleba/` | Gleba | gleba-base, gleba-carbon-fiber, gleba-eggs, gleba-ground |
| `aquilo/` | Aquilo | aquilo-base |
| `space/` | Rocket, platforms, flying, the way to the edge | road-to-the-edge, rocket-and-platform, ship-flight |

## What is loaded when

| When | What | Set by |
| --- | --- | --- |
| In every call, by charter stage | The stage's `playbooks` list; it replaces `--playbook` | `charters/*.json` |
| In every call, stage without a list or no charter | The playbooks given with `--playbook` (`swarm play` default: burner-city) | the session |
| In every call, combat role holder | combat | code |
| Off Nauvis | The task message names `PLANET-base` and `PLANET-ground` to open, if not loaded | code |
| On demand | Anything else, listed by name and description; `open_playbook NAME` | the agent |

The folder does not decide what is loaded.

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
   `description` (when to open it); `applies` is optional. Format:
   [agent-runtime.md](../docs/agent-runtime.md#playbooks).
2. To have it always loaded in a stage, add `NAME` to that charter's `playbooks`.
3. Follow the writing rules in the
   [playbooks skill](../.claude/skills/playbooks/SKILL.md).
4. Run `node --test agent/test/unit/playbooks.test.ts`.
