import { failureCauseOf, parseThrown, textOf, unknown } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { curated } from '../curate.ts';
import type { CommandMaker } from './deps.ts';
import type { Wired } from '../wired.ts';
import { tabKnown } from './refresh.ts';

type Curation = ReturnType<DaemonApiPort['curate']>;
type Outcome = Awaited<Curation>;

const known = (wired: Wired, scope: ScopeId): Flag => (tabKnown(wired, scope) === YES || wired.store.scopes.viewsOf(scope).length > 0 ? YES : NO);

export const makeCurate: CommandMaker<'curate'> = (deps) => {
    const running = new Map<ScopeId, Promise<Outcome>>();
    const begin = async (tab: ScopeId, mode: Parameters<DaemonApiPort['curate']>[1]): Curation => {
        try {
            await curated(deps.wired().engine, tab, deps.daemon.log, mode);
        } catch (error) {
            return unknown({ why: 'unreadable', detail: failureCauseOf(parseThrown(error)) });
        }
        return { kind: 'ok', value: { tab, outcome: 'ran' } };
    };
    return async (tab, mode): Curation => {
        if (known(deps.wired(), tab) === NO) {
            deps.daemon.log(textOf(`curator ${tab}: refused, the scope is neither a tab nor a session scope with a view`));
            return { kind: 'refused', reason: 'unknown-tab', detail: null };
        }
        const same = running.get(tab);
        if (same !== undefined) {
            deps.daemon.log(textOf(`curator ${tab}: joined the curation already running`));
            const joined = await same;
            return joined.kind === 'ok' ? { kind: 'ok', value: { tab, outcome: 'joined' } } : joined;
        }
        const started = begin(tab, mode);
        running.set(tab, started);
        try {
            return await started;
        } finally {
            running.delete(tab);
        }
    };
};
