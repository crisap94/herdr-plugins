import { utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.FAKE_ROOT ?? '';
if (root === '') {
    process.exit(2);
}
const stopMs = Number(process.env.FAKE_STOP_MS ?? '0');
const beating = (process.env.FAKE_BEAT ?? 'on') === 'on';
const beatPath = join(root, 'daemon.beat');

const beat = () => {
    const now = new Date();
    try {
        utimesSync(beatPath, now, now);
    } catch {
        writeFileSync(beatPath, `${now.getTime()}\n`);
    }
};

writeFileSync(join(root, 'daemon.pid'), `${process.pid}\n`);
writeFileSync(join(root, 'daemon.version'), `${process.env.FAKE_VERSION ?? ''}\n`);
if (beating) {
    beat();
    setInterval(beat, 500);
} else {
    setInterval(() => {}, 1000);
}
process.on('SIGTERM', () => {
    if (stopMs >= 0) {
        setTimeout(() => { process.exit(0); }, stopMs);
    }
});
process.stdout.write('ready\n');
