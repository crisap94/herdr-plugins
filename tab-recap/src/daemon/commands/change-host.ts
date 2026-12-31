import { duration, failureCauseOf, parseThrown, textOf, unknown, type Text } from '@stateforge-labs/session-ledger';
import { resetHerdrClients } from '#src/adapters/herdr/client.ts';
import { parseSocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import { retargetLiveHost, writeHostSocket, writeHostSwitch } from '#src/adapters/os/hosts-file.ts';
import { markStopping } from '#src/adapters/os/stop-request.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { DaemonApiPort, HostChangeIn } from '#src/ports/daemon-commands.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { systemProcesses } from '../shutdown.ts';
import { daemonStateOf } from './read-daemon.ts';
import { hostViewOf, switchFolderOf } from './read-hosts.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';

type Changed = ReturnType<DaemonApiPort['changeHost']>;
type Answered = Awaited<Changed>;

const ANSWER_FLUSH_MS = 100;
const SETTLE_SPINS = 400;
const SETTLE_POLL_MS = 50;
const NOT_SERVED = textOf('this daemon does not serve that host');
const NO_CHANGE = textOf('say isOn or socket');
const BAD_SOCKET = textOf('socket is not a socket path');

const invalid = (detail: Text): Answered => ({ kind: 'refused', reason: 'validation', detail });

function refusalOf(deps: CommandDeps, host: RecapHostName, change: HostChangeIn): Answered | null {
    if (!deps.wired().hosts.names().includes(host)) { return invalid(NOT_SERVED); }
    if (change.isOn === null && change.socket === null) { return invalid(NO_CHANGE); }
    return daemonStateOf(deps) === 'stopping' ? { kind: 'refused', reason: 'daemon-stopping', detail: null } : null;
}

async function followSocket(deps: CommandDeps, host: RecapHostName, socket: Text): Promise<'followed' | 'invalid'> {
    const parsed = parseSocketPath(fsPathOf(socket));
    if (parsed.kind !== 'ok') { return 'invalid'; }
    const { hosts } = deps.wired();
    if (hosts.socketOf(host) === parsed.value) { return 'followed'; }
    const root = deps.daemon.deps.config.stateDirectory();
    writeHostSocket(root, host, fsPathOf(socket));
    if (host === 'terminal') { process.env['HERDR_SOCKET_PATH'] = socket; resetHerdrClients(); }
    await hosts.retarget(host, parsed.value);
    retargetLiveHost(root, host, fsPathOf(socket), deps.daemon.deps.self);
    return 'followed';
}

async function settle(deps: CommandDeps, wanted: readonly RecapHostName[]): Promise<void> {
    const { hosts } = deps.wired();
    const settled = (): Flag => (hosts.names().every((name) => wanted.includes(name) === ((hosts.states().get(name) ?? 'off') !== 'off')) ? YES : NO);
    hosts.follow(wanted);
    for (let spin = 0; spin < SETTLE_SPINS && settled() === NO; spin += 1) {
        await deps.daemon.deps.timers.sleep(duration(SETTLE_POLL_MS));
        hosts.follow(wanted);
    }
}

async function switchHost(deps: CommandDeps, host: RecapHostName, isOn: Flag): Promise<void> {
    const wired = deps.wired();
    const { config, self } = deps.daemon.deps;
    const root = config.stateDirectory();
    writeHostSwitch(switchFolderOf(root, wired.storeHost, host), isOn === YES ? 'on' : 'off');
    const wanted = wired.wanted();
    const states = wired.hosts.states();
    if (isOn === NO && !wanted.some((name) => states.get(name) === 'connected')) {
        markStopping(root, self);
        deps.daemon.deps.timers.after(duration(ANSWER_FLUSH_MS), systemProcesses(root, self).terminateSelf);
        return;
    }
    await settle(deps, wanted);
}

async function applied(deps: CommandDeps, host: RecapHostName, change: HostChangeIn): Promise<Answered> {
    try {
        if (change.socket !== null && await followSocket(deps, host, change.socket) === 'invalid') { return invalid(BAD_SOCKET); }
        if (change.isOn !== null) { await switchHost(deps, host, change.isOn); }
    } catch (error) {
        return unknown({ why: 'unreadable', detail: failureCauseOf(parseThrown(error)) });
    }
    return { kind: 'ok', value: hostViewOf(deps, host) };
}

export const makeChangeHost: CommandMaker<'changeHost'> = (deps) => (host, change): Changed => {
    const refusal = refusalOf(deps, host, change);
    return refusal === null ? applied(deps, host, change) : Promise.resolve(refusal);
};
