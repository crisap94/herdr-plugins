import { CapabilityName, Engine } from '@stateforge-labs/harness-adapters/runtime';
import type { RunFailure, RunOutput } from '@stateforge-labs/harness-adapters/runtime';
import { fakeOutput, fakeRuntime, fact, requestOf } from './fakes.ts';
import { claudeWriter } from '../../src/claude-writer.ts';
import { briefOf, restoreText } from '../../src/settings.ts';
import { instant, textOf } from '@stateforge-labs/session-ledger';
import type { Entry } from '@stateforge-labs/session-ledger';

const SOURCE_ENV = { HOME: '/home/someone', PATH: '/usr/bin', HERDR_ENV: '1', HERDR_PANE_ID: 'p1', TAB_RECAP_MODEL: 'x', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', OPENAI_API_KEY: 'k', KEPT: 'yes' };

const ENTRIES: readonly Entry[] = [
    { role: 'user', text: textOf('Fix the cart total'), at: instant(Date.parse('2026-10-06T03:00:00Z')) },
    { role: 'agent', text: textOf('I changed the rounding in cart.ts'), at: instant(Date.parse('2026-10-06T03:01:00Z')) },
];

type Environment = Readonly<Record<string, string | undefined>>;

interface Scenario {
    readonly env: Environment;
    readonly script: RunOutput | RunFailure;
    readonly unmeasured?: boolean;
}

const ANSWER = fakeOutput({ text: '```json\n{"ops":[]}\n```', cost: { usd: 0.02, basis: 'list' } });

export const SCENARIOS: Readonly<Record<string, Scenario>> = {
    full: { env: { SESSION_LEDGER_CLAUDE_POLICY_ACK: 'on', SESSION_LEDGER_MODEL: 'sonnet', SESSION_LEDGER_EFFORT: 'high', SESSION_LEDGER_TIMEOUT_MS: '90000' }, script: ANSWER },
    defaults: { env: { SESSION_LEDGER_CLAUDE_POLICY_ACK: 'on' }, script: ANSWER },
    effortDefault: { env: { SESSION_LEDGER_CLAUDE_POLICY_ACK: 'on', SESSION_LEDGER_EFFORT: 'default', SESSION_LEDGER_RECAP_LANG: 'Spanish' }, script: ANSWER },
    noticed: { env: { SESSION_LEDGER_CLAUDE_POLICY_ACK: 'on' }, script: fakeOutput({ text: '{"ops":[]}', cost: { usd: null, basis: 'unreported' }, confinement: [{ axis: 'builtins', requested: 'off', capability: CapabilityName.BuiltinToolsOff, support: { state: 'emulated', how: 'h' } }, { axis: 'mcp', requested: 'none', capability: CapabilityName.BuiltinToolsOff, support: { state: 'unmeasured', question: 'q' } }] }) },
    unacknowledged: { env: {}, script: ANSWER },
    unmeasured: { env: { SESSION_LEDGER_CLAUDE_POLICY_ACK: 'on', SESSION_LEDGER_EFFORT: 'high' }, script: ANSWER, unmeasured: true },
    timeout: { env: { SESSION_LEDGER_CLAUDE_POLICY_ACK: 'on' }, script: { kind: 'timeout', message: 'too slow', timeoutMs: 180000 } },
    exited: { env: { SESSION_LEDGER_CLAUDE_POLICY_ACK: 'on' }, script: { kind: 'exit', message: `boom ${'x'.repeat(400)}`, code: 3, signal: null, stderrTail: '' } },
    aborted: { env: { SESSION_LEDGER_CLAUDE_POLICY_ACK: 'on' }, script: { kind: 'aborted', message: 'stopped' } },
};

export async function writerCallOf(name: string): Promise<unknown> {
    const scenario = SCENARIOS[name];
    if (scenario === undefined) {
        throw new Error(`no scenario ${name}`);
    }
    const base = fakeRuntime({ scripts: {} }).capabilities('claude');
    const flipped = base === null || scenario.unmeasured !== true ? undefined : { ...base, [CapabilityName.Ephemeral]: { ...base[CapabilityName.Ephemeral], [Engine.Cli]: { state: 'unmeasured', question: 'q' } }, [CapabilityName.Effort]: { ...base[CapabilityName.Effort], [Engine.Cli]: { state: 'unmeasured', question: 'q' } } } as typeof base;
    const runtime = fakeRuntime({ scripts: { claude: [scenario.script] }, ...(flipped === undefined ? {} : { capabilities: { claude: flipped } }) });
    const lines: string[] = [];
    const written = await claudeWriter(runtime, scenario.env, (line) => { lines.push(line); }).write(requestOf({ entries: ENTRIES }));
    const call = runtime.calls[0];
    const options = call?.options;
    const policy = options?.env;
    return {
        written,
        lines,
        called: call !== undefined,
        id: call?.id,
        request: call?.request,
        options: call === undefined ? null : { ...options, env: policy === undefined ? null : policy.kind === 'closed' ? { kind: policy.kind, set: policy.set } : { kind: policy.kind, transformed: policy.transform?.(SOURCE_ENV) ?? SOURCE_ENV } },
    };
}

export const writerCalls = async (): Promise<Readonly<Record<string, unknown>>> =>
    Object.fromEntries(await Promise.all(Object.keys(SCENARIOS).map(async (name) => [name, await writerCallOf(name)] as const)));

const AT = instant(Date.UTC(2026, 0, 1));

export const openFacts = () => [
    fact('f1', 'goal', 'Ship the cart rewrite', AT),
    fact('f2', 'decisions', 'Use sqlite, it needs no server', AT - 1000),
    fact('f3', 'next', 'Open the merge request', AT - 2000),
    fact('f4', 'now', 'Running the checkout tests', AT - 3000),
];

export const restoreOf = (): string => restoreText({ at: AT, lastRun: { at: AT, cause: 'turn-ended' as const }, open: openFacts(), closed: [] });

export const briefFixed = (): string => briefOf(openFacts(), {});
