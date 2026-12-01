import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable } from 'node:stream';

export interface Sink {
    out: string;
    err: string;
}

const lineOf = (parts: readonly unknown[]): string => `${parts.map(String).join(' ')}\n`;

const owner = new AsyncLocalStorage<Sink>();
const active: Sink[] = [];
const installed: { restore: (() => void) | null } = { restore: null };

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

function sinkNow(): Sink | undefined {
    const own = owner.getStore();
    if (own !== undefined) {
        return active.includes(own) ? own : undefined;
    }
    return active.length === 1 ? active[0] : undefined;
}

function install(input: string): () => void {
    const console: unknown = Reflect.get(globalThis, 'console');
    const log: unknown = Reflect.get(Object(console), 'log');
    const error: unknown = Reflect.get(Object(console), 'error');
    const write: unknown = Reflect.get(process.stdout, 'write');
    const through = (original: unknown, parts: readonly unknown[]): void => { if (typeof original === 'function') { Reflect.apply(original, console, parts); } };
    const restores = [
        patch(globalThis, 'console', {
            ...Object(console),
            log: (...parts: unknown[]): void => { const sink = sinkNow(); if (sink === undefined) { through(log, parts); } else { sink.out += lineOf(parts); } },
            error: (...parts: unknown[]): void => { const sink = sinkNow(); if (sink === undefined) { through(error, parts); } else { sink.err += lineOf(parts); } },
        }),
        patch(process.stdout, 'write', (chunk: string | Uint8Array): boolean => {
            const sink = sinkNow();
            if (sink === undefined) {
                return typeof write === 'function' ? Boolean(Reflect.apply(write, process.stdout, [chunk])) : true;
            }
            sink.out += chunk.toString();
            return true;
        }),
        patch(process.stdout, 'hasColors', (): boolean => false),
        patch(process, 'stdin', Readable.from(input === '' ? [] : [input])),
    ];
    return () => {
        for (const restore of restores.toReversed()) {
            restore();
        }
    };
}

export function swapStreams(input: string, sink: Sink): () => void {
    active.push(sink);
    installed.restore ??= install(input);
    let done = false;
    return () => {
        if (done) {
            return;
        }
        done = true;
        active.splice(active.indexOf(sink), 1);
        if (active.length === 0 && installed.restore !== null) {
            installed.restore();
            installed.restore = null;
        }
    };
}

export function inSink<T>(sink: Sink, run: () => T): T {
    return owner.run(sink, run);
}
