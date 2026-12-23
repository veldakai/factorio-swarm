---
name: ship-flight
version: 1
description: Load when a space platform with a thruster shall fly to another planet, or one is on its way: what it needs before it departs, how platform_go sets its plan, and what to do when something goes wrong.
applies: starter-base-60, builder
---
# Flying a space platform (2.1.28)
You fly it from the ground with `platform_go`. A platform that makes your space science stops doing so while it is away: fly another one.

## Before the first flight
1. `platform_go` with `dry_run` true: place, plan, fuel, magazines, damage. `not_ready` names what is missing. Over a planet no fuel, no turret and unbuilt parts keep it there; too few magazines do so only over Nauvis. Unbuilt parts: finish them with `platform_build`. No thruster: it cannot fly, name another platform.
2. Fuel and oxidizer: each thruster needs both. A small platform (83 tons, one thruster) used 6500 of each on the 15000 km between Nauvis and Vulcanus, in about 100 s. A heavier one uses more: look before and after the first leg, and let it leave again only with more than that in the tanks. Under 6500 the answer warns, but the platform departs: hold it with `start` false until the tanks are filled.
3. Turrets: 10 magazines in each `gun-turret`, 400 in the hub. `launch_rocket` brings them, 100 firearm-magazine a rocket. Lower `min_magazines` only when a belt or an assembler on board feeds the turrets.
4. A planet must be discovered by research before it can be a stop.
5. The first flight carries nothing you would miss.

## The plan
Stops are flown to in their order, then again from the first, for ever. Over a planet it waits for everything its stop names. The first stop is the planet it stands over when it shall wait there first.
```
{"planet": "nauvis", "wait_seconds": 60, "item": "firearm-magazine", "count": 400}
{"planet": "vulcanus", "wait_seconds": 60}
```
| Want | Call |
| --- | --- |
| Depart | `stops` as above, `start` true. The answer reads the plan back |
| One way | a single stop: it flies there and stays |
| Hold it back (on automatic it departs by itself, ready or not) | the same `stops`, `start` false. Do it over a planet: between planets it drifts on at 10 km/s among asteroids |
| Turn back on the way | new `stops` with the planet you want first, `start` true |

Conditions of one stop: `wait_seconds`, `item` with `count` (the hub holds at least so many), `until` requests_satisfied (the hub has all it requests).

## While it flies
Look every minute or two with `dry_run` true, and do other work between. Cargo reaches it only over a planet.
- Damage grows or a turret is under 10 magazines: let it come home, repair and load before the next leg. Magazines come up only over Nauvis: over another planet do not wait for them, fly home.
- 0 fuel or oxidizer under way: it drifts, slowly, and the tanks must fill on board.
