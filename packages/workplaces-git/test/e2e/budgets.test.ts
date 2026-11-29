import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notARepository, TIMEOUT_MS } from '@stateforge-labs/workplaces-git';

test('a read of git has 1.5 seconds before it gives up', () => {
    assert.equal(TIMEOUT_MS, 1500);
});

test('a folder that is no repository answers with the exit code git gives for it', () => {
    assert.deepEqual(notARepository(), { kind: 'unknown', why: { why: 'failed', code: 128, detail: 'not a git repository' } });
});
