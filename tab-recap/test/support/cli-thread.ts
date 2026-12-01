import type { CliRun } from '#test/support/cli-in-process.ts';
import { askThread, runThread } from '#test/support/threads.ts';

export function cliRunOf(answer: unknown): CliRun {
    const field = (name: string): unknown => (typeof answer === 'object' && answer !== null ? Reflect.get(answer, name) : undefined);
    const [status, stdout, stderr] = [field('status'), field('stdout'), field('stderr')];
    if (typeof status !== 'number' || typeof stdout !== 'string' || typeof stderr !== 'string') {
        throw new Error(`the command thread answered ${JSON.stringify(answer)}`);
    }
    return { status, stdout, stderr };
}

export async function runCliInThread(args: readonly string[], env: Readonly<Record<string, string>>): Promise<CliRun> {
    return cliRunOf(await askThread(new URL('cli.thread.ts', import.meta.url), { data: args, env }));
}

export async function runDesktopInThread(args: readonly string[], env: Readonly<Record<string, string>>): Promise<CliRun> {
    return cliRunOf(await askThread(new URL('desktop.thread.ts', import.meta.url), { data: args, env }));
}

export async function runScriptInThread(entry: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<CliRun> {
    const ran = await runThread(new URL('script.thread.ts', import.meta.url), { data: entry, argv: args, env });
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
}
