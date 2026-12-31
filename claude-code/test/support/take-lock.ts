import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionLock, processAlive, processStartOf } from '../../src/lock.ts';

const WAIT_MS = 20_000;

async function waitFile(file: string): Promise<void> {
    const deadline = Date.now() + WAIT_MS;
    while (!existsSync(file)) {
        if (Date.now() > deadline) {
            process.exit(1);
        }
        await delay(1);
    }
}

const [dir = '', session = '', barrier = '', index = '0'] = process.argv.slice(2);
const lock = new SessionLock(session, { dir, pid: process.pid, now: Date.now, alive: processAlive, startOf: processStartOf });
if (barrier === '') {
    process.stdout.write(lock.take().kind);
    process.exit(0);
}
writeFileSync(join(barrier, `ready-${index}`), '');
await waitFile(join(barrier, 'go'));
const taken = lock.take();
process.stdout.write(taken.kind);
writeFileSync(join(barrier, `done-${index}`), '');
await waitFile(join(barrier, 'exit'));
process.exit(0);
