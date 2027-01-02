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

Pentapods: `clear_nest` only plans small egg rafts; else artillery (playbook gleba-ground). Alone, still do other work.

## Weapon by enemy
Damage = base x (1 + bonus): read the damage research done. A hit loses the flat part, then the percent.
| Enemy | Use | Never | Range to keep |
|-|-|-|-|
| biter, spitter | lasers; piercing, uranium; flame | firearm-magazine on big, behemoth | spitters 13-16 |
| biter, spitter nest | lasers, uranium | flame | |
| small, medium worm | lasers, piercing, rockets | flame on medium | they reach 25, 30 |
| big, behemoth worm | artillery; big also twice the lasers | flame; lasers on behemoth (20 %) | reach 38, 48; rocket 36 |
| wriggler | any gun, flame, poison-capsule | | melee |
| strafer | rocket-launcher, rocket-turret, tesla | gun-turret alone | reach 25/28/31: gun-turret 18, laser 24 |
| stomper (3500/8000/15000 health) | rockets from behind turrets; tesla, uranium | lasers (20 %) | rocket-turret blind inside 15 |
| egg raft | artillery, rockets, lasers, tesla | flame | |
| demolisher (head only) | `kill_demolisher`, railgun | fire, lasers | heals 2400+ a second |

Asteroids: ship-flight.

## The border (standing duty once artillery, laser-turret and construction robots are researched)
Goal: no nest in the pollution cloud nor within 100 tiles of its edge, so that no attack comes and nobody is called away. Act
before the cloud arrives. Code looks at the map window by window and gives you a turn with the two numbers and one gun or place,
the next one each time: a proposal, you decide. Sides not looked at yet are named: 0 counted is not safe there. Nests under fog
that none of us saw are never counted. Order of work, each step whole before the next:
1. Place: beside a roboport of ours, nearest nest 80 to 115 tiles away, as many spawners as possible within 220. The ground was not checked: look for a free 3x3. None there: build that roboport first.
   Read the map around the ore itself for spawners and worms before choosing a field; write the counts on the board. A survey without counts is not one.
2. Robots and power there: `look_robots` shows free construction robots in its network; substation on the power network.
3. Protection on every side, with power (next section). 4. The gun. 5. Shells, last, by day.
6. A gun that is there and still has nests in range comes before a new one: protection, power, shells.
7. Numbers falling: prepare the next place while this gun fires. At 0 do the team's work; the map is watched on.
New nests come by themselves: parties of 5 to 10 settle every 10 to 60 minutes. Call `look_threats` on cleared sides every 30 minutes.
Keep the line whole: lost lasers, poles and walls go up again, repair-pack in every network of it. Take away what guards
nothing any more: guns, lasers, poles, chests. A nest no gun can reach: `laser_strike`.

## Artillery

Protection first (owner, a poked nest sends a huge wave): 8 working turrets within 30 tiles on each side with a nest in 224, 4 on the others (`artillery_aim` refuses without). Power (substation first), lasers, repair-pack in the robot network, by day; shells last.

One gun kills nests and worms (not biters) within 224 tiles with nobody there; manual reach 560. For one near nest without shells, `laser_strike`.
- Where: inside standing roboports, behind the front line; as many nests as possible in range.
  Turret (60 tungsten-plate, 60 refined-concrete, 10 processing-unit, 40 iron-gear-wheel), 3x3: `place` or `robot_build`.
- Feed it without a hand: requester chest and inserter into the gun. Shells stack to 1: `chest_request` 20, no more. `insert_into` with artillery-shell and a count loads the first ones.
- If the protection falls, cut the gun's supply (inserter power or shells), or it keeps drawing waves.
- New ore field: protection, gun within 224, `artillery_auto` on, 20 shells; `artillery_aim` only for a nest beyond 224. Drills only when no nest is within 100. Before the first ghost check: gun, radar, 20+ lasers, substations, roboport, 40 shells or their parts (tungsten-plate, explosives, calcite); request what lacks.
- Working: nests fall (`look_threats` counts only nests in sight) and the shell chest refills. A silent gun has no nest in range or no shell.
- Then queue artillery-shell-range-1 and speed-1 (2,000 units) and damage-1 (1,000), metallurgic packs among them.

## Big worms on a field

- No need to wait for shells: `laser_strike` `dry_run` first; 8 powered lasers at damage 6 kill a big worm in about 4 s (computed). Behemoth: artillery.
- By hand: 1 shell a big worm, 2 a behemoth; ask for worms plus 3. `artillery_auto` `on` false first, then `artillery_aim` `shots` 1 each (`shots` 0 fires 3), then `look_threats`.

## Kit for `tank_nest`

- `dry_run` names what is lacking; take from chests, then machine outputs, then craft; one `board_request` for the rest; `clear_belt` takes ingredients off a belt.
- Do not stand and wait: while a craft runs fetch the next thing; no wait is longer than 60 seconds.

## On foot (`clear_nest`: biter nests, small biters only)

- Follow `dry_run`; submachine gun; armour for more than 1 spawner; tell the team; do not go in by hand (worms reach 25 tiles, turrets 18: build nothing inside worm range).
