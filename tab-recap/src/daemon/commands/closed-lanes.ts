import { isUnknown } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import type { CommandMaker } from './deps.ts';
import { scopeKnown } from './read-compaction.ts';

type Listed = ReturnType<DaemonApiPort['closedLanes']>;

export const makeClosedLanes: CommandMaker<'closedLanes'> = (deps) => (tab): Listed => {
    const wired = deps.wired();
    const listed = wired.store.closedLanes.listOf(tab, deps.now());
    if (isUnknown(listed)) { return Promise.resolve(listed); }
    if (listed.records.length === 0 && scopeKnown(wired, tab) === NO) { return Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null }); }
    return Promise.resolve({ kind: 'ok', value: listed.records.map((record) => ({ pane: record.pane, tab: record.tab, closedAt: record.closedAt })) });
};
