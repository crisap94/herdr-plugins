import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_WORDS, TERMINAL_WORDS } from '#src/wire/api/index.ts';
import type { WordRoute } from '#src/wire/api/index.ts';
import { runCli } from '#test/support/cli-in-process.ts';
import { inputsOf } from '../bin/inputs.ts';
import { runEntry } from '../bin/entry.ts';
import type { EntryIo, WordTables } from '../bin/entry.ts';

interface Seen {
    readonly legacy: (readonly string[])[];
    readonly slotted: { readonly word: string; readonly args: readonly string[] }[];
    readonly out: string[];
    readonly err: string[];
}

const apiOf = (table: Readonly<Record<string, WordRoute>>): string[] => Object.entries(table).filter(([, route]) => route.kind === 'api').map(([word]) => word).toSorted();
const SLOTTED = new Set(['hooks', 'mcp', 'pane']);

function fakeIo(over: Partial<EntryIo> = {}): { readonly io: EntryIo; readonly seen: Seen } {
    const seen: Seen = { legacy: [], slotted: [], out: [], err: [] };
    const io: EntryIo = {
        out: (line) => { seen.out.push(line); },
        err: (line) => { seen.err.push(line); },
        connect: () => Promise.reject(new Error('a legacy or local word never connects')),
        plugin: () => '3.21.0',
        legacy: (argv) => { seen.legacy.push(argv); return Promise.resolve(7); },
        slotted: (word, args) => { seen.slotted.push({ word, args }); return Promise.resolve(SLOTTED.has(word) ? () => Promise.resolve(9) : undefined); },
        ...over,
    };
    return { io, seen };
}

test('every terminal word reaches the path its row names: legacy runs the full tree, hooks, mcp and pane run their own module', async () => {
    for (const word of Object.keys(TERMINAL_WORDS).filter((each) => TERMINAL_WORDS[each as keyof typeof TERMINAL_WORDS].kind !== 'api')) {
        const { io, seen } = fakeIo();
        const status = await runEntry('terminal', [word, 'one'], io);
        if (SLOTTED.has(word)) {
            assert.equal(status, 9, word);
            assert.deepEqual(seen.slotted, [{ word, args: ['one'] }], word);
            assert.deepEqual(seen.legacy, [], word);
        } else {
            assert.equal(status, 7, word);
            assert.deepEqual(seen.legacy, [[word, 'one']], word);
            assert.deepEqual(seen.slotted.map((each) => each.word), TERMINAL_WORDS[word as keyof typeof TERMINAL_WORDS].kind === 'local' ? [word] : [], word);
        }
    }
});

test('every desktop word that is not an api word runs its legacy path with the whole argument list', async () => {
    for (const word of Object.keys(DESKTOP_WORDS).filter((each) => DESKTOP_WORDS[each as keyof typeof DESKTOP_WORDS].kind !== 'api')) {
        const { io, seen } = fakeIo();
        assert.equal(await runEntry('desktop', [word, 'tab-1'], io), 7, word);
        assert.deepEqual(seen.legacy, [[word, 'tab-1']], word);
        assert.deepEqual(seen.slotted, [], word);
    }
});

test('the local words are marked local, and the api words are the tab and lifecycle words of API-6a', () => {
    const local = Object.entries(TERMINAL_WORDS).filter(([, route]) => route.kind === 'local').map(([word]) => word).toSorted();
    assert.deepEqual(local, ['autocompact', 'eval', 'hooks', 'import-sessions', 'mcp', 'pane', 'rollback']);
    assert.deepEqual(apiOf(TERMINAL_WORDS), ['column', 'columns', 'configure', 'ensure', 'refresh', 'show', 'start', 'startup', 'status', 'stop', 'toggle']);
    assert.deepEqual(apiOf(DESKTOP_WORDS), ['doc', 'ensure', 'refresh', 'start', 'status', 'stop']);
});

test('a local word that has no module of its own runs on the legacy path', async () => {
    const { io, seen } = fakeIo({ slotted: () => Promise.resolve(undefined) });
    assert.equal(await runEntry('terminal', ['rollback'], io), 7);
    assert.deepEqual(seen.legacy, [['rollback']]);
});

test('a local module that throws gives exit 1 and the same error line as the legacy runner', async () => {
    const { io, seen } = fakeIo({ slotted: () => Promise.resolve(() => Promise.reject(new Error('boom'))) });
    assert.equal(await runEntry('terminal', ['hooks'], io), 1);
    assert.deepEqual(seen.err, ['tab-recap: 1 — boom']);
});

test('no word, a flag first, an unknown word and a prototype name all run the legacy path', async () => {
    for (const argv of [[], ['--help'], ['--note', 'x', 'compact'], ['bogus'], ['toString'], ['__proto__']]) {
        const { io, seen } = fakeIo();
        assert.equal(await runEntry('terminal', argv, io), 7, argv.join(' '));
        assert.deepEqual(seen.legacy, [argv]);
    }
});

test('an api word imports its group module; its group, not its name, picks the module', async () => {
    const flipped: WordTables = {
        terminal: { configure: { kind: 'api', group: 'tabs', feature: 'settings' }, stop: { kind: 'api', group: 'lifecycle', feature: 'hosts' }, compact: { kind: 'api', group: 'work', feature: 'compactions' } },
        desktop: {},
    };
    const absent = { connect: (): Promise<null> => Promise.resolve(null) };
    const tabs = fakeIo(absent);
    assert.equal(await runEntry('terminal', ['configure'], tabs.io, flipped), 1);
    assert.deepEqual([tabs.seen.legacy, tabs.seen.err], [[], ['tab-recap: 1 — the daemon is not running']]);
    const lifecycle = fakeIo(absent);
    assert.equal(await runEntry('terminal', ['stop', 'x'], lifecycle.io, flipped), 7);
    assert.deepEqual(lifecycle.seen.legacy, [['stop', 'x']]);
    const work = fakeIo();
    assert.equal(await runEntry('terminal', ['compact', 'x'], work.io, flipped), 7);
    assert.deepEqual(work.seen.legacy, [['compact', 'x']]);
});

test('an api word whose group is local runs the legacy path', async () => {
    const { io, seen } = fakeIo();
    const tables: WordTables = { terminal: { show: { kind: 'api', group: 'local', feature: null } }, desktop: {} };
    assert.equal(await runEntry('terminal', ['show'], io, tables), 7);
    assert.deepEqual(seen.legacy, [['show']]);
});

const ENV = (home: string): Readonly<Record<string, string>> => ({ PATH: process.env['PATH'] ?? '', HOME: home, HERDR_PLUGIN_CONFIG_DIR: home, TAB_RECAP_STATE: home, TAB_RECAP_LOCALE: 'en', TAB_RECAP_HOOKS: '', TAB_RECAP_VIEW_SERVER: '' });

test('a legacy word gives today output and exit code through the entry', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-thin-entry-'));
    try {
        for (const argv of [['backend', 'bogus'], ['bogus'], ['--help']]) {
            const direct = await runCli(argv, { env: ENV(home) });
            const lines = { out: '', err: '' };
            const { io } = fakeIo({
                out: (line) => { lines.out += `${line}\n`; },
                err: (line) => { lines.err += `${line}\n`; },
                legacy: async (given) => {
                    const done = await runCli(given, { env: ENV(home) });
                    lines.out += done.stdout;
                    lines.err += done.stderr;
                    return done.status;
                },
            });
            const status = await runEntry('terminal', argv, io);
            assert.deepEqual({ status, ...lines }, { status: direct.status, out: direct.stdout, err: direct.stderr }, argv.join(' '));
        }
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test('the compiled build fingerprints the entry and every group module', () => {
    const root = join(import.meta.dirname, '..');
    const files = new Set(inputsOf(root).map((file) => file.slice(root.length + 1)));
    for (const file of ['bin/entry.ts', 'bin/api/connect.ts', 'bin/api/fallback.ts', 'bin/api/tabs.ts', 'bin/api/lifecycle.ts', 'bin/api/work.ts']) {
        assert.ok(files.has(file), file);
    }
});
