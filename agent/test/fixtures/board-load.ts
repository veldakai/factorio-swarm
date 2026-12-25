// Child process of the board's load tests: node board-load.ts DIR MODE NAME [N]
import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../../src/board.ts';
const [dir, mode, name, count] = process.argv.slice(2), n = Number(count ?? 20);
const b = new Board(dir!, mode === 'slow' ? { lockWaitMs: 20_000 } : {});
if (mode === 'all-kinds') { // every call writes something of its own that can be counted afterwards, with reads between
  for (let i = 0; i < n; i++) {
    await b.message(name!, 'all', `${name} says ${i}`);
    await b.allTasks(name!);
    await b.post(`${name} posts ${i}`);
    await b.list(name!);
    await b.claimFuel(name!, [`${name} machine ${i}`], 3600_000);
    await b.losses(name!, (book) => { book.hot.push({ x: i, y: 0, at: book.now }); });
    await b.check(name!, [{ x1: 0, y1: 0, x2: 1, y2: 1 }], 'place_entity');
  }
} else if (mode === 'pairs') { // tasks and seq go up together; the file is large, so writing it takes a while
  for (let i = 0; i < n; i++) await b.post(`${name} ${i} ` + 'x'.repeat(3000));
} else if (mode === 'hold') { // holds the lock until it is told to stop
  fs.mkdirSync(path.join(dir!, 'board.lock'));
  fs.writeFileSync(path.join(dir!, 'board.lock', 'pid'), String(process.pid));
  console.log('held');
  process.stdin.on('end', () => { fs.rmSync(path.join(dir!, 'board.lock'), { recursive: true }); process.exit(0); }).resume();
}
