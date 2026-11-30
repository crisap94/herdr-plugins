import type { CurrentSession } from '#src/recap/application/lane-recent.ts';
import type { Store } from '#src/adapters/db/database.ts';
import type { Fleet } from './fleet.ts';
import type { NotifierPort } from './notifier.ts';
import type { NonEmptyText } from '@stateforge-labs/session-ledger';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { FlushWhy } from '#src/recap/domain/flush-why.ts';

export type FlushTab = (tab: ScopeId, why: FlushWhy) => Promise<void>;

export interface Frontend {
    readonly fleet: Fleet;
    readonly session: CurrentSession;
    wrap(store: Store, log: (line: NonEmptyText) => void, flush: FlushTab): Store;
    bindRouter(router: NotifierPort): void;
}
