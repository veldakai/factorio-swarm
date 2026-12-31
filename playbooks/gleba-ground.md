---
name: gleba-ground
version: 1
description: "Load on Gleba or when packing for it: free soil for trees, landfill, where biochambers can stand, nutrients."
applies: starter-base-60, builder
---
# Ground, soil and nutrients on Gleba (2.1.28)

Measured in the live game on 2026-12-30. Read it with gleba-base.

## Soil and landfill
| Fact | So |
| --- | --- |
| An agricultural tower plants only on a free 3x3 of yumako soil in its reach: free soil caps the trees, not seeds | A tower that holds seeds and plants none has no free soil cell: buildings on the soil take them. Build no machine on natural yumako soil |
| Most ground round the soil is wetland; it carries a tree only as artificial yumako soil, which needs landfill | Landfill is the first import: 200 with the first cargo, and a landing pad request for it, so a ship drops it without anyone calling |
| No 3x3 machine fits beside a biochamber standing in wetland without landfill | Check the ground before the first biochamber: leave a dry 3x3 beside it, one tile apart, for the machine that makes nutrients |
| 50 stone make 1 landfill | Copper stromatolites give some stone when mined; stone ore is rare |

## Nutrients and fruit
| Fact | Number |
| --- | --- |
| A biochamber burns, at work only (idle: none) | about 20 nutrients in 80 s |
| Nutrients spoil, also in the fuel slot | in 5 min |
| Fruit keeps, and waits in the tower | about 1 hour |

- Feed nutrients when the tower holds fruit, not ahead.
- `yumako-processing` also runs in an assembling machine on electricity, without
  nutrients, but gives about 1 seed for a tree instead of 1.5: the farm does not grow that
  way.

## Eggs
- Pentapod eggs hatch 15 minutes after the nest dies, in your bag too. With eggs in the bag
  never wait and never walk off for parts: at once each egg goes into the egg biochamber,
  into a biochamber you craft (it needs no extra iron), or into the boiler.
- Where artillery kills a nest, eggs lie on the ground: fetch them at once.
- A tower plants only on whole 3 by 3 cells of soil; count the cells, not the soil tiles.
- Tower plants nothing, or a new one: `look_soil`. Build nothing on its soil.
- A fruit biochamber keeps its recipe: only it makes seeds.
- Wetland takes no building or pole: check the spot and the pole route before you build.

## A goal you cannot meet
When one of these causes stops it, say the cause with the number you read (seeds held,
free soil cells), not only what is missing.
