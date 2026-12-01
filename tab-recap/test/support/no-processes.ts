import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RULE = join(ROOT, 'rules', 'recap-tests-in-process.yml');
const ORIGINAL = Symbol.for('tab-recap.no-processes.original');
const CHILD_PROCESS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];
const BUN = ['spawn', 'spawnSync', '$'];
const OWN = new Set<string | symbol>(['length', 'name', 'prototype']);

const segmentOf = (part: string): string => part.replaceAll(/[.+?^${}()|[\]\\]/g, String.raw`\$&`).replaceAll('*', '[^/]*');

export function patternOf(glob: string): RegExp {
    const [first = '', ...rest] = glob.split('**');
    const tail = rest.map((part) => (part.startsWith('/') ? `(?:.*/)?${segmentOf(part.slice(1))}` : `.*${segmentOf(part)}`)).join('');
    return new RegExp(`^${segmentOf(first)}${tail}$`);
}

function allowlist(): readonly RegExp[] {
    const lines = readFileSync(RULE, 'utf8').split('\n');
    const start = lines.indexOf('ignores:');
    if (start < 0) throw new Error(`no-processes: ${RULE} has no ignores list`);
    const rows = lines.slice(start + 1);
    const end = rows.findIndex((line) => !line.startsWith(' '));
    return (end < 0 ? rows : rows.slice(0, end)).flatMap((line) => {
        const glob = /^\s+- "(.+)"$/.exec(line)?.[1];
        return glob === undefined ? [] : [patternOf(glob)];
    });
}

const ALLOWED = allowlist();

function testFile(): string {
    const main: unknown = Reflect.get(Reflect.get(globalThis, 'Bun') ?? {}, 'main');
    return typeof main === 'string' ? main : '';
}

function wordsOf(arg: unknown): readonly string[] {
    if (typeof arg === 'string') return [arg];
    if (Array.isArray(arg)) return arg.filter((word): word is string => typeof word === 'string');
    return typeof arg === 'object' && arg !== null ? wordsOf(Reflect.get(arg, 'cmd')) : [];
}

function describe(args: readonly unknown[]): string {
    return args.flatMap(wordsOf).join(' ');
}

let depth = 0;

function checked(original: Function, api: string): Function {
    return function (this: unknown, ...args: unknown[]): unknown {
        if (depth > 0) return Reflect.apply(original, this, args);
        const file = testFile();
        const shown = relative(ROOT, file);
        if (!ALLOWED.some((pattern) => pattern.test(file) || pattern.test(shown))) {
            throw new Error(`no-processes: ${shown} called ${api}(${describe(args)}): tests run in process; only the files under ignores in rules/recap-tests-in-process.yml may start one`);
        }
        process.stderr.write(`no-processes: ${shown} ${api} ${describe(args)}\n`);
        depth += 1;
        try {
            return Reflect.apply(original, this, args);
        } finally {
            depth -= 1;
        }
    };
}

function guarded(original: Function, api: string): Function {
    const wrapped = checked(original, api);
    for (const key of Reflect.ownKeys(original).filter((own) => !OWN.has(own))) {
        const value: unknown = Reflect.get(original, key);
        Reflect.set(wrapped, key, typeof value === 'function' && typeof key === 'symbol' ? checked(value, api) : value);
    }
    Reflect.set(wrapped, ORIGINAL, original);
    return wrapped;
}

function guard(owner: object, names: readonly string[], prefix: string): void {
    for (const name of names) {
        const current: unknown = Reflect.get(owner, name);
        if (typeof current !== 'function') continue;
        const held: unknown = Reflect.get(current, ORIGINAL);
        Reflect.set(owner, name, guarded(typeof held === 'function' ? held : current, `${prefix}${name}`));
    }
}

const processes: unknown = createRequire(import.meta.url)('node:child_process');
if (typeof processes === 'object' && processes !== null) guard(processes, CHILD_PROCESS, 'child_process.');
const runtime: unknown = Reflect.get(globalThis, 'Bun');
if (typeof runtime === 'object' && runtime !== null) guard(runtime, BUN, 'Bun.');
