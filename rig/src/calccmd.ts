// CLI blocks for the calculator: swarm calc and swarm data dump.
import { parseArgs, flag } from './proc.ts';
import { formatPlan, plan, techCost, type Options } from './calc.ts';
import { DATA_FILE, dumpGameData, loadGameData, writeGameData } from './gamedata.ts';

export const CALC_USAGE = 'usage: swarm calc ITEM[,ITEM...] --rate N [--machines burner|basic|electric] [--fuel ITEM] [--prefer item=recipe,...] [--raw item,...] [--belt NAME] [--json]\n       swarm calc --tech NAME [--upto] [--minutes N]';

export function dataCommand(sub: string | undefined): void {
  if (sub !== 'dump') throw new Error('usage: swarm data dump');
  const d = dumpGameData();
  writeGameData(d);
  console.log(`wrote ${DATA_FILE}: game ${d.version}, ${Object.keys(d.recipes).length} recipes, ${Object.keys(d.techs).length} technologies`);
}

export function calcCommand(argv: string[]): void {
  const a = parseArgs(argv, ['upto', 'json']);
  const data = loadGameData();
  const opts: Options = {};
  const machines = flag(a, 'machines');
  if (machines) opts.machines = machines;
  const fuel = flag(a, 'fuel');
  if (fuel) opts.fuel = fuel;
  const belt = flag(a, 'belt');
  if (belt) opts.belt = belt;
  const raw = flag(a, 'raw');
  if (raw) opts.raw = raw.split(',');
  const prefer = flag(a, 'prefer');
  if (prefer) opts.prefer = Object.fromEntries(prefer.split(',').map((p) => p.split('=') as [string, string]));
  const tech = flag(a, 'tech');
  if (tech) {
    const c = techCost(data, tech, !!a.flags.upto);
    console.log(`${tech}${a.flags.upto ? ' and its prerequisites' : ''}: ${c.techs.length} technologies, ${(c.labSeconds / 60).toFixed(1)} lab minutes at speed 1`);
    for (const [p, n] of Object.entries(c.packs)) console.log(`  ${p}: ${n}`);
    const minutes = flag(a, 'minutes');
    if (minutes) {
      const targets = Object.fromEntries(Object.entries(c.packs).map(([p, n]) => [p, n / Number(minutes)]));
      console.log(`\nTo finish in ${minutes} minutes:\n`);
      console.log(formatPlan(plan(data, targets, opts)));
    }
    return;
  }
  const items = a.pos[0];
  const rate = Number(flag(a, 'rate'));
  if (!items || !(rate > 0)) throw new Error(CALC_USAGE);
  const p = plan(data, Object.fromEntries(items.split(',').map((i) => [i, rate])), opts);
  console.log(a.flags.json ? JSON.stringify(p, null, 2) : formatPlan(p));
}
