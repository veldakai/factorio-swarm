---
name: combat
version: 9
description: Load when you hold the combat role or are to clear a biter nest (the border, tank_nest, clear_nest, artillery).
applies: starter-base-60, builder
---
# Combat

The holder of the combat role attacks the nests in and beside the pollution cloud. Code picks the nest and starts
`tank_nest`; you get the kit together and solve what it cannot. Alone on the map you still do your other work.
Once construction robots and laser-turret are there, use `laser_strike` (creep for large nests) for any size instead: `tank_nest` only before that.

For you this playbook replaces the section "Clearing a small nest" of playbook defence.

## What they resist
| Target | What gets through of each hit | So use |
|-|-|-|
| big / behemoth biter | each hit -8 / -12 bullet, then 90 % (behemoth also blast) | lasers, or piercing and better |
| biter and spitter nest | fire -3, then 40 %; bullets -2, then 85 %; blast -5 | lasers or piercing, no flame |
| medium worm | laser 80 %; fire 50 %; blast 85 %; bullets -5 | lasers, piercing; no flame |
| big worm | laser 50 %; fire -3, then 30 %; blast 70 %; bullets -10 | twice the lasers, or artillery; no flame |
| behemoth worm | laser 20 %; fire, blast, bullets as big | artillery, not lasers |

No biter, nest or worm above cuts electric or poison damage.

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

## Artillery (needs research artillery)
**Protection on every side first** (owner): a poked nest sends a huge wave. 8 working turrets within 30 tiles on each side with a nest
in 224 (strongest), 4 on each other. Power (substation first), then lasers, repair-pack in the robot network, by day; shells last.

Better than lasers or walking when many nests or big worms stand around ground you hold, and shells arrive: one gun kills
nests and worms (not biters) within 224 tiles with nobody there. For one near nest without shells, `laser_strike`.
- Where: inside standing roboports, behind the front line, not on it; as many nests as possible in range.
  Turret (60 tungsten-plate, 60 refined-concrete, 10 processing-unit, 40 iron-gear-wheel), 3x3: `place` or `robot_build`.
- Feed it without a hand: requester chest and inserter into the gun. Shells stack to 1: `chest_request` 20, no more.
  `insert_into` with artillery-shell and a count loads the first ones.
- A chest of your own keeps the gun firing when the protection falls: then take the inserter's power or the shells away.
- New ore field: protection first (above), then gun within 224 of it, Auto targeting on (`artillery_auto`), chest fed with 20 shells; the gun picks worms and spawners. `artillery_aim` only for a nest beyond 224. Drills go in when no nest is within 100 of the ore.
  Shells scarce: Auto targeting off and aim only at what blocks you (next section).
- Before the first ghost, check that all exist: gun, radar, 20+ lasers (8 per nest side, 4 per other), substations, roboport, 40 shells (or tungsten-plate, explosives, calcite, radar for them). Request what lacks first.
- Working: nests fall (`look_threats` counts only nests in sight) and the shell chest refills. A silent gun has no nest in range or no shell.
- Then queue artillery-shell-range-1, artillery-shell-speed-1 and artillery-shell-damage-1 (1000 units, metallurgic among the packs) with spare science packs, or move or add a gun toward the next nests.
- Clear away what is no longer needed: take back the gun, chest, inserter and lasers that guard nothing now (owner).

## Big worms guarding a field
- A big or behemoth worm alone is no reason to wait for shells: `laser_strike` with `dry_run` true first. It reaches 38
  tiles and a laser 24, so it shoots back, but robots set the block down and 8 powered lasers at laser damage 6 kill a big
  worm in about 4 s (computed; not tried on a worm without spawners). A behemoth cuts 80 % of laser: artillery.
- By hand: one artillery-shell kills a big worm (1683 after resistances, 1500 health), a behemoth takes 2. So 4 shells
  for 4 big worms: ask for the worms plus 3 spare, not a full load. `artillery_aim` with `shots` 1 at each (`shots` 0 fires
  3), then `look_threats`. It reaches 560 tiles, the gun by itself 224.
- Before a scarce load arrives: `artillery_auto` `on` false, or the gun spends it on nearer nests.

## The kit for `tank_nest`
Counted by spawners and worms together. `dry_run` names what is lacking.

| What | up to 8 | 9 to 14 | 15 to 30 | How |
| --- | --- | --- | --- | --- |
| cannon-shell | 50 | 50 | 50 | 2 steel-plate, 2 plastic-bar, 1 explosives each |
| piercing-rounds-magazine | 800 | 1000 | 1300 | from a machine or a chest; craft only the rest |
| gun-turret | 20 | 20 | 40 | 10 iron-gear-wheel, 10 iron-plate, 10 copper-plate |
| repair-pack | 30 | 40 | 50 | 2 electronic-circuit, 2 iron-gear-wheel |

Also a tank, 20 solid-fuel (or 60 coal, 3 rocket-fuel) and heavy-armor or better worn (`gear_up`). Up to 6 together
20 shells, 500 magazines and 15 packs are enough. Of the shells 80 % are enough to go (40 of 50).

What lies in your tank counts, also where you parked it far off: `dry_run` says where it stands and what it held. Do not
ask the team for a tank or for goods that lie in it. Walk to it.

## How
- Take from chests first, then machine outputs, then craft. What you cannot have: one `board_request` with amounts.
- An ingredient that runs on a belt comes off with `clear_belt` over a few tiles: 16 plastic-bar are 8 shells.
- Do not stand and wait: while a craft runs fetch the next thing; no wait is longer than 60 seconds. When the kit comes
  no nearer for 3 minutes you get the team's work as well: do it close to your tank, the attack starts by itself.
- `tank_nest` with `dry_run` says what stands there and what is lacking. When it ends early the same call goes on.
- If it names a nest that has to go first, that one first. It takes up to 30 together; a call for over 14 takes up to 15 minutes.
- Above 8, with half the turrets gone or the tank under 40 % and not repairable, it gives the nest up and drives back.
- A death, or two tries that destroy nothing: that nest rests and the next one is taken.
- A chat line stops the run only once nothing is in reach. An attack on the base does not end it.

## Small nests on foot (`clear_nest`)
Only while the biters are small: after a big biter, a medium or a big spitter was seen it refuses every nest. Hold the
base then with loaded turret blocks, piercing rounds, flamethrower turrets and damage research.

| Nest, counted whole | Bring (all with a submachine gun but the first) |
| --- | --- |
| up to 2 spawners and 3 small worms | 4 turrets, 80 magazines (6 and 120 are better) |
| up to 5 spawners and 5 small worms, 8 together | 8 to 12 turrets, 300 to 400 magazines |
| up to 4 spawners and 6 small worms, 10 together | 20 turrets, 1100 magazines |
| up to 5 spawners, 4 small and 2 medium worms, 11 together | 20 turrets, 900 magazines (400 piercing), heavy armour |

## What not to do
- Once medium biters or spitters were seen, no trip starts without 400 piercing rounds: plain ones hardly hurt big biters.
- Bigger nests and any big worm: not at all on foot (`laser_strike` once robots and laser-turret are there). Whole means all nests within 40 tiles and linked by gaps up to 40.
- Do not go in by hand. Small worms reach 25 tiles, turrets 18: build nothing inside worm range.
- Never run back over open ground without turrets near: biters are faster than you.
- More than 45 biters at the nest: 14 turrets and 500 magazines, a turret group stands first.
- Do not go with more than 1 spawner without armour. Tell the others in chat before you go on foot.
