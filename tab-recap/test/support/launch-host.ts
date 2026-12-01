import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, type LauncherKind } from '../../src/host/launch.mjs';
import type { Host } from '../../src/host/bun-host.mjs';
import { overlay } from '#test/support/env-overlay.ts';
import { swapStreams } from '#test/support/streams.ts';

const ENTRY_SOURCE = join(import.meta.dirname, '..', 'fixtures', 'launch-entry.mjs');
const STAY = 5000;
const EVERY = 10;

export interface Launched {
    readonly status: number;
    readonly out: string;
    readonly err: string;
}

function entryIn(home: string): string {
    const file = join(home, 'launch-entry.mjs');
    writeFileSync(file, readFileSync(ENTRY_SOURCE));
    return pathToFileURL(file).href;
}

export async function launched(kind: LauncherKind, host: Host, argv: readonly string[] = [], locale = 'en'): Promise<Launched> {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-launch-'));
    const sink = { out: '', err: '' };
    const restoreEnvironment = overlay({ HERDR_PLUGIN_CONFIG_DIR: home, TAB_RECAP_STATE: home, TAB_RECAP_LOCALE: locale });
    const restoreStreams = swapStreams('', sink);
    const exits: number[] = [];
    try {
        await launch(kind, entryIn(home), { host, argv, exit: (code: number) => { exits.push(code); }, stdout: { write: (text: string) => { sink.out += text; } }, stderr: { write: (text: string) => { sink.err += text; } } });
        return { status: exits[0] ?? 0, out: sink.out, err: sink.err };
    } finally {
        restoreStreams();
        restoreEnvironment();
        rmSync(home, { recursive: true, force: true });
    }
}

export interface Staying {
    readonly out: () => string;
    readonly err: () => string;
    readonly exits: () => readonly number[];
    until(text: string): Promise<void>;
    terminate(): void;
    close(): void;
}

export function stayingPane(host: Host, locale = 'en'): Staying {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-launch-'));
    const restoreEnvironment = overlay({ TAB_RECAP_LOCALE: locale, HERDR_PLUGIN_CONFIG_DIR: home, TAB_RECAP_STATE: home });
    const signals = new EventEmitter();
    const exits: number[] = [];
    const seen = { out: '', err: '' };
    const interval = globalThis.setInterval;
    globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
    void launch('pane', entryIn(home), { host, signals, exit: (code: number) => { exits.push(code); }, stdout: { write: (text: string) => { seen.out += text; } }, stderr: { write: (text: string) => { seen.err += text; } } });
    return {
        out: () => seen.out,
        err: () => seen.err,
        exits: () => exits,
        until: async (text) => {
            for (let waited = 0; !seen.out.includes(text) && waited < STAY; waited += EVERY) {
                await new Promise((resolve) => { setTimeout(resolve, EVERY); });
            }
        },
        terminate: () => { signals.emit('SIGTERM'); },
        close: () => {
            globalThis.setInterval = interval;
            restoreEnvironment();
            rmSync(home, { recursive: true, force: true });
        },
    };
}
