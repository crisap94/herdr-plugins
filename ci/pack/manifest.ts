import { Refused } from './errors.ts';

export type Mode = { readonly kind: 'dry' } | { readonly kind: 'publish'; readonly tag: string };
export type Json = Record<string, unknown>;
export type Sibling = { readonly version: string };

const SCOPE = '@stateforge-labs/';
const UNRELEASED = '0.0.0';
const FIRST = '0.1.0';
const DROPPED = new Set(['private', 'scripts', 'devDependencies', 'imports', 'exports', 'types', 'files']);
const DEPENDENCY_FIELDS: readonly string[] = ['dependencies', 'peerDependencies', 'optionalDependencies'];

export function idOf(name: string): string {
    return name.startsWith(SCOPE) ? name.slice(SCOPE.length) : name;
}

function publishedKey(key: string): boolean {
    return !(key === './testkit' || key.startsWith('./testkit/') || key.startsWith('./unstable/'));
}

function stagedTarget(key: string, target: unknown): Json {
    const match = typeof target === 'string' ? /^\.\/src\/(.+)\.ts$/u.exec(target) : null;
    if (match === null) {
        throw new Refused(`export ${key} does not point at ./src/<module>.ts`);
    }
    return { types: `./dist/${match[1] as string}.d.ts`, import: `./dist/${match[1] as string}.js` };
}

export function stagedExports(exported: unknown): Json {
    if (typeof exported !== 'object' || exported === null) {
        throw new Refused('the manifest has no exports object');
    }
    const staged: Json = {};
    for (const [key, target] of Object.entries(exported).filter(([name]) => publishedKey(name))) {
        staged[key] = stagedTarget(key, target);
    }
    if (!('.' in staged)) {
        throw new Refused('the manifest publishes no "." export');
    }
    return staged;
}

export function stagedVersion(id: string, version: string, mode: Mode): string {
    if (mode.kind === 'dry') {
        return version === UNRELEASED ? FIRST : version;
    }
    if (version === UNRELEASED) {
        throw new Refused(`${id} is still ${UNRELEASED}: --publish needs a released version`);
    }
    if (mode.tag !== `${id}-v${version}`) {
        throw new Refused(`the tag ${mode.tag} does not match ${id} at ${version}`);
    }
    return version;
}

function siblingRange(name: string, found: Sibling, mode: Mode, tagExists: (tag: string) => boolean): string {
    const tag = `${idOf(name)}-v${found.version}`;
    if (mode.kind === 'publish' && found.version === UNRELEASED) {
        throw new Refused(`the dependency ${name} is still ${UNRELEASED}: --publish needs a released version`);
    }
    if (mode.kind === 'publish' && !tagExists(tag)) {
        throw new Refused(`the dependency ${name}@${found.version} has no tag ${tag}`);
    }
    return `^${found.version === UNRELEASED ? FIRST : found.version}`;
}

export function stagedDependencies(
    dependencies: unknown,
    mode: Mode,
    sibling: (name: string) => Sibling | undefined,
    tagExists: (tag: string) => boolean,
): Json | undefined {
    if (typeof dependencies !== 'object' || dependencies === null) {
        return undefined;
    }
    const staged: Json = {};
    for (const [name, range] of Object.entries(dependencies)) {
        if (typeof range !== 'string' || !range.startsWith('workspace:')) {
            staged[name] = range;
            continue;
        }
        const found = sibling(name);
        if (found === undefined) {
            throw new Refused(`${name} is a workspace dependency with no package in this workspace`);
        }
        staged[name] = siblingRange(name, found, mode, tagExists);
    }
    return staged;
}

export function stagedManifest(
    workspace: Json,
    mode: Mode,
    sibling: (name: string) => Sibling | undefined,
    tagExists: (tag: string) => boolean,
): Json {
    const exported = stagedExports(workspace['exports']);
    const staged: Json = Object.fromEntries(Object.entries(workspace).filter(([key]) => !DROPPED.has(key)));
    staged['version'] = stagedVersion(idOf(String(workspace['name'])), String(workspace['version']), mode);
    staged['types'] = (exported['.'] as { types: string }).types;
    staged['exports'] = exported;
    staged['files'] = ['dist', 'README.md', 'LICENSE'];
    for (const field of DEPENDENCY_FIELDS) {
        const next = stagedDependencies(workspace[field], mode, sibling, tagExists);
        if (next !== undefined) {
            staged[field] = next;
        }
    }
    return staged;
}
