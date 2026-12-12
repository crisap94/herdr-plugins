import { duration, failureCauseOf, must, parseDirectory, parseNonEmptyText, parseThrown, unknown } from '@stateforge-labs/session-ledger';
import { clearStopping } from '#src/adapters/os/hosts-file.ts';
import { markStopping } from '#src/adapters/os/stop-request.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { successorLauncher, systemProcesses } from '../shutdown.ts';
import { daemonStateOf, daemonViewOf } from './read-daemon.ts';
import type { CommandMaker } from './deps.ts';

const ANSWER_FLUSH_MS = 100;

type Restarted = ReturnType<DaemonApiPort['restart']>;

export const makeRestart: CommandMaker<'restart'> = (deps) => async (): Restarted => {
    if (daemonStateOf(deps) === 'stopping') { return { kind: 'refused', reason: 'daemon-stopping', detail: null }; }
    const { config, self, timers } = deps.daemon.deps;
    const root = must(parseDirectory(config.stateDirectory()));
    try {
        markStopping(root, self);
        const processes = systemProcesses(root, self);
        processes.spawnDetached(await successorLauncher(), (message): void => { deps.log(must(parseNonEmptyText(`restart: waiter ${message}`))); });
        timers.after(duration(ANSWER_FLUSH_MS), processes.terminateSelf);
    } catch (error) {
        clearStopping(root);
        return unknown({ why: 'unreadable', detail: failureCauseOf(parseThrown(error)) });
    }
    return { kind: 'ok', value: daemonViewOf(deps) };
};
