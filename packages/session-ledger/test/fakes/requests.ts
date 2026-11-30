import type { Text, RecapInput, InputAgent, RecapRequest, Entry } from '@stateforge-labs/session-ledger';
import { brand, instant, textOf } from '@stateforge-labs/session-ledger';

export const agentOf = (id: string, over: Partial<InputAgent> = {}): InputAgent =>
    ({ id: textOf(id), kind: brand<string, 'HarnessKind'>('claude'), label: textOf(''), key: brand<string, 'SessionKey'>(`w1:p${id.slice(1)}`), source: 'transcript', cwd: null, repo: null, branch: null, files: [], ...over });

export function requestOf(over: Partial<RecapInput> & { readonly entries?: readonly Entry[]; readonly language?: Text; readonly previousLanguage?: Text; readonly correction?: Text } = {}): RecapRequest {
    const { entries = [], language = textOf('en'), previousLanguage = textOf('en'), correction, ...input } = over;
    const agents = input.agents ?? [agentOf('a1')];
    return {
        language, previousLanguage, ...(correction === undefined ? {} : { correction }),
        input: { scope: { id: textOf('w1:t1'), now: instant(Date.parse('2026-10-06T03:05:00Z')), zone: textOf('UTC') }, agents, tasks: [], ledgers: [{ task: null, facts: [] }], notes: [], transcripts: [{ agent: agents[0]?.id ?? textOf('a1'), entries }], ...input },
    };
}
