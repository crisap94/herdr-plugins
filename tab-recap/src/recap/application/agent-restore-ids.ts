import { textOf, type RestoreFacts, type RestoreIds } from '@stateforge-labs/session-ledger';
import { shortIdsOfFacts } from './agent-ids.ts';

export const AGENT_TOOLS_CLOSING = 'The tab-recap tools can look these notes up (recap_open, recap_search) and take proposals to close or add one (recap_propose_close, recap_propose_add, recap_proposals): a note starts with its short id, like #a1b2c3.';

export function restoreIdsOf(facts: RestoreFacts): RestoreIds {
    const ids = shortIdsOfFacts([...facts.open, ...facts.closed]);
    return { mark: (id) => ids.of(id), closing: textOf(AGENT_TOOLS_CLOSING) };
}
