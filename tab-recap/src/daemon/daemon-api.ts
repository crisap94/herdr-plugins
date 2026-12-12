import type { ApiLink } from '#src/adapters/desktop/frontend.ts';
import { apiContextOf } from '#src/adapters/desktop/frontend.ts';
import { startDesktopApi, systemApiPresence } from '#src/adapters/api/start.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { apiSocketPath } from '#src/wire/paths.ts';
import { must, parseText } from '@stateforge-labs/session-ledger';
import { stateDirectory } from './config.ts';
import type { Logger } from './daemon-deps.ts';
import type { Wired } from './wired.ts';

export interface DaemonApiHandle {
    readonly close: () => void;
}

export function startDaemonApi(wired: Wired, link: ApiLink, log: Logger, owner: Presence): DaemonApiHandle {
    const unbind = link.useCommands(wired.commands);
    const api = startDesktopApi(apiContextOf(link, wired.store.requests, () => wired.clock.now(), wired.commands), log, owner === 'present' ? systemApiPresence() : 'absent', { socketPath: must(parseText(apiSocketPath(stateDirectory()))) });
    return { close: (): void => { api?.close(); unbind(); wired.daemonBus.close(); } };
}
