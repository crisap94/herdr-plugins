import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeTranscripts } from '#src/adapters/transcripts/claude/transcripts.ts';
import { UNREAD, type Located, type Position, cursorOf, sourcePathOf } from '@stateforge-labs/session-ledger';
import { sameStart } from '#src/adapters/transcripts/jsonl.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseCount } from '@stateforge-labs/session-ledger';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { fsPathOf } from './fakes/transcript-lines.ts';

const row = (text: string): string => `${JSON.stringify({ type: 'user', message: { content: text } })}\n`;
const START = row('first') + row('second');
const AT: Position = { cursor: cursorOf(Buffer.byteLength(START)), tail: null };
const located = (source: string): Located => ({ kind: 'located', source: sourcePathOf(source) });

const carried = async (old: string | null, now: string, at: Position = AT): Promise<Position> => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-carry-'));
    try {
        const from = join(dir, 'old.jsonl');
        const to = join(dir, 'new.jsonl');
        if (old !== null) writeFileSync(from, old);
        writeFileSync(to, now);
        return await new ClaudeTranscripts(fsPathOf(dir)).carry(located(from), located(to), at);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

test('a moved transcript with the same start continues from the old cursor', async () => {
    assert.deepEqual(await carried(START, START + row('third')), AT);
});

test('a different transcript of the same size starts at UNREAD', async () => {
    assert.deepEqual(await carried(START, row('other') + row('second')), UNREAD);
});

test('a new transcript shorter than the old cursor starts at UNREAD', async () => {
    assert.deepEqual(await carried(START, row('first')), UNREAD);
});

test('a fork that shares the first 64 KiB and differs before the cursor starts at UNREAD', async () => {
    const head = row('x'.repeat(70 * 1024));
    const old = head + row('old turn');
    const at: Position = { cursor: cursorOf(Buffer.byteLength(old)), tail: null };
    assert.deepEqual(await carried(old, head + row('new turn') + row('more'), at), UNREAD);
    assert.deepEqual(await carried(old, old + row('more'), at), at);
});

test('a true move, whose old transcript can no longer be read, starts at UNREAD', async () => {
    assert.deepEqual(await carried(null, START + row('third')), UNREAD);
});

const moved = async (old: { readonly dir: string; readonly body: string | null }, now: { readonly dir: string; readonly body: string }, at: Position = AT): Promise<Position> => {
    const root = mkdtempSync(join(tmpdir(), 'claude-carry-'));
    try {
        const [from, to] = [join(root, 'old', old.dir), join(root, 'new', now.dir)];
        mkdirSync(join(root, 'old'));
        mkdirSync(join(root, 'new'));
        if (old.body !== null) writeFileSync(from, old.body);
        writeFileSync(to, now.body);
        return await new ClaudeTranscripts(fsPathOf(root)).carry(located(from), located(to), at);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
};

const SESSION_FILE = '735c1db2-0000-4000-8000-000000000000.jsonl';

test('a transcript moved between project folders that still has its old file with the same start continues from the old cursor', async () => {
    assert.deepEqual(await moved({ dir: SESSION_FILE, body: START }, { dir: SESSION_FILE, body: START + row('third') }), AT);
});

test('a transcript moved back under the same session file name, with the old file gone and a line end at the cursor, continues from the old cursor', async () => {
    assert.deepEqual(await moved({ dir: SESSION_FILE, body: null }, { dir: SESSION_FILE, body: START + row('third') }), AT);
});

test('a moved transcript whose old file is gone and whose new file ends exactly at the cursor continues from the old cursor', async () => {
    assert.deepEqual(await moved({ dir: SESSION_FILE, body: null }, { dir: SESSION_FILE, body: START }), AT);
});

test('a moved transcript whose old file is gone but whose file names differ starts at UNREAD', async () => {
    assert.deepEqual(await moved({ dir: SESSION_FILE, body: null }, { dir: 'other-session.jsonl', body: START + row('third') }), UNREAD);
});

test('a moved transcript whose old file is gone and whose cursor is not at a line end starts at UNREAD', async () => {
    const cut: Position = { cursor: cursorOf(Buffer.byteLength(START) - 3), tail: null };
    assert.deepEqual(await moved({ dir: SESSION_FILE, body: null }, { dir: SESSION_FILE, body: START + row('third') }, cut), UNREAD);
});

test('a moved transcript whose old file is gone and whose new file is shorter than the cursor starts at UNREAD', async () => {
    assert.deepEqual(await moved({ dir: SESSION_FILE, body: null }, { dir: SESSION_FILE, body: row('first') }), UNREAD);
});

test('a moved transcript whose old file still exists with other bytes starts at UNREAD, even with the same file name', async () => {
    assert.deepEqual(await moved({ dir: SESSION_FILE, body: row('other') + row('second') }, { dir: SESSION_FILE, body: START + row('third') }), UNREAD);
});

test('a carry check whose new transcript cannot be opened leaves no file open', { skip: !existsSync('/proc/self/fd') }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-carry-'));
    try {
        const from = join(dir, 'old.jsonl');
        writeFileSync(from, START);
        const before = readdirSync('/proc/self/fd').length;
        for (let round = 0; round < 50; round += 1) sameStart(must(parseFsPath(from)), must(parseFsPath(join(dir, 'missing.jsonl'))), must(parseCount(AT.cursor)));
        assert.equal(readdirSync('/proc/self/fd').length, before);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a carry asked with a cursor that is not a count starts at UNREAD instead of throwing', async () => {
    assert.deepEqual(await carried(START, START, { cursor: cursorOf(-1), tail: null }), UNREAD);
});
