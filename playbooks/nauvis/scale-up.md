---
name: scale-up
version: 2
description: "Open when a rate is too low, on any planet: find what limits it, size the bigger build, and prove it holds for 10 minutes with nobody carrying."
short: a rate is too low and production has to grow
applies: builder
---
# Scale up
One brake at a time: read, trace, fix that, read again. Hand-work, upgrade, module and chest rules: playbook automation.

## The loop
1. `look_production` frame 10m: note the rate, made and used. No 10 minutes of running yet: the number reads low. With a rate goal, `gap_report` names where to look.
2. `area_status` over the block, then `look_at` upstream from the short item: the first step that stands still for its own reason is the brake.

| What you see | Brake | Fix only this |
| --- | --- | --- |
| output full, waiting for space | what takes the product, not this step | trace downstream; full chest nobody needs: this is no shortage |
| no ingredients, belt empty | upstream | walk up one step, repeat |
| no ingredients, belt full beside it | inserter | faster inserter (`upgrade`), or a second one |
| no_power or low power | power | Before building, below; one machine: `fix_power` |
| all work, rate short | machines | Size it, below |
| machines before a belt wait, rate flat | belt full | second lane or faster belt (`upgrade`); look at both lanes |
| no fuel, missing resource | raw supply | Before building, below |

3. Change that one thing; `look_by_hand` must list nothing for it.
4. Do other work, read the 10m rate again. Still short: back to step 2, the brake has moved.
5. Widen only the brake. A bigger chest is no fix: `limit_chest` it.

## Size it
Take seconds, yield and machines from `look_recipe`; count with `plan_rate` (when present), else the formula in automation. Base values, empty slots:

<!-- data: base/prototypes/entity/entities.lua 3341,3348-3349 5580,5587-5588 4420-4421; space-age/prototypes/entity/entities.lua 93-120 1250-1266 1830-1897 2090-2105; base item.lua 2556,2702-2705; transport-belts.lua 180,216,252, space-age 68 (x480 = items/s, both lanes) -->
| Machine | Speed | Built-in output | Slots | Draw |
| --- | --- | --- | --- | --- |
| assembling-machine-2 | 0.75 | 0 | 2 | 150 kW |
| assembling-machine-3 | 1.25 | 0 | 4 | 375 kW |
| electric-furnace | 2 | 0 | 2 | 180 kW |
| foundry | 4 | +50 % | 4 | 2.5 MW |
| electromagnetic-plant | 2 | +50 % | 5 | 2 MW |
| biochamber | 2 | +50 % | 4 | 500 kW of nutrients, no wire |
| cryogenic-plant | 2 | 0 | 8 | 1.5 MW |

Example, 60 a minute of a 10 s recipe making 1: assembling-machine-2 14, assembling-machine-3 8, electromagnetic-plant 4 (where the recipe allows each).

Belt lanes = items a minute / one lane: yellow 450, red 900, blue 1,350, turbo 1,800; round up. Do it for every ingredient and the product.

## Which way to grow
Take the first row that fits.
| When | Do |
| --- | --- |
| the bottleneck recipe takes productivity | productivity modules first, then more machines or speed beacons: 4 tier-1 in assembling-machine-3 give 7 % less rate, 16 % more output per input, 975 kW |
| better machine of the same size in stock (2 to 3: 1.67 x the rate) | `upgrade`, keep the row |
| machine that does this recipe with built-in output can stand here | rebuild with it: more output from the same inputs |
| no productivity for this recipe, power spare, slots empty, 1.8 x is enough | speed modules: 4 tier-1 in assembling-machine-3 give 1.8 x, 1.1 MW |
| no room for machines, power spare | beacons (automation) |
| short by more, or slots full | a second block beside the first, own input belts |

## Before building
Raw supply first; machines added to a starved line add nothing.
| Check | How | Enough when |
| --- | --- | --- |
| ore | `build_mine` `dry_run` true; `look_patch_richness` | ore a minute covers the new use; the patch lasts hours |
| fluids | `look_at` the pipe and the farthest machine | the right fluid reaches it |
| power | add up the new draw, modules included; `look_at` machines on the network | no machine reads low power after building; no tool shows spare power, so in doubt add power first (`setup_power`) |
| lanes | Size it | every lane has room |

Build: `build_layout` when a layout fits, else `build_assemblers` (no fluids; AM1/AM2, 12 a row; more rows for more, `upgrade` for AM3). Otherwise `build_plan`, or `robot_build` in robot range. Then `set_recipe`.

## Done
The 10m rate is at the target, `look_by_hand` lists nothing, nobody carried in those 10 minutes. Post in `chat`: item, rate before and after, what was the brake, the place.
