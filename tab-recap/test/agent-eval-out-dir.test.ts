import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { must, textOf, type LegacyWriter } from '@stateforge-labs/session-ledger';
import type { RecallWorld } from '../bin/eval-world.ts';
import { recallEvalCommand } from '../bin/recall-eval.ts';
import { reviewEvalCommand } from '../bin/review-eval.ts';
import { checkedOut, repositoryOf, type Places } from '#src/adapters/eval/out-dir.ts';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { answering, worldOver, type Printed } from '#test/fakes/eval-runtime.ts';
import { NO_REPOS } from '#test/support.ts';

const path = (raw: string): FsPath => must(parseFsPath(raw));

interface Box {
    readonly base: string;
    readonly places: Places;
}

function boxOf(): Box {
    const base = mkdtempSync(join(tmpdir(), 'out-dir-'));
    const dirs = { transcripts: join(base, '.claude', 'projects'), state: join(base, 'state'), repository: join(base, 'repo') };
    for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
    mkdirSync(join(dirs.repository, '.git'));
    return { base, places: { transcripts: path(dirs.transcripts), state: path(dirs.state), repository: path(dirs.repository) } };
}

const worldIn = (box: Box, runtime: ReturnType<typeof answering>, printed: Printed): RecallWorld => ({
    ...worldOver(runtime, { home: box.base, state: box.places.state, repository: box.places.repository }, printed),
    writerIn: (): LegacyWriter => { throw new Error('never'); }, enumeratorIn: () => null, repos: NO_REPOS, language: textOf('en'),
});

test('an out folder inside the transcripts, the plugin state or the repository is refused, with the place named', () => {
    const box = boxOf();
    try {
        for (const place of ['transcripts', 'state', 'repository'] as const) {
            const root = box.places[place];
            for (const inside of [root, join(root, 'run'), join(root, 'a', 'b', 'c')]) {
                const checked = checkedOut(path(inside), box.places);
                assert.ok(checked.kind === 'refused', inside);
                assert.equal(checked.place, place);
            }
        }
        assert.equal(existsSync(join(box.places.state, 'run')), false, 'the check creates nothing');
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('a folder beside the three places is allowed, and a sibling with the same prefix is not mistaken for a child', () => {
    const box = boxOf();
    try {
        assert.equal(checkedOut(path(join(box.base, 'cache', 'out')), box.places).kind, 'allowed');
        assert.equal(checkedOut(path(join(box.base, 'projects-other')), box.places).kind, 'allowed');
        assert.equal(checkedOut(path(join(box.base, 'repo2', 'x')), box.places).kind, 'allowed');
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('a symbolic link into a forbidden place does not get an out folder past the check', () => {
    const box = boxOf();
    try {
        symlinkSync(box.places.state, join(box.base, 'innocent'));
        const checked = checkedOut(path(join(box.base, 'innocent', 'run')), box.places);
        assert.equal(checked.kind === 'refused' ? checked.place : null, 'state');
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('the repository of a path is the nearest folder with a .git entry', () => {
    const box = boxOf();
    try {
        mkdirSync(join(box.places.repository, 'tab-recap', 'bin'), { recursive: true });
        assert.equal(repositoryOf(path(join(box.places.repository, 'tab-recap', 'bin'))), box.places.repository);
        assert.equal(repositoryOf(path('/')), null);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('both eval commands stop with exit 2 before any model call when --out is in a forbidden place', async () => {
    const box = boxOf();
    const printed: Printed = { lines: [], logs: [] };
    const runtime = answering({});
    const world = worldIn(box, runtime, printed);
    try {
        for (const place of ['transcripts', 'state', 'repository'] as const) {
            const out = join(box.places[place], 'eval-out');
            assert.equal(await recallEvalCommand(['--out', out, '--root', box.places.transcripts], world), 2);
            assert.equal(await reviewEvalCommand(['--out', out, '--corpus', join(import.meta.dirname, 'fixtures', 'agent-eval', 'review-cases.jsonl')], world), 2);
            assert.match(printed.lines.at(-1) ?? '', new RegExp(`is inside the ${place}`, 'u'));
            assert.equal(existsSync(out), false, `${place}: nothing is created`);
        }
        assert.equal(runtime.asked.length, 0);
        assert.deepEqual(readdirSync(box.places.state), []);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});

test('a missing --out, an unknown option and a bad count are named and exit 2', async () => {
    const box = boxOf();
    const printed: Printed = { lines: [], logs: [] };
    const world = worldIn(box, answering({}), printed);
    try {
        assert.equal(await recallEvalCommand([], world), 2);
        assert.equal(await recallEvalCommand(['--out', join(box.base, 'o'), '--nope'], world), 2);
        assert.equal(await recallEvalCommand(['--out', join(box.base, 'o'), '--cuts', '0'], world), 2);
        assert.equal(await recallEvalCommand(['--out', join(box.base, 'o'), '--subject', 'sonnet:ultra'], world), 2);
        assert.equal(await reviewEvalCommand(['--out', join(box.base, 'o')], world), 2);
        assert.equal(await reviewEvalCommand(['--out', join(box.base, 'o'), '--corpus', 'x', '--efforts', 'extreme'], world), 2);
        assert.equal(existsSync(join(box.base, 'o')), false);
    } finally {
        rmSync(box.base, { recursive: true, force: true });
    }
});
