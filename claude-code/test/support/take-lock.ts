import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionLock, processAlive, processStartOf } from '../../src/lock.ts';

const [dir = '', session = '', barrier = '', index = '0'] = process.argv.slice(2);
const lock = new SessionLock(session, { dir, pid: process.pid, now: Date.now, alive: processAlive, startOf: processStartOf });
writeFileSync(join(barrier, `ready-${index}`), '');
while (!existsSync(join(barrier, 'go'))) {
    await delay(1);
}
const taken = lock.take();
process.stdout.write(taken.kind);
writeFileSync(join(barrier, `done-${index}`), '');
while (!existsSync(join(barrier, 'exit'))) {
    await delay(1);
}
process.exit(0);
