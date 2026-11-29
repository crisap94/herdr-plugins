import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { briefFixed, restoreOf, SCENARIOS, writerCallOf } from './support/pinned.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const pinned: Readonly<Record<string, unknown>> = JSON.parse(readFileSync(join(FIXTURES, 'writer-call.json'), 'utf8'));

for (const name of Object.keys(SCENARIOS)) {
    test(`the writer call for ${name} is byte for byte what the pinned fixture holds`, async () => {
        assert.deepEqual(JSON.parse(JSON.stringify(await writerCallOf(name))), pinned[name]);
    });
}

test('the pinned fixture holds exactly the scenarios', () => {
    assert.deepEqual(Object.keys(pinned).toSorted(), Object.keys(SCENARIOS).toSorted());
});

test('the restore text for fixed facts is byte for byte the pinned text', () => {
    assert.equal(restoreOf(), readFileSync(join(FIXTURES, 'restore.txt'), 'utf8'));
});

test('the brief for fixed facts is byte for byte the pinned text', () => {
    assert.equal(briefFixed(), readFileSync(join(FIXTURES, 'brief.txt'), 'utf8'));
});
