import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../gates/bin/check-domain-types.ts';
import { captured, type Captured } from '#test/support/captured.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROBES = join(ROOT, 'gates', 'probes', 'domain-types');

const run = (args: readonly string[]): Promise<Captured> => captured(() => main(args));

const probe = (name: string): readonly string[] => ['--project', join(PROBES, name, 'tsconfig.json')];

test('--json prints each finding with a closed category, sorted by file and line', async () => {
    const result = await run([...probe('bad-array'), '--json']);
    assert.equal(result.status, 1);
    const parsed: { readonly findings: readonly { readonly category: string; readonly file: string; readonly line: number }[] } = JSON.parse(result.stdout);
    assert.deepEqual(
        parsed.findings.map((finding) => finding.category),
        ['container', 'return'],
    );
    assert.ok(parsed.findings.every((finding) => finding.file === 'src/domain/value.ts' && finding.line === 1));
});

test('an assertion other than as const is counted as the assertion category', async () => {
    const result = await run([...probe('bad-assertion'), '--json']);
    const parsed: { readonly findings: readonly { readonly category: string; readonly reason: string }[] } = JSON.parse(result.stdout);
    assert.ok(parsed.findings.some((finding) => finding.category === 'assertion' && finding.reason === "as 'a'"));
});

test('a project that does not exist is a could-not-look result, exit 3, never a pass', async () => {
    const result = await run(['--project', join(PROBES, 'no-such-probe', 'tsconfig.json')]);
    assert.equal(result.status, 3);
    assert.match(result.stdout + result.stderr, /NOT COVERED/);
});

test('--project with no path is a could-not-look result, exit 3', async () => {
    const result = await run(['--project']);
    assert.equal(result.status, 3);
});
