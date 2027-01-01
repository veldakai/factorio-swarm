---
name: automation
version: 14
description: "Load when you are about to carry, feed or craft the same thing again, when you have no task, or when something was researched: which build ends each kind of hand work, what to upgrade to what and when it is worth it, modules, chest limits, taking down dead builds."
applies: starter-base-60, builder
---
# Automation

## The rule
1. Done means it kept its rate for 10 minutes without a hand load. The same carry again within an hour means: build the machine.
2. First remove the need (lasers, a cleared nest, electric machines), then automate the carry that is left.
3. Newly researched: decide where it helps the factory that stands (section Upgrades), use it there now, and replace the older kind step by step. Nothing to do: widen the bottleneck, then scale, then rebuild better.
4. Stock is a buffer: limit a chest to what its users take in about 30 minutes (reserves for a fight exempt); take down what is dead.
5. By hand is right only: a gun turret empty under attack before `laser-turret` is researched (load, then build), less hand work left than the build takes (first parts, one-off repair, first machines of a planet), a step that is not short. Never `wait_until` seconds over 30: name the items, machine status or platform you wait for, or do another step.

## Hand work, and the build that ends it
| By hand | Build | Parts | Room; power | Needs |
| --- | --- | --- | --- | --- |
| magazines into gun turrets | laser-turret | 20 steel-plate, 20 electronic-circuit, 12 battery each | 2x2; 24 kW idle, 1.2 MW firing | `laser-turret` |
| (only solar power) | per 10 lasers 5 accumulator and 6 solar-panel to stand by; at night 4 steam engines (900 kW) per 3 lasers firing | accumulator: 2 iron-plate, 5 battery; panel: 5 steel, 15 circuit, 5 copper | 2x2; 3x3 (60 kW peak) | `electric-energy-accumulators` |
| science packs into labs | `build_assemblers` with labs at the row's end; inserters hand packs lab to lab | lab: 10 circuit, 10 gear, 4 belt | 3x3; 60 kW | |
| rocket parts into the silo | requester chest and inserter for each part, `chest_request` | chest: 1 steel-chest, 3 green, 1 red circuit | 1 tile; inside a roboport's 50x50 | `logistic-system` |
| mall parts from machine to machine | requester chest in, passive provider out (playbook robots) | roboport: 45 steel, 45 gear, 45 red circuit | 4x4; 50 kW, 5 MW charging | `logistic-system` |
| fuel into burner drills | `pick_up_entity`, then `build_mine` | big mining drills from Vulcanus first (one for five electric ones); else electric drill: 3 circuit, 5 gear, 10 iron-plate | big 5x5, 300 kW; electric 3x3, 90 kW (burner 2x2) | |
| fuel into burner inserters | leave those at boilers: they start power again after a blackout; others: `upgrade` with inserter | 1 circuit, 1 gear, 1 iron-plate | same tile; electric | |
| fuel into furnaces | coal by belt; `upgrade` with steel-furnace; no fuel: electric-furnace, rebuilt | section Upgrades | same 2x2; 3x3, 180 kW | |
| coal into boilers (27 a minute each) | `build_coal_feed` (burner drills, no power needed) | it lists them with `dry_run` | belt from the patch | |
| packs out of the landing pad | inserter from the pad, `set_filter` on it, `route_belt` to the labs; `pad_request` once | pad: 200 concrete, 25 steel, 10 processing-unit | pad 8x8, no power | |

## Find the bottleneck, scale only that
1. `look_production`, then `gap_report`: the first item short while all it is made of is fine. `look_by_hand`: what hands still feed.
2. `look_at` its machines: waiting for input means widen the step before; all working means add machines or modules here. A step that is not short only fills chests.
   Hoarding: thousands of a module or intermediate in store while its machines take an input others lack: limit or stop them.
3. A rate flat within 1 % for 30 minutes while drills or machines before it wait is a full belt (yellow 900, red 1,800, blue 2,700, turbo 3,600 a minute): lay a second line or a faster kind of belt; more drills or machines before it do nothing.

## Upgrades
| Older | Newer | Gain | Costs (each) | Worth it |
| --- | --- | --- | --- | --- |
| stone-furnace | steel-furnace | speed 1 to 2, same 90 kW: half the fuel a plate | 6 steel-plate, 10 stone-brick | first: same 2x2, `upgrade` |
| stone-furnace, steel-furnace | electric-furnace | speed 2, no fuel, 2 module slots | 10 steel-plate, 5 advanced-circuit, 10 stone-brick; 180 kW | new arrays, or where fuel is the trouble; 3x3: rebuild |
| assembling-machine-1 | -2, then -3 | speed 0.5, 0.75, 1.25; slots 0, 2, 4 | -2: 2 steel-plate, 3 electronic-circuit, 5 gear; -3: two -2, 4 speed-module; 75, 150, 375 kW | `upgrade` at the bottleneck first |
| belt, underground, splitter | fast, express, turbo | 15, 30, 45, 60 items a second; underground skips 4, 6, 8, 10 tiles | fast belt: 5 gear; express: 10 gear, 20 lubricant | `upgrade` one whole run at a named place, only where it is full and what follows waits; else last |
| inserter | fast-inserter, then bulk-inserter | turns 0.84, 2.4, 2.4 a second; bulk takes more at a time; long-handed 1.2, too slow for cable or gear plates | fast: 2 electronic-circuit, 2 iron-plate; bulk: 15 gear, 15 electronic-circuit, 1 advanced-circuit | `upgrade` where a machine waits for its inserter; bulk at chests and trains |
| electric-mining-drill | big-mining-drill | speed 0.5 to 2.5, half the ore used, reach 5x5 to 13x13, 4 slots | 20 tungsten-carbide, 10 electric-engine-unit, 10 advanced-circuit, 200 molten-iron, made on Vulcanus only; 300 kW | every new field, then fields that run low; 5x5: rebuild |
| module | tier 2 | speed +20 to +30 %, productivity +4 to +6 %, efficiency -30 to -40 % | 4 of tier 1, 5 advanced-circuit, 5 processing-unit | full slots at the bottleneck and in labs; empty slots get tier 1 first |
| gun-turret | laser-turret | range 18 to 24, no ammunition | table above | where attacks come and power has room; the gun stays until the laser has power, then `robot_remove` |
| small, medium pole | substation | supply 5x5, 7x7 to 18x18 | 10 steel-plate, 5 advanced-circuit, 6 copper-cable | new blocks on an 18-tile grid; old ones when rebuilt. Big poles stay for long lines |
| build bent round a cliff | cliff-explosives | takes away cliffs within 1.5 tiles | 10 explosives, 10 calcite, 1 grenade, 1 barrel | when a straight build needs the ground; no tool throws them yet: ask the human |
| heavy-armor | power-armor and gear | exoskeleton +30 % speed; energy-shield; personal-roboport | armour: 40 processing-unit, 20 electric-engine-unit, 40 steel-plate | one set a player, after rocket parts and modules; `gear_up` wears it |

- Ore chain at the bottleneck: foundry casting (plates, gears, steel, sticks) before any new furnace; productivity modules in melting and casting foundries.
- Order: what relieves the bottleneck, saves fuel or ends hand work and is covered by the chests; an older tier that limits nothing comes last.
- The old one is mostly a part of the new one: swapped ones go back to the mall cell.
- One kind at a time, about 20 machines a batch, until 0 are left. Orders, defence and a stopped science line come first.
- It takes a scarce item from what needs it more: wait, and say for which item.
- Power first: the added kW against what the network has left.

## Moving items by hand
Ask once with the whole number (`insert_into`, `take_from`), never in portions; no count (or 0) is all. Round numbers (a stack, half a stack) are one click; `exact` true only when just that many matter.
Several machines of one kind: one `insert_into`, the others in `also`.
A chest that feeds a line gets a filter on its inserter (`set_filter`): one stray item stops every machine behind it.
Spare things go into a chest nothing takes from. Machines wait beside a full chest: `look_at` one, `held_up` names what blocks the feed. A call failed: change the place, the item or the tool before you call again; the same call twice with the same answer means report it blocked.

## Modules and beacons
| Module (5 green, 5 red circuit) | Effect | Put it |
| --- | --- | --- |
| speed-module | +20 % speed, +50 % power | the bottleneck, see 1 below |
| productivity-module | +4 % output, -5 % speed, +40 % power | labs, costly intermediates (packs, circuits, engines, frames, rocket parts); not buildings or belts |
| efficiency-module | -30 % power (never below 20 %) | where power is short, electric drills first |

Slots: lab, pumpjack, centrifuge 2; electric drill, chemical plant, refinery 3; silo, foundry 4; electromagnetic plant 5; biolab, biochamber 4; cryogenic plant 8; others above. AM1, stone and steel furnaces: none.
Fill: `insert_into` the machine with the module's name, no count (further ones in `also`); a higher module takes the place of a lower one of its kind; or `put_in_slot` with role "modules". On a platform: `platform_build` `modules`.
Empty slots: `look_around` names them by kind (`module_slots`), `look_at` for one machine. The first modules go:
1. productivity into labs, then the rocket silo, then pack machines: it saves every pack and rocket part. When they fall behind, add a machine or a beacon with speed.
2. speed into the bottleneck, unless its recipe takes productivity: then productivity, and more machines or a beacon with speed.
3. The first few by hand; the supply is a `mall_cell` for each module in use.
Beacon (20 green, 20 red, 10 steel-plate, 10 copper-cable; 480 kW): 2 modules, speed or efficiency only, at 1.5 strength to machines in its 9x9; with n beacons on a machine each counts 1/√n: one with 2 speed-module gives +60 %, four give +120 %. Share beacons among machines.

## Chest limits
Slots = what the users of the chest take in 30 minutes / stack size, up, at least 1: `limit_chest`. Stacks: belt, plate, gear, magazine 100; circuit 200; inserter, turret 50. A reserve for a fight is exempt.

## Take down what is dead
| Dead: `pick_up_entity` | Only waiting: leave it |
| --- | --- |
| drill says no minable resources and its field is used up (else move it: `build_mine` with `move_empty` true) | drill or machine with a full output |
| assembling machine without a recipe, and no plan for one | furnace or lab that only waits; machine missing an item: feed its line |
| belt, pipe, inserter or pole that leads to and serves nothing | a belt that will be fed; a fight reserve |

Look first (`look_at`, follow the belt to both ends). Parts go to your bag, the rest into a limited chest at the mall. Ask in chat before a large removal (over about 10 buildings) and before touching anything a human built.
