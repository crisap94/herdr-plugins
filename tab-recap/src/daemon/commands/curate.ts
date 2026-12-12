import { failureCauseOf, parseThrown, unknown } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { curated } from '../curate.ts';
import type { CommandMaker } from './deps.ts';
import { tabKnown } from './refresh.ts';

type Curation = ReturnType<DaemonApiPort['curate']>;

export const makeCurate: CommandMaker<'curate'> = (deps) => async (tab): Curation => {
    const wired = deps.wired();
    if (tabKnown(wired, tab) === NO) {
        return { kind: 'refused', reason: 'unknown-tab', detail: null };
    }
    try {
        await curated(wired.engine, tab, deps.daemon.log);
    } catch (error) {
        return unknown({ why: 'unreadable', detail: failureCauseOf(parseThrown(error)) });
    }
    return { kind: 'ok', value: { tab, outcome: 'ran' } };
};
