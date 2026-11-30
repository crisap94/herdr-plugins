import { isMainThread, Worker, workerData } from 'node:worker_threads';

export const onMainThread = (): boolean => isMainThread;

export const threadData = (): unknown => workerData;

export function startThread(entry: URL, data: unknown): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const thread = new Worker(entry, { workerData: data });
        thread.once('exit', () => { resolve(); });
        thread.once('error', reject);
    });
}
