---
name: automation
version: 6
description: Load when you are about to carry, feed or craft the same thing again, when you have no task, or when something was researched: which build ends each kind of hand work, modules, chest limits, taking down dead builds.
applies: starter-base-60, builder
---
# Automation

## The rule
1. Done means it kept its rate for 10 minutes without a hand load. The same carry again within an hour means: build the machine.
2. First remove the need (laser turrets, a cleared nest, electric machines), then automate the carry that is left.
3. Newly researched: use it now, first where it relieves the present bottleneck. Nothing to do: widen the bottleneck, then scale, then rebuild better.
4. Stock is a buffer: limit a chest to what its users take in about 30 minutes (reserves for a fight exempt); take down what is dead.
5. By hand is right only: turret empty under attack (load, then build), less hand work left than the build takes (first parts, one-off repair, first machines of a planet), a step that is not short.

## Hand work, and the build that ends it
| By hand | Build | Parts | Room; power | Needs |
| --- | --- | --- | --- | --- |
| magazines into gun turrets | laser-turret, no ammunition, range 24 (gun 18) | 20 steel-plate, 20 electronic-circuit, 12 battery each | 2x2; 24 kW idle, 1.2 MW firing | `laser-turret` |
| (only solar power) | accumulator (5 MJ, 300 kW) and solar-panel: per 10 lasers 5 and 6 to stand by on Nauvis; not enough for a fight (5 MJ is 4 s of one laser firing): at night 4 steam engines (900 kW) per 3 lasers firing | accumulator: 2 iron-plate, 5 battery; panel: 5 steel, 15 circuit, 5 copper | 2x2; 3x3 (60 kW peak) | `electric-energy-accumulators` |
| science packs into labs | `build_assemblers` with labs at the row's end; inserters hand packs lab to lab | lab: 10 circuit, 10 gear, 4 belt | 3x3; 60 kW | |
| rocket parts into the silo | requester chest and inserter for each part, `chest_request` | chest: 1 steel-chest, 3 green, 1 red circuit | 1 tile; inside a roboport's 50x50 | `logistic-system` |
| mall parts from machine to machine | requester chest in, passive provider out (playbook robots) | roboport: 45 steel, 45 gear, 45 red circuit | 4x4; 50 kW, 5 MW charging | `logistic-system` |
| fuel into burner drills | `pick_up_entity`, then `build_mine` | big mining drills from Vulcanus first (one for five electric ones); else electric drill: 3 circuit, 5 gear, 10 iron-plate | big 5x5, 300 kW; electric 3x3, 90 kW (burner 2x2) | |
| fuel into burner inserters | `upgrade` with inserter | 1 circuit, 1 gear, 1 iron-plate | same tile; electric | |
| fuel into furnaces | coal by belt; more plates: `upgrade` with steel-furnace; no fuel: electric-furnace, rebuilt | steel: 6 steel, 10 brick; electric: 10 steel, 5 red, 10 brick | same 2x2; 3x3, 180 kW | |
| coal into boilers (27 a minute each) | `build_coal_feed` (burner drills, no power needed) | it lists them with `dry_run` | belt from the patch | |
| packs out of the landing pad | inserter from the pad, `set_filter` on it, `route_belt` to the labs; `pad_request` once | pad: 200 concrete, 25 steel, 10 processing-unit | pad 8x8, no power | |

## Find the bottleneck, scale only that
1. `look_production`, then `gap_report`: the first item short while all it is made of is fine. `look_by_hand`: what hands still feed.
2. `look_at` its machines: waiting for input means widen the step before; all working means add machines or modules here.
3. A step that is not short only fills chests.

## Moving items by hand
Ask once with the whole number (`insert_into`, `take_from`), never in portions; no count (or 0) is all. A stack or half a stack is one click, so ask for round numbers; `exact` true only when just that many matter.
The same item for several machines of one kind: one `insert_into`, the others in `also`.
A chest that feeds a line gets a filter on its inserter when you build it: `set_filter` with what the line uses. One stray item (spare magazines beside the packs) stops every machine behind it.
Spare things go into a chest nothing takes from. Machines wait beside a full chest: `look_at` one, `held_up` names what blocks the feed.

## Modules and beacons
| Module (5 green, 5 red circuit) | Effect | Put it |
| --- | --- | --- |
| speed-module | +20 % speed, +50 % power | the bottleneck |
| productivity-module | +4 % output, -5 % speed, +40 % power | labs, costly intermediates (packs, circuits, engines, frames, rocket parts); not buildings or belts |
| efficiency-module | -30 % power (never below 20 %) | where power is short, electric drills first |

Slots: AM2, electric furnace, lab, pumpjack, centrifuge 2; electric drill, chemical plant, refinery 3; AM3, silo, foundry, big drill 4; electromagnetic plant 5. AM1, stone and steel furnaces: none.
Fill: `insert_into` the machine with the module's name, no count (further ones in `also`); a higher module takes the place of a lower one of its kind; or `put_in_slot` with role "modules". On a platform: `platform_build` `modules`.
Empty slots: `look_around` names them by kind (`module_slots`), `look_at` for one machine. The first modules go:
1. speed into the bottleneck of the moment: the machine that works all the time while the next step waits. It keeps up: stop there, look for the next bottleneck.
2. productivity into labs, then the rocket silo, then the machines that make packs. It slows them: when they fall behind, add a machine or a beacon with speed.
3. The first few by hand; the supply is a `mall_cell` for each module in use (needs its circuits delivered), not your crafting queue.
Beacon (20 green, 20 red, 10 steel-plate, 10 copper-cable; 480 kW): 2 modules, speed or efficiency only, at 1.5 strength to machines in its 9x9; with n beacons on a machine each counts 1/√n.

## Chest limits
Slots = what the users of the chest take in 30 minutes / stack size, up, at least 1: `limit_chest`. Stacks: belt, plate, gear, magazine 100; circuit 200; inserter, turret 50. A reserve for a fight is exempt.

## Take down what is dead
| Dead: `pick_up_entity` | Only waiting: leave it |
| --- | --- |
| drill says no minable resources and its field is used up (else move it: `build_mine` with `move_empty` true) | drill or machine with a full output |
| assembling machine without a recipe, and no plan for one | furnace or lab that only waits; machine missing an item: feed its line |
| belt, pipe, inserter or pole that leads to and serves nothing | a belt that will be fed; a fight reserve |

Look first (`look_at`, follow the belt to both ends). Parts go to your bag for the next build, the rest into a limited chest at the mall. Ask in chat before a large removal (over about 10 buildings) and before touching anything a human built.
