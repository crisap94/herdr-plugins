import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bump, Entry } from './next-release.ts';

export interface Unit {
    readonly dir: string;
    readonly needs: readonly string[];
}

export type Units = Readonly<Record<string, Unit>>;
export type Log = (previous: string, to: string, paths: readonly string[]) => Promise<ReadonlySet<string>>;
export type Show = (ref: string, path: string) => Promise<string | null>;
export type Tagged = (tag: string) => Promise<boolean>;

export interface UnitMode {
    readonly units: Units;
    readonly log: Log;
    readonly show: Show;
    readonly tagged: Tagged;
}

export const KINDS: readonly string[] = ['added', 'changed', 'fixed', 'internal'];
export const UNIT_KINDS: readonly string[] = [...KINDS, 'breaking'];
export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function publishedPaths(unit: Unit): readonly string[] {
    return [`${unit.dir}/src`, `${unit.dir}/package.json`, `${unit.dir}/README.md`, `${unit.dir}/LICENSE`];
}

const touches = (unit: Unit, file: string): boolean => publishedPaths(unit).some((path) => file === path || file.startsWith(`${path}/`));

function namedKinds(labels: readonly string[], units: Units): { named: Map<string, string[]>; problems: string[] } {
    const named = new Map<string, string[]>();
    const problems: string[] = [];
    for (const label of labels) {
        const [, name = '', kind = ''] = /^changelog::([^:]+)::([^:]+)$/.exec(label) ?? [];
        if (name === '') {
            continue;
        }
        if (!Object.hasOwn(units, name)) {
            problems.push(`${label}: '${name}' is not a unit (units: ${Object.keys(units).join(', ')})`);
        } else if (UNIT_KINDS.includes(kind)) {
            named.set(name, [...named.get(name) ?? [], kind]);
        } else {
            problems.push(`${label}: '${kind}' is not a kind (changelog::${name}:: takes ${UNIT_KINDS.join(', ')})`);
        }
    }
    return { named, problems };
}

export function unitLabelProblems(labels: readonly string[], units: Units, files: readonly string[]): readonly string[] {
    const { named, problems } = namedKinds(labels, units);
    for (const [name, unit] of Object.entries(units)) {
        const kinds = (named.get(name) ?? []).filter((kind) => kind !== 'breaking');
        const options = KINDS.map((kind) => `changelog::${name}::${kind}`).join(' | ');
        if (kinds.length > 1) {
            problems.push(`${name}: one kind only, found ${kinds.join(' and ')}`);
        } else if (kinds.length === 0 && files.some((file) => touches(unit, file))) {
            problems.push(`${name}: the merge request changes its published files (${publishedPaths(unit).join(', ')}) and needs one of ${options}`);
        } else if (kinds.length === 0 && named.has(name)) {
            problems.push(`${name}: breaking needs one of ${options} beside it`);
        }
    }
    return problems;
}

const order: readonly Bump[] = ['patch', 'minor', 'major'];

function levelOf(before: string | null, after: string): Bump {
    const [a, b] = [before ?? '', after].map((version) => SEMVER.exec(version)?.slice(1).map(Number) ?? []);
    const index = [0, 1].find((at) => a?.[at] !== b?.[at]);
    return before === null || index === undefined ? 'patch' : order[2 - index] ?? 'patch';
}

async function versionAt(mode: UnitMode, ref: string, dir: string): Promise<string | null> {
    const text = await mode.show(ref, `${dir}/package.json`);
    return text === null ? null : (JSON.parse(text) as { version?: string }).version ?? null;
}

export async function dependencies(mode: UnitMode, unit: Unit, previous: string, to: string): Promise<readonly Entry[]> {
    const entries: Entry[] = [];
    for (const need of unit.needs) {
        const dir = mode.units[need]?.dir;
        if (dir === undefined) {
            throw new Error(`unit needs '${need}', which is not in units.json`);
        }
        const [before, after] = [await versionAt(mode, previous, dir), await versionAt(mode, to, dir)];
        if (after !== null && after !== before && await mode.tagged(`${need}-v${after}`)) {
            entries.push({ iid: null, title: `Depends on @stateforge-labs/${need} ${after}`, kind: 'changed', breaking: false, floor: levelOf(before, after) });
        }
    }
    return entries;
}

export function loadUnits(file: string = join(import.meta.dirname, 'units.json')): Units {
    return JSON.parse(readFileSync(file, 'utf8')) as Units;
}

function git(args: readonly string[]): string | null {
    try {
        return execFileSync('git', [...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
        return null;
    }
}

export function gitPorts(units: Units): UnitMode {
    return {
        units,
        log: (previous, to, paths) => Promise.resolve(new Set((git(['log', '--format=%H', `${previous}..${to}`, '--', ...paths]) ?? '').split('\n').filter((sha) => sha !== ''))),
        show: (ref, path) => Promise.resolve(git(['show', `${ref}:${path}`])),
        tagged: (tag) => Promise.resolve((git(['tag', '-l', tag]) ?? '').trim() === tag),
    };
}
