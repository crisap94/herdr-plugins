import { swapStreams } from '#test/support/streams.ts';

export interface Captured {
    readonly status: number;
    readonly stdout: string;
    readonly stderr: string;
}

const exitCode = (): number => Number(process.exitCode ?? 0);

export async function captured(run: () => number | void | Promise<number | void>): Promise<Captured> {
    const sink = { out: '', err: '' };
    const restore = swapStreams('', sink);
    const before = process.exitCode;
    process.exitCode = undefined;
    try {
        const returned = await run();
        const status = typeof returned === 'number' ? returned : exitCode();
        return { status, stdout: sink.out, stderr: sink.err };
    } finally {
        process.exitCode = before ?? 0;
        restore();
    }
}
