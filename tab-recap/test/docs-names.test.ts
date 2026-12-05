import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeCliDeps, runCli } from '#test/support/cli-in-process.ts';
import { COMMAND_TABLE } from '../bin/command-table.ts';
import { runDesktopCommand } from '../bin/run-desktop.ts';

const ROOT = join(import.meta.dirname, '..');
const REPO = join(ROOT, '..');
const DOCS = ['tab-recap/README.md', 'tab-recap/GUIDE.md', 'tab-recap/docs/REFERENCE.md', 'tab-recap/CONTEXT.md', 'desktop/README.md', 'desktop/mods/tab-recap/RECIPE.md', 'tab-recap/llms.txt', 'tab-recap/skills/troubleshoot/SKILL.md', 'tab-recap/skills/working-memory/SKILL.md'];
const SOURCES = ['tab-recap/src', 'tab-recap/bin', 'packages/session-ledger/src', 'packages/session-ledger-sqlite/src', 'packages/recap-view/src', 'packages/workplaces-git/src', 'desktop/mods/tab-recap'];
const NAME = /TAB_RECAP_[A-Z0-9_]+/g;

const docOf = (path: string): string => readFileSync(join(REPO, path), 'utf8');

function sourceFiles(folder: string): readonly string[] {
    return readdirSync(join(REPO, folder), { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.(ts|mjs|js)$/.test(file) && !file.includes('node_modules'))
        .map((file) => join(REPO, folder, file));
}

const sourceNames = (): ReadonlySet<string> => new Set(SOURCES.flatMap(sourceFiles).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(NAME)].map((found) => found[0])));

function codeOf(doc: string): readonly string[] {
    const fenced = [...doc.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].flatMap((found) => (found[1] ?? '').split('\n'));
    const inline = [...doc.replace(/^```[\s\S]*?^```/gm, '').matchAll(/`([^`\n]+)`/g)].map((found) => found[1] ?? '');
    return [...fenced, ...inline].map((code) => code.trim().replace(/^\$ /, '').replace(/^bun /, ''));
}

function invoked(tool: string): readonly { readonly doc: string; readonly word: string }[] {
    const head = new RegExp(`^${tool} ([a-z][a-z-]*)`);
    return DOCS.flatMap((doc) => codeOf(docOf(doc)).flatMap((code) => {
        const word = head.exec(code)?.[1];
        return word === undefined ? [] : [{ doc, word }];
    }));
}

async function recapWords(): Promise<ReadonlySet<string>> {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-docs-names-'));
    try {
        const done = await runCli(['--help'], { env: { PATH: process.env['PATH'] ?? '', HOME: home, HERDR_PLUGIN_CONFIG_DIR: home, TAB_RECAP_STATE: home, TAB_RECAP_LOCALE: 'en' } });
        const listed = /USAGE: tab-recap (\S+)/.exec(done.stdout)?.[1];
        assert.ok(listed !== undefined, done.stdout);
        return new Set([...listed.split('|'), ...Object.keys(COMMAND_TABLE)]);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

async function desktopWords(): Promise<ReadonlySet<string>> {
    const lines: string[] = [];
    const io = { out: (line: string): void => { lines.push(line); }, err: (line: string): void => { lines.push(line); } };
    await runDesktopCommand(['?'], { roots: { root: tmpdir(), state: tmpdir() }, env: {}, io, deps: fakeCliDeps() });
    const listed = /tab-recap: 2 — (\S+)/.exec(lines.join('\n'))?.[1];
    assert.ok(listed !== undefined, lines.join('\n'));
    return new Set(listed.split('|'));
}

test('every TAB_RECAP_ name the docs give is a name the code reads', () => {
    const known = sourceNames();
    for (const doc of DOCS) {
        for (const found of docOf(doc).matchAll(NAME)) assert.ok(known.has(found[0]), `${doc} names ${found[0]}, which no code reads`);
    }
});

test('every `tab-recap <word>` the docs give is a command of the CLI', async () => {
    const known = await recapWords();
    const named = invoked('tab-recap');
    assert.ok(named.some(({ word }) => word === 'rollback'), 'the docs name the rollback');
    for (const { doc, word } of named) assert.ok(known.has(word), `${doc} gives tab-recap ${word}, which is no command`);
});

test('every `tab-recap-desktop <word>` the docs give is a command of the desktop CLI', async () => {
    const known = await desktopWords();
    const named = invoked('tab-recap-desktop');
    assert.ok(named.some(({ word }) => word === 'settings'), 'the docs name the desktop settings');
    for (const { doc, word } of named) assert.ok(known.has(word), `${doc} gives tab-recap-desktop ${word}, which is no command`);
});
