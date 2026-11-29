import type * as LibraryRuntime from '@stateforge-labs/harness-adapters/runtime';
import type { Capabilities, ConfinementCell, Effort as LibraryEffort, HarnessId, Runtime, RunFailure, RunOutput } from '@stateforge-labs/harness-adapters/runtime';
import { unfenced } from '@stateforge-labs/harness-adapters/text';
import {
    causeOf,
    confinementNotice,
    duration,
    effortOf,
    exitCodeOf,
    jobContractOf,
    jobEnvironmentNames,
    JOB_HARNESSES,
    MODEL_DEFAULTS,
    must,
    parseCount,
    parseMilliseconds,
    parseText,
    parseUsd,
    unknown,
    writerAsk,
    type Count,
    type Effort,
    type JobContract,
    type Milliseconds,
    type RecapRequest,
    type Text,
    type Unknown,
    type Writer,
    type Written,
} from '@stateforge-labs/session-ledger';
import { SESSION_WORDS } from './scope-words.ts';
import { DEFAULT_TIMEOUT_MS, given, SETTINGS, WRITER_MARKER, WRITER_MARKER_VALUE, type Environment } from './settings.ts';

export type HarnessRuntime = Pick<Runtime, 'headless' | 'promptLimit' | 'capabilities' | 'policyNotice'>;

export class RuntimeLoadError extends Error {
    constructor(message: Text) {
        super(message);
        this.name = 'RuntimeLoadError';
    }
}

type LibraryModule = typeof LibraryRuntime;
type EnvPolicy = NonNullable<Parameters<HarnessRuntime['headless']>[1]['env']>;
type Usability = 'usable' | 'unusable';
type Acknowledgement = 'acknowledged' | 'unacknowledged';

const CLAUDE = 'claude';
const LOGIN_STORE = 'login-store';
const HARNESS_DEFAULT_EFFORT = 'harness-default';
const FAILED_CODE = 1;
const DETAIL_LIMIT = 300;
const ACK_MESSAGE = 'claude is not acknowledged: set TAB_RECAP_CLAUDE_POLICY_ACK=on to let the recap run on the Claude login, or choose another backend';
const SCRUBBED_PREFIXES = ['HERDR_', 'TAB_RECAP_'] as const;
const SCRUBBED_NAMES: ReadonlySet<string> = new Set(jobEnvironmentNames(JOB_HARNESSES));

const loadFailure = (error: Error): RuntimeLoadError => (error instanceof RuntimeLoadError ? error : new RuntimeLoadError(must(parseText(error.message))));

const isLibraryRuntime = (loaded: unknown): loaded is LibraryModule =>
    typeof loaded === 'object' && loaded !== null && 'createRuntime' in loaded && typeof loaded.createRuntime === 'function' && 'isUsable' in loaded && typeof loaded.isUsable === 'function' && 'CapabilityName' in loaded && 'Engine' in loaded && 'TOOLS_OFF' in loaded;

let memoised: LibraryModule | null = null;

function libraryRuntime(): LibraryModule {
    if (memoised !== null) {
        return memoised;
    }
    try {
        const loaded: unknown = require('@stateforge-labs/harness-adapters/runtime');
        if (!isLibraryRuntime(loaded)) {
            throw new RuntimeLoadError(must(parseText('the harness runtime module has no createRuntime')));
        }
        memoised = loaded;
        return loaded;
    } catch (error) {
        throw loadFailure(error instanceof Error ? error : new Error(String(error)));
    }
}

export function lazyRuntime(): HarnessRuntime {
    let created: HarnessRuntime | null = null;
    const runtime = (): HarnessRuntime => {
        if (created !== null) {
            return created;
        }
        try {
            created = libraryRuntime().createRuntime();
            return created;
        } catch (error) {
            throw loadFailure(error instanceof Error ? error : new Error(String(error)));
        }
    };
    return {
        headless: (id, options) => runtime().headless(id, options),
        promptLimit: (id, engine) => runtime().promptLimit(id, engine),
        capabilities: (id) => runtime().capabilities(id),
        policyNotice: (id, mode) => runtime().policyNotice(id, mode),
    };
}

function markedEnv(env: EnvPolicy | undefined): EnvPolicy {
    if (env?.kind === 'closed') {
        return { ...env, set: { ...env.set, [WRITER_MARKER]: WRITER_MARKER_VALUE } };
    }
    const transform = env?.transform;
    return { kind: 'inherit', transform: (source) => ({ ...(transform === undefined ? source : transform(source)), [WRITER_MARKER]: WRITER_MARKER_VALUE }) };
}

export function markedRuntime(runtime: HarnessRuntime): HarnessRuntime {
    return {
        promptLimit: (id) => runtime.promptLimit(id),
        capabilities: (id) => runtime.capabilities(id),
        policyNotice: (id, mode) => runtime.policyNotice(id, mode),
        headless: (id, options) => runtime.headless(id, { ...options, env: markedEnv(options.env) }),
    };
}

function scrubbedFrom(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(source)) {
        if (!SCRUBBED_PREFIXES.some((prefix) => key.startsWith(prefix)) && !SCRUBBED_NAMES.has(key)) {
            env[key] = value;
        }
    }
    return env;
}

function usabilityOf(capabilities: Capabilities | null, key: 'effort' | 'ephemeral'): Usability {
    if (capabilities === null) {
        return 'unusable';
    }
    const { CapabilityName, Engine, isUsable } = libraryRuntime();
    const named = { effort: CapabilityName.Effort, ephemeral: CapabilityName.Ephemeral }[key];
    return isUsable(capabilities[named][Engine.Cli]) ? 'usable' : 'unusable';
}

const libraryEffortOf = (capabilities: Capabilities | null, effort: Effort): LibraryEffort =>
    usabilityOf(capabilities, 'effort') === 'unusable' || effort === 'default' ? HARNESS_DEFAULT_EFFORT : effort;

const cellOf = (cell: ConfinementCell): { readonly axis: ConfinementCell['axis']; readonly state: ConfinementCell['support']['state'] } => ({ axis: cell.axis, state: cell.support.state });

function failedOf(failure: RunFailure): Unknown {
    if (failure.kind === 'timeout') {
        return unknown({ why: 'timeout', after: duration(failure.timeoutMs) });
    }
    const code = failure.kind === 'exit' && failure.code !== null ? failure.code : FAILED_CODE;
    return unknown({ why: 'failed', code: exitCodeOf(code), detail: causeOf(must(parseText(`${failure.kind}: ${failure.message}`.slice(0, DETAIL_LIMIT)))) });
}

function timeoutOf(env: Environment): number {
    const parsed = Number(given(env, SETTINGS.timeoutMs));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

interface Choice {
    readonly model: Text;
    readonly effort: Effort;
}

class ClaudeWriter implements Writer {
    readonly backend: Text;
    readonly contract: JobContract;
    private readonly runtime: HarnessRuntime;
    private readonly choice: Choice;
    private readonly timeoutMs: Milliseconds;
    private readonly acknowledgement: Acknowledgement;
    private readonly log: (line: string) => void;
    private readonly limit: Count | null;

    constructor(runtime: HarnessRuntime, choice: Choice, timeoutMs: Milliseconds, acknowledgement: Acknowledgement, log: (line: string) => void) {
        this.runtime = runtime;
        this.choice = choice;
        this.timeoutMs = timeoutMs;
        this.acknowledgement = acknowledgement;
        this.log = log;
        const limit = runtime.promptLimit(CLAUDE);
        this.limit = limit === null ? null : must(parseCount(limit));
        const model = choice.model.length === 0 ? MODEL_DEFAULTS[CLAUDE] : choice.model;
        this.backend = must(parseText(model.length === 0 ? CLAUDE : `${CLAUDE}/${model}`));
        this.contract = jobContractOf(CLAUDE);
    }

    async write(request: RecapRequest): Promise<Written> {
        if (this.runtime.policyNotice(CLAUDE, LOGIN_STORE) !== null && this.acknowledgement === 'unacknowledged') {
            return unknown({ why: 'failed', code: exitCodeOf(FAILED_CODE), detail: causeOf(must(parseText(ACK_MESSAGE))) });
        }
        const asked = writerAsk(request, this.limit, SESSION_WORDS);
        const result = await this.start(asked.instructions, asked.input);
        if (!result.ok) {
            return failedOf(result.failure);
        }
        return this.written(result.value);
    }

    private async start(instructions: Text, input: Text): Promise<{ readonly ok: true; readonly value: RunOutput } | { readonly ok: false; readonly failure: RunFailure }> {
        const login = { mode: LOGIN_STORE } as const;
        const credential = this.runtime.policyNotice(CLAUDE, LOGIN_STORE) !== null ? { ...login, acknowledgePolicy: true as const } : login;
        const model = this.choice.model.length === 0 ? MODEL_DEFAULTS[CLAUDE] : this.choice.model;
        const capabilities = this.runtime.capabilities(CLAUDE);
        const handle = this.runtime.headless<HarnessId>(CLAUDE, {
            credential,
            tools: libraryRuntime().TOOLS_OFF,
            env: { kind: 'inherit', transform: scrubbedFrom },
            cwd: { private: 'delete' },
            persist: usabilityOf(capabilities, 'ephemeral') === 'unusable',
            timeoutMs: this.timeoutMs,
        });
        return handle.run({ instructions, input, effort: libraryEffortOf(capabilities, this.choice.effort), ...(model.length === 0 ? {} : { model }) });
    }

    private written(output: RunOutput): Written {
        const text = output.output === undefined ? output.text : JSON.stringify(output.output);
        const notice = confinementNotice(CLAUDE, output.confinement.map(cellOf), output.cost.basis);
        if (notice !== null) {
            this.log(notice);
        }
        return { kind: 'written', text: must(parseText(unfenced(text))), costUsd: must(parseUsd(output.cost.usd ?? 0)) };
    }
}

export function claudeWriter(runtime: HarnessRuntime, env: Environment, log: (line: string) => void): Writer {
    const acknowledged = given(env, SETTINGS.claudePolicyAck)?.trim().toLowerCase() === 'on';
    const choice = { model: must(parseText(given(env, SETTINGS.model) ?? '')), effort: effortOf(given(env, SETTINGS.effort)) };
    return new ClaudeWriter(markedRuntime(runtime), choice, must(parseMilliseconds(timeoutOf(env))), acknowledged ? 'acknowledged' : 'unacknowledged', log);
}

export function onceWriter(env: Environment, log: (line: string) => void): () => Writer {
    let made: Writer | null = null;
    return (): Writer => {
        made ??= claudeWriter(lazyRuntime(), env, log);
        return made;
    };
}
