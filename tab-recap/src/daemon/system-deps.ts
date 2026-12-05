import { homedir } from 'node:os';
import { instant, must, type Directory, type Duration } from '@stateforge-labs/session-ledger';
import { GitWorkplaces } from '@stateforge-labs/workplaces-git';
import { lazyRuntime } from '#src/adapters/harness/library.ts';
import { AUTO_PATH_KINDS, PathHarnessDirectory } from '#src/adapters/harness/on-path.ts';
import { readHostSockets } from '#src/adapters/os/hosts-file.ts';
import { OpencodeModelLister } from '#src/adapters/capability/model-lists.ts';
import { blockingPause, SYSTEM_PROCESS_TABLE } from '#src/adapters/os/process-table.ts';
import { DETACHED_TIMERS, SYSTEM_CLOCK, SYSTEM_TIMERS, type Cancel, type Timers } from '#src/ports/timers.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { environmentReader } from './config.ts';
import { configOf } from './config-of.ts';
import { socketsOf, type HostSockets } from './host-sockets.ts';
import type { DaemonDeps, ExitCode, SignalSource, Unsubscribe } from './daemon-deps.ts';

export const STOP_SIGNALS: readonly NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

export const ownPid = (): Pid => must(parsePid(process.pid));

export const processSignals: SignalSource = {
    onStop: (stop): Unsubscribe => {
        STOP_SIGNALS.forEach((signal) => { process.on(signal, stop); });
        return (): void => { STOP_SIGNALS.forEach((signal) => { process.off(signal, stop); }); };
    },
    onKill: (): Unsubscribe => (): void => undefined,
};

export const daemonTimers: Timers = {
    after: (wait: Duration, fire: () => void): Cancel => SYSTEM_TIMERS.after(wait, fire),
    sleep: (wait: Duration): Promise<void> => SYSTEM_TIMERS.sleep(wait),
    every: (period: Duration, fire: () => void): Cancel => DETACHED_TIMERS.every(period, fire),
};

export const processExit = (code: ExitCode): void => { process.exit(code); };

export function applyHostSockets(root: Directory): HostSockets {
    const recorded = readHostSockets(root);
    const terminal = recorded.terminal?.socket;
    if (terminal !== undefined) {
        process.env['HERDR_SOCKET_PATH'] = terminal;
    }
    return socketsOf(recorded, process.env);
}

export function systemDeps(): DaemonDeps {
    const home = fsPathOf(homedir());
    return {
        env: environmentReader,
        config: configOf(environmentReader, home),
        home,
        self: ownPid(),
        processes: SYSTEM_PROCESS_TABLE,
        pause: blockingPause,
        clock: SYSTEM_CLOCK,
        timers: daemonTimers,
        startedAt: instant(Date.now() - process.uptime() * 1000),
        signals: processSignals,
        exit: processExit,
        log: (line): void => { process.stderr.write(`${line}\n`); },
        runtime: lazyRuntime(),
        harnesses: new PathHarnessDirectory(AUTO_PATH_KINDS),
        repos: new GitWorkplaces(SYSTEM_CLOCK),
        sockets: applyHostSockets,
        models: new OpencodeModelLister(home),
    };
}
