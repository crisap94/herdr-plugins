import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '#test/support/cli-in-process.ts';

const ROOT = join(import.meta.dirname, '..');
const MANIFEST = readFileSync(join(ROOT, 'herdr-plugin.toml'), 'utf8');

const ACTIONS: Readonly<Record<string, string>> = {
    start: 'start',
    stop: 'stop',
    toggle: 'toggle',
    status: 'status',
    show: 'show',
    column: 'column',
    columns: 'columns',
    refresh: 'refresh',
    compact: 'compact',
    configure: 'configure',
};

function blocksOf(table: string): readonly string[] {
    return MANIFEST.split(/^\[\[/m).filter((block) => block.startsWith(`${table}]]`));
}

function fieldOf(block: string, key: string): string {
    const found = new RegExp(`^${key} = (.+)$`, 'm').exec(block);
    assert.ok(found?.[1] !== undefined, `${key} in ${block.split('\n')[0]}`);
    return found[1];
}

const wordsOf = (block: string): readonly string[] => JSON.parse(fieldOf(block, 'command')) as readonly string[];

async function usageWords(): Promise<ReadonlySet<string>> {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-manifest-'));
    try {
        const done = await runCli(['--help'], { env: { PATH: process.env['PATH'] ?? '', HOME: home, HERDR_PLUGIN_CONFIG_DIR: home, TAB_RECAP_STATE: home, TAB_RECAP_LOCALE: 'en' } });
        const listed = /USAGE: tab-recap (\S+)/.exec(done.stdout)?.[1];
        assert.ok(listed !== undefined, done.stdout);
        return new Set(listed.split('|'));
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

test('each action of the manifest runs the command word its id names, through the CLI launcher', () => {
    const pairs = Object.fromEntries(blocksOf('actions').map((block) => [JSON.parse(fieldOf(block, 'id')) as string, wordsOf(block)]));
    assert.deepEqual(Object.keys(pairs).toSorted(), Object.keys(ACTIONS).toSorted());
    for (const [id, word] of Object.entries(ACTIONS)) assert.deepEqual(pairs[id], ['bun', 'bin/tab-recap.mjs', word], id);
});

test('every word the manifest hands the CLI is a command the CLI knows', async () => {
    const known = await usageWords();
    const handed = [...MANIFEST.matchAll(/^command = \["bun", "bin\/tab-recap\.mjs", "([^"]+)"\]$/gm)].map((found) => found[1] ?? '');
    assert.ok(handed.includes('startup') && handed.includes('ensure'), 'the startup and the event');
    for (const word of handed) assert.ok(known.has(word), `${word} is a tab-recap command`);
});
