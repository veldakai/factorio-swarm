// Child process for the board's parallel test: node board-worker.ts DIR MODE NAME
import { Board } from '../../src/board.ts';
const [dir, mode, name] = process.argv.slice(2);
const b = new Board(dir);
const out: string[] = [];
if (mode === 'post') for (let i = 0; i < 8; i++) out.push((await b.post(`goal ${name} ${i}`)).id);
if (mode === 'claim-tasks') for (let i = 1; i <= 10; i++) if ((await b.claimTask('t' + i, name)).ok) out.push('t' + i);
if (mode === 'claim-area') { const r = await b.claimArea(name, { x1: 0, y1: 0, x2: 10, y2: 10 }, 'race'); if (r.ok) out.push(r.claim.id); }
console.log(JSON.stringify(out));
