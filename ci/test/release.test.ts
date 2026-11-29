import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withJsonVersion, withRelease, withUnitRelease } from '../apply-release.ts';
import { bumpOf, bumped, entryOf, latestTag, optionsOf, release, releaseUnit, renderSection, report } from '../next-release.ts';
import type { Get, MergeRequest } from '../next-release.ts';
import { loadUnits, publishedPaths, unitLabelProblems } from '../units.ts';
import type { UnitMode, Units } from '../units.ts';

const mr = (iid: number, title: string, labels: readonly string[], extra: Partial<MergeRequest> = {}): MergeRequest =>
    ({ iid, title, state: 'merged', target_branch: 'main', labels, ...extra });

test('the label decides the bump: breaking → major, added → minor, changed/fixed → patch, internal → none', () => {
    const kinds = (...labels: string[]): ReturnType<typeof bumpOf> => bumpOf([entryOf(mr(1, 't', labels))]);
    assert.equal(kinds('changelog::fixed', 'changelog::breaking'), 'major');
    assert.equal(kinds('changelog::added'), 'minor');
    assert.equal(kinds('changelog::changed'), 'patch');
    assert.equal(kinds('changelog::fixed'), 'patch');
    assert.equal(kinds('changelog::internal'), null);
    assert.equal(bumpOf([entryOf(mr(1, 'a', ['changelog::fixed'])), entryOf(mr(2, 'b', ['changelog::added']))]), 'minor');
    assert.equal(bumpOf([]), null);
});

test('an MR with no kind, two kinds, only breaking or an unknown changelog:: label is refused, naming it', () => {
    for (const labels of [[], ['bug'], ['changelog::added', 'changelog::fixed'], ['changelog::breaking'], ['changelog::added', 'changelog::wat']]) {
        assert.throws(() => entryOf(mr(7, 'Title', labels)), /!7 "Title" needs exactly one of/);
    }
});

test('versions bump the right part and reset the lower ones', () => {
    assert.equal(bumped('1.4.9', 'major'), '2.0.0');
    assert.equal(bumped('1.4.9', 'minor'), '1.5.0');
    assert.equal(bumped('1.4.9', 'patch'), '1.4.10');
    assert.throws(() => bumped('1.4', 'patch'));
});

test('the previous tag is the newest by version, not by name', () => {
    assert.equal(latestTag(['tab-recap-v1.9.0', 'tab-recap-v1.10.0', 'other-v9.0.0', 'tab-recap-v1.2.0-rc1', ''], 'tab-recap'), 'tab-recap-v1.10.0');
    assert.equal(latestTag(['other-v1.0.0'], 'tab-recap'), null);
});

test('the section is deterministic: Breaking first, then Added/Changed/Fixed, internal left out, MR title + (!iid)', () => {
    const entries = [
        entryOf(mr(12, 'Fix the tick', ['changelog::fixed'])),
        entryOf(mr(9, 'Hide the column', ['changelog::added'])),
        entryOf(mr(10, 'Rename the key', ['changelog::changed', 'changelog::breaking'])),
        entryOf(mr(11, 'Refactor the fold', ['changelog::internal'])),
    ];
    assert.equal(renderSection('2.0.0', '2026-10-05', entries), [
        '### [2.0.0] — 2026-10-05', '',
        '#### Breaking', '', '- Rename the key (!10)', '',
        '#### Added', '', '- Hide the column (!9)', '',
        '#### Changed', '', '- Rename the key (!10)', '',
        '#### Fixed', '', '- Fix the tick (!12)',
    ].join('\n'));
});

test('release: MRs found through the commits of previous..to, once each, merged into main only', async () => {
    const mrs: Readonly<Record<string, readonly MergeRequest[]>> = {
        c1: [mr(5, 'Add a thing', ['changelog::added'])],
        c2: [mr(5, 'Add a thing', ['changelog::added']), mr(6, 'Fix it', ['changelog::fixed'])],
        c3: [],
        c4: [mr(8, 'Not merged', ['changelog::added'], { state: 'opened' }), mr(9, 'Other branch', [], { target_branch: 'release' })],
    };
    const get: Get = (path) => {
        if (path.startsWith('/repository/compare?from=tab-recap-v1.0.1&to=abc')) {
            return Promise.resolve({ commits: ['c1', 'c2', 'c3', 'c4'].map((id) => ({ id })) });
        }
        const sha = /commits\/(\w+)\/merge_requests/.exec(path)?.[1] ?? '';
        return Promise.resolve(mrs[sha] ?? []);
    };
    const result = await release(get, 'tab-recap-v1.0.1', 'abc', '2026-10-05', 'tab-recap');
    assert.equal(result.version, '1.1.0');
    assert.equal(result.merged, 2);
    assert.match(result.section ?? '', /- Add a thing \(!5\)\n/);
    assert.match(result.section ?? '', /- Fix it \(!6\)/);
    const none = await release(() => Promise.resolve({ commits: [] }), 'tab-recap-v1.0.1', 'abc', '2026-10-05', 'tab-recap');
    assert.equal(none.version, null);
});

const changelog = [
    '# Changelog', '', '## tab-recap', '', '### [Unreleased]', '', '### [1.0.1] — 2026-10-04', '', '#### Fixed', '', '- x', '',
    '[Unreleased]: https://example.invalid/r/compare/tab-recap-v1.0.1...HEAD',
    '[1.0.1]: https://example.invalid/r/compare/tab-recap-v1.0.0...tab-recap-v1.0.1', '',
].join('\n');

test('apply: the section lands under [Unreleased] and the link references follow', () => {
    const out = withRelease(changelog, 'tab-recap', '1.1.0', '### [1.1.0] — 2026-10-05\n\n#### Added\n\n- y (!1)', 'tab-recap-v1.0.1');
    assert.equal(out, [
        '# Changelog', '', '## tab-recap', '', '### [Unreleased]', '', '### [1.1.0] — 2026-10-05', '', '#### Added', '', '- y (!1)', '',
        '### [1.0.1] — 2026-10-04', '', '#### Fixed', '', '- x', '',
        '[Unreleased]: https://example.invalid/r/compare/tab-recap-v1.1.0...HEAD',
        '[1.1.0]: https://example.invalid/r/compare/tab-recap-v1.0.1...tab-recap-v1.1.0',
        '[1.0.1]: https://example.invalid/r/compare/tab-recap-v1.0.0...tab-recap-v1.0.1', '',
    ].join('\n'));
});

test('apply refuses a hand-written [Unreleased] and a changelog without the plugin', () => {
    assert.throws(() => withRelease(changelog.replace('### [Unreleased]\n', '### [Unreleased]\n\n- by hand\n'), 'tab-recap', '1.1.0', '### s', 'v'), /must be empty/);
    assert.throws(() => withRelease(changelog, 'nothing', '1.1.0', '### s', 'v'), /no '## nothing'/);
});

test('apply keeps npm\'s own layout: a lockfile changes only its two versions', () => {
    const lock = `${JSON.stringify({ name: 'p', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'p', version: '1.0.0' }, 'node_modules/a': { version: '1.0.0' } } }, null, 2)}\n`;
    assert.equal(withJsonVersion(lock, '1.0.0'), lock);
    const next = JSON.parse(withJsonVersion(lock, '2.0.0'));
    assert.equal(next.version, '2.0.0');
    assert.equal(next.packages[''].version, '2.0.0');
    assert.equal(next.packages['node_modules/a'].version, '1.0.0');
});

test('next-release rejects an unknown flag with a non-zero exit and the flag named', () => {
    const script = join(import.meta.dirname, '..', 'next-release.ts');
    const ran = spawnSync(process.execPath, [script, '--previuos', 'tab-recap-v1.0.0'], { encoding: 'utf8' });
    assert.notEqual(ran.status, 0);
    assert.match(ran.stderr, /next-release: 1 .*--previuos/);
});

test('next-release options: --plugin names the plugin, PLUGIN is the fallback, tab-recap the default', () => {
    assert.deepEqual(optionsOf([], {}), { previous: undefined, to: 'main', plugin: 'tab-recap' });
    assert.equal(optionsOf(['--plugin', 'tab-recap'], {}).plugin, 'tab-recap');
    assert.equal(optionsOf(['--plugin', 'demo'], {}).plugin, 'demo');
    assert.equal(optionsOf([], { PLUGIN: 'other' }).plugin, 'other');
    assert.equal(optionsOf(['--plugin', 'demo'], { PLUGIN: 'other' }).plugin, 'demo');
    assert.deepEqual(optionsOf(['--previous', 'demo-v1.0.0', '--to', 'abc', '--plugin', 'demo'], {}), { previous: 'demo-v1.0.0', to: 'abc', plugin: 'demo' });
    assert.throws(() => optionsOf(['--plugin', ''], {}), /--plugin needs the plugin name/);
    assert.throws(() => optionsOf(['--plugin'], {}));
});

const demoGet: Get = (path) => Promise.resolve(path.startsWith('/repository/compare?from=demo-v2.3.4&to=abc') ? { commits: [{ id: 'c1' }] } : [mr(4, 'Fix the demo', ['changelog::fixed'])]);

test('release: the plugin name decides the tag prefix the next version is counted from', async () => {
    const result = await release(demoGet, 'demo-v2.3.4', 'abc', '2026-11-13', 'demo');
    assert.equal(result.previous, 'demo-v2.3.4');
    assert.equal(result.version, '2.3.5');
    assert.equal(result.bump, 'patch');
});

test('release: the range of the foundation baseline gives the next version the baseline recorded', async () => {
    const baseline = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'baselines', 'foundation.json'), 'utf8')) as { nextRelease: { previous: string; to: string; version: string | null; bump: string | null; merged: number } };
    const { previous, to } = baseline.nextRelease;
    const get: Get = (path) => Promise.resolve(path.startsWith(`/repository/compare?from=${previous}&to=${to}`) ? { commits: [{ id: to }] } : [mr(170, 'tab-recap: release 3.0.2', ['land', 'changelog::internal'])]);
    const { plugin } = optionsOf(['--plugin', 'tab-recap', '--previous', previous, '--to', to], {});
    const result = await release(get, previous, to, '2026-11-13', plugin);
    assert.equal(result.version, baseline.nextRelease.version);
    assert.equal(result.bump, baseline.nextRelease.bump);
    assert.equal(result.merged, baseline.nextRelease.merged);
});

const units: Units = {
    core: { dir: 'packages/core', needs: [] },
    dep: { dir: 'packages/dep', needs: ['core'] },
};

const unitGet = (commits: readonly string[], mrs: Readonly<Record<string, readonly MergeRequest[]>>): Get => (path) => {
    if (path.startsWith('/repository/compare?')) {
        return Promise.resolve({ commits: commits.map((id) => ({ id })) });
    }
    return Promise.resolve(mrs[/commits\/(\w+)\/merge_requests/.exec(path)?.[1] ?? ''] ?? []);
};

const unitMode = (touching: readonly string[], versions: Readonly<Record<string, string | null>> = {}, tags: readonly string[] = []): UnitMode => ({
    units,
    log: () => Promise.resolve(new Set(touching)),
    show: (ref, path) => {
        const version = versions[`${ref}:${path}`];
        return Promise.resolve(version === undefined || version === null ? null : JSON.stringify({ version }));
    },
    tagged: (tag) => Promise.resolve(tags.includes(tag)),
});

test('unit mode counts only the merge requests behind commits that touch the unit\'s published paths', async () => {
    const get = unitGet(['c1', 'c2'], { c1: [mr(1, 'Add to core', ['changelog::core::added'])], c2: [mr(2, 'Other work', [])] });
    const result = await releaseUnit(get, { previous: 'core-v1.0.0', to: 'abc', date: '2026-11-28' }, 'core', unitMode(['c1']));
    assert.equal(result.merged, 1);
    assert.equal(result.version, '1.1.0');
    assert.match(result.section ?? '', /- Add to core \(!1\)/);
    assert.doesNotMatch(result.section ?? '', /Other work/);
    const none = await releaseUnit(get, { previous: 'core-v1.0.0', to: 'abc', date: '2026-11-28' }, 'core', unitMode([]));
    assert.equal(none.version, null);
    assert.equal(none.merged, 0);
});

test('unit labels decide the bump, plugin labels are ignored in unit mode, and a missing or wrong unit label is refused', async () => {
    const get = unitGet(['c1'], { c1: [mr(3, 'Fix core', ['changelog::fixed', 'changelog::added', 'changelog::core::fixed', 'changelog::core::breaking'])] });
    const result = await releaseUnit(get, { previous: 'core-v1.2.3', to: 'abc', date: '2026-11-28' }, 'core', unitMode(['c1']));
    assert.equal(result.bump, 'major');
    assert.equal(result.version, '2.0.0');
    const patch = unitGet(['c1'], { c1: [mr(3, 'Fix core', ['changelog::added', 'changelog::core::fixed'])] });
    assert.equal((await releaseUnit(patch, { previous: 'core-v1.2.3', to: 'abc', date: '2026-11-28' }, 'core', unitMode(['c1']))).version, '1.2.4');
    for (const labels of [['changelog::added'], ['changelog::dep::fixed'], ['changelog::core::fixed', 'changelog::core::added'], ['changelog::core::breaking'], ['changelog::core::wat']]) {
        const bad = unitGet(['c1'], { c1: [mr(4, 'Title', labels)] });
        await assert.rejects(releaseUnit(bad, { previous: 'core-v1.2.3', to: 'abc', date: '2026-11-28' }, 'core', unitMode(['c1'])), /!4 "Title" needs exactly one of changelog::core::added/);
    }
});

test('unit labels are ignored in plugin mode', () => {
    const entry = entryOf(mr(5, 'Plugin work', ['changelog::fixed', 'changelog::core::added', 'changelog::dep::breaking']));
    assert.equal(entry.kind, 'fixed');
    assert.equal(entry.breaking, false);
    assert.throws(() => entryOf(mr(5, 'Plugin work', ['changelog::core::added'])), /!5 "Plugin work" needs exactly one of/);
});

const at = (to: string): Record<string, string> => ({ 'dep-v1.0.0:packages/core/package.json': '1.0.0', 'abc:packages/core/package.json': to });

test('a core version change with its tag gives a "Depends on" entry at the core\'s bump level, none without the tag', async () => {
    const none = unitGet(['c1'], {});
    const major = await releaseUnit(none, { previous: 'dep-v1.0.0', to: 'abc', date: '2026-11-28' }, 'dep', unitMode([], at('2.0.0'), ['core-v2.0.0']));
    assert.equal(major.version, '2.0.0');
    assert.match(major.section ?? '', /#### Changed\n\n- Depends on @stateforge-labs\/core 2\.0\.0\n?$/);
    assert.doesNotMatch(major.section ?? '', /\(!/);
    assert.equal((await releaseUnit(none, { previous: 'dep-v1.0.0', to: 'abc', date: '2026-11-28' }, 'dep', unitMode([], at('1.1.0'), ['core-v1.1.0']))).version, '1.1.0');
    assert.equal((await releaseUnit(none, { previous: 'dep-v1.0.0', to: 'abc', date: '2026-11-28' }, 'dep', unitMode([], at('1.0.1'), ['core-v1.0.1']))).version, '1.0.1');
    assert.equal((await releaseUnit(none, { previous: 'dep-v1.0.0', to: 'abc', date: '2026-11-28' }, 'dep', unitMode([], at('1.1.0'), []))).version, null);
    assert.equal((await releaseUnit(none, { previous: 'dep-v1.0.0', to: 'abc', date: '2026-11-28' }, 'dep', unitMode([], at('1.0.0'), ['core-v1.0.0']))).version, null);
    const own = unitGet(['c1'], { c1: [mr(6, 'Add to dep', ['changelog::dep::added'])] });
    const both = await releaseUnit(own, { previous: 'dep-v1.0.0', to: 'abc', date: '2026-11-28' }, 'dep', unitMode(['c1'], at('1.0.1'), ['core-v1.0.1']));
    assert.equal(both.version, '1.1.0');
    assert.equal(both.merged, 2);
});

test('a unit with no tag reports first, a plugin with no tag is still an error, and units.json names the three published units', async () => {
    const mode = unitMode([]);
    const first = await report({ previous: undefined, to: 'main', plugin: 'core' }, [], () => Promise.reject(new Error('no call')), mode, '2026-11-28');
    assert.deepEqual(first, { version: null, first: true });
    await assert.rejects(report({ previous: undefined, to: 'main', plugin: 'demo' }, [], () => Promise.reject(new Error('no call')), mode, '2026-11-28'), /no demo-v\* tag to start from/);
    const real = loadUnits();
    assert.deepEqual(Object.keys(real), ['session-ledger', 'session-ledger-sqlite', 'recap-view']);
    assert.deepEqual(real['recap-view'], { dir: 'packages/recap-view', needs: ['session-ledger'] });
});

test('a null-iid entry renders with no (!...)', () => {
    const section = renderSection('1.0.1', '2026-11-28', [{ iid: null, title: 'Depends on x 1.0.1', kind: 'changed', breaking: false }]);
    assert.equal(section, '### [1.0.1] — 2026-11-28\n\n#### Changed\n\n- Depends on x 1.0.1');
});

test('unit labels: a known unit and kind, one kind per unit, and a kind for every unit whose published files changed', () => {
    const real = loadUnits();
    assert.deepEqual(publishedPaths(real['session-ledger'] ?? { dir: '', needs: [] }), ['packages/session-ledger/src', 'packages/session-ledger/package.json', 'packages/session-ledger/README.md', 'packages/session-ledger/LICENSE']);
    assert.deepEqual(unitLabelProblems(['changelog::fixed'], real, ['tab-recap/src/a.ts', 'packages/session-ledger/test/a.test.ts', 'packages/session-ledger-sqlite-x/src/a.ts']), []);
    assert.deepEqual(unitLabelProblems(['changelog::session-ledger::fixed', 'changelog::session-ledger::breaking'], real, ['packages/session-ledger/src/a.ts']), []);
    assert.match(unitLabelProblems([], real, ['packages/recap-view/README.md'])[0] ?? '', /^recap-view: .*packages\/recap-view\/src.*needs one of changelog::recap-view::added/);
    assert.match(unitLabelProblems(['changelog::nope::fixed'], real, [])[0] ?? '', /not a unit/);
    assert.match(unitLabelProblems(['changelog::recap-view::wat'], real, [])[0] ?? '', /not a kind/);
    assert.match(unitLabelProblems(['changelog::recap-view::fixed', 'changelog::recap-view::added'], real, [])[0] ?? '', /one kind only/);
    assert.match(unitLabelProblems(['changelog::recap-view::breaking'], real, [])[0] ?? '', /breaking needs one of/);
    assert.equal(unitLabelProblems(['changelog::recap-view::fixed'], real, ['packages/session-ledger/src/a.ts']).length, 1);
});

test('apply: a unit with no section gets one at the end of the file on its first release, with the base of the first [Unreleased] link', () => {
    const section = '### [0.1.0] — 2026-11-13\n\n#### Added\n\n- a thing (!5)';
    const github = changelog.replaceAll('https://example.invalid/r', 'https://github.com/crisap94/herdr-plugins');
    const first = withUnitRelease(github, 'core', '0.1.0', section, '');
    assert.equal(first, `${github}\n${[
        '## core', '', '### [Unreleased]', '', '### [0.1.0] — 2026-11-13', '', '#### Added', '', '- a thing (!5)', '',
        '[Unreleased]: https://github.com/crisap94/herdr-plugins/compare/core-v0.1.0...HEAD',
        '[0.1.0]: https://github.com/crisap94/herdr-plugins/releases/tag/core-v0.1.0', '',
    ].join('\n')}`);
    assert.equal(withUnitRelease(github, 'tab-recap', '1.1.0', '### [1.1.0] — 2026-10-05\n\n- y', 'tab-recap-v1.0.1'), withRelease(github, 'tab-recap', '1.1.0', '### [1.1.0] — 2026-10-05\n\n- y', 'tab-recap-v1.0.1'));
    assert.throws(() => withUnitRelease('# Changelog\n', 'core', '0.1.0', section, ''), /no \[Unreleased\] compare link/);
    const second = withUnitRelease(first, 'core', '0.1.1', '### [0.1.1] — 2026-11-14\n\n#### Fixed\n\n- b (!6)', 'core-v0.1.0');
    assert.match(second, /\n## core\n\n### \[Unreleased\]\n\n### \[0\.1\.1\] — 2026-11-14\n\n#### Fixed\n\n- b \(!6\)\n\n### \[0\.1\.0\] — 2026-11-13\n/);
    assert.match(second, /^\[Unreleased\]: https:\/\/github\.com\/crisap94\/herdr-plugins\/compare\/core-v0\.1\.1\.\.\.HEAD\n\[0\.1\.1\]: .*\/compare\/core-v0\.1\.0\.\.\.core-v0\.1\.1\n\[0\.1\.0\]: .*\/releases\/tag\/core-v0\.1\.0$/m);
});

test('apply on a unit edits its package.json and its own section of the root CHANGELOG, and no manifest', () => {
    const root = mkdtempSync(join(tmpdir(), 'apply-unit-'));
    try {
        mkdirSync(join(root, 'packages', 'core'), { recursive: true });
        writeFileSync(join(root, 'packages', 'core', 'package.json'), `${JSON.stringify({ name: '@x/core', version: '0.1.0' }, null, 2)}\n`);
        writeFileSync(join(root, 'CHANGELOG.md'), changelog.replace('## tab-recap', '## core'));
        writeFileSync(join(root, 'section.md'), '### [0.2.0] — 2026-11-13\n\n#### Added\n\n- a thing (!5)\n');
        const script = join(import.meta.dirname, '..', 'apply-release.ts');
        writeFileSync(join(root, 'units.json'), JSON.stringify({ core: { dir: 'packages/core', needs: [] } }));
        const run = (dir: string): ReturnType<typeof spawnSync<string>> => spawnSync(process.execPath, [script, dir, '0.2.0', join(root, 'section.md'), 'core-v0.1.0'], { cwd: root, encoding: 'utf8', env: { ...process.env, UNITS_JSON: join(root, 'units.json') } });
        mkdirSync(join(root, 'packages', 'stray'), { recursive: true });
        writeFileSync(join(root, 'packages', 'stray', 'package.json'), '{"name":"@x/stray","version":"0.1.0"}\n');
        const refused = run('packages/stray');
        assert.equal(refused.status, 3);
        assert.match(refused.stderr, /stray is not a unit in units\.json/);
        assert.equal(JSON.parse(readFileSync(join(root, 'packages', 'stray', 'package.json'), 'utf8')).version, '0.1.0');
        const ran = run('packages/core');
        assert.equal(ran.status, 0, ran.stderr);
        assert.equal(JSON.parse(readFileSync(join(root, 'packages', 'core', 'package.json'), 'utf8')).version, '0.2.0');
        const written = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
        assert.match(written, /### \[0\.2\.0\] — 2026-11-13/);
        assert.match(written, /^\[Unreleased\]: .*\/compare\/core-v0\.2\.0\.\.\.HEAD$/m);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
