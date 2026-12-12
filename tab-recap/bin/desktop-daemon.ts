import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { installOf, ownLine } from '#src/host/install.mjs';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { messagesOf } from '#src/daemon/config.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { readLiveHosts } from '#src/adapters/os/hosts-file.ts';
import type { DesktopContext } from './desktop-roots.ts';
import { afterHealth, healthAnswers } from './cli-actions.ts';
import { ensureDaemon, exitCodeOf, MERGE_BLOCKED, type Ensured, type EnsureDeps } from './ensure-daemon.ts';
import type { Locations } from './api/connect.ts';
import { markStopping } from './stop-marker.ts';

const OK = 0;
const LINE = ownLine(installOf(), 'daemon');

const desktopOf = (context: DesktopContext): string => join(context.roots.root, 'desktop');
const blocked = (context: DesktopContext): boolean => existsSync(join(context.roots.root, MERGE_BLOCKED));
const desktopSwitch = (context: DesktopContext): Pidfile => new Pidfile(fsPathOf(desktopOf(context)), { table: context.deps.processes });
const ensureDeps = (context: DesktopContext): Partial<EnsureDeps> => ({ sleep: context.deps.sleep, kill: context.deps.kill, ...context.deps.ensure });
const healthyAfter = (context: DesktopContext, locations: Locations) => async (ensured: Ensured): Promise<number> => exitCodeOf(await afterHealth(ensured, context.env['TAB_RECAP_API'] === 'off' ? (): Promise<boolean> => Promise.resolve(true) : healthAnswers(locations), { sleep: context.deps.sleep, now: context.deps.ensure.now ?? Date.now }));

type Asked = 'ensure' | 'start';

function ensureOwn(context: DesktopContext, asked: Asked): Promise<number> {
    const desktop = desktopOf(context);
    return ensureDaemon({
        root: desktop, line: LINE, mode: 'keep', markerRoots: [], wedged: asked === 'ensure' ? 'spare' : 'quiet', running: asked === 'ensure' ? 'quiet' : 'say', makeRoot: true, markers: 'check',
        env: { ...context.env, TAB_RECAP_STATE: desktop, TAB_RECAP_HOSTS: 'desktop', TAB_RECAP_FRONTEND: 'gui', TAB_RECAP_GUI_DIR: desktop }, deps: ensureDeps(context),
    }).then(healthyAfter(context, { stateDir: desktop, guiDir: desktop }));
}

function ensureShared(context: DesktopContext, asked: Asked): Promise<number> {
    return ensureDaemon({
        root: context.roots.root, line: LINE, mode: 'replace', env: context.env, host: 'desktop', markerRoots: [desktopOf(context)],
        wedged: asked === 'ensure' ? 'spare' : 'quiet', running: asked === 'ensure' ? 'quiet' : 'say', makeRoot: true, markers: 'check', deps: ensureDeps(context),
    }).then(healthyAfter(context, { stateDir: context.roots.root, guiDir: desktopOf(context) }));
}

export function startDesktopDaemon(context: DesktopContext, asked: Asked): Promise<number> {
    if (asked === 'start') {
        mkdirSync(desktopOf(context), { recursive: true });
    }
    return blocked(context) ? ensureOwn(context, asked) : ensureShared(context, asked);
}

function stopOwn(context: DesktopContext): number {
    const running = desktopSwitch(context).alive();
    if (running === null) {
        context.io.out(`tab-recap: ${messagesOf().cli.offIdle}`);
        return OK;
    }
    context.deps.kill(running, 'SIGTERM');
    context.io.out(`tab-recap: ${messagesOf().cli.offClosing(running)}`);
    return OK;
}

function stopShared(context: DesktopContext): number {
    const { root } = context.roots;
    const shared = new Pidfile(fsPathOf(root), { table: context.deps.processes });
    const running = shared.alive();
    if (running === null) {
        context.io.out(`tab-recap: ${messagesOf().cli.offIdle}`);
        return OK;
    }
    if (shared.disabled !== 'disabled' && readLiveHosts(must(parseDirectory(root)))['terminal']?.state === 'connected') {
        context.io.out(`tab-recap: ${messagesOf().cli.hosts.offDesktopOnly(running)}`);
        return OK;
    }
    markStopping(root, running);
    context.deps.kill(running, 'SIGTERM');
    context.io.out(`tab-recap: ${messagesOf().cli.offClosing(running)}`);
    return OK;
}

export function stopDesktopDaemon(context: DesktopContext): number {
    desktopSwitch(context).disabled = 'disabled';
    return blocked(context) ? stopOwn(context) : stopShared(context);
}

export function ensureDesktopDaemon(context: DesktopContext): number | Promise<number> {
    return desktopSwitch(context).disabled === 'disabled' ? OK : startDesktopDaemon(context, 'ensure');
}

export function enableDesktopDaemon(context: DesktopContext): number | Promise<number> {
    desktopSwitch(context).disabled = 'enabled';
    return startDesktopDaemon(context, 'start');
}
