import { runCommand } from '../../bin/run-command.ts';
import type { CliDeps } from '../../bin/cli-ports.ts';
import { environmentOf } from '#src/daemon/config.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { FakeProcessTable } from '#test/support/fake-process-table.ts';
import { inSink, swapStreams } from '#test/support/streams.ts';
import { ownSwappedEnvironment } from '#test/support/own-state.ts';

export interface CliRun {
    readonly status: number;
    readonly stdout: string;
    readonly stderr: string;
}

export interface CliOver {
    readonly env: Readonly<Record<string, string>>;
    readonly cwd?: string;
    readonly input?: string;
}

const refusal = (what: string): never => { throw new Error(`an in-process command starts no process (${what})`); };

export const fakeCliDeps = (processes: FakeProcessTable = new FakeProcessTable()): CliDeps => ({
    ensure: { spawn: (): never => refusal('spawn') },
    kill: (pid): never => refusal(`kill ${pid}`),
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    processes,
});

function swapEnvironment(env: Readonly<Record<string, string>>): () => void {
    const saved = { ...process.env };
    for (const key of Object.keys(process.env)) {
        Reflect.deleteProperty(process.env, key);
    }
    Object.assign(process.env, env);
    return () => {
        for (const key of Object.keys(process.env)) {
            Reflect.deleteProperty(process.env, key);
        }
        Object.assign(process.env, saved);
    };
}

let turn: Promise<unknown> = Promise.resolve();

async function once(args: readonly string[], over: CliOver, deps: CliDeps): Promise<CliRun> {
    const sink = { out: '', err: '' };
    const origin = process.cwd();
    const frozen = Object.freeze({ ...over.env });
    const restoreEnvironment = swapEnvironment(frozen);
    try {
        ownSwappedEnvironment(process.env);
    } catch (error) {
        restoreEnvironment();
        throw error;
    }
    const restoreStreams = swapStreams(over.input ?? '', sink);
    if (over.cwd !== undefined) {
        process.chdir(over.cwd);
    }
    const io = { out: (line: string): void => { sink.out += `${line}\n`; }, err: (line: string): void => { sink.err += `${line}\n`; } };
    try {
        const status = await inSink(sink, () => runCommand(args, frozen, io, deps, configOf(environmentOf(frozen), fsPathOf(frozen['HOME'] ?? ''))));
        return { status, stdout: sink.out, stderr: sink.err };
    } finally {
        process.chdir(origin);
        restoreStreams();
        restoreEnvironment();
    }
}

export function runCli(args: readonly string[], over: CliOver, deps: CliDeps = fakeCliDeps()): Promise<CliRun> {
    const result = turn.then(() => once(args, over, deps));
    turn = result.catch(() => undefined);
    return result;
}
