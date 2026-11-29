import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { NotCovered } from './pack/errors.ts';
import type { Mode } from './pack/manifest.ts';
import { pack } from './pack/stage.ts';
import type { Options } from './pack/stage.ts';

function gitTagExists(root: string): (tag: string) => boolean {
    return (tag) => execFileSync('git', ['tag', '-l', tag], { cwd: root, encoding: 'utf8' }).trim() === tag;
}

export function optionsOf(args: readonly string[], root: string): { readonly dir: string; readonly options: Options } {
    const { values, positionals } = parseArgs({
        args: [...args],
        options: {
            'dry-run': { type: 'boolean' },
            publish: { type: 'string' },
            out: { type: 'string' },
            tsc: { type: 'string' },
        },
        allowPositionals: true,
        strict: true,
    });
    const [dir] = positionals;
    if (dir === undefined || positionals.length !== 1 || values.out === undefined) {
        throw new NotCovered('usage: bun ci/pack-unit.ts <unit dir> (--dry-run | --publish <tag>) --out <dir>');
    }
    if ((values['dry-run'] === true) === (values.publish !== undefined)) {
        throw new NotCovered('give exactly one of --dry-run and --publish <tag>');
    }
    const mode: Mode = values.publish === undefined ? { kind: 'dry' } : { kind: 'publish', tag: values.publish };
    const tsc = values.tsc ?? join(root, 'node_modules', '.bin', 'tsc');
    if (!existsSync(tsc)) {
        throw new NotCovered(`no tsc at ${tsc}: run 'bun install' at the repository root`);
    }
    return { dir, options: { root, out: values.out, mode, tsc, tagExists: gitTagExists(root) } };
}

function main(): void {
    const { dir, options } = optionsOf(process.argv.slice(2), process.cwd());
    process.stdout.write(`${pack(options, dir.replace(/\/+$/u, ''))}\n`);
}

if (import.meta.main) {
    try {
        main();
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const covered = !(error instanceof NotCovered);
        process.stderr.write(covered ? `pack-unit: 1 — ${message}\n` : `pack-unit: 3 — NOT COVERED: ${message}\n`);
        process.exitCode = covered ? 1 : 3;
    }
}
