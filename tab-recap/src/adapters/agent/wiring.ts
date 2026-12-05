import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { PaneSessionsRepository } from '#src/adapters/db/pane-sessions.ts';
import type { AgentRoute } from '#src/adapters/hooks/agent-route.ts';
import type { SlotContext } from '#src/daemon/slots.ts';
import type { Proposals } from '#src/ports/agent-tools.ts';
import { AgentTools } from '#src/recap/application/agent-tools.ts';
import { BoardCallers } from './callers.ts';
import { StoreAgentLedger } from './ledger.ts';

export function agentRouteOf(context: Pick<SlotContext, 'board' | 'store' | 'clock'>, proposals: Proposals): AgentRoute {
    const { board, store, clock } = context;
    return new AgentTools({
        callers: new BoardCallers({ board, targets: store.scopes, held: new PaneSessionsRepository(store.db) }),
        ledger: new StoreAgentLedger({ records: store.records, ledger: store.ledger, now: (): Instant => instant(clock.now()) }),
        proposals,
    });
}
