import type { ApiLink } from '#src/adapters/desktop/frontend.ts';
import { apiContextOf } from '#src/adapters/desktop/frontend.ts';
import { startDesktopApi } from '#src/adapters/api/start.ts';
import type { Logger } from './daemon-deps.ts';
import type { Wired } from './wired.ts';

export interface DaemonApiHandle {
    readonly close: () => void;
}

export function startDaemonApi(wired: Wired, link: ApiLink, log: Logger): DaemonApiHandle {
    const api = startDesktopApi(apiContextOf(link, wired.store.requests, () => wired.clock.now(), wired.commands), log);
    return { close: (): void => { api?.close(); wired.daemonBus.close(); } };
}
