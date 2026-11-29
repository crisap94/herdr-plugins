import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { KINDS as KIND_NAMES, SEMVER, dependencies, gitPorts, loadUnits, publishedPaths } from './units.ts';
import type { UnitMode } from './units.ts';

export type Kind = 'added' | 'changed' | 'fixed' | 'internal';
export type Bump = 'major' | 'minor' | 'patch';

export interface MergeRequest {
    readonly iid: number;
    readonly title: string;
    readonly state: string;
    readonly target_branch: string;
    readonly labels: readonly string[];
}

export interface Entry {
    readonly iid: number | null;
    readonly title: string;
    readonly kind: Kind;
    readonly breaking: boolean;
    readonly floor?: Bump;
}

export interface Release {
    readonly previous: string;
    readonly version: string | null;
    readonly bump: Bump | null;
    readonly section: string | null;
    readonly merged: number;
}

export interface Range {
    readonly previous: string;
    readonly to: string;
    readonly date: string;
}

export interface First {
    readonly version: null;
    readonly first: true;
}

export type Get = (path: string) => Promise<unknown>;

export interface Options {
    readonly previous: string | undefined;
    readonly to: string;
    readonly plugin: string;
}

const KINDS = KIND_NAMES as readonly Kind[];
const PREFIX = 'changelog::';

function entryFor(mr: MergeRequest, own: readonly string[], scope: string): Entry {
    const kinds = own.filter((name): name is Kind => KINDS.some((kind) => kind === name));
    const unknown = own.filter((name) => name !== 'breaking' && !KINDS.some((kind) => kind === name));
    const [kind] = kinds;
    if (kind === undefined || kinds.length !== 1 || unknown.length > 0) {
        throw new Error(`!${mr.iid} "${mr.title}" needs exactly one of ${KINDS.map((k) => PREFIX + scope + k).join(' | ')} (it has: ${own.join(', ') || 'none'})`);
    }
    return { iid: mr.iid, title: mr.title.trim(), kind, breaking: own.includes('breaking') };
}

export function entryOf(mr: MergeRequest): Entry {
    const own = mr.labels.filter((label) => label.startsWith(PREFIX)).map((label) => label.slice(PREFIX.length)).filter((name) => !name.includes('::'));
    return entryFor(mr, own, '');
}

export function unitEntryOf(mr: MergeRequest, unit: string): Entry {
    const prefix = `${PREFIX}${unit}::`;
    return entryFor(mr, mr.labels.filter((label) => label.startsWith(prefix)).map((label) => label.slice(prefix.length)), `${unit}::`);
}

export function bumpOf(entries: readonly Entry[]): Bump | null {
    if (entries.some((entry) => entry.breaking || entry.floor === 'major')) {
        return 'major';
    }
    if (entries.some((entry) => entry.kind === 'added' || entry.floor === 'minor')) {
        return 'minor';
    }
    return entries.some((entry) => entry.kind === 'changed' || entry.kind === 'fixed' || entry.floor === 'patch') ? 'patch' : null;
}

export function bumped(version: string, bump: Bump): string {
    const parts = SEMVER.exec(version)?.slice(1).map(Number);
    const [major, minor, patch] = parts ?? [];
    if (major === undefined || minor === undefined || patch === undefined) {
        throw new Error(`not a version: ${version}`);
    }
    if (bump === 'major') {
        return `${major + 1}.0.0`;
    }
    return bump === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

const HEADINGS: readonly (readonly [Kind, string])[] = [['added', 'Added'], ['changed', 'Changed'], ['fixed', 'Fixed']];

const bullet = (entry: Entry): string => (entry.iid === null ? `- ${entry.title}` : `- ${entry.title} (!${entry.iid})`);

export function renderSection(version: string, date: string, entries: readonly Entry[]): string {
    const groups: (readonly [string, readonly Entry[]])[] = [
        ['Breaking', entries.filter((entry) => entry.breaking)],
        ...HEADINGS.map(([kind, heading]): readonly [string, readonly Entry[]] => [heading, entries.filter((entry) => entry.kind === kind)]),
    ];
    const body = groups.filter(([, list]) => list.length > 0).map(([heading, list]) => `#### ${heading}\n\n${list.map(bullet).join('\n')}`);
    return [`### [${version}] — ${date}`, ...body].join('\n\n');
}

export function latestTag(tags: readonly string[], plugin: string): string | null {
    const prefix = `${plugin}-v`;
    const versions = tags.filter((tag) => tag.startsWith(prefix) && SEMVER.test(tag.slice(prefix.length)));
    const key = (tag: string): number[] => tag.slice(prefix.length).split('.').map(Number);
    const newest = versions.toSorted((a, b) => {
        const [x, y] = [key(a), key(b)];
        return (x[0] ?? 0) - (y[0] ?? 0) || (x[1] ?? 0) - (y[1] ?? 0) || (x[2] ?? 0) - (y[2] ?? 0);
    }).at(-1);
    return newest ?? null;
}

const asList = (value: unknown): readonly Record<string, unknown>[] => (Array.isArray(value) ? value as Record<string, unknown>[] : []);

export async function mergedSince(get: Get, previous: string, to: string, target: string, only?: ReadonlySet<string>): Promise<readonly MergeRequest[]> {
    const compared = await get(`/repository/compare?from=${encodeURIComponent(previous)}&to=${encodeURIComponent(to)}`);
    const commits = asList((compared as { commits?: unknown }).commits);
    const found = new Map<number, MergeRequest>();
    for (const commit of commits) {
        if (only !== undefined && !only.has(String(commit.id))) {
            continue;
        }
        for (const mr of asList(await get(`/repository/commits/${String(commit.id)}/merge_requests?per_page=100`))) {
            const candidate = mr as unknown as MergeRequest;
            if (candidate.state === 'merged' && candidate.target_branch === target) {
                found.set(candidate.iid, candidate);
            }
        }
    }
    return [...found.values()].toSorted((a, b) => a.iid - b.iid);
}

function conclude(entries: readonly Entry[], previous: string, date: string, plugin: string): Release {
    const bump = bumpOf(entries);
    if (bump === null) {
        return { previous, version: null, bump, section: null, merged: entries.length };
    }
    const version = bumped(previous.slice(`${plugin}-v`.length), bump);
    return { previous, version, bump, section: renderSection(version, date, entries), merged: entries.length };
}

export async function release(get: Get, previous: string, to: string, date: string, plugin: string): Promise<Release> {
    const entries = (await mergedSince(get, previous, to, 'main')).map(entryOf);
    return conclude(entries, previous, date, plugin);
}

export async function releaseUnit(get: Get, range: Range, plugin: string, mode: UnitMode): Promise<Release> {
    const { previous, to, date } = range;
    const unit = mode.units[plugin];
    if (unit === undefined) {
        throw new Error(`${plugin} is not in units.json`);
    }
    const only = await mode.log(previous, to, publishedPaths(unit));
    const entries = [...(await mergedSince(get, previous, to, 'main', only)).map((found) => unitEntryOf(found, plugin)), ...await dependencies(mode, unit, previous, to)];
    return conclude(entries, previous, date, plugin);
}

function api(): Get {
    const { CI_API_V4_URL: url, CI_PROJECT_ID: id, CI_PROJECT_PATH: path } = process.env;
    const token = process.env.GITLAB_TOKEN ?? process.env.RELEASE_TOKEN;
    const header = token === undefined ? { 'JOB-TOKEN': process.env.CI_JOB_TOKEN ?? '' } : { 'PRIVATE-TOKEN': token };
    if (url === undefined || (id === undefined && path === undefined)) {
        throw new Error('set CI_API_V4_URL and CI_PROJECT_ID (or CI_PROJECT_PATH)');
    }
    const project = id ?? encodeURIComponent(path ?? '');
    return async (route) => {
        const response = await fetch(`${url}/projects/${project}${route}`, { headers: header });
        if (!response.ok) {
            throw new Error(`GET ${route} → ${response.status}`);
        }
        return response.json();
    };
}

export function optionsOf(args: readonly string[], env: Readonly<Record<string, string | undefined>>): Options {
    const { values } = parseArgs({
        args: [...args],
        options: { previous: { type: 'string' }, to: { type: 'string' }, plugin: { type: 'string' } },
        strict: true,
    });
    const plugin = values.plugin ?? env['PLUGIN'] ?? 'tab-recap';
    if (plugin === '') {
        throw new Error('--plugin needs the plugin name');
    }
    return { previous: values.previous, to: values.to ?? 'main', plugin };
}

export async function report(options: Options, tags: readonly string[], get: Get, mode: UnitMode, date: string): Promise<Release | First> {
    const { to, plugin } = options;
    const previous = options.previous ?? latestTag(tags, plugin);
    if (previous === null && Object.hasOwn(mode.units, plugin)) {
        return { version: null, first: true };
    }
    if (previous === null) {
        throw new Error(`no ${plugin}-v* tag to start from`);
    }
    return Object.hasOwn(mode.units, plugin) ? releaseUnit(get, { previous, to, date }, plugin, mode) : release(get, previous, to, date, plugin);
}

async function main(): Promise<void> {
    const options = optionsOf(process.argv.slice(2), process.env);
    const tags = execFileSync('git', ['tag', '-l', `${options.plugin}-v*`], { encoding: 'utf8' }).split('\n');
    const date = process.env.RELEASE_DATE ?? new Date().toISOString().slice(0, 10);
    const result = await report(options, tags, (route) => api()(route), gitPorts(loadUnits()), date);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (import.meta.main) {
    main().catch((error: unknown) => {
        process.stderr.write(`next-release: 1 — ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
    });
}
