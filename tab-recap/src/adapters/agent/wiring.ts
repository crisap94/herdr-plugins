import { instant, must, type Instant } from '@stateforge-labs/session-ledger';
import { PaneSessionsRepository } from '#src/adapters/db/pane-sessions.ts';
import type { AgentRoute, Proposals } from '#src/ports/agent-tools.ts';
import { parseLine, parseMessage, type SlotContext } from '#src/daemon/slots.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { refreshRelay } from './install.ts';
import { AgentTools } from '#src/recap/application/agent-tools.ts';
import { bundledSkills } from './skills.ts';
import { BoardCallers } from './callers.ts';
import { StoreAgentLedger } from './ledger.ts';
import type { MemoryToolsPort } from '#src/ports/memory-tools.ts';

export function agentRouteOf(context: Pick<SlotContext, 'board' | 'store' | 'clock'>, proposals: Proposals, memory?: MemoryToolsPort): AgentRoute {
    const { board, store, clock } = context;
    return new AgentTools({
        callers: new BoardCallers({ board, targets: store.scopes, held: new PaneSessionsRepository(store.db) }),
        ledger: new StoreAgentLedger({ records: store.records, ledger: store.ledger, now: (): Instant => instant(clock.now()) }),
        proposals,
        skills: bundledSkills(),
        ...(memory === undefined ? {} : { memory }),
    });
}

export function refreshAgentRelay(context: Pick<SlotContext, 'root' | 'log'>): void {
    try {
        refreshRelay(must(parseFsPath(context.root)));
    } catch (error) {
        context.log(parseLine(`agent relay not refreshed: ${parseMessage(error)}`));
    }
}
