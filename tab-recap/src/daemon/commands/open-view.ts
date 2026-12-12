import { textOf } from '@stateforge-labs/session-ledger';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { ModalHost } from '#src/ports/modal.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { Wired } from '../wired.ts';
import type { CommandDeps } from './deps.ts';
import { tabKnown } from './refresh.ts';

type Opened = ReturnType<DaemonApiPort['openView']>;

const popupOf = (deps: CommandDeps): ModalHost => new HerdrFleetPorts(textOf(deps.daemon.deps.config.stateDirectory()));

export const scopeKnown = (wired: Wired, tab: ScopeId): Flag => (tabKnown(wired, tab) === YES || wired.store.scopes.viewsOf(tab).length > 0 ? YES : NO);

export const makeOpenView = (deps: CommandDeps, modal?: ModalHost) => async (tab: ScopeId): Opened => {
    if (scopeKnown(deps.wired(), tab) === NO) {
        return { kind: 'refused', reason: 'unknown-tab', detail: null };
    }
    const done = await (modal ?? popupOf(deps)).show(tab);
    return done.kind === 'done' ? { kind: 'ok', value: { tab, isOpened: YES } } : done;
};
