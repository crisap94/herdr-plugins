import type { FsPath } from '#src/recap/domain/fs-path.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { hcSocketOf, herdrSocketOf } from '#src/adapters/os/hosts-file.ts';
import type { HostSockets as RecordedSockets, StarterEnv } from '#src/adapters/os/hosts-file.ts';

export type HostSockets = Readonly<Record<RecapHostName, FsPath | null>>;

export function socketsOf(recorded: RecordedSockets, env: StarterEnv): HostSockets {
    const environment = { ...env };
    const terminal = recorded.terminal?.socket;
    if (terminal !== undefined) {
        environment['HERDR_SOCKET_PATH'] = terminal;
    }
    return { terminal: herdrSocketOf(environment), desktop: recorded.desktop?.socket ?? hcSocketOf(environment) };
}
