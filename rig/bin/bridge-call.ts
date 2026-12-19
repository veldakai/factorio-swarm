#!/usr/bin/env node
// Low-level debugging aid: send raw requests to one client's bridge.
//   node rig/bin/bridge-call.ts <socket> '{"op":"ping"}' ['{"op":...}' ...]
import { Bridge } from '../src/bridge.ts';

const [sock, ...reqs] = process.argv.slice(2);
if (!sock || reqs.length === 0) {
  console.error('usage: bridge-call.ts <socket> <json request>...');
  process.exit(2);
}
const b = await Bridge.connect(sock);
for (const r of reqs) console.log(JSON.stringify(await b.raw(JSON.parse(r))));
b.close();
