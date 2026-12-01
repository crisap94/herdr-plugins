import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patternOf } from '#test/support/no-processes.ts';

test('an allowlist entry that starts with **/ matches the file at any depth and nothing beside it', () => {
    const pattern = patternOf('**/test/run-process.test.ts');
    assert.ok(pattern.test('/home/u/plugin/tab-recap/test/run-process.test.ts'));
    assert.ok(pattern.test('test/run-process.test.ts'));
    assert.ok(!pattern.test('/home/u/plugin/tab-recap/test/run-process.test.tsx'));
    assert.ok(!pattern.test('/home/u/plugin/tab-recap/test/other/run-process.test.ts.bak'));
});

test('an allowlist entry that ends with /** matches every file below that folder, nested ones too', () => {
    const pattern = patternOf('test/hooks/**');
    assert.ok(pattern.test('test/hooks/hook-shim-runs.test.ts'));
    assert.ok(pattern.test('test/hooks/deep/inner.test.ts'));
    assert.ok(!pattern.test('test/hooksmith/a.test.ts'));
});

test('a single * stays inside one folder', () => {
    const pattern = patternOf('**/test/*.contract.test.ts');
    assert.ok(pattern.test('test/pane.contract.test.ts'));
    assert.ok(!pattern.test('test/pane/relay.contract.test.ts'));
});
