import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { must, parseDirectory, textOf, type Directory } from '@stateforge-labs/session-ledger';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import type { DaemonApiPort, HostView } from '#src/ports/daemon-commands.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import type { HostState } from '#src/adapters/os/hosts-file.ts';
import { blockOf } from '../state.ts';
import type { Wired } from '../wired.ts';
import { daemonStateOf } from './read-daemon.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';

export function switchFolderOf(root: Directory, storeHost: RecapHostName, host: RecapHostName): Directory {
    return host === 'desktop' && storeHost === 'terminal' ? must(parseDirectory(join(root, 'desktop'))) : root;
}

function stateOf(wired: Wired, root: Directory, host: RecapHostName): HostState {
    if (host === 'desktop' && wired.storeHost === 'terminal' && blockOf(root) === 'blocked') { return 'blocked'; }
    return wired.hosts.states().get(host) ?? 'off';
}

export function hostViewOf(deps: CommandDeps, host: RecapHostName): HostView {
    const wired = deps.wired();
    const root = deps.daemon.deps.config.stateDirectory();
    const state = stateOf(wired, root, host);
    const socket = wired.hosts.socketOf(host) ?? deps.daemon.deps.sockets(root)[host];
    return {
        id: host,
        isOn: existsSync(join(switchFolderOf(root, wired.storeHost, host), 'disabled')) ? NO : YES,
        state,
        socket: socket === null ? null : textOf(String(socket)),
        daemon: daemonStateOf(deps),
        text: textOf(`host ${host} is ${state}`),
    };
}

export const makeHosts: CommandMaker<'hosts'> = (deps) => (): ReturnType<DaemonApiPort['hosts']> => Promise.resolve({ kind: 'ok', value: deps.wired().hosts.names().map((host) => hostViewOf(deps, host)) });
