import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { lanesOf } from '#src/recap/domain/board.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { Wired } from '../wired.ts';
import type { CommandMaker } from './deps.ts';

type Refreshed = ReturnType<DaemonApiPort['refresh']>;

export function tabKnown(wired: Wired, tab: ScopeId): Flag {
    return wired.store.views.readTab(tab) !== null || lanesOf(wired.router.current, tab).length > 0 ? YES : NO;
}

export const makeRefresh: CommandMaker<'refresh'> = (deps) => (tab): Refreshed => {
    const wired = deps.wired();
    if (tabKnown(wired, tab) === NO) {
        return Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null });
    }
    const host = wired.store.tabHosts.ownerOf(tab) ?? wired.storeHost;
    wired.router.pushTo(host, { kind: 'requested', tab });
    return Promise.resolve({ kind: 'ok', value: { tab, host, isQueued: YES } });
};
