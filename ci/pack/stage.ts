import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { NotCovered, Refused } from './errors.ts';
import { idOf, stagedManifest } from './manifest.ts';
import type { Json, Mode, Sibling } from './manifest.ts';
import { buildConfig, declarationImports, leftovers, rewriteSrcImports, strays } from './source.ts';

export type Options = {
    readonly root: string;
    readonly out: string;
    readonly mode: Mode;
    readonly tsc: string;
    readonly tagExists: (tag: string) => boolean;
};

type Found = { readonly dir: string; readonly manifest: Json };

const readJson = (path: string): Json => JSON.parse(readFileSync(path, 'utf8')) as Json;

function walk(dir: string): readonly string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
    );
}

function rewriteIn(files: readonly string[], rewrite: (text: string, file: string) => string): void {
    for (const file of files) {
        const text = readFileSync(file, 'utf8');
        const next = rewrite(text, file);
        if (next !== text) {
            writeFileSync(file, next);
        }
    }
}

function workspaceSiblings(root: string): ReadonlyMap<string, Found> {
    const found = new Map<string, Found>();
    const packages = join(root, 'packages');
    const entries = existsSync(packages) ? readdirSync(packages, { withFileTypes: true }) : [];
    for (const entry of entries.filter((item) => item.isDirectory() && existsSync(join(packages, item.name, 'package.json')))) {
        const manifest = readJson(join(packages, entry.name, 'package.json'));
        found.set(String(manifest['name']), { dir: join('packages', entry.name), manifest });
    }
    return found;
}

function linkModules(root: string, dir: string, stage: string, siblings: readonly string[]): void {
    const modules = join(stage, 'node_modules');
    mkdirSync(modules, { recursive: true });
    for (const source of [join(root, dir, 'node_modules'), join(root, 'node_modules')].filter((path) => existsSync(path))) {
        for (const entry of readdirSync(source).filter((name) => name !== '.bin' && name !== '@stateforge-labs')) {
            if (!existsSync(join(modules, entry))) {
                symlinkSync(resolve(source, entry), join(modules, entry));
            }
        }
    }
    mkdirSync(join(modules, '@stateforge-labs'), { recursive: true });
    for (const name of siblings) {
        symlinkSync(resolve(stage, '..', idOf(name)), join(modules, '@stateforge-labs', idOf(name)));
    }
}

function copySources(source: string, stage: string): boolean {
    cpSync(join(source, 'src'), join(stage, 'src'), { recursive: true });
    cpSync(join(source, 'tsconfig.json'), join(stage, 'tsconfig.json'));
    const hasTypes = existsSync(join(source, 'types'));
    if (hasTypes) {
        cpSync(join(source, 'types'), join(stage, 'types'), { recursive: true });
    }
    for (const keep of ['README.md', 'LICENSE']) {
        if (!existsSync(join(source, keep))) {
            throw new Refused(`${source} has no ${keep}`);
        }
        cpSync(join(source, keep), join(stage, keep));
    }
    return hasTypes;
}

function rewriteSources(stage: string): void {
    const srcRoot = join(stage, 'src');
    rewriteIn(
        walk(srcRoot).filter((path) => path.endsWith('.ts')),
        (text, file) => {
            const rewritten = rewriteSrcImports(text, file, srcRoot);
            const left = leftovers(rewritten);
            if (left.length > 0) {
                throw new Refused(`${relative(srcRoot, file)} imports ${left.join(', ')}, which cannot be published`);
            }
            return rewritten;
        },
    );
}

function compile(options: Options, stage: string, manifest: Json, dir: string): void {
    const compiled = spawnSync(options.tsc, ['-p', 'tsconfig.build.json'], { cwd: stage, encoding: 'utf8' });
    if (compiled.error !== undefined) {
        throw new NotCovered(`cannot run ${options.tsc}: ${compiled.error.message}`);
    }
    if (compiled.status !== 0) {
        throw new Refused(`tsc refused ${dir}:\n${compiled.stdout}${compiled.stderr}`);
    }
    rewriteIn(
        walk(join(stage, 'dist')).filter((path) => path.endsWith('.d.ts')),
        declarationImports,
    );
    const targets = Object.values(manifest['exports'] as Record<string, Record<string, string>>).flatMap((entry) => Object.values(entry));
    const missing = targets.find((target) => !existsSync(join(stage, target)));
    if (missing !== undefined) {
        throw new Refused(`the export target ${missing} is not in dist`);
    }
}

function versionOf(siblings: ReadonlyMap<string, Found>): (name: string) => Sibling | undefined {
    return (name) => {
        const found = siblings.get(name);
        return found === undefined ? undefined : { version: String(found.manifest['version']) };
    };
}

function stageDependencies(options: Options, workspace: Json, siblings: ReadonlyMap<string, Found>, built: Map<string, string>): readonly string[] {
    const wanted = Object.entries((workspace['dependencies'] ?? {}) as Record<string, string>)
        .filter(([, range]) => range.startsWith('workspace:'))
        .map(([dependency]) => dependency);
    for (const dependency of wanted) {
        const found = siblings.get(dependency);
        if (found === undefined) {
            throw new Refused(`${dependency} is a workspace dependency with no package in this workspace`);
        }
        stageUnit({ ...options, mode: { kind: 'dry' } }, found.dir, built);
    }
    return wanted;
}

export function stageUnit(options: Options, dir: string, built: Map<string, string>): string {
    const source = join(options.root, dir);
    const workspace = readJson(join(source, 'package.json'));
    const name = String(workspace['name']);
    const done = built.get(name);
    if (done !== undefined) {
        return done;
    }
    if (!existsSync(join(source, 'src'))) {
        throw new NotCovered(`${dir} has no src: not a unit`);
    }
    const siblings = workspaceSiblings(options.root);
    const wanted = stageDependencies(options, workspace, siblings, built);
    const stage = join(resolve(options.out), '.stage', idOf(name));
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(stage, { recursive: true });
    const hasTypes = copySources(source, stage);
    rewriteSources(stage);
    writeFileSync(join(stage, 'tsconfig.build.json'), `${JSON.stringify(buildConfig(hasTypes), null, 2)}\n`);
    linkModules(options.root, dir, stage, wanted);
    const manifest = stagedManifest(workspace, options.mode, versionOf(siblings), options.tagExists);
    writeFileSync(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    compile(options, stage, manifest, dir);
    built.set(name, stage);
    return stage;
}

export function packedFiles(stage: string, out: string): { readonly tarball: string; readonly files: readonly string[] } {
    const packed = spawnSync(process.execPath, ['pm', 'pack', '--quiet', '--ignore-scripts', '--destination', resolve(out)], { cwd: stage, encoding: 'utf8' });
    if (packed.error !== undefined) {
        throw new NotCovered(`cannot run bun: ${packed.error.message}`);
    }
    if (packed.status !== 0) {
        throw new Refused(`bun pm pack refused ${stage}:\n${packed.stderr}`);
    }
    const name = packed.stdout.trim().split('\n').at(-1)?.replace(/^.*\//u, '');
    if (name === undefined || name === '') {
        throw new Refused('bun pm pack reported nothing');
    }
    const tarball = join(resolve(out), name);
    const listed = spawnSync('tar', ['-tzf', tarball], { encoding: 'utf8' });
    if (listed.error !== undefined) {
        throw new NotCovered(`cannot run tar: ${listed.error.message}`);
    }
    if (listed.status !== 0) {
        throw new Refused(`cannot list ${tarball}:\n${listed.stderr}`);
    }
    const files = listed.stdout.split('\n').filter((entry) => entry !== '' && !entry.endsWith('/')).map((entry) => entry.replace(/^package\//u, ''));
    return { tarball, files };
}

export function pack(options: Options, dir: string): string {
    mkdirSync(options.out, { recursive: true });
    const stage = stageUnit(options, dir, new Map());
    const { tarball, files } = packedFiles(stage, options.out);
    const stray = strays(files);
    if (stray.length > 0) {
        rmSync(tarball, { force: true });
        throw new Refused(`the tarball holds files that are not dist, package.json, README.md or LICENSE: ${stray.join(', ')}`);
    }
    rmSync(join(options.out, '.stage'), { recursive: true, force: true });
    return tarball;
}
