import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pointsIn } from '#src/adapters/db/merge/rollback-point.ts';
import { DaemonLock } from '#src/adapters/os/daemon-lock.ts';
import { MERGE_BLOCKED, readLiveHosts } from '#src/adapters/os/hosts-file.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { SYSTEM_PROCESS_TABLE, type ProcessTable } from '#src/adapters/os/process-table.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import type { HostState } from '#src/adapters/os/hosts-file.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { parseDirectory, type Directory, type Text } from '@stateforge-labs/session-ledger';
import { boundKeysIn } from '#src/adapters/herdr/host-check.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { AUTO_ORDER } from '#src/daemon/backends.ts';
import { loadSettings, recapLanguageSource, type Config } from '#src/daemon/config.ts';
import { STORED_NOTES_ID } from '#src/extensions/stored-notes.ts';
import { bunHost } from '#src/host/bun-host.mjs';
import { supportOf } from '#src/host/policy.mjs';
import type { Messages } from '#src/i18n/index.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseText } from '@stateforge-labs/session-ledger';

const OK = 0;

export const modelSuffix = (model: string): string => (model === '' ? '' : `/${model}`);

const switchedOff = (folder: string): boolean => existsSync(join(folder, 'disabled'));

function hostState(root: Directory, name: RecapHostName, holder: Pid | null): HostState {
    const folder = name === 'terminal' ? root : join(root, 'desktop');
    if (holder === null || switchedOff(folder)) {
        return 'off';
    }
    return readLiveHosts(root)[name]?.state ?? 'off';
}

function blockedLine(root: Directory, t: Messages['cli']): Text | null {
    const path = join(root, MERGE_BLOCKED);
    let text = '';
    try { text = readFileSync(path, 'utf8'); } catch { return null; }
    const [table = '', why = ''] = text.split('\n');
    return t.hosts.mergeBlocked(must(parseText(table)), must(parseText(why)), must(parseText(path)));
}

export function hostLines(at: string, t: Messages['cli'], table: ProcessTable = SYSTEM_PROCESS_TABLE): readonly Text[] {
    const root = must(parseDirectory(at));
    const holder = new DaemonLock(fsPathOf(root), { table }).liveHolder()?.pid ?? null;
    const blocked = blockedLine(root, t);
    const desktop = blocked === null
        ? t.hosts.status('desktop', hostState(root, 'desktop', holder), null)
        : t.hosts.status('desktop', 'blocked', new Pidfile(fsPathOf(join(root, 'desktop')), { table }).alive());
    return [t.hosts.status('terminal', hostState(root, 'terminal', holder), null), desktop, ...(blocked === null ? [] : [blocked])];
}

export function rollbackLine(at: string, t: Messages['cli']): Text {
    const [newest] = pointsIn(must(parseDirectory(at)));
    return newest === undefined ? t.hosts.noRollback : t.hosts.rollback(must(parseText(newest.path)), must(parseText(new Date(newest.takenAt).toISOString())));
}

export function lockedDaemon(at: string, t: Messages['cli'], table: ProcessTable = SYSTEM_PROCESS_TABLE): Text {
    const holder = new DaemonLock(fsPathOf(at), { table }).liveHolder();
    return t.statusDaemon(holder?.pid ?? null, 'absent', holder?.version ?? null);
}

export function statusCommand(pidfile: Pidfile, t: Messages['cli'], herdrConfig: Text, folders: Pick<Config, 'stateDirectory' | 'configDirectory'>, table: ProcessTable = SYSTEM_PROCESS_TABLE): number {
    const config = loadSettings();
    const state = folders.stateDirectory();
    const running = pidfile.alive();
    const host = bunHost();
    const support = supportOf(host);
    console.log([
        t.statusVersion(codeVersion()),
        t.statusRuntime(must(parseText(host.execPath)), must(parseText(host.bunVersion))),
        ...(support.ok ? [] : [t.hostRefusal(support, must(parseText(host.execPath)))]),
        t.statusKeys(boundKeysIn(herdrConfig), herdrConfig),
        t.statusDaemon(running, pidfile.disabled === 'disabled' ? 'present' : 'absent', pidfile.daemonVersion()),
        ...hostLines(state, t, table),
        t.statusBackend(must(parseText(`${config.backend}${config.backend === 'auto' ? ` (${AUTO_ORDER.join(' → ')})` : modelSuffix(config.models[config.backend])}`))),
        `${t.statusLanguage} ${config.recapLanguage} (${t.statusSources[recapLanguageSource()]})`,
        t.statusExtensions(must(parseText(STORED_NOTES_ID))),
        `${t.statusState} ${state}`,
        `${t.statusConfig} ${join(folders.configDirectory(), 'config.env')}`,
        rollbackLine(state, t),
    ].join('\n'));
    return OK;
}
