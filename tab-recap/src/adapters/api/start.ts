import { must } from '@stateforge-labs/session-ledger';
import { parseNonEmptyText, type NonEmptyText } from '@stateforge-labs/session-ledger';
import { API_ENV, API_OFF } from './constants.ts';
import { DesktopApi, type DesktopApiOptions } from './server.ts';
import type { ApiContext } from './call.ts';
import type { Presence } from '#src/recap/domain/presence.ts';

async function report(api: DesktopApi, log: (line: NonEmptyText) => void): Promise<void> {
    const started = await api.listen();
    if (started.kind === 'err') { log(must(parseNonEmptyText(`api: not started: ${started.error}`))); }
}

export function systemApiPresence(): Presence {
    return process.env[API_ENV] === API_OFF ? 'absent' : 'present';
}

export function startDesktopApi(context: ApiContext, log: (line: NonEmptyText) => void, api: Presence = systemApiPresence(), options: DesktopApiOptions = {}): DesktopApi | null {
    if (api === 'absent') { return null; }
    const server = new DesktopApi(context, log, options);
    void report(server, log);
    return server;
}
