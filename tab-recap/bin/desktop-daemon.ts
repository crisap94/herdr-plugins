import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { messagesOf } from '#src/daemon/config.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { readLiveHosts } from '#src/adapters/os/hosts-file.ts';
import { ROOT } from './desktop-env.ts';
import { ensureDaemon, exitCodeOf, MERGE_BLOCKED } from './ensure-daemon.ts';
import { markStopping } from './stop-marker.ts';

const OK = 0;
const plugin = dirname(dirname(fileURLToPath(import.meta.url)));
const LAUNCHER = join(plugin, 'src', 'daemon', 'launch.mjs');

const DESKTOP = join(ROOT, 'desktop');
const blocked = (): boolean => existsSync(join(ROOT, MERGE_BLOCKED));
const desktopSwitch = (): Pidfile => new Pidfile(fsPathOf(DESKTOP));

type Asked = 'ensure' | 'start';

function ensureOwn(asked: Asked): Promise<number> {
    return ensureDaemon({
        root: DESKTOP, launcher: LAUNCHER, mode: 'keep', markerRoots: [], wedged: asked === 'ensure' ? 'spare' : 'quiet', running: asked === 'ensure' ? 'quiet' : 'say', makeRoot: true, markers: 'check',
        env: { ...process.env, TAB_RECAP_STATE: DESKTOP, TAB_RECAP_HOSTS: 'desktop', TAB_RECAP_FRONTEND: 'gui', TAB_RECAP_GUI_DIR: DESKTOP },
    }).then(exitCodeOf);
}

function ensureShared(asked: Asked): Promise<number> {
    return ensureDaemon({
        root: ROOT, launcher: LAUNCHER, mode: 'replace', env: process.env, host: 'desktop', markerRoots: [DESKTOP],
        wedged: asked === 'ensure' ? 'spare' : 'quiet', running: asked === 'ensure' ? 'quiet' : 'say', makeRoot: true, markers: 'check',
    }).then(exitCodeOf);
}

export function startDesktopDaemon(asked: Asked): Promise<number> {
    if (asked === 'start') {
        mkdirSync(DESKTOP, { recursive: true });
    }
    return blocked() ? ensureOwn(asked) : ensureShared(asked);
}

function stopOwn(): number {
    const running = desktopSwitch().alive();
    if (running === null) {
        console.log(`tab-recap: ${messagesOf().cli.offIdle}`);
        return OK;
    }
    process.kill(running, 'SIGTERM');
    console.log(`tab-recap: ${messagesOf().cli.offClosing(running)}`);
    return OK;
}

function stopShared(): number {
    const shared = new Pidfile(fsPathOf(ROOT));
    const running = shared.alive();
    if (running === null) {
        console.log(`tab-recap: ${messagesOf().cli.offIdle}`);
        return OK;
    }
    if (shared.disabled !== 'disabled' && readLiveHosts(must(parseDirectory(ROOT)))['terminal']?.state === 'connected') {
        console.log(`tab-recap: ${messagesOf().cli.hosts.offDesktopOnly(running)}`);
        return OK;
    }
    markStopping(ROOT, running);
    process.kill(running, 'SIGTERM');
    console.log(`tab-recap: ${messagesOf().cli.offClosing(running)}`);
    return OK;
}

export function stopDesktopDaemon(): number {
    desktopSwitch().disabled = 'disabled';
    return blocked() ? stopOwn() : stopShared();
}

export function ensureDesktopDaemon(): number | Promise<number> {
    return desktopSwitch().disabled === 'disabled' ? OK : startDesktopDaemon('ensure');
}

export function enableDesktopDaemon(): number | Promise<number> {
    desktopSwitch().disabled = 'enabled';
    return startDesktopDaemon('start');
}
