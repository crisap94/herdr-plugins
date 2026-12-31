import { parseAgentKind } from '#src/recap/domain/ids.ts';
import type { HarnessKind } from '#src/recap/domain/ids.ts';
import type { NonEmptyText } from '@stateforge-labs/session-ledger';

export const KIND_OF_APP: ReadonlyMap<string, string> = new Map([['claude-code', 'claude'], ['codex', 'codex'], ['opencode', 'opencode'], ['antigravity_cli', 'antigravity'], ['antigravity', 'antigravity'], ['agy', 'antigravity']]);

export function agentOfApp(app: NonEmptyText): HarnessKind | null {
    const parsed = parseAgentKind(KIND_OF_APP.get(app) ?? app);
    return parsed.kind === 'ok' ? parsed.value : null;
}
