import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countOf, cursorOf, must, parseDirectory, parseText, sourcePathOf, textOf } from '@stateforge-labs/session-ledger';
import { CompactLimitFiles } from '#src/adapters/capability/compact-limits.ts';
import { replayKindOfPath, replayTranscriptRegistry } from '#src/adapters/transcripts/registry.ts';
import { OpencodeTranscripts } from '#src/adapters/transcripts/opencode/transcripts.ts';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { parseAgentKind } from '#src/recap/domain/ids.ts';
import { opencodeFixture } from '#test/opencode-fixture.ts';

const fsPath = (path: string): FsPath => must(parseFsPath(path));

test('opencode parity: replayTranscriptRegistry, tool-call/tool-result extraction, and compact-limits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opencode-parity-'));
    try {
        const database = opencodeFixture(dir);
        database.add({ id: 'm1', session: 'ses_new', role: 'user', updated: 100, parts: [{ type: 'text', text: 'check memory' }] });
        database.add({
            id: 'm2',
            session: 'ses_new',
            role: 'assistant',
            updated: 200,
            data: { providerID: 'acme', modelID: 'big-1', time: { created: 1_790_000_000_000 }, tokens: { input: 500, output: 50, cache: { read: 0, write: 0 } } },
            parts: [
                { type: 'tool', tool: 'memory_recall', state: { status: 'completed', input: { query: 'auth' }, output: '<memory ref="f1">use PKCE</memory>' } },
                { type: 'tool', tool: 'bash', state: { status: 'error', input: { command: 'false' }, error: 'exit status 1' } },
            ],
        });
        database.close();

        const replay = replayTranscriptRegistry();
        const source = `${database.db}#ses_new`;
        assert.equal(replayKindOfPath(null, fsPath(source)), 'opencode');
        assert.equal(replay.exact(must(parseAgentKind('opencode')))?.agent, 'opencode');

        const reader = new OpencodeTranscripts(fsPath(database.db));
        const chunk = await reader.read(sourcePathOf(source), { cursor: cursorOf(0), tail: null }, countOf(1 << 20));
        assert.equal(chunk.kind, 'chunk');
        const toolEntries = chunk.entries.filter((entry) => entry.role === 'tool');
        assert.equal(toolEntries.length, 2);
        const [firstTool, secondTool] = toolEntries;
        assert.ok(firstTool !== undefined && secondTool !== undefined);
        assert.equal(firstTool.result, '<memory ref="f1">use PKCE</memory>');
        assert.equal(firstTool.what, undefined);
        assert.equal(secondTool.result, 'exit status 1');

        const home = join(dir, 'home');
        const repo = join(dir, 'repo');
        mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
        mkdirSync(repo, { recursive: true });
        writeFileSync(
            join(home, '.config', 'opencode', 'opencode.json'),
            JSON.stringify({ provider: { acme: { models: { 'big-1': { limit: { context: 256_000 } } } } } }),
        );
        const limits = new CompactLimitFiles({ home: fsPath(home), managed: [] });
        assert.deepEqual(limits.limitOf(must(parseAgentKind('opencode')), must(parseText('acme/big-1')), must(parseDirectory(repo)), null), { window: countOf(256_000), percent: null });
        assert.deepEqual(limits.limitOf(must(parseAgentKind('opencode')), must(parseText('acme/unknown')), must(parseDirectory(repo)), null), { window: null, percent: null });

        writeFileSync(
            join(repo, 'opencode.json'),
            JSON.stringify({ provider: { acme: { models: { 'big-1': { limit: { context: 128_000 } } } } } }),
        );
        assert.deepEqual(limits.limitOf(must(parseAgentKind('opencode')), must(parseText('acme/big-1')), must(parseDirectory(repo)), null), { window: countOf(128_000), percent: null });
        assert.equal(textOf('ok'), 'ok');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
