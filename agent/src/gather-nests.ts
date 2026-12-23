// The gather routine as every caller runs it (the gather tool, the filler's gather job, refuel_round): nothing near a known
// nest or worm is taken, and every walk is led round the nests, a short one too.
import { gather, type GatherOptions, type GatherResult } from '../../rig/src/routines/gather.ts';
import { noteWorms } from '../../rig/src/refuge.ts';
import { runningSignal } from '../../rig/src/cancel.ts';
import type { Memory } from '../../rig/src/memory.ts';
import { gatherHands } from './hands-guard.ts';
import { goClear, knownNests, whyOff } from './losses-nests.ts';
import { recallNests } from './threats-tool.ts';
import type { Hands } from './tools.ts';

export async function gatherClear(h: Hands, o: Omit<GatherOptions, 'avoid'>): Promise<GatherResult> {
  const looks = (h as Partial<Hands>).looks as { p?: { bridge?: object }; memory?: Memory } | undefined;
  recallNests(looks);
  const bridge = looks?.p?.bridge;
  const nests = knownNests(looks?.memory, bridge ? noteWorms(bridge, []) : []);
  const hands = gatherHands(h);
  if (!nests.length) return gather(hands, o);
  const walkTo: typeof hands.walkTo = async (to, tolerance, ms) => {
    const why = await goClear(h, (await h.self()).position, to, nests, o.signal ?? runningSignal());
    return why ? { ok: false, reason: why } as Awaited<ReturnType<typeof hands.walkTo>> : hands.walkTo(to, tolerance, ms);
  };
  return gather({ ...hands, walkTo }, { ...o, avoid: (to, from) => whyOff(to, from, nests) });
}
