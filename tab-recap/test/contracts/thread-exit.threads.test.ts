import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onMainThread, startThread, threadData } from '#test/support/threads.ts';

if (onMainThread()) {
    test('a test worker that exits with a failing status fails the test that started it', async () => {
        await assert.rejects(startThread(new URL(import.meta.url), 3), /worker exited with 3/);
    });

    test('a test worker that finishes cleanly lets the test that started it go on', async () => {
        await startThread(new URL(import.meta.url), 0);
    });
} else {
    process.exit(Number(threadData()));
}
