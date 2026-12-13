import { chmodSync, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import type { Store } from '#src/adapters/db/database.ts';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { importFilesAt } from '#src/adapters/db/import/import-files.ts';
import { LegacyStoreFiles } from '#src/adapters/db/import/legacy-files.ts';
import { shaOf, takeRollbackPoint } from '#src/adapters/db/merge/rollback-point.ts';
import { mergeStore, type Merged } from '#src/adapters/db/merge/store-merge.ts';
import { writeAtomically } from '#src/adapters/os/atomic-file.ts';
import { keepFolderOwnerOnly } from '#src/adapters/os/owner-only.ts';
import { fsPathOf, parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import type { DesktopEndpoint, Hosts, HostWiring } from './hosts.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import type { HostSockets } from './host-sockets.ts';
import { LateNotifier } from './host-router.ts';
import { frontendFor } from '#src/adapters/frontend.ts';
import type { HcCoreFleet } from '#src/adapters/herdr-core/fleet.ts';
import { fleetFor } from '#src/adapters/desktop/frontend.ts';
import { parseSocketPath, type SocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import type { Pidfile } from '#src/adapters/os/pidfile.ts';
import { writeLiveHosts, type HostState, type LiveHosts } from '#src/adapters/os/hosts-file.ts';
import type { Frontend } from '#src/ports/frontend.ts';
import { RECAP_HOST_NAMES, type RecapHostName } from '#src/ports/recap-host.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import type { NotifierPort } from '#src/ports/notifier.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import { environmentName, instant, must, parseDirectory, parseText, textOf, type Clock, type Directory, type Text } from '@stateforge-labs/session-ledger';
import { MERGE_BLOCKED } from '#src/adapters/os/hosts-file.ts';
import { announceHosts, type HostFeed } from './host-events.ts';
import { loadSettings, messagesOf, type Config, type SettingReader } from './config.ts';
import { parseLine, type Line } from './slots.ts';

async function refuse(notifier: NotifierPort, log: (line: Line) => void, why: Line): Promise<null> {
    log(why);
    await notifier.notify(must(parseText('Tab Recap')), must(parseText(why)));
    return null;
}

export async function openStateAt(root: Directory, notifier: NotifierPort, log: (line: Line) => void): Promise<Store | null> {
    keepFolderOwnerOnly(root);
    const version = codeVersion();
    const say = parseLineSink.bind(undefined, log);
    const point = takeRollbackPoint(root);
    if (point.kind === 'failed') {
        return refuse(notifier, log, parseLine(`tab-recap: ${messagesOf().rollback.refusedCopy(point.why)}`));
    }
    if (point.kind === 'taken') {
        log(parseLine(`took a rollback copy of the v${point.point.version} store before upgrading it: ${point.point.path}`));
    }
    const store = openStoreAt(databaseFile(root), { daemonVersion: version, log: say, closedDays: loadSettings().closedLaneDays, share: () => loadSettings().sessionShare });
    if (store.kind === 'newer-store') {
        store.db.close();
        return refuse(notifier, log, parseLine(`tab-recap: ${messagesOf().database.newer(store.backup === null ? null : must(parseText(store.backup)))}`));
    }
    const outcome = importFilesAt(store, new LegacyStoreFiles(must(parseFsPath(root))), { now: () => instant(Date.now()) });
    if (outcome.kind === 'failed') {
        store.close();
        return refuse(notifier, log, parseLine(`tab-recap: could not move the state files into the database (${outcome.why}); they are untouched`));
    }
    if (outcome.kind === 'imported') {
        const { report } = outcome;
        log(parseLine(`imported ${report.recaps} recaps, ${report.views} views, ${report.requests + report.visibility} old requests dropped; the files are in ${outcome.movedTo ?? '?'}`));
    }
    return store;
}

const ARCHIVE_MODE = 0o444;

function recordedSha(root: Directory, path: FsPath): Text | null {
    const db = new Database(databaseFile(root), { readonly: true });
    try {
        const found = db.prepare('SELECT sha256 FROM merged_store WHERE path = ?').get(path)?.['sha256'];
        return typeof found === 'string' ? textOf(found) : null;
    } finally {
        db.close();
    }
}

function archive(root: Directory, file: FsPath, merged: Merged, log: (line: Line) => void): void {
    if (!existsSync(file) || (merged.kind !== 'merged' && merged.kind !== 'already')) { return; }
    if (merged.kind === 'already' && recordedSha(root, fsPathOf(realpathSync(file))) !== shaOf(file)) { log(parseLine('desktop store changed after merge')); }
    if ((statSync(file).mode & 0o777) !== ARCHIVE_MODE) { chmodSync(file, ARCHIVE_MODE); }
}

export async function mergeDesktopStore(root: Directory, notifier: NotifierPort, log: (line: Line) => void, showBlocked: () => void): Promise<DesktopBlock> {
    if (blockOf(root) === 'blocked') {
        showBlocked();
        if (blockOf(root) === 'blocked') {
            return 'blocked';
        }
    }
    const from = must(parseDirectory(join(root, 'desktop')));
    const file = databaseFile(from);
    const merged = mergeStore({ root, from, log: (line): void => { log(parseLine(line)); }, now: instant(Date.now()), precondition: 'the caller holds the daemon lock and no daemon has the desktop store open' });
    if (merged.kind === 'aborted') {
        const sha = existsSync(file) ? shaOf(file) : '';
        showBlocked();
        writeAtomically(fsPathOf(join(root, MERGE_BLOCKED)), textOf(`${merged.table}\n${merged.why}\n${sha}\n${new Date().toISOString()}\n`));
        await refuse(notifier, log, parseLine(`merge aborted: ${merged.table} ${merged.why}; herdr-app stays on its own store`));
        return 'blocked';
    }
    archive(root, file, merged, log);
    return 'open';
}

const HOSTS_KEY = environmentName(must(parseText('TAB_RECAP_HOSTS')));

export const hostNamesOf = (env: SettingReader, config: Config, log: (line: Text) => void): readonly RecapHostName[] => (env(HOSTS_KEY) !== undefined || config.guiFrontend() === 'present' ? config.hostsSetting(log) : RECAP_HOST_NAMES);

export type DesktopBlock = 'blocked' | 'open';

export const blockOf = (root: Directory): DesktopBlock => (existsSync(join(root, MERGE_BLOCKED)) ? 'blocked' : 'open');

export interface BlockCell { value: DesktopBlock }

export interface Booting {
    readonly root: Directory;
    readonly pidfile: Pidfile;
    readonly storeHost: RecapHostName;
    readonly blocked: BlockCell;
    readonly self: Pid;
    readonly clock: Clock;
    readonly pidfileAt: (folder: FsPath) => Pidfile;
    readonly sockets: (root: Directory) => HostSockets;
    readonly claudeHome: Directory | null;
}

const switchedOn = (folder: Directory): Presence => (existsSync(join(folder, 'disabled')) ? 'absent' : 'present');

const desktopFolder = (root: Directory): Directory => must(parseDirectory(join(root, 'desktop')));

export function wantedHosts(at: Booting, names: readonly RecapHostName[]): readonly RecapHostName[] {
    if (at.storeHost === 'desktop') {
        return names.filter((name) => name === 'desktop' && switchedOn(at.root) === 'present');
    }
    return names.filter((name) => (name === 'terminal' ? switchedOn(at.root) === 'present' : at.blocked.value === 'open' && switchedOn(desktopFolder(at.root)) === 'present'));
}

export type { HostSockets };

export const terminalSocketOf = (sockets: HostSockets): SocketPath | undefined => (sockets.terminal === null ? undefined : must(parseSocketPath(sockets.terminal)));

export const terminalOf = (opened: Opened): Pick<HostWiring, 'terminal'> => {
    const socket = terminalSocketOf(opened.sockets);
    return socket === undefined ? {} : { terminal: socket };
};

type Method = (...args: never[]) => never;

const isMethod = (value: unknown): value is Method => typeof value === 'function';

function retargeting(root: Text, boot: SocketPath | undefined): HerdrFleetPorts {
    const cell = { env: process.env['HERDR_SOCKET_PATH'], fleet: new HerdrFleetPorts(root, boot) };
    const current = (): HerdrFleetPorts => {
        const env = process.env['HERDR_SOCKET_PATH'];
        const parsed = env === undefined || env === '' || env === cell.env ? null : parseSocketPath(fsPathOf(env));
        if (env !== undefined && parsed?.kind === 'ok') { cell.env = env; cell.fleet = new HerdrFleetPorts(root, parsed.value); }
        return cell.fleet;
    };
    return new Proxy(cell.fleet, { get: (_target, key) => { const fleet = current(); const value: unknown = Reflect.get(fleet, key); return isMethod(value) ? value.bind(fleet) : undefined; } });
}

export function notifierOf(at: Booting, desktop: HcCoreFleet, terminal?: SocketPath): Pick<Frontend, 'fleet' | 'bindRouter'> {
    if (at.storeHost === 'terminal') {
        return frontendFor(() => retargeting(textOf(at.root), terminal));
    }
    const late = new LateNotifier(desktop);
    return { fleet: late, bindRouter: (router): void => { late.bind(router); } };
}

const unified = (at: Booting): Presence => (at.storeHost === 'terminal' && at.blocked.value === 'open' ? 'present' : 'absent');

export function oldDesktopDaemon(at: Booting): Pid | null {
    const old = unified(at) === 'present' ? at.pidfileAt(fsPathOf(join(at.root, 'desktop'))).alive() : null;
    return old === null || old === at.self ? null : old;
}

export function aliasOf(at: Booting): Pidfile | null {
    if (unified(at) === 'absent') {
        return null;
    }
    const folder = join(at.root, 'desktop');
    mkdirSync(folder, { recursive: true });
    const alias = at.pidfileAt(fsPathOf(folder));
    alias.claim(at.self, codeVersion());
    alias.beat();
    return alias;
}

export class LiveFile {
    private readonly at: Booting;
    private readonly sockets: HostSockets;
    private shown: Text = textOf('');

    constructor(at: Booting, sockets: HostSockets) {
        this.at = at;
        this.sockets = sockets;
    }

    write(hosts: Pick<Hosts, 'states' | 'socketOf'>): void {
        const states = new Map<RecapHostName, HostState>(hosts.states());
        if (this.at.blocked.value === 'blocked' && this.at.storeHost === 'terminal') {
            states.set('desktop', 'blocked');
        }
        const shown = textOf(JSON.stringify([...states]));
        if (shown === this.shown) {
            return;
        }
        this.shown = shown;
        const now = this.at.clock.now();
        const socketOf = (name: RecapHostName): FsPath | null => { const followed = hosts.socketOf(name); return followed === undefined ? this.sockets[name] : fsPathOf(followed); };
        const entries: LiveHosts = Object.fromEntries([...states].map(([name, state]) => [name, { socket: socketOf(name), state, at: now }]));
        writeLiveHosts(this.at.root, entries, this.at.self);
    }
}

export interface Opened {
    readonly store: Store;
    readonly frontend: Pick<Frontend, 'bindRouter'>;
    readonly desktop: HcCoreFleet;
    readonly sockets: HostSockets;
}

const desktopSocketOf = (sockets: HostSockets): SocketPath | undefined => (sockets.desktop === null ? undefined : must(parseSocketPath(sockets.desktop)));

export function desktopEndpoint(opened: Opened): DesktopEndpoint {
    const path = desktopSocketOf(opened.sockets);
    return path === undefined ? { first: opened.desktop } : { first: opened.desktop, path };
}

export async function openedFor(at: Booting, log: (line: Line) => void): Promise<Opened | 0 | 1> {
    const { root, pidfile, self } = at;
    const other = pidfile.lock(self, codeVersion()) ?? oldDesktopDaemon(at);
    if (other !== null) {
        log(parseLine(`another daemon is running (pid ${other})`));
        pidfile.release(self);
        return 0;
    }
    pidfile.claim(self, codeVersion());
    pidfile.beat();
    const sockets = at.sockets(root);
    const desktop = fleetFor(desktopSocketOf(sockets), at.claudeHome);
    const frontend = notifierOf(at, desktop, terminalSocketOf(sockets));
    const store = await openStateAt(root, frontend.fleet, log);
    if (store === null) { pidfile.release(self); return 1; }
    if (at.storeHost === 'terminal') {
        at.blocked.value = await mergeDesktopStore(root, frontend.fleet, log, () => { writeLiveHosts(root, { desktop: { socket: sockets.desktop, state: 'blocked', at: at.clock.now() } }, self); });
    }
    return { store, frontend, desktop, sockets };
}

export interface Followed extends HostFeed {
    readonly hosts: Hosts;
    readonly wanted: () => readonly RecapHostName[];
    readonly live: LiveFile;
}

export function followHosts(wired: Followed, stop: () => void): void {
    const wanted = wired.wanted();
    if (wanted.length === 0) { stop(); return; }
    wired.hosts.follow(wanted);
    wired.live.write(wired.hosts);
    announceHosts(wired);
}

export async function serveHosts(wired: Followed, stop: () => void): Promise<0> {
    const first = wired.wanted();
    if (first.length > 0) {
        await Promise.all(first.map((name) => wired.hosts.start(name)));
        followHosts(wired, stop);
        await wired.hosts.stopped();
    }
    stop();
    return 0;
}

export type LineSink = (line: Line) => void;

export function parseLineSink(log: LineSink, line: unknown): Line {
    const parsed = parseLine(line);
    log(parsed);
    return parsed;
}
