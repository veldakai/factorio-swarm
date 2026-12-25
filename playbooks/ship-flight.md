---
name: ship-flight
version: 15
description: Load when a space platform with a thruster shall fly to another planet, or one is on its way: what it needs before it departs, how platform_go sets its plan, what to do when something goes wrong, and how you travel yourself with board_platform and drop_to_planet.
applies: starter-base-60, builder
---
# Flying a space platform (2.1.28)
You fly it from the ground with `platform_go`. A platform that makes your space science stops doing so while it is away: fly another one.

## Before the first flight
1. `platform_go` with `dry_run` true: place, plan, fuel, magazines, damage. `not_ready` names what is missing. Over a planet an empty thruster and no turret keep it there; ghosts, too few magazines and half empty tanks do so over Nauvis, too few magazines and tanks under 5000 also a ready layout over Vulcanus. It also says which spare the hub lacks (thruster, foundation, pipe, storage-tank): bring it first, a ship without one that loses its thruster is stranded. Ghosts: finish them with `platform_build`, also when the thruster is one. Neither a thruster nor its ghost: it cannot fly, name another platform.
2. Fuel and oxidizer: each thruster needs both. From Nauvis to Vulcanus (15000 km) or back a measured ship with one thruster used 5000 to 7500 of each with tanks half full, up to 12000 with full ones, 95 to 140 s a leg. It leaves Nauvis only with 22000 of each on board (cargo-ship 13000, a ship that is no ready layout 12000), and a ready layout leaves Vulcanus only with 5000. When it is held, the answer says what is missing and in how many minutes the ship makes it: do other work that long, then call again. Over Vulcanus cargo-ship takes 20 to 90 minutes to 5000, so never arrive there empty. Elsewhere under 9000 is only a warning.
3. Turrets: 10 magazines in each `gun-turret`, 900 in the hub (cargo-ship 800; the tool knows). `launch_rocket` brings them, 100 firearm-magazine a rocket; an assembler on board makes more. cargo-ship also makes them from iron-plate in its hub: 1000 iron-plate, one rocket, become 250 in 20 minutes; magazines themselves only for guns that are empty now. The measured ship used up to 744 on a round trip to Vulcanus, so with a lower `min_magazines` (only with `go_anyway`) the turrets may run dry.
4. A planet must be discovered by research before it can be a stop. vulcanus-ship and cargo-ship are proven for nauvis and vulcanus only: a first flight elsewhere is refused, and one to Fulgora cost us a ship. `go_anyway` true flies all the same, when losing the ship is worth it. It lifts only what holds this departure: the later stops wait as always.
5. The first flight carries nothing you would miss.
## The plan
Stops are flown to in their order, then again from the first, for ever. Over a planet it waits for everything its stop names. In a round trip the tool makes each stop over Nauvis wait for magazines and tanks, and a ready layout over Vulcanus for 400 magazines for the way home. With circuit-network researched it wires the tanks to the hub: the ship leaves Nauvis by itself as soon as fluids and magazines are there, the cargo named for other stops is down, two minutes for the landing pad are over and what its hub requests from nauvis is up; `wait_seconds` there is only the latest (cargo-ship 40 minutes). Without the wire it waits by the clock, cargo-ship 33 minutes, others up to an hour. A `note` says when the plan waits by the clock though a wire can stand: over a planet send the same stops with `start` true; over Vulcanus it goes on waiting there for all its plan named. Over Vulcanus name the cargo with `item` and `count`: a stop by time leaves when the time is over, loaded or not (nothing named: 600 s). Load the cargo before you start: over Nauvis a ready ship then leaves at once.
```
{"planet": "nauvis", "wait_seconds": 60, "item": "firearm-magazine", "count": 900}
{"planet": "vulcanus", "item": "plastic-bar", "count": 2000}
```
| Want | Call (turning back on the way is refused: let it land, then set the new plan) |
| --- | --- |
| Depart | `stops` as above, `start` true. The answer reads the plan back. Refused while the pad below takes goods: call again after the seconds it names. To leave now: also `go_anyway` true, the next planet as first stop |
| One way | a single stop: it flies there and stays |
| Hold it back (on automatic it departs by itself, ready or not) | the same `stops`, `start` false. Do it over a planet: between planets it drifts on at 10 km/s among asteroids |
| Keep it longer where it waits | that planet as the only stop with the new wait, `hold` true. The whole wait of that stop starts anew, and the new wait stays for later trips. `start` true with other stops sends it off |

Conditions of one stop: `wait_seconds`, `item` with `count` (the hub holds at least so many), `until` requests_satisfied (the hub has all it requests, also repair packs for its damage: it may wait for ever, so take item and count). Cargo that runs without you: playbook rocket-and-platform, step 3. Over Vulcanus the stop waits for the item and count of `ship_request`, over Nauvis `pad_request` takes it down while the ship waits there. In `ship_request` for iron-plate name vulcanus: without a planet it asks for plates over Nauvis too.
## While it flies
Look every minute or two with `dry_run` true, and do other work between. Cargo reaches it only over a planet.
- Damage grows or a turret is under 10 magazines: let it come home, repair and load before the next leg. Over Vulcanus a ready layout leaves only with 400 magazines in the hub: `launch_rocket` from a silo there brings them. While it waits there its guns use about 8 a minute more than it makes, and without any it breaks up: send 100 every 12 minutes. The answer says how long those on board last and what to send. Carbon or iron-ore sent up do not help. Over a planet without a silo do not wait, fly home.
- `warning` hub full, no firearm-magazine fits in: the magazine machine stops, also with iron-plate in the hub, and the guns run dry. Send the stock it names down with `orbital_drop` at once, and keep 5 slots free: `launch_rocket` warns before a load leaves fewer.
- `warning` damage (thruster, hub, magazine machine, chemical-plant under 50 percent): the hub repairs by itself, but only with `repair-pack` in it. Send 20 to 50 with the next rocket: a ship that loses its only thruster is stranded.
- 0 fuel or oxidizer under way: it drifts, slowly, and the tanks must fill on board.
## Travel yourself
1. Only when an open order of yours tells you to travel ("travel to vulcanus") and names the platform or the planet; an order to build or load the ship is not enough. Without one the tools only look (`dry_run` true). Needs a planet discovery, a silo with a finished rocket and no cargo in it, a platform in orbit, and a chest beside the silo. You keep worn armour and guns; all else, ammunition too, goes into the chest and stays behind. What you need down there goes up as cargo first (`launch_rocket`).
2. `board_platform` with the platform and the chest's x, y, `dry_run` true, then false: aboard after about 36 s. A full chest: call again with another one. Not aboard after all: take your ammunition back out of the chest. One passenger a rocket: a second agent waits for the next one.
3. Aboard: `wait_until` platform, with its name and the planet: it goes on for the whole flight and says who can start a ship that is paused. A teammate who shall start it reads `board_message`, not chat. When the platform stands over the planet: `drop_to_planet`, `dry_run` true, then false: 19 s. Then `orbital_drop` brings the goods down from the hub.
4. No way back from Vulcanus without a silo there that has made a rocket.
