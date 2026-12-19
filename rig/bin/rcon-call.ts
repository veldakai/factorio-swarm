#!/usr/bin/env node
// Operator aid: node rig/bin/rcon-call.ts <port> <password> '<command>'...
import { Rcon } from '../src/rcon.ts';

const [port, password, ...cmds] = process.argv.slice(2);
const r = await Rcon.connect('127.0.0.1', Number(port), password);
for (const c of cmds) console.log(await r.command(c));
r.close();
