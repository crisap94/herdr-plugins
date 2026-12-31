import { antigravityContextUse, antigravityContextWindow } from '@stateforge-labs/harness-adapters/antigravity';
import type { AntigravityRecord } from '@stateforge-labs/harness-adapters/antigravity';
import { countOf, parseTextOrNull } from '@stateforge-labs/session-ledger';
import type { ContextObserved as Observed } from '@stateforge-labs/session-ledger';

export function antigravityObservedOf(records: readonly AntigravityRecord[]): Observed | null {
    const use = antigravityContextUse(records);
    if (use === null) {
        return null;
    }
    const found = use.model === null ? null : antigravityContextWindow(use.model);
    return {
        tokens: countOf(use.tokens),
        peak: countOf(use.peakTokens),
        window: found === null ? null : countOf(found.window),
        model: parseTextOrNull(use.model),
    };
}
