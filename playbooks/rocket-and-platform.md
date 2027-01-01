---
name: rocket-and-platform
version: 27
description: "Load once the technology rocket-silo is researched or a silo stands: what the silo, a rocket and the first space platform cost, the order of steps with launch_rocket and platform_build, the two ships to Vulcanus as ready layouts, and what comes after."
applies: starter-base-60, builder
---
# From the silo to the first platform (2.1.28, no modules)
Silo: 1000 steel-plate, 1000 concrete, 200 processing-unit, 200 electric-engine-unit, 100 pipe. Starter pack: 60 space-platform-foundation, 20 steel-plate, 20 processing-unit. Each foundation is 20 steel-plate and 20 copper-cable, made by you with `craft` or in an assembling machine (60 take 1200 of each). Every launch uses up its rocket, so the next one needs 50 new parts, each 1 processing-unit, 1 low-density-structure (20 copper-plate, 2 steel-plate, 5 plastic-bar) and 1 rocket-fuel (10 solid-fuel, light-oil). 50 processing-unit take 1000 electronic-circuit, 100 advanced-circuit, sulfuric-acid.
1. Start the starter pack early (its steel is slow). A silo off the screen: no tool searches for it, so take its x,y from where you placed it or ask with `board_message`, `walk_to` them and `look_around`; they go into `launch_rocket`. None yet: `place` it (x, y its middle, 9 x 9 tiles, up to 4 MW).
2. Feed processing-unit, low-density-structure and rocket-fuel by inserter, from belts or requester chests (hand only to bridge the first rocket), 50 of each a rocket, productivity modules in the 4 slots (4 productivity-module: about 43 of each instead of 50); the silo holds one stack of each (100, 50, 20), so top up rocket fuel. 50 parts take 150 s. 0 parts while the store has all three: unfed, not short of material.
3. `launch_rocket`, target "new", `dry_run` true: whether a finished rocket stands in the silo ("ready: launch now"), else the parts made and missing, next step. "N of 50 parts for the next rocket" beside a finished one is no reason to wait. Then `dry_run` false with the starter pack in your bag; when it says when to come back, do other work and call again; for the last minutes give `wait_seconds` up to 300: it stands there, loads and launches by itself. "new" always founds ANOTHER platform: cargo for one you have goes to its name. The silo then builds the next rocket. **Cargo that goes up again and again you do not carry: robots load it and the rocket starts by itself.** Build once, in this order: a roboport (45 advanced-circuit, 45 steel-plate, 45 iron-gear-wheel) within 25 tiles of the silo with 10 to 20 logistic-robot; in its 50 x 50 square, close to the silo, one passive-provider-chest per item, filled by an inserter at the end of the item's belt, a full ton in it (500 coal, 1000 iron-plate); `silo_auto` on "true"; `ship_request` once per item with count and the planet it comes from. `next` names what is missing. Leave `smallest_load` 0: the tool sets a third of a load, without which the last ones of a count wait below until the chests hold a full ton again; a rocket brings a ton when they do, requests from one planet share it, and it needs that room in the hub (a ton of coal or iron-plate 10 of 59 slots). One rocket is one item, one ton: 1000 science packs or iron-plate, 500 calcite, 250 tungsten-plate, 100 concrete, 50 inserters, chests, poles or logistic-robot, 200 low-density-structure or quantum-processor, 100 rocket-fuel, 20 landfill, 10 rocket-turret; else the item's tooltip says it. Ask `count` in multiples of it: under a tenth of a rocket has no load of its own and waits until other requests fill the rocket. A rocket-silo (10 t) never flies: ship its parts. After a change of requests or stops read the plan back: not paused. Ticking the box throws cargo loaded by hand into the silo's trash: send the half-loaded rocket first, or take the cargo out. While it is on, `launch_rocket` loads nothing by hand: "false", launch, "true". Down on Nauvis: `pad_request` for the same item. A request that does not arrive: `ship_request` with no item and read `next`: first free the hub slots it asks for (`orbital_drop` what the trip does not need), then mend what else it names (`smallest_load`, chests). Tested for two hours with nobody acting, cargo-ship: coal 1000 and iron-plate 1000 from vulcanus (the plates become its magazines), `pad_request` coal, `platform_go` with the stops vulcanus coal 1000, nauvis 300 s: 1000 coal a round.
4. The new platform has a hub, 100 foundation tiles, 10 foundation in the hub, no power, no defence. One rocket lifts one ton: 50 foundation, 10 asteroid-collector, 10 crusher, 50 solar-panel, 50 inserter, 50 gun-turret, 100 firearm-magazine, 5 thruster.
## Artillery supply
Tungsten-plate and calcite come from Vulcanus; shells (4 tungsten-plate, 8 explosives, 1 calcite, 1 radar, 15 s) are made on
Nauvis. 5 shells a minute: 2 assembling-machine-2, 40 explosives a minute, 5 radars. Before you choose a cargo, compare the
product with its parts. `mall_cell` for shells: give `target` (stack of 1, so the default stock is one shell).

| One rocket takes | 10 artillery-shell | 250 tungsten-plate (62 shells) | 500 calcite | 5 artillery-turret |
| --- | --- | --- | --- | --- |

## Space science on the platform
Makes space science packs about 2 minutes after it stands (tested over Nauvis). No belts: inserters pass everything to and from the hub; the furnace feeds the assembler directly. To bare platform: 171 foundation (4 rockets), then in 2 mixed rockets 13 solar-panel, 2 asteroid-collector, 3 crusher, 12 inserter, 1 electric-furnace, 1 assembling-machine-2. Foundation first, then solar.
1. Load: `launch_rocket`, target the platform's name, cargo the item, count 0 (what your bag has, one ton a rocket). Mixed cargo saves rockets: cargo as a list of item and count, `dry_run` says its weight; it flies only when the hub has room for all. First space-platform-foundation, 50 a rocket. Wait for the arrival. A full hub takes no rocket: `orbital_drop` frees it, one item kind per call (a mixed hub needs one call per kind).
2. Call `platform_build` with all rows below as `entities`, `layout` empty, `dry_run` false. It places what it can and says what is still to be launched. `dry_run` true only looks.
3. Repeat from 1 until it says nothing is open. Collectors wait for their foundation; each faces empty space with its front row.
4. Overflow, last: chunks fill the hub. With no inserter left in the hub, `platform_build` the row inserter 3.5, 4.5, north, `filters` metallic-asteroid-chunk, carbonic-asteroid-chunk, oxide-asteroid-chunk: it throws them into space. Only then launch 1 inserter for it. No chest can stand on a platform and its foundation cannot be taken up: surplus goes overboard by an inserter at the edge facing empty space, with `filters` or a `wire` condition so only the surplus goes. A part that should work only while the hub holds more or less than a number: `wire`, `platform` the ship's name, from the part to `space-platform-hub` 0, 0, with `item`, `comparator`, `count`.
5. More packs (the assembler makes 15 a minute): `platform_build` the row assembling-machine-3, 1.5, 6.5, `modules` four times speed-module, over the old one: up to 45 a minute, the recipe stays. It draws 1.1 MW, so first add space-platform-foundation 7, 4, w 9, h 6 and 6 solar-panel at x 8.5, 11.5, 14.5 and y 5.5, 8.5. Launch what it names, then call again. `remove` true in a row takes a ghost or a machine away.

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

The science packs lie in the hub. `place` a cargo-landing-pad (25 steel-plate, 10 processing-unit, 200 concrete) and call `pad_request` once: item space-science-pack, count 200. From then on the platform sends them down by itself; inserters take them out of the pad, onto a belt to the labs. The pad has 80 slots: ask counts sized to use, keep 20 slots free (a cargo-bay touching it adds 20). `orbital_drop` is for other goods, or without a pad. Ore, carbon and ice pile up in the hub too. Thrusters need 500 each of red, green, blue and space science. The map is won at the solar system edge: Nauvis, Gleba or Fulgora (15000 km), Aquilo (30000 km), then 100000 km; its technology takes every science pack but promethium. Bigger ships: a cargo-bay adds 20 hub slots and needs foundation under it, keep it inside turret cover (inserters cannot take from it). Add no foundation or bay for later: drag grows with weight, not width. Foundation has no holes; a ghost enclosing one, or off foundation, never builds. Past Gleba carry 100 or more spare foundation and repair-pack. Send a kit as ingredients, not finished ammunition (one rocket lifts 25 rocket but 500 explosives). Asteroids cannot feed the edge leg: carry ingredients and make ammunition on board (a railgun-ammo is 19 kg as parts, 200 kg finished; a rocket 4 kg, 40 kg finished).
## A ship to Vulcanus
Two ready layouts. cargo-ship: 5 rockets after the starter pack and a sixth with the last pipes and the spares; take it for the first ship, when rockets are dear and one load (1000 coal or packs) at a time is enough; with circuit-network and iron-plate from vulcanus it waits 4 to 23 minutes over nauvis between trips, else 33 or longer. vulcanus-ship: 13 rockets; it waits less than an hour. Both fly nauvis to vulcanus only; `platform_go` refuses a first flight elsewhere. The ship is a platform of its own, never one that makes packs (the tool refuses that and names what is in the way). `platform_build` with `layout` and `entities` [] knows every row, recipe and filter; you type none. Build over nauvis when you have the choice, vulcanus-ship only there: over the other planets asteroids hit it from the first minute. Never leave a platform with guns without power and magazines.
1. One starter pack, `launch_rocket` target "new". Then `dry_run` true: `make` is all to make on the ground, `loads` the rockets in their order. Start the foundation early: cargo-ship 167 (3340 steel-plate), vulcanus-ship 332 (6640).
2. `dry_run` false, again while `next` says so: the guns with their floor as ghosts, inserters with their filters. Do this before the first load. The rest follows after later loads, once the floor before it stands.
3. Send `loads` in order: each `cargo` goes into `launch_rocket` as it is. cargo-ship: first the guns with their floor, inserters, a solar-panel and 34 firearm-magazine, then what makes magazines on board, then the rest, last the spares with a second thruster. After each load call again and send what `next` names, not the old list: it counts what was shot away and lost. Put 8 firearm-magazine into the last one. Up to four more rockets of 100 let cargo-ship leave about 13 minutes earlier each (it starts only with 13,000 of each fluid). For cargo-ship 1000 iron-plate are the better load: its assembler makes 250 of them, about 12 a minute, and uses up all iron-plate in its hub. Do not fly without the spares: in the lab 3 of 27 round trips cost a turret or two, and the hub rebuilds only what it holds. Bring up again what was used. The hub builds by itself.
4. `line` says "finished" and `next` names no load: `platform_go`, playbook ship-flight. To travel yourself: the same playbook, section Travel yourself.
