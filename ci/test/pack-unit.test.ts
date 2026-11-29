import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { optionsOf } from '../pack-unit.ts';
import { NotCovered, Refused } from '../pack/errors.ts';
import { stagedManifest } from '../pack/manifest.ts';
import type { Mode, Sibling } from '../pack/manifest.ts';
import { declarationImports, leftovers, rewriteSrcImports, strays } from '../pack/source.ts';
import { pack } from '../pack/stage.ts';
import type { Options } from '../pack/stage.ts';

const REPO = resolve(import.meta.dirname, '..', '..');
const TSC = join(REPO, 'node_modules', '.bin', 'tsc');
const SCRATCH = mkdtempSync(join(tmpdir(), 'pack-unit-'));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));

const DRY: Mode = { kind: 'dry' };
const none = (): undefined => undefined;
const siblingAt = (version: string) => (name: string): Sibling | undefined =>
    name === '@stateforge-labs/demo-core' ? { version } : undefined;
const publish = (tag: string): Mode => ({ kind: 'publish', tag });
const list = (tarball: string): string[] => spawnSync('tar', ['tzf', tarball], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const read = (tarball: string, file: string): string => spawnSync('tar', ['xzOf', tarball, `package/${file}`], { encoding: 'utf8' }).stdout;
const tagged = (...tags: string[]) => (tag: string): boolean => tags.includes(tag);

const workspace = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    name: '@stateforge-labs/demo-core',
    version: '0.0.0',
    private: true,
    type: 'module',
    license: 'MIT',
    exports: {
        '.': './src/index.ts',
        './extra': './src/extra/index.ts',
        './testkit': './testkit/index.ts',
        './unstable/*': './src/*',
    },
    imports: { '#src/*': './src/*' },
    scripts: { test: 'x' },
    devDependencies: { typescript: '6.0.3' },
    dependencies: { 'left-pad': '1.0.0' },
    ...extra,
});

const demo = (core: string): Record<string, unknown> =>
    workspace({
        name: '@stateforge-labs/demo-lib',
        version: core,
        dependencies: { '@stateforge-labs/demo-core': 'workspace:*', 'left-pad': '1.0.0' },
    });

test('the staged manifest keeps testkit and unstable out and drops private, scripts, devDependencies and imports', () => {
    const staged = stagedManifest(workspace(), DRY, none, tagged());
    for (const field of ['private', 'scripts', 'devDependencies', 'imports']) {
        assert.equal(field in staged, false, field);
    }
    assert.deepEqual(Object.keys(staged['exports'] as object), ['.', './extra']);
    assert.deepEqual((staged['exports'] as Record<string, unknown>)['./extra'], {
        types: './dist/extra/index.d.ts',
        import: './dist/extra/index.js',
    });
    assert.equal(staged['types'], './dist/index.d.ts');
    assert.deepEqual(staged['files'], ['dist', 'README.md', 'LICENSE']);
    assert.deepEqual(staged['dependencies'], { 'left-pad': '1.0.0' });
});

test('workspace:* becomes the caret of the sibling version, and 0.0.0 stages as 0.1.0 in a dry run', () => {
    assert.deepEqual(stagedManifest(demo('0.0.0'), DRY, siblingAt('0.0.0'), tagged())['dependencies'], {
        '@stateforge-labs/demo-core': '^0.1.0',
        'left-pad': '1.0.0',
    });
    const released = stagedManifest(demo('0.0.0'), DRY, siblingAt('0.3.2'), tagged());
    assert.equal((released['dependencies'] as Record<string, string>)['@stateforge-labs/demo-core'], '^0.3.2');
    assert.equal(released['version'], '0.1.0');
    assert.equal(stagedManifest(demo('0.3.0'), DRY, siblingAt('0.3.2'), tagged())['version'], '0.3.0');
});

test('publish mode refuses 0.0.0, a tag that disagrees, a sibling with no tag and a workspace dependency with no package', () => {
    assert.throws(() => stagedManifest(workspace(), publish('demo-core-v0.0.0'), none, tagged()), Refused);
    assert.throws(() => stagedManifest(workspace({ version: '0.2.0' }), publish('demo-core-v0.3.0'), none, tagged()), /does not match/);
    assert.throws(() => stagedManifest(demo('0.2.0'), publish('demo-lib-v0.2.0'), siblingAt('0.2.0'), tagged()), /no tag demo-core-v0.2.0/);
    assert.throws(() => stagedManifest(demo('0.2.0'), publish('demo-lib-v0.2.0'), siblingAt('0.0.0'), tagged()), /still 0.0.0/);
    assert.throws(() => stagedManifest(demo('0.2.0'), publish('demo-lib-v0.2.0'), none, tagged()), /no package in this workspace/);
    const ok = stagedManifest(demo('0.2.0'), publish('demo-lib-v0.2.0'), siblingAt('0.2.0'), tagged('demo-core-v0.2.0'));
    assert.equal(ok['version'], '0.2.0');
    assert.equal((ok['dependencies'] as Record<string, string>)['@stateforge-labs/demo-core'], '^0.2.0');
});

test('an export that is not a ./src module, or a manifest with no "." export, is refused', () => {
    assert.throws(() => stagedManifest(workspace({ exports: { '.': './lib/a.js' } }), DRY, none, tagged()), Refused);
    assert.throws(() => stagedManifest(workspace({ exports: { './only': './src/a.ts' } }), DRY, none, tagged()), /no "\." export/);
});

test('#src specifiers become relative paths, and what cannot be published is found', () => {
    const src = join(SCRATCH, 'rw', 'src');
    const text = [
        "import { a } from '#src/lib/a.ts';",
        "export * from '#src/b.ts';",
        "const c = await import('#src/lib/c.ts');",
        "import './local.ts';",
        "import 'node:fs';",
    ].join('\n');
    const out = rewriteSrcImports(text, join(src, 'deep', 'file.ts'), src);
    assert.equal(
        out,
        [
            "import { a } from '../lib/a.ts';",
            "export * from '../b.ts';",
            "const c = await import('../lib/c.ts');",
            "import './local.ts';",
            "import 'node:fs';",
        ].join('\n'),
    );
    assert.equal(rewriteSrcImports("import '#src/b.ts';", join(src, 'x.ts'), src), "import './b.ts';");
    assert.deepEqual(leftovers(out), []);
    assert.deepEqual(leftovers("import { t } from '#test/x.ts';\nimport { k } from '../testkit/index.ts';\nimport { z } from '@scope/p/testkit';"), [
        '#test/x.ts',
        '../testkit/index.ts',
        '@scope/p/testkit',
    ]);
});

test('declaration imports lose their .ts extension for .js, and .d.ts and bare specifiers stay', () => {
    assert.equal(
        declarationImports("export * from './a.ts';\nimport type { T } from './b.d.ts';\nexport type X = import('./c/d.ts').X;\nimport 'pkg/e.ts';"),
        "export * from './a.js';\nimport type { T } from './b.d.ts';\nexport type X = import('./c/d.js').X;\nimport 'pkg/e.ts';",
    );
});

test('the tarball may hold only dist, package.json, README.md and LICENSE', () => {
    assert.deepEqual(strays(['dist/a.js', 'dist/x/a.d.ts', 'package.json', 'README.md', 'LICENSE']), []);
    assert.deepEqual(strays(['dist/a.js', 'test/a.test.ts', 'src/a.ts', 'testkit/index.ts', 'README.md.bak']), [
        'test/a.test.ts',
        'src/a.ts',
        'testkit/index.ts',
        'README.md.bak',
    ]);
});

function fixture(name: string, mutate: (root: string) => void = () => undefined): Options {
    const root = join(SCRATCH, name);
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    symlinkSync(join(REPO, 'node_modules', '@types'), join(root, 'node_modules', '@types'));
    const unit = (dir: string, manifest: Record<string, unknown>, files: Record<string, string>): void => {
        for (const [path, body] of Object.entries({ ...files, 'package.json': JSON.stringify(manifest), 'README.md': '# x\n', LICENSE: 'MIT\n' })) {
            mkdirSync(join(root, 'packages', dir, path, '..'), { recursive: true });
            writeFileSync(join(root, 'packages', dir, path), body);
        }
        writeFileSync(join(root, 'packages', dir, 'tsconfig.json'), readFileSync(join(REPO, 'packages', 'session-ledger', 'tsconfig.json')));
    };
    unit('demo-core', workspace({ version: '0.0.0' }), {
        'src/index.ts': "export { make } from '#src/extra/make.ts';\nexport type { Thing } from '#src/extra/make.ts';\n",
        'src/extra/index.ts': "export { make } from '#src/extra/make.ts';\n",
        'src/extra/make.ts': 'export type Thing = { readonly id: string };\nexport const make = (id: string): Thing => ({ id });\n',
        'testkit/index.ts': "export { make } from '#src/extra/make.ts';\n",
        'test/a.test.ts': 'export {};\n',
    });
    unit('demo-lib', demo('0.0.0'), {
        'src/extra/index.ts': 'export {};\n',
        'src/index.ts': "import { make } from '@stateforge-labs/demo-core';\nexport const made = make('a');\n",
    });
    mutate(root);
    return { root, out: join(root, 'out'), mode: DRY, tsc: TSC, tagExists: tagged() };
}

test('a fixture unit packs into dist .js and .d.ts with no #src, and the dependent builds against the staged core', { timeout: 300_000 }, () => {
    const options = fixture('good');
    const core = pack(options, 'packages/demo-core');
    const lib = pack(options, 'packages/demo-lib');
    assert.deepEqual(list(core).filter((file) => !file.endsWith('/')).toSorted(), [
        'package/LICENSE',
        'package/README.md',
        'package/dist/extra/index.d.ts',
        'package/dist/extra/index.js',
        'package/dist/extra/make.d.ts',
        'package/dist/extra/make.js',
        'package/dist/index.d.ts',
        'package/dist/index.js',
        'package/package.json',
    ]);
    assert.match(read(core, 'dist/index.js'), /from "\.\/extra\/make\.js"/u);
    assert.match(read(core, 'dist/index.d.ts'), /from '\.\/extra\/make\.js'/u);
    assert.equal(/#src|\.ts['"]/u.test(read(core, 'dist/index.js') + read(core, 'dist/index.d.ts')), false);
    assert.equal(JSON.parse(read(lib, 'package.json')).dependencies['@stateforge-labs/demo-core'], '^0.1.0');
    assert.match(read(lib, 'dist/index.d.ts'), /Thing/u);
});

test('a leftover testkit import in src, or an export with no module behind it, is refused', { timeout: 300_000 }, () => {
    const leaks = fixture('leak', (root) => {
        writeFileSync(join(root, 'packages', 'demo-core', 'src', 'extra', 'make.ts'), "export { make } from '../../testkit/index.ts';\n");
    });
    assert.throws(() => pack(leaks, 'packages/demo-core'), /cannot be published/u);
    const missing = fixture('missing', (root) => {
        const path = join(root, 'packages', 'demo-core', 'package.json');
        const json = JSON.parse(readFileSync(path, 'utf8')) as { exports: Record<string, string> };
        json.exports['./gone'] = './src/gone.ts';
        writeFileSync(path, JSON.stringify(json));
    });
    assert.throws(() => pack(missing, 'packages/demo-core'), /gone|not in dist|tsc refused/u);
});

test('a type error in src is refused with the compiler output, and a folder with no src is NOT COVERED', { timeout: 300_000 }, () => {
    const broken = fixture('broken', (root) => {
        writeFileSync(join(root, 'packages', 'demo-core', 'src', 'extra', 'make.ts'), "export const make: number = 'a';\n");
    });
    assert.throws(() => pack(broken, 'packages/demo-core'), /tsc refused/u);
    const empty = fixture('nosrc', (root) => {
        rmSync(join(root, 'packages', 'demo-core', 'src'), { recursive: true });
    });
    assert.throws(() => pack(empty, 'packages/demo-core'), NotCovered);
});

test('the command line wants a unit, an output folder and exactly one of --dry-run and --publish, and a tsc', () => {
    assert.throws(() => optionsOf(['packages/x'], REPO), NotCovered);
    assert.throws(() => optionsOf(['packages/x', '--out', 'o'], REPO), NotCovered);
    assert.throws(() => optionsOf(['packages/x', '--out', 'o', '--dry-run', '--publish', 't'], REPO), NotCovered);
    assert.throws(() => optionsOf(['packages/x', '--out', 'o', '--dry-run'], SCRATCH), /no tsc/u);
    assert.deepEqual(optionsOf(['packages/x', '--out', 'o', '--publish', 'x-v1.0.0'], REPO).options.mode, { kind: 'publish', tag: 'x-v1.0.0' });
});
