import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isUnknown, must, parseDirectory, parseText, textOf } from '@stateforge-labs/session-ledger';
import { notReadyLine, openCliStore } from '#src/daemon/cli-store.ts';
import type { RequestPort } from '#src/ports/requests.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import { readLiveHosts } from '#src/adapters/os/hosts-file.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import type { Messages } from '#src/i18n/index.ts';
import { parsePaneId, parseTabId } from '#src/recap/domain/ids.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { saying } from '#src/recap/domain/saying.ts';
import { currentTab, type CliContext, type ExitCode } from './cli-ports.ts';
import { ensureDaemon, exitCodeOf, MERGE_BLOCKED } from './ensure-daemon.ts';
import { markStopping } from './stop-marker.ts';

export const OK = 0;
export const FAILED = 1;
export const NOT_COVERED = 3;

const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const m = (context: CliContext): Messages => context.config.messagesOf();
export const pidfileOf = (context: CliContext): Pidfile => new Pidfile(fsPathOf(context.config.stateDirectory()), { table: context.deps.processes });
const desktopRoot = (context: CliContext): string => join(context.config.stateDirectory(), 'desktop');

export async function launch(context: CliContext, running: 'say' | 'quiet' = 'say'): Promise<ExitCode> {
    const blocked = existsSync(join(context.config.stateDirectory(), MERGE_BLOCKED));
    return exitCodeOf(await ensureDaemon({
        root: context.config.stateDirectory(), launcher: join(root, 'src', 'daemon', 'launch.mjs'), mode: 'replace', env: context.env, host: 'terminal', running,
        markerRoots: blocked ? [] : [desktopRoot(context)], wedged: 'announce', makeRoot: false, markers: 'check', deps: { sleep: context.deps.sleep, kill: context.deps.kill, ...context.deps.ensure },
    }));
}

function desktopServed(context: CliContext): boolean {
    if (new Pidfile(fsPathOf(desktopRoot(context))).disabled === 'disabled') {
        return false;
    }
    return readLiveHosts(must(parseDirectory(context.config.stateDirectory())))['desktop']?.state === 'connected';
}

export function stop(context: CliContext): ExitCode {
    const pidfile = pidfileOf(context);
    pidfile.disabled = 'disabled';
    const running = pidfile.alive();
    if (running === null) {
        context.io.out(`tab-recap: ${m(context).cli.offIdle}`);
        return OK;
    }
    if (desktopServed(context)) {
        context.io.out(`tab-recap: ${m(context).cli.hosts.offTerminalOnly(running)}`);
        return OK;
    }
    markStopping(context.config.stateDirectory(), running);
    context.deps.kill(running, 'SIGTERM');
    context.io.out(`tab-recap: ${m(context).cli.offClosing(running)}`);
    return OK;
}

export async function configure(context: CliContext): Promise<ExitCode> {
    const tab = currentTab(context.env);
    await context.deps.sleep(Number(context.env['TAB_RECAP_OPEN_DELAY_MS'] ?? 0) || 0);
    const opened = await new HerdrFleetPorts(textOf(context.config.stateDirectory())).setup(tab === null ? null : must(parseTabId(tab)));
    if (isUnknown(opened)) {
        context.io.err(`tab-recap: 1 — ${m(context).cli.modalFailed(saying(opened.why))}`);
        return FAILED;
    }
    if (opened.kind === 'busy') {
        context.io.err(`tab-recap: ${m(context).cli.setupBusy(must(parseText(`${join(root, 'bin', 'tab-recap.mjs')} backend`)))}`);
        return FAILED;
    }
    return OK;
}

export function requests(context: CliContext): RequestPort | null {
    const store = openCliStore(context.config);
    if (store.kind === 'ready') {
        return store.requests;
    }
    context.io.err(`tab-recap: 1 — ${notReadyLine(store, m(context))}`);
    return null;
}

export function tabOrNull(context: CliContext, code: ExitCode = NOT_COVERED): string | ExitCode {
    const tab = currentTab(context.env);
    if (tab === null) {
        context.io.err(`tab-recap: ${code} — ${m(context).cli.tabUnknown}`);
        return code;
    }
    return tab;
}

export function toggle(context: CliContext, all: boolean): ExitCode {
    const tab = all ? 'all' : tabOrNull(context);
    if (typeof tab === 'number') {
        return tab;
    }
    const queue = requests(context);
    if (queue === null) {
        return FAILED;
    }
    queue.requestVisibility({ target: must(parsePaneId(tab)), visibility: 'toggle' });
    context.io.out(`tab-recap: ${all ? m(context).cli.columnsToggled : m(context).cli.columnToggled(must(parseText(tab)))}`);
    return OK;
}

export async function show(context: CliContext): Promise<ExitCode> {
    const tab = tabOrNull(context);
    if (typeof tab === 'number') {
        return tab;
    }
    const shown = await new HerdrFleetPorts(textOf(context.config.stateDirectory())).show(must(parseTabId(tab)));
    if (isUnknown(shown)) {
        context.io.err(`tab-recap: 1 — ${m(context).cli.modalFailed(saying(shown.why))}`);
        return FAILED;
    }
    return OK;
}
