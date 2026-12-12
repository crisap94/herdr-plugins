import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { STORE_FILE_NAME } from '#src/adapters/os/rollback-points.ts';
import { databaseFile } from '#src/adapters/db/database.ts';
import { DESKTOP_WORDS, TERMINAL_WORDS } from '#src/wire/api/index.ts';
import type { WordRoute } from '#src/wire/api/index.ts';

interface Edge {
    readonly spec: string;
    readonly isDynamic: boolean;
}

type Read = (file: string) => string | null;
type Chain = readonly string[];

interface Reach {
    readonly files: ReadonlyMap<string, string | null>;
    readonly packages: ReadonlyMap<string, string>;
}

const ROOT = resolve(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'bin', 'entry.ts');
const DB_FOLDER = join('src', 'adapters', 'db') + '/';
const NODE_DATABASE = ['node', 'sqlite'].join(':');
const DB_PACKAGE = new RegExp(`^(bun:sqlite|${NODE_DATABASE}|drizzle-orm|@stateforge-labs/session-ledger-sqlite)(/|$)`, 'u');
const GROUP_MODULE = /(\w+): \(\) => import\('([^']+)'\)/gu;

const readFile: Read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

const specifierOf = (node: ts.Node): string | null => {
    const named = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined;
    return named !== undefined && ts.isStringLiteral(named) ? named.text : null;
};

const isTypeOnly = (node: ts.Node): boolean => (ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly === true : ts.isExportDeclaration(node) && node.isTypeOnly);

function edgeOf(node: ts.Node): Edge | null {
    const spec = specifierOf(node);
    if (spec !== null) { return isTypeOnly(node) ? null : { spec, isDynamic: false }; }
    const [first] = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments : [];
    return first !== undefined && ts.isStringLiteralLike(first) ? { spec: first.text, isDynamic: true } : null;
}

function edgesOf(file: string, text: string): readonly Edge[] {
    const edges: Edge[] = [];
    const visit = (node: ts.Node): void => {
        const edge = edgeOf(node);
        if (edge !== null) { edges.push(edge); }
        ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.ES2023, true));
    return edges;
}

function targetOf(root: string, spec: string, from: string): string | null {
    if (spec.startsWith('.')) { return resolve(dirname(from), spec); }
    return spec.startsWith('#src/') ? join(root, 'src', spec.slice('#src/'.length)) : null;
}

function reachFrom(roots: readonly string[], read: Read, follows: (from: string, edge: Edge) => boolean, root = ROOT): Reach {
    const files = new Map<string, string | null>(roots.map((each) => [each, null]));
    const packages = new Map<string, string>();
    for (const file of files.keys()) {
        const text = read(file);
        for (const edge of text === null ? [] : edgesOf(file, text)) {
            if (!follows(file, edge)) { continue; }
            const target = targetOf(root, edge.spec, file);
            if (target === null) { packages.set(edge.spec, file); } else if (!files.has(target)) { files.set(target, file); }
        }
    }
    return { files, packages };
}

function chainTo(reach: Reach, file: string, root = ROOT): Chain {
    const chain: string[] = [];
    for (let at: string | null | undefined = file; at !== null && at !== undefined; at = reach.files.get(at)) { chain.push(relative(root, at)); }
    return chain.toReversed();
}

function dbChainsOf(reach: Reach, root = ROOT): readonly Chain[] {
    const inFolder = [...reach.files.keys()].filter((file) => relative(root, file).startsWith(DB_FOLDER));
    const packages = [...reach.packages.entries()].filter(([spec]) => DB_PACKAGE.test(spec)).map(([spec, from]) => chainTo(reach, from, root).concat(spec));
    return [...inFolder.map((file) => chainTo(reach, file, root)), ...packages];
}

const groupModulesOf = (entryText: string): ReadonlyMap<string, string> => new Map([...entryText.matchAll(GROUP_MODULE)].map((found) => [found[1] ?? '', resolve(dirname(ENTRY), found[2] ?? '')]));

const entryText = readFileSync(ENTRY, 'utf8');
const MODULES = groupModulesOf(entryText);
const entryEdges = edgesOf(ENTRY, entryText);

const apiWords = (cli: string, table: Readonly<Record<string, WordRoute>>): readonly { readonly label: string; readonly group: string }[] => Object.entries(table).filter(([, route]) => route.kind === 'api').map(([word, route]) => ({ label: `${cli} ${word}`, group: route.group }));

const WORDS = [...apiWords('terminal', TERMINAL_WORDS), ...apiWords('desktop', DESKTOP_WORDS)];

const wordGraph = (group: string): Reach => {
    const module = MODULES.get(group);
    assert.ok(module !== undefined, `entry.ts names no module for the group ${group}`);
    return reachFrom([ENTRY, module], readFile, (from, edge) => from !== ENTRY || !edge.isDynamic);
};

test('entry.ts loads only its three group modules and the command table lazily, and every api word has a group module', () => {
    const lazy = entryEdges.filter((edge) => edge.isDynamic).map((edge) => edge.spec).toSorted();
    assert.deepEqual(lazy, ['./api/lifecycle.ts', './api/tabs.ts', './api/work.ts', './command-table.ts']);
    assert.deepEqual([...MODULES.keys()].toSorted(), ['lifecycle', 'tabs', 'work']);
    assert.deepEqual(WORDS.filter((word) => !MODULES.has(word.group)), []);
});

test('the module graph of no api word reaches src/adapters/db/ or a database package, through static or dynamic imports', () => {
    const reached = new Map<string, Reach>();
    const found = WORDS.flatMap((word) => {
        const graph = reached.get(word.group) ?? wordGraph(word.group);
        reached.set(word.group, graph);
        const [first] = dbChainsOf(graph);
        return first === undefined ? [] : [`${word.label}: ${first.join(' -> ')}`];
    });
    assert.deepEqual(found, []);
});

test('the walk sees the database on the legacy path: the command runner reaches it through static imports', () => {
    const legacy = reachFrom([join(ROOT, 'bin', 'run-command.ts')], readFile, () => true);
    assert.ok(dbChainsOf(legacy).length > 0);
});

test('the walk follows a dynamic import, a re-export and a #src path, and skips a type-only import', () => {
    const files = new Map<string, string>([
        ['/f/a.ts', "export const run = async () => (await import('./b.ts')).b;"],
        ['/f/b.ts', "export * from '#src/adapters/db/c.ts';"],
        ['/f/src/adapters/db/c.ts', "import { connect } from 'drizzle-orm';\nexport const b = connect;"],
        ['/f/d.ts', "import type { T } from './src/adapters/db/c.ts';\nexport type U = T;"],
    ]);
    const read: Read = (file) => files.get(file) ?? null;
    const through = reachFrom(['/f/a.ts'], read, () => true, '/f');
    assert.deepEqual(dbChainsOf(through, '/f').map((chain) => chain.join(' -> ')), ['a.ts -> b.ts -> src/adapters/db/c.ts', 'a.ts -> b.ts -> src/adapters/db/c.ts -> drizzle-orm']);
    assert.deepEqual(dbChainsOf(reachFrom(['/f/d.ts'], read, () => true, '/f'), '/f'), []);
});

test('the db-free rollback listing names the same store file as the database adapter', () => {
    assert.equal(STORE_FILE_NAME, basename(databaseFile(must(parseDirectory('/state')))));
});
