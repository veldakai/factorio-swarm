---
name: rocket-and-platform
version: 29
description: "Load once the technology rocket-silo is researched or a silo stands: silo, rockets, automatic cargo to a platform, building a platform or a ready ship (`platform_build`)."
short: rocket-silo is researched or you build or supply a platform
applies: starter-base-60, builder
---
# Into orbit and building there (2.1.28)
- Ship tools need the platform's name, exact case; `ship_status` with platform "" lists all ships.
- Silo or pad off the screen: `find_on_map` "rocket-silo" or "cargo-landing-pad" (same planet), then `walk_to`.
- No silo yet: `place` it (x, y its middle, 9 x 9 tiles, up to 4 MW). Starter pack: 60 space-platform-foundation, 20 steel-plate, 20 processing-unit. Each foundation is 20 steel-plate and 20 copper-cable, made by you with `craft` or in an assembling machine.
- A launch uses up its rocket, so the next one needs 50 new parts, each 1 processing-unit, 1 low-density-structure and 1 rocket-fuel.
- One rocket: `launch_rocket`. Cargo that goes up again and again: robots and `ship_request`, below.

## Cargo that repeats
Robots load the silo and the rocket starts by itself. Build once, in this order:
1. A roboport within 25 tiles of the silo, 10 to 20 logistic-robot.
2. In its 50 x 50 square, close to the silo, one passive-provider-chest per item, filled by an inserter at the end of the item's belt, a full ton in it (500 coal, 1000 iron-plate).
3. `silo_auto` on "true".
4. `ship_request` once per item, with count (a multiple of a rocket) and the planet it comes from. `next` names what is missing. Several platforms asking one item: the oldest is served first.
5. Down on Nauvis: `pad_request` for the same item.

- A rocket is one item, one ton; a ton of coal or iron-plate takes 10 of 59 hub slots. A rocket-silo (10 t) never flies: ship its parts.
- After a change of requests or stops read the plan back: not paused.
- Ticking the box throws hand-loaded cargo into the silo's trash: send the half-loaded rocket first, or take the cargo out.
- A request does not arrive: `ship_request` with item "" and read `next`: first free the hub slots it asks for (`orbital_drop` what the trip does not need), then mend what else it names (`smallest_load`, chests).

## One rocket by hand
1. `launch_rocket`, target the platform's name or "new", `dry_run` true: "ready: launch now", else the parts made and missing. A finished rocket beside a count for the next is no reason to wait.
2. Then `dry_run` false (for "new": the starter pack in your bag). When it says when to come back, do other work; for the last minutes give `wait_seconds` up to 300. "new" always founds ANOTHER platform.
3. While the silo's box is on: `silo_auto` on "false", then `launch_rocket`; it ticks the box again itself.
- Cargo as a list of item and count mixes kinds in one rocket; `dry_run` says its weight; it flies only when the hub has room for all. A full hub takes no rocket: `orbital_drop`, one item kind per call, only while the ship stands over a planet.

| A rocket | Items (else the item's tooltip) |
| --- | --- |
| 1000 | science packs, iron-plate |
| 500 | coal, calcite |
| 300 | processing-unit |
| 250 | tungsten-plate |
| 200 | low-density-structure, quantum-processor |
| 100 | concrete, rocket-fuel, firearm-magazine |
| 50 | space-platform-foundation, solar-panel, inserter, gun-turret, chests, poles, logistic-robot |
| 20 | landfill |
| 10 | rocket-turret, asteroid-collector, crusher, artillery-shell |
| 5 | thruster, artillery-turret |

## Feeding a silo
- processing-unit, low-density-structure and rocket-fuel by inserter, from belts or requester chests, 50 of each a rocket (hand only to bridge the first). Where they are not made the hub requests them from nauvis.
- Put 4 productivity modules in the silo (tier 1 saves about 7 of 50 of each).
- The silo holds one stack of each (100, 50, 20): rocket fuel runs out first. 50 parts take 150 s without modules. 0 parts while the store has all three: unfed, not short of material.

## A new platform or ready ship
- New: a hub, 100 foundation tiles, 10 foundation in the hub, no power, no defence. Never leave a platform with guns without power and magazines.
- cargo-ship: small, proven nauvis, vulcanus, fulgora, gleba. vulcanus-ship: nauvis and vulcanus, bigger load. A first flight elsewhere is refused. A ship is a platform of its own, never one that makes packs.
- On a ship you build: one ammunition kind per belt; after building, flush the belts and check every turret is loaded.
- Give each asteroid-collector a condition, or chunks fill the hub and fuel stops.
- A ready layout goes on a new platform; where other buildings stand in the way it refuses and names them.
- `platform_build` with `layout` and `entities` [] knows every row, recipe and filter; you type none. Build over nauvis when you can, vulcanus-ship only there: over other planets asteroids hit it from the first minute.
1. One starter pack, `launch_rocket` target "new". Then `platform_build` `dry_run` true: `make` is all to make on the ground, `loads` the rockets in their order. Start the foundation early: cargo-ship 167 (3340 steel-plate), vulcanus-ship 332 (6640).
2. `dry_run` false, again while `next` says so, before the first load: the guns with their floor as ghosts, inserters with their filters. The rest follows after later loads.
3. Send `loads` in order, each `cargo` into `launch_rocket` as it is. After each load call again and send what `next` names, not the old list: it counts what was shot away and lost. Put 8 firearm-magazine into the last one.
4. Do not fly without the spares: the hub rebuilds only what it holds. Bring up again what was used.
5. `line` says "finished" and `next` names no load: `platform_go`, playbook ship-flight (also Travel yourself).

## Changes by hand on a platform
- A part that should work only while the hub holds more or less than a number: `wire`, `platform` the ship's name, from the part to `space-platform-hub` 0, 0, with `item`, `comparator`, `count`.
- Surplus goes overboard by an inserter at the edge facing empty space, with `filters` or a `wire` condition so only the surplus goes. No chest can stand on a platform.
- A cargo-bay adds 20 hub slots and needs foundation under it; keep it inside turret cover (inserters cannot take from it). Add no foundation or bay for later: drag grows with weight, not width. Foundation has no holes; a ghost enclosing one, or off foundation, never builds. Past Gleba carry 100 or more spare foundation and repair-pack.
- More packs from an existing one-collector pack platform: `platform_build` layout "ramon-science" (about 57 a minute; `dry_run` names the cargo).

## Artillery supply
Tungsten-plate and calcite come from Vulcanus; shells (4 tungsten-plate, 8 explosives, 1 calcite, 1 radar, 15 s) are made on
Nauvis. 5 shells a minute: 2 assembling-machine-2, 40 explosives a minute, 5 radars. Before you choose a cargo, compare the
product with its parts. `mall_cell` for shells: give `target` (stack of 1, so the default stock is one shell).
A rocket: 10 shells, or 250 tungsten-plate (62 shells), or 500 calcite, or 5 artillery-turret.

## Space science on the platform
To bare platform: 171 foundation (4 rockets), then in 2 mixed rockets 13 solar-panel, 2 asteroid-collector, 3 crusher, 12 inserter, 1 electric-furnace, 1 assembling-machine-2.
1. Foundation first, then solar: `launch_rocket`, target the platform's name, count 0 (your bag, one ton a rocket).
2. `platform_build` with all rows below as `entities`, `layout` empty, `dry_run` false: it places what it can and says what is still to be launched. Repeat until nothing is open. Collectors face empty space with their front row.
3. Overflow last, as chunks fill the hub: with no inserter left in the hub, `platform_build` the row inserter 3.5, 4.5, north, `filters` metallic-asteroid-chunk, carbonic-asteroid-chunk, oxide-asteroid-chunk; only then launch 1 inserter for it.

| name | x | y | direction, recipe or size |
| --- | --- | --- | --- |
| space-platform-foundation | -10 | -5 | w 5, h 9 |
| space-platform-foundation | 5 | -5 | w 11, h 9 |
| space-platform-foundation | -4 | -7 | w 8, h 2 |
| space-platform-foundation | -4 | 5 | w 7, h 3 |
| asteroid-collector | -2.5 | -6.5 | north |
| asteroid-collector | 2.5 | -6.5 | north |
| inserter | -2.5 | -4.5 | north |
| inserter | 2.5 | -4.5 | north |
| crusher | -6 | -2.5 | metallic-asteroid-crushing |
| inserter | -4.5 | -3.5 | east |
| inserter | -4.5 | -1.5 | west |
| crusher | 6 | -2.5 | carbonic-asteroid-crushing |
| inserter | 4.5 | -3.5 | west |
| inserter | 4.5 | -1.5 | east |
| crusher | 6 | 1.5 | oxide-asteroid-crushing |
| inserter | 4.5 | 0.5 | west |
| inserter | 4.5 | 2.5 | east |
| electric-furnace | -2.5 | 6.5 | |
| inserter | -2.5 | 4.5 | north |
| inserter | -0.5 | 6.5 | west |
| assembling-machine-2 | 1.5 | 6.5 | space-science-pack |
| inserter | 0.5 | 4.5 | north |
| inserter | 1.5 | 4.5 | south |
| solar-panel | 8.5 | -3.5 | |
| solar-panel | 11.5 | -3.5 | |
| solar-panel | 14.5 | -3.5 | |
| solar-panel | 8.5 | -0.5 | |
| solar-panel | 11.5 | -0.5 | |
| solar-panel | 14.5 | -0.5 | |
| solar-panel | 8.5 | 2.5 | |
| solar-panel | 11.5 | 2.5 | |
| solar-panel | 14.5 | 2.5 | |
| solar-panel | -8.5 | -3.5 | |
| solar-panel | -8.5 | -0.5 | |
| solar-panel | -8.5 | 2.5 | |
| solar-panel | -5.5 | 1.5 | |

The science packs lie in the hub. `place` a cargo-landing-pad (25 steel-plate, 10 processing-unit, 200 concrete) and call `pad_request` once: item space-science-pack, count 200. From then on the platform sends them down by itself; inserters take them from the pad onto a belt to the labs. The pad has 80 slots: ask counts sized to use, keep 20 slots free (a cargo-bay touching it adds 20). `orbital_drop` is for other goods, or without a pad.
