import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData, type WorkerOptions } from 'node:worker_threads';

const GUARD = fileURLToPath(new URL('no-processes.ts', import.meta.url));
const OWN_STATE = fileURLToPath(new URL('own-state.ts', import.meta.url));

export const onMainThread = (): boolean => isMainThread;

export const threadData = (): unknown => workerData;

export function answerThread(value: unknown): void {
    const post = parentPort?.postMessage.bind(parentPort);
    post?.(value);
}

export interface ThreadOptions {
    readonly data?: unknown;
    readonly env?: Readonly<Record<string, string>>;
    readonly argv?: readonly string[];
}

export interface ThreadRun {
    readonly status: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly answers: readonly unknown[];
}

interface GuardedOptions extends WorkerOptions {
    readonly preload: readonly string[];
}

function guardedOptions(options: ThreadOptions): GuardedOptions {
    const base: GuardedOptions = { workerData: options.data, argv: [...(options.argv ?? [])], stdout: true, stderr: true, preload: [OWN_STATE, GUARD] };
    return options.env === undefined ? base : { ...base, env: { ...options.env } };
}

export function runThread(entry: URL, options: ThreadOptions = {}): Promise<ThreadRun> {
    return new Promise<ThreadRun>((resolve, reject) => {
        const thread = new Worker(entry, guardedOptions(options));
        const seen = { stdout: '', stderr: '' };
        const answers: unknown[] = [];
        thread.stdout.on('data', (chunk: Buffer) => { seen.stdout += chunk.toString(); });
        thread.stderr.on('data', (chunk: Buffer) => { seen.stderr += chunk.toString(); });
        thread.on('message', (answer: unknown) => { answers.push(answer); });
        thread.once('error', reject);
        thread.once('exit', (status: number) => { resolve({ status, stdout: seen.stdout, stderr: seen.stderr, answers }); });
    });
}

export async function startThread(entry: URL, data: unknown): Promise<void> {
    const ran = await runThread(entry, { data });
    if (ran.status !== 0) {
        throw new Error(`worker exited with ${ran.status}: ${ran.stderr.slice(-400)}`);
    }
}

export async function askThread(entry: URL, options: ThreadOptions = {}): Promise<unknown> {
    const ran = await runThread(entry, options);
    const answer = ran.answers.at(-1);
    if (ran.status !== 0 || answer === undefined) {
        throw new Error(`the thread ${entry.pathname} exited with ${ran.status} after ${ran.answers.length} answers: ${ran.stderr.slice(-400)}`);
    }
    return answer;
}
