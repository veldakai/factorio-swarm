# Clearing nests at evolution 0.6 to 0.8

What one player can clear a nest with, compared by script on lab servers (Factorio Space Age 2.1.28).
**A tank with a block of turrets behind it cleared every small nest without a loss. Large nests
are not solved.** No routine exists yet; the figures are a script's, not an agent's.

| | Small nest | Large nest |
| --- | --- | --- |
| Spawners | 3 | 10 |
| Worms | 1 big, 2 medium | 4 big, 4 medium, 2 small |
| Biters and spitters at the start | 17 to 21 | 64 to 70 |

## Recommendation

| | |
| --- | --- |
| Research first | `military-3` if missing (100 military packs), then `tank` (250), both before `weapon-shooting-speed-5` (500) |
| Then | `rocketry` (120), the second choice for a player on foot |
| Build | 1 tank, 50 cannon shells, 400 piercing magazines for its machine gun, 20 gun turrets with 400 piercing magazines, 30 repair packs, fuel |
| Attack | small nests, at 0.6 and at 0.8 |
| Leave alone for now | large nests; if one must go, only at 0.6, with 10 flamethrower turrets on an oil pipe |
| Do not use | power armour with lasers, poison capsules on foot, laser turret creep |
| Shields in the tank | not needed beside a block: 93 % health or more without them with gun turrets |

## Results

Cleared / runs that ended. Seconds run from 100 tiles off to the last kill, over the cleared runs of all
columns. "Packs" and "minutes" are military packs still to make, at 4 a minute, all spent on this, with
`military-3` counted where it is needed.

| Kit | Small 0.6 | Small 0.8 | Large 0.6 | Large 0.8 | Seconds | Packs | Minutes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Tank and 20 gun turrets | 6/6 | 6/6 | 0/5 | 0/5 | 48 to 61 | 350 | 88 |
| Tank and 10 flamethrower turrets | 3/3 | 3/3 | 4/4 | 0/5 | 43 to 81, large 322 to 537 | 350 | 88 |
| Tank, 8 flamethrower and 12 gun turrets, 8 shields | 9/9 | 9/9 | 0/5 | 1/6 | 52 to 176, large 508 | 500 | 125 |
| Tank and 16 flamethrower turrets | - | - | 0/3 | 1/3 | large 557 | 350 | 88 |
| The same with 8 shields | 3/3 | 3/3 | 1/3 | 0/3 | 75 to 149, large 430 | 500 | 125 |
| Tank alone, driving round the target | 3/3 | 3/3 | 0/2 | 0/2 | 23 to 140 | 350 | 88 |
| The same with 8 shields | 3/3 | 3/3 | 0/3 | 0/3 | 27 to 102 | 500 | 125 |
| Tank alone, standing still | 3/3 | 0/3 | 0/2 | 0/2 | 20 to 80 | 350 | 88 |
| The same with 8 shields | 3/3 | 0/3 | 0/2 | 0/2 | 31 to 79 | 500 | 125 |
| Tank with flamethrower ammunition, 8 shields | 1/3 | 0/2 | 0/2 | 0/2 | 106 | 500 | 125 |
| On foot: rockets, 20 gun turrets | 2/3 | 3/3 | 0/3 | 0/3 | 66 to 375 | 120 | 30 |
| On foot: creep, 20 flamethrower turrets, waiting inside the block | 3/3 | 1/3 | 0/3 | 1/3 | 146 to 239, large 643 | 0 | 0 |
| The same with 16, waiting behind the block | 2/2 | 1/2 | 0/1 | 0/1 | 154 to 205 | 0 | 0 |
| On foot: creep, 50 gun turrets, 40 in the first block | 1/3 | 2/3 | 0/3 | 0/3 | 75 to 176 | 0 | 0 |
| On foot: creep, 30 laser turrets | 2/3 | 0/3 | 0/3 | 0/3 | 179 to 331 | 150 | 38 |
| On foot: poison capsules on the worms, then gun turret creep | 0/3 | 0/3 | 0/3 | 0/3 | - | 100 | 25 |
| Power armour, 4 shields, 5 personal lasers, submachine gun | 0/3 | 0/3 | 0/3 | 0/3 | - | 500 | 125 |

Most runs not cleared ended with the player dead or the tank lost. The others: 4 large tank runs reached the
20 minute limit, 1 small flamethrower tank run its 12 minute limit, and 1 rocket run used up its rockets.

| Used in a cleared run | Shells | Magazines, tank gun | Turrets lost | Lowest tank health |
| --- | --- | --- | --- | --- |
| Small, tank and 20 gun turrets | 6 to 11 | 6 to 20 | 0 to 12 | 93 to 99 % |
| Small, tank alone, driving round | 5 to 10 | 19 to 192 | - | 47 to 95 % |
| Large at 0.6, tank and 10 flamethrower turrets | 20 to 27 | 147 to 200 | 6 to 8 | 15 to 54 % |

Where it was logged, nearly all damage to the turrets beside a tank came from the tank ramming them. The large 0.6 clears also took 860 to
1230 crude oil on top of the first fill.

## Why

| Fact, with physical damage 5 | Effect |
| --- | --- |
| A cannon shell does 1900 damage and reaches 30 tiles | one shell kills any worm here (big worm: 1500 health); a spawner took one at 0.6 |
| A big worm reaches 38 tiles, a gun turret 18, a laser turret 24, a capsule throw 25, a rocket 36 | the body on foot has to stand in its acid |
| A flamethrower turret reaches 30 and is put down 10 tiles ahead | the only turret that can be placed from outside a big worm's reach |
| Medium and big biters run at 0.23 to 0.24 tiles a tick, a player at 0.15 | nobody on foot gets away; the turrets have to be near before the first shot |
| A tank has 2000 health and takes 30 % of acid | it can lure the biters into the turrets and come back |

## The routine to write: tank and block

1. Look at the nest on the map; count spawners and worms. Over the small size: refuse.
2. Drive to a place 58 tiles from the nearest spawner or worm, and at least 17 outside every worm's reach.
3. Place 20 gun turrets in two halves with a lane 6 tiles wide between them, pointing at the nest, and 20
   piercing magazines in each.
4. Drive out by the lane to the waiting point, 13 tiles in front of the block.
5. Drive to 27 tiles from the target nearest to the block. Keep moving in an arc round it.
6. Fewer than 3 biters within 24 tiles: cannon, mouse on the target. Else machine gun, shoot the nearest.
7. 6 or more biters within 24 tiles, or health under 70 %: back to the waiting point, machine gun on, until
   nothing is near. Then get out, repair the tank and the turrets, get in.
8. Repeat from 5. When the next target is over 82 tiles from the block, pick the block up and start at 2.
9. All dead: pick the turrets up and drive home.

| Needs | State |
| --- | --- |
| Get in and out, steer with the movement keys, change the gun, fuel and load the tank | no primitive in the rig today |
| Steering that never crosses the block | the script failed at this; plan the way round own turrets |
| Decisions | 5 a second in code. At one every 2 s the tank standing still still cleared 3/3 at 0.6, 0/2 at 0.8 |
| The model | only chooses the nest and starts the routine |

## Second choice: rockets and block, on foot

1. Place 20 loaded gun turrets with a lane, 46 tiles from the nearest target and 8 outside worm reach.
2. Walk to 35 tiles from the target, at a place in the fewest worm reaches.
3. Rocket launcher, mouse on the target, one rocket a second; step from side to side while in reach.
4. 3 biters within 28 tiles, or health under 65 %: run into the middle of the block, submachine gun.
5. Nothing near and health back to 85 %: again from 2. Move the block when it is over 34 tiles from the
   place to stand.

This needs only one new thing, choosing the gun, but one run in six on small nests ended in a death.

## How it was measured, and what was simplified

Three seeds a cell. A kit whose script was corrected ran a seed again, and all its finished runs are counted,
so some cells have more than three; some cells have fewer because time ran out.

| Point | In the lab |
| --- | --- |
| The player | a character moved by script on a headless server: no client, keyboard or mouse. The game set walking, driving, reload, range and damage |
| Research | all red, green, blue and space technologies, damage 5, shooting speed 4, and what the kit needs |
| Ground | flat and empty: no trees, water, cliffs, other nests or attack waves |
| Placing by hand | within 10 tiles; one gun turret with 20 magazines in 1.2 s, 0.7 s in the kit with 40; laser turret 1 s |
| Turrets placed from inside the tank | assumed possible, not tried in a client |
| Oil and power | always there for a placed turret; the pipe and the power line were not built |
| Rocket times | some of the first rocket runs stood still for a minute or more until a fault was mended; their seconds are too long |
| Repair | 120 health a second after 3 s, no packs counted, by a player who stayed in the tank; turrets beside it too |
| Picking the block up from the tank | up to 27 tiles off in the last version; a player would have to walk |
| Shields and batteries | full at the start; the time to charge them is not counted |
| Runs dropped | the first trial runs while the script was written, 12 in which a fault left the player standing, and those cut off by a script change. Long runs were cut more often, so the large nest figures are the weakest |
| A more careful tank (back at 3 biters within 30 tiles) | 15 runs, not in the table: no clear, 1 tank lost, the rest stopped by hand after up to 11 minutes |

Not measured: walls, land mines, grenades, defender and slowdown capsules, explosive shells and rockets,
`refined-flammables`, `stronger-explosives-2`, two players, a nest between the two sizes, 40 turrets built
by robots from a blueprint.
