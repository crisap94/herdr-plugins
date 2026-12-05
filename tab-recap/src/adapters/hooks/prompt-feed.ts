import { StoreFeedFacts } from '#src/adapters/hooks/feed-facts.ts';
import type { AgentCaller } from '#src/ports/agent-tools.ts';
import type { SlotContext, Switch } from '#src/daemon/slots.ts';
import { ChangeFeed, type FeedMode } from '#src/recap/application/change-feed.ts';
import { enabledOf, type Enabled } from '#src/recap/domain/board.ts';
import type { SessionId } from '#src/recap/domain/ids.ts';
import type { Text } from '@stateforge-labs/session-ledger';

export const feedModeOf = (feed: Switch, tools: Switch): FeedMode => {
    if (feed !== 'unset') {
        return feed;
    }
    return tools === 'on' ? 'on' : 'off';
};

export interface PromptFeed {
    started(session: SessionId): void;
    prompted(caller: AgentCaller): Text | null;
}

const NO_PROPOSALS = { decidedSince: (): [] => [] };

export function promptFeedOf(context: SlotContext): PromptFeed {
    let built: ChangeFeed | null = null;
    const feed = (): ChangeFeed => {
        const { store, clock } = context;
        const facts = new StoreFeedFacts({ records: store.records, ledger: store.ledger, paneScopes: store.paneScopes, clock, agentTools: (): Enabled => enabledOf(context.setting('TAB_RECAP_AGENT_TOOLS') === 'on') });
        built ??= new ChangeFeed({
            cursors: store.feedCursors,
            facts,
            restore: facts,
            proposals: context.proposals ?? NO_PROPOSALS,
            restoreMode: (): FeedMode => (context.setting('TAB_RECAP_HOOKS_RESTORE') === 'off' ? 'off' : 'on'),
            clock,
        });
        return built;
    };
    return {
        started: (session: SessionId): void => { feed().started(session); },
        prompted: (caller: AgentCaller): Text | null => feed().prompted(caller),
    };
}
