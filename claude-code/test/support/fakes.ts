import type { PolicyNotice, Runtime } from '@stateforge-labs/harness-adapters/runtime';
import { fakeRuntime as libraryFake } from '@stateforge-labs/harness-adapters/testing';
import type { FakeRuntime, FakeRuntimeOptions } from '@stateforge-labs/harness-adapters/testing';
import { brand, instant, textOf } from '@stateforge-labs/session-ledger';
import type { Fact, InputAgent, RecapInput, RecapRequest, Text, Workplaces, Entry } from '@stateforge-labs/session-ledger';
import { scope } from '@stateforge-labs/session-ledger/testkit';

export { fakeOutput } from '@stateforge-labs/harness-adapters/testing';

export type PolicedRuntime = FakeRuntime & Pick<Runtime, 'policyNotice'>;

const GATED_CLAUDE_MODES: ReadonlySet<string> = new Set(['login-store', 'token']);

const noticeOf = (id: string, mode: string): PolicyNotice | null =>
    id === 'claude' && GATED_CLAUDE_MODES.has(mode) ? { harness: 'claude', mode: mode === 'token' ? 'token' : 'login-store', quotes: [], retrievedAt: 'fake' } : null;

export const fakeRuntime = (options: FakeRuntimeOptions): PolicedRuntime => ({ ...libraryFake(options), policyNotice: noticeOf });

export const NO_REPOS: Workplaces = { repoOf: () => Promise.resolve({ kind: 'no-repo' }) };

export function fact(id: string, section: Fact['section'], text: string, at: number, more: Partial<Fact> = {}): Fact {
    return { id: brand<string, 'FactId'>(id), task: { scope: scope('w1:t1'), key: textOf('t1') }, section, text: textOf(text), why: null, ref: null, agent: null, anchor: null, firstAt: instant(at), lastAt: instant(at), state: 'open', closedWhy: null, closedAt: null, language: textOf('en'), ...more };
}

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
