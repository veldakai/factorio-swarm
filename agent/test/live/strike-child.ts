// Helper of strike-stop.test.ts: an agent process of its own that calls laser_strike with a team board, to be killed in the middle.
import '../../../rig/src/live-guard.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Player } from '../../../rig/src/player.ts';
import { Board } from '../../src/board.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { laserStrikeTool } from '../../src/laser-strike-tool.ts';
import { useNests } from '../../src/losses-nests.ts';

const [dir, x, y] = process.argv.slice(2), p = await Player.connect(process.env.FSWARM_SOCK!, process.env.FSWARM_PLAYER!), looks = new Looks(p);
await p.ready();
useNests(looks.memory, new Board(dir!), 'kit');
const r = await laserStrikeTool(undefined).run(noBoardHands(Object.assign(p, { looks }) as any), { action: 'strike', x: Number(x), y: Number(y), dry_run: false });
console.log(JSON.stringify(r));
process.exit(0);
