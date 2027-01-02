---
name: combat
version: 11
description: Load when you hold the combat role or are to clear a biter nest (the border, tank_nest, clear_nest, artillery).
short: you hold the combat role or must clear a nest
applies: starter-base-60, builder
---
# Combat

The combat role ends the nests in and beside the pollution cloud. `look_threats` first, then call with a nest it names. Pick by what is researched:
- artillery, laser-turret and construction robots: the border (below); a nest no gun reaches: `laser_strike`.
- laser-turret and construction robots: `laser_strike` (playbook defence); no tank attack starts.
- before: code picks a nest and starts `tank_nest`; get the kit. Small biters only: `clear_nest`.

Pentapods: `clear_nest` only plans small egg rafts; else artillery (playbook gleba-ground). Alone, do other work too.

## Weapon by enemy
Damage = base x (1 + bonus): read the research. Resists a/b: a hit loses a, then b %. No agent tool fires rocket-launcher or throws capsules.
| Enemy (resists) | Use | Never | Range |
|-|-|-|-|
| big biter (bullet 8/10, blast 0/10) | lasers; piercing, uranium; flame | firearm-magazine | |
| behemoth biter (bullet, blast 12/10) | lasers | bullets without a big damage bonus | |
| smaller biters, spitters | lasers, piercing, flame | | spitters 13-16 |
| nest (bullet 2/15, blast 5/0, fire 3/60) | lasers, uranium | flame | |
| small, medium worm (medium: bullet 5/0, blast 5/15, fire 2/50, laser 20 %) | lasers, piercing, rocket-turret | flame on medium | reach 25, 30 |
| big, behemoth worm (bullet 10/0, blast 10/30, fire 3/70, laser 50 %, behemoth 80 %) | artillery; big also twice the lasers | flame; lasers on behemoth | reach 38, 48 |
| wriggler (laser 50 %) | gun-turret, tesla-turret, flame | | melee |
| strafer (bullet 2/10, laser 50 %) | rocket-turret, tesla-turret | gun-turret alone | reach 25/28/31: gun 18, laser 24, tesla 30 |
| stomper (bullet 2/50, laser 80 %) | rocket-turret, tesla-turret, uranium | lasers | rocket-turret blind under 15 |
| egg raft (bullet 2/15, blast 5/15, fire 3/60) | artillery, rockets, lasers, tesla | flame | |
| demolisher (head only) | `kill_demolisher` (small only), railgun-turret | fire, lasers | heals 2400+ a second |

Asteroids: ship-flight.

## The border (standing duty once artillery, laser-turret and construction robots are researched)
Goal: no nest in the pollution cloud nor within 100 tiles of its edge, so no attack comes. Act
before the cloud arrives. Code looks at the map window by window and proposes a gun or place with the two numbers: you decide. Sides it names as not looked at are not safe at 0; nests none of us saw are not counted. Steps in order, each whole:
1. Place: beside a roboport of ours, nearest nest 80 to 115 tiles away, as many spawners as possible within 220. Find a free 3x3 (ground unchecked); no roboport there: build it first.
   Before choosing a field, read the map round its ore for spawners and worms and write the counts on the board: a survey without counts is not one.
2. Robots and power there: `look_robots` shows free construction robots in its network; substation on the power network.
3. Protection on every side, with power (next section). 4. The gun. 5. Shells, last, by day.
6. A standing gun with nests in range comes before a new one: protection, power, shells.
7. Numbers falling: prepare the next place. At 0 do team work; the map is still watched.
New nests: parties of 5 to 10 settle every 10 to 60 minutes. Call `look_threats` on cleared sides every 30 minutes.
Keep the line whole: rebuild lasers, poles, walls; repair-pack in all its networks. Remove what guards
nothing any more: guns, lasers, poles, chests.

## Artillery

Protection first (owner, a poked nest sends a huge wave): 8 working turrets within 30 tiles on each side with a nest in 224, 4 on the others (`artillery_aim` refuses without). Power (substation first), lasers, repair-pack in the robot network, by day; shells last.

One gun kills nests and worms (not biters) within 224 tiles unattended; manual reach 560. For one near nest without shells, `laser_strike`.
- Where: in standing roboports, behind the front; most nests in range.
  Turret (60 tungsten-plate, 60 refined-concrete, 10 processing-unit, 40 iron-gear-wheel), 3x3: `place` or `robot_build`.
- Feed it without a hand: requester chest and inserter into the gun. Shells stack to 1: `chest_request` 20, no more. `insert_into` with artillery-shell and a count loads the first ones.
- If the protection falls, cut the gun's supply (inserter power or shells), or it keeps drawing waves.
- New ore field: protection, gun within 224, `artillery_auto` on, 20 shells; `artillery_aim` only for a nest beyond 224. Drills only when no nest is within 100. Before the first ghost check: gun, radar, 20+ lasers, substations, roboport, 40 shells or their parts (tungsten-plate, explosives, calcite); request what lacks.
- Working: nests in sight fall (`look_threats`) and the shell chest refills. A silent gun lacks a nest in range or a shell.
- Then queue artillery-shell-range-1, speed-1 (2,000 units), damage-1 (1,000); metallurgic packs among them.

## Big worms on a field

- Need not wait for shells: `laser_strike` `dry_run` first; 8 powered lasers at damage 6 kill a big worm in about 4 s (computed). Behemoth: artillery.
- By hand: 1 shell a big worm, 2 a behemoth; ask for worms plus 3. `artillery_auto` `on` false first, then `artillery_aim` `shots` 1 each (`shots` 0 fires 3), then `look_threats`.

## Kit for `tank_nest`

- `dry_run` names what lacks: take from chests, machine outputs, then craft; one `board_request` for the rest; `clear_belt` takes ingredients off a belt.
- While a craft runs fetch the next thing; no wait over 60 seconds.

## On foot (`clear_nest`: biter nests, small biters only)

- Follow `dry_run`; submachine gun; armour for more than 1 spawner; tell the team; do not go in by hand (worms reach 25 tiles, turrets 18: build nothing inside worm range).
