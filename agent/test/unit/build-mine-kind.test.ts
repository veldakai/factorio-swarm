// Unit: the build_mine tool passes the kind of drill on and says which one the mine takes, on a drawn field read through a fake bridge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMineTool, buildPlanTool, dropTile } from '../../src/tools.ts';
import { MINE_LOOK } from '../../../rig/src/routines/mine.ts';
import { fakeHands } from './helpers.ts';

/** A round iron field of radius 11 at 0, 0 on open ground, and a bag. */
function field(bag: Record<string, number>) {
  const ore: [number, number, string][] = [];
  for (let x = -11; x <= 11; x++) for (let y = -11; y <= 11; y++) if (Math.hypot(x, y) <= 11) ore.push([x, y, 'iron-ore']);
  const bridge = { raw: async ({ code }: { code: string }) => {
    const args = JSON.parse(/\[==\[(.*?)\]==\]/s.exec(code)![1]);
    if (code.endsWith(MINE_LOOK)) return { ok: true, result: JSON.stringify({ ore, ents: [], nature: [] }) };
    if (args.w && args.h) return { ok: true, result: JSON.stringify(Array.from({ length: args.h }, () => '0'.repeat(args.w))) };
    throw new Error(`not expected: ${code.slice(0, 200)}`);
  } };
  const inventory = Object.entries(bag).map(([name, count]) => ({ name, count }));
  const f = fakeHands({ self: async () => ({ tick: 1, position: { x: 0, y: 0 }, reach: { build: 10 }, inventory, cursor: null, render_mode: 'chart', opened: 'none', surface: 'nauvis' }) },
    { map: async (box: any) => ({ ok: true, value: { rect: box } }), richness: async (o: any) => ({ ok: true, value: { position: o.centroid, amount: 5000 } }) });
  Object.assign(f.hands, { bridge, name: 'a1' });
  return f.hands;
}
const dry = { ore: 'iron-ore', x: 0, y: 0, output_side: 'east', drills: 14, move_empty: false, dry_run: true };
const ask = async (bag: Record<string, number>, input: object = {}) => await buildMineTool().run(field(bag), { ...dry, ...input }) as any;

test('auto takes big drills when the bag holds enough, else electric ones, and says how many are missing', async () => {
  const big = await ask({ 'big-mining-drill': 3 }, { drill: 'auto' });
  assert.ok(big.ok, JSON.stringify(big));
  assert.deepEqual([big.drill, big.drills, big.ore_per_minute, big.needs['big-mining-drill'], big.missing['big-mining-drill']], ['big-mining-drill', 3, 450, 3, undefined]);
  assert.match(big.notes.join(' '), /3 big mining drills used in place of the 14 electric ones asked for: 450 ore a minute, 900 kW/);
  assert.doesNotMatch(big.notes.join(' '), /asked for 14 drills/);
  const few = await ask({ 'big-mining-drill': 1 });
  assert.deepEqual([few.drill, few.drills, few.big_drills_missing, few.missing['electric-mining-drill']], ['electric-mining-drill', 14, 2, 14]);
  assert.match(few.notes.join(' '), /the bag holds 1, 2 missing/);
});

test('a kind that is named is taken whatever the bag holds', async () => {
  const big = await ask({}, { drill: 'big-mining-drill' });
  assert.deepEqual([big.drill, big.missing['big-mining-drill'], 'big_drills_missing' in big], ['big-mining-drill', 3, false]);
  const electric = await ask({ 'big-mining-drill': 9 }, { drill: 'electric-mining-drill' });
  assert.deepEqual([electric.drill, electric.drills, 'big_drills_missing' in electric], ['electric-mining-drill', 14, false]);
});

test('the drills field says that it counts electric drills', () => {
  const text = (buildMineTool().input_schema as any).properties.drills.description as string;
  assert.ok(text.startsWith('Mine size in ELECTRIC drills, whichever kind is built: 15 builds 3 big ones. Not the number of big drills.'), text);
});

test('where a big drill drops, turned with its direction', () => {
  const at = { x: 0.5, y: 0.5 };
  assert.deepEqual((['north', 'east', 'south', 'west'] as const).map((d) => dropTile('big-mining-drill', at, d)), [{ x: 0.5, y: -2.5 }, { x: 3.5, y: 0.5 }, { x: 0.5, y: 3.5 }, { x: -2.5, y: 0.5 }]);
});

test('build_plan refuses a big drill that drops into a furnace', async () => {
  const r = await buildPlanTool().run(fakeHands().hands, { anchor_x: 0, anchor_y: 0, dry_run: true, partial: false, join: false,
    entities: [{ name: 'big-mining-drill', x: 0.5, y: 0.5, direction: 'north' }, { name: 'stone-furnace', x: 1, y: -3 }] } as any) as any;
  assert.equal(r.ok, false);
  assert.match(r.reason, /the big mining drill at 0.5, 0.5 would drop straight into a furnace/);
});
