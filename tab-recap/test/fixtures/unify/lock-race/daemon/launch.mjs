import { DaemonLock } from '#src/adapters/os/daemon-lock.ts';

const answer = new DaemonLock(process.env.FAKE_ROOT ?? '').acquire(process.pid, null);
process.stdout.write(`${answer.kind}\n`);
setInterval(() => {}, 1000);
process.on('SIGTERM', () => { process.exit(0); });
