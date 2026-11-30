import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { messagesOf, stateDirectory } from '#src/daemon/config.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { ensureDaemon, exitCodeOf } from './ensure-daemon.ts';

const OK = 0;
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const LAUNCHER = join(root, 'src', 'daemon', 'launch-desktop.mjs');

export async function startDesktopDaemon(): Promise<number> {
    return exitCodeOf(await ensureDaemon({
        root: stateDirectory(), launcher: LAUNCHER, mode: 'keep', env: process.env,
        markerRoots: [], wedged: 'quiet', makeRoot: true, markers: 'skip',
    }));
}

export function stopDesktopDaemon(): number {
    const pidfile = new Pidfile(fsPathOf(stateDirectory()));
    pidfile.disabled = 'disabled';
    const running = pidfile.alive();
    if (running === null) {
        console.log(`tab-recap: ${messagesOf().cli.offIdle}`);
        return OK;
    }
    process.kill(running, 'SIGTERM');
    console.log(`tab-recap: ${messagesOf().cli.offClosing(running)}`);
    return OK;
}

export function ensureDesktopDaemon(): number | Promise<number> {
    const pidfile = new Pidfile(fsPathOf(stateDirectory()));
    return pidfile.disabled === 'disabled' || pidfile.alive() !== null ? OK : startDesktopDaemon();
}

export function enableDesktopDaemon(): number | Promise<number> {
    new Pidfile(fsPathOf(stateDirectory())).disabled = 'enabled';
    return startDesktopDaemon();
}
