import { DaemonLock } from '#src/adapters/os/daemon-lock.ts';

const root = process.env.FAKE_ROOT ?? '';
if (root === '') {
    process.exit(2);
}
const answer = new DaemonLock(root).acquire(process.pid, null);
process.stdout.write(`${answer.kind}\n`);
setInterval(() => {}, 1000);
process.on('SIGTERM', () => { process.exit(0); });
