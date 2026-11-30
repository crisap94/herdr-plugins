import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execsPerTestFile, summary } from '../audit-exec-summary.ts';

const BUN = '100 execve("/usr/local/bin/bun", ["bun", "test", "./test/a.test.ts"], 0x7ffd /* 30 vars */) = 0';
const SCANNER_TRACE = [
    BUN,
    '101 execve("/usr/local/sbin/git", ["git", "rev-parse"], 0x7ffd /* 30 vars */) = -1 ENOENT (No such file or directory)',
    '101 execve("/usr/bin/git", ["git", "rev-parse"], 0x7ffd /* 30 vars */ <unfinished ...>',
    '101 <... execve resumed>) = 0',
    '102 execve("/usr/bin/git", ["git", "log"], 0x7ffd /* 30 vars */) = 0',
].join('\n');
const QUIET_TRACE = [BUN, '103 execve("/usr/bin/xmllint", ["xmllint", "-"], 0x7ffd /* 30 vars */) = 0'].join('\n');

const TRACES = new Map([
    ['tab-recap/test/db/scans-every-test-file.test.ts', SCANNER_TRACE],
    ['tab-recap/test/b.test.ts', QUIET_TRACE],
]);

test('each test file is charged only the execs of its own trace, even when it reads other test files', () => {
    assert.deepEqual(
        [...execsPerTestFile(TRACES)].map(([file, programs]) => [file, Object.fromEntries(programs)]),
        [
            ['tab-recap/test/db/scans-every-test-file.test.ts', { bun: 1, git: 2 }],
            ['tab-recap/test/b.test.ts', { bun: 1, xmllint: 1 }],
        ],
    );
});

test('the summary puts the busiest test file first and states the total', () => {
    const lines = summary(execsPerTestFile(TRACES)).split('\n');
    assert.equal(lines[0], '5 execve over 2 test files (each test file traced in its own bun test run)');
    assert.equal(lines[1], '     3  tab-recap/test/db/scans-every-test-file.test.ts  gitx2 bunx1');
});
