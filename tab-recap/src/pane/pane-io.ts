import type { ReadStream, WriteStream } from 'node:tty';

export interface PaneIo {
    readonly env: NodeJS.ProcessEnv;
    readonly out: Pick<WriteStream, 'write' | 'columns' | 'rows' | 'hasColors' | 'getWindowSize' | 'on'>;
    readonly err: Pick<WriteStream, 'write'>;
    readonly input: Pick<ReadStream, 'isTTY' | 'setRawMode' | 'setEncoding' | 'on'>;
    readonly process: Pick<NodeJS.Process, 'on'>;
    readonly exit: typeof process.exit;
}

export const systemPaneIo: PaneIo = {
    env: process.env,
    out: process.stdout,
    err: process.stderr,
    input: process.stdin,
    process,
    exit: (code) => process.exit(code),
};
