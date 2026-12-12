import { textOf } from '@stateforge-labs/session-ledger';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import type { DaemonApiPort, HostView } from '#src/ports/daemon-commands.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import type { Wired } from '../wired.ts';
import type { CommandMaker } from './deps.ts';

function viewOf(wired: Wired, host: RecapHostName): HostView {
    const state = wired.hosts.states().get(host) ?? 'off';
    return { id: host, isOn: state === 'off' ? NO : YES, state, socket: null, daemon: 'serving', text: textOf(`host ${host} is ${state}`) };
}

type Changed = ReturnType<DaemonApiPort['changeHost']>;

export const makeChangeHost: CommandMaker<'changeHost'> = (deps) => async (host, change): Changed => {
    const wired = deps.wired();
    if (!wired.hosts.names().includes(host) || (change.isOn === null && change.socket === null)) {
        return { kind: 'refused', reason: 'validation', detail: null };
    }
    if (change.isOn === YES) { await wired.hosts.start(host); }
    if (change.isOn === NO) { await wired.hosts.stop(host); }
    return { kind: 'ok', value: viewOf(wired, host) };
};
