import { Readable } from 'node:stream';

export interface Sink {
    out: string;
    err: string;
}

const lineOf = (parts: readonly unknown[]): string => `${parts.map(String).join(' ')}\n`;

function patch(target: object, key: string, value: unknown): () => void {
    const before = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    return () => {
        if (before === undefined) {
            Reflect.deleteProperty(target, key);
        } else {
            Object.defineProperty(target, key, before);
        }
    };
}

export function swapStreams(input: string, sink: Sink): () => void {
    const console: unknown = Reflect.get(globalThis, 'console');
    const restores = [
        patch(globalThis, 'console', { ...Object(console), log: (...parts: unknown[]): void => { sink.out += lineOf(parts); }, error: (...parts: unknown[]): void => { sink.err += lineOf(parts); } }),
        patch(process.stdout, 'write', (chunk: string | Uint8Array): boolean => { sink.out += chunk.toString(); return true; }),
        patch(process.stdout, 'hasColors', (): boolean => false),
        patch(process, 'stdin', Readable.from(input === '' ? [] : [input])),
    ];
    return () => {
        for (const restore of restores.toReversed()) {
            restore();
        }
    };
}
