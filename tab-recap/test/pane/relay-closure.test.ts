import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const ENTRY = 'src/pane/launch.mjs';
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/gu;
const ALLOWED = /^src\/(?:(?:pane|wire)\/|host\/install\.mjs$)/u;

interface Closure { readonly files: readonly string[]; readonly outside: readonly string[] }

const specifiersOf = (text: string): readonly string[] => [...text.matchAll(SPECIFIER)].map((match) => match[1] ?? '');

function closureOf(root: string, entry: string): Closure {
    const files = new Set<string>();
    const outside = new Set<string>();
    const queue = [entry];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
        if (files.has(file)) {
            continue;
        }
        files.add(file);
        const text = readFileSync(join(root, file), 'utf8');
        if (/\bBun\./u.test(text)) {
            outside.add(`${file} uses Bun`);
        }
        for (const specifier of specifiersOf(text)) {
            if (specifier.startsWith('node:')) {
                continue;
            }
            const target = specifier.startsWith('.') ? relative(root, resolve(root, dirname(file), specifier)) : specifier.replace(/^#src\//u, 'src/');
            if (ALLOWED.test(target)) {
                queue.push(target);
            } else {
                outside.add(`${file} -> ${specifier}`);
            }
        }
    }
    return { files: [...files].toSorted(), outside: [...outside].toSorted() };
}

test('the closure of src/pane/launch.mjs holds node:* modules, src/pane and src/wire files and the install lookup only, and no Bun global', () => {
    const closure = closureOf(ROOT, ENTRY);
    assert.deepEqual(closure.outside, []);
    for (const file of ['src/pane/launch.mjs', 'src/pane/relay-main.ts', 'src/pane/relay.ts', 'src/pane/relay-env.ts', 'src/pane/version.ts', 'src/wire/view/connection.ts', 'src/wire/view/codec.ts', 'src/wire/paths.ts']) {
        assert.ok(closure.files.includes(file), file);
    }
    assert.ok(closure.files.every((file) => ALLOWED.test(file)), closure.files.join(' '));
});

test('the closure walker bites: an import of src/daemon, of a package or of bun:sqlite, and a Bun global are reported', () => {
    const root = mkdtempSync(join(tmpdir(), 'pane-closure-'));
    try {
        mkdirSync(join(root, 'src', 'pane'), { recursive: true });
        writeFileSync(join(root, ENTRY), "await import('./relay-main.ts');\n");
        writeFileSync(join(root, 'src/pane/relay-main.ts'), "import { join } from 'node:path';\nimport { stateDir } from '../daemon/config.ts';\nimport { z } from 'zod';\nimport { Database } from 'bun:sqlite';\nimport { own } from '#src/pane/version.ts';\nexport const v = Bun.version;\n");
        writeFileSync(join(root, 'src/pane/version.ts'), "export const own = '1';\n");
        const closure = closureOf(root, ENTRY);
        assert.deepEqual(closure.outside, ['src/pane/relay-main.ts -> ../daemon/config.ts', 'src/pane/relay-main.ts -> bun:sqlite', 'src/pane/relay-main.ts -> zod', 'src/pane/relay-main.ts uses Bun']);
        assert.deepEqual(closure.files, ['src/pane/launch.mjs', 'src/pane/relay-main.ts', 'src/pane/version.ts']);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
