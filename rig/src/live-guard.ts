// Imported first by every file in rig/test/live and agent/test/live. A live test starts servers,
// clients and bridge calls, so without FSWARM_LIVE=1 the file ends here, reported as skipped.
// The variable is the only sign: under node --test a file sees neither the arguments nor
// whether it was named. Outside the test directories so node --test does not run it.
import { test } from 'node:test';
import { relative } from 'node:path';

if (process.env.FSWARM_LIVE !== '1') {
  await test(`live test not run: FSWARM_LIVE=1 node --test ${relative(process.cwd(), process.argv[1] ?? '')}`, { skip: true });
  await new Promise((r) => setImmediate(r)); // without this the runner loses the skip
  process.exit(0);
}
