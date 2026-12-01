import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../bin/check-protocol-names.ts';
import { captured } from '#test/support/captured.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const check = async (root?: string): Promise<{ readonly status: number; readonly stderr: string }> => {
    const result = await captured(() => main(root ?? ROOT));
    return { status: result.status, stderr: result.stderr };
};

const scratchTree = (file: string, source: string): string => {
    const root = mkdtempSync(join(tmpdir(), 'names-'));
    mkdirSync(join(root, 'src', 'adapters'), { recursive: true });
    writeFileSync(join(root, 'src', 'adapters', file), source);
    return root;
};

test('a copy of a request prefix in src fails the check, naming the file, the line and the literal', async () => {
    const root = scratchTree('leak.ts', "const note = 1;\nconst prefix = 'compact-req-';\n");
    try {
        const result = await check(root);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /src\/adapters\/leak\.ts:2: "compact-req-" is a protocol name/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('a copy of a failure stage in src fails the check: the wire form failed-<reason> is a protocol name too', async () => {
    const root = scratchTree('leak.ts', "export const stage = 'failed-not-a-lane';\n");
    try {
        const result = await check(root);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /"failed-not-a-lane" is a protocol name/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

const LEAKS: readonly (readonly [string, string, string])[] = [
    ['a template literal that builds a request name', 'const name = `compact-req-${tool}`;\n', 'compact-req-${tool}'],
    ['a literal request name', "const name = 'compact-req-coordinator';\n", 'compact-req-coordinator'],
    ['a concatenated failure stage', "const stage = 'failed-' + 'x';\n", 'failed-'],
    ['a copy of an answer token', "const token = 'tab-recap-compact';\n", 'tab-recap-compact'],
    ['a copy of an event kind', "emit('compact-queued');\n", 'compact-queued'],
];

for (const [what, source, literal] of LEAKS) {
    test(`${what} in src fails the check`, async () => {
        const root = scratchTree('leak.ts', source);
        try {
            const result = await check(root);
            assert.equal(result.status, 1);
            assert.match(result.stderr, /src\/adapters\/leak\.ts:1: ".*" is a protocol name/, literal);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
}

test('a bare stage word is not a protocol name: done and running are ordinary words in src', async () => {
    const root = scratchTree('status.ts', "export const status = ['done', 'running'];\n");
    try {
        assert.deepEqual(await check(root), { status: 0, stderr: '' });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
