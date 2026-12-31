import { test } from 'node:test';
import type { Directory } from '@stateforge-labs/session-ledger';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from './db/support.ts';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { runCli } from '#test/support/cli-in-process.ts';
import { requestRows } from '#test/support/request-rows.ts';

const CONTEXT = JSON.stringify({ tab_id: 'w1:t1', pane_id: 'w1:p2' });

async function run(args: readonly string[], setting?: string, newer = false): Promise<{ status: number | null; stdout: string; stderr: string; queued: unknown[]; done: () => void }> {
    const root = mkdtempSync(join(tmpdir(), 'tab-recap-compact-'));
    const state = join(root, 'state');
    const env: Record<string, string> = { PATH: process.env['PATH'] ?? '', HOME: root, HERDR_PLUGIN_CONFIG_DIR: join(root, 'config'), TAB_RECAP_STATE: state, TAB_RECAP_LOCALE: 'en', HERDR_PLUGIN_CONTEXT_JSON: CONTEXT };
    if (setting !== undefined) {
        env['TAB_RECAP_COMPACT_NOTE'] = setting;
    }
    if (newer) {
        mkdirSync(state, { recursive: true });
        const db = openFixture(join(state, 'tab-recap.db'));
        db.exec('PRAGMA user_version = 9999');
        db.close();
    } else {
        const owner = openStoreAt(databaseFile(state as Directory));
        if (owner.kind === 'ready') {
            owner.close();
        }
    }
    const ran = await runCli(args, { env });
    const store = openStoreAt(databaseFile(state as Directory));
    const queued = store.kind === 'ready' ? requestRows(store).compactions().map(({ tab, pane, note }) => ({ tab, pane, note })) : [];
    if (store.kind === 'ready') {
        store.close();
    }
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, queued, done: () => { rmSync(root, { recursive: true, force: true }); } };
}

test('the default (ask): the popup is the path, and with no herdr behind it the popup fails and nothing is queued', async () => {
    const ran = await run(['compact']);
    try {
        assert.equal(ran.status, 1, ran.stdout);
        assert.match(ran.stderr, /the modal did not open/);
        assert.deepEqual(ran.queued, []);
    } finally {
        ran.done();
    }
});

test('TAB_RECAP_COMPACT_NOTE=skip: the local path says to start or restart the daemon and queues nothing', async () => {
    const ran = await run(['compact'], 'skip');
    try {
        assert.equal(ran.status, 1, ran.stderr);
        assert.match(ran.stderr, /start it, or restart it if it is older/);
        assert.equal(ran.stdout, '');
        assert.deepEqual(ran.queued, []);
    } finally {
        ran.done();
    }
});

test('compact --note "<text>": the local path refuses with no popup or row, whatever the setting says', async () => {
    for (const setting of ['ask', 'skip']) {
        const ran = await run(['compact', '--note', 'keep the tests'], setting);
        try {
            assert.equal(ran.status, 1, ran.stderr);
            assert.match(ran.stderr, /start it, or restart it if it is older/);
            assert.doesNotMatch(ran.stderr, /modal/);
            assert.deepEqual(ran.queued, [], `setting ${setting}`);
        } finally {
            ran.done();
        }
    }
});

test('a multi-line --note cannot write a row through the local path', async () => {
    const ran = await run(['compact', '--note', 'line one\nline two\tend']);
    try {
        assert.equal(ran.status, 1, ran.stderr);
        assert.match(ran.stderr, /restart it if it is older/);
        assert.deepEqual(ran.queued, []);
    } finally {
        ran.done();
    }
});

test('a newer state store still gets no request from the local path', async () => {
    const ran = await run(['compact'], 'skip', true);
    try {
        assert.equal(ran.status, 1, ran.stdout);
        assert.match(ran.stderr, /start it, or restart it if it is older/);
        assert.doesNotMatch(ran.stderr, /modal/, 'no popup was asked for');
        assert.deepEqual(ran.queued, []);
    } finally {
        ran.done();
    }
});

test('compact --note "": no row or popup even when the setting is ask', async () => {
    const ran = await run(['compact', '--note', '']);
    try {
        assert.equal(ran.status, 1, ran.stderr);
        assert.match(ran.stderr, /restart it if it is older/);
        assert.doesNotMatch(ran.stderr, /modal/);
        assert.deepEqual(ran.queued, []);
    } finally {
        ran.done();
    }
});

test('--note on another command is a usage error naming it, and a --note with no text is one too', async () => {
    const other = await run(['show', '--note', 'keep']);
    try {
        assert.equal(other.status, 2);
        assert.match(other.stderr, /--note applies to compact and handoff only/);
    } finally {
        other.done();
    }
    const missing = await run(['compact', '--note']);
    try {
        assert.equal(missing.status, 2);
        assert.match(missing.stderr, /--note/);
    } finally {
        missing.done();
    }
});
