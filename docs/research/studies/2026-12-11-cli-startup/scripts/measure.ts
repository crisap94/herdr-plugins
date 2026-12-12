import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const STUDY = resolve(HERE, '..');
const FORBIDDEN = new Set(['start', 'startup', 'ensure', 'toggle', 'column', 'columns', 'show', 'configure', 'compact', 'handoff']);

interface Word {
    readonly name: string;
    readonly argv: readonly string[];
    readonly tab: boolean;
}

interface Variant {
    readonly name: string;
    readonly command: (root: string, argv: readonly string[]) => readonly string[];
    readonly extraEnv: Readonly<Record<string, string>>;
    readonly needsBinary: boolean;
}

const WORDS: readonly Word[] = [
    { name: 'usage-error', argv: ['no-such-word'], tab: false },
    { name: 'status', argv: ['status'], tab: false },
    { name: 'refresh', argv: ['refresh'], tab: true },
];

const VARIANTS: readonly Variant[] = [
    { name: 'floor-bun-empty', command: () => [process.execPath, '-e', '0'], extraEnv: {}, needsBinary: false },
    { name: 'compiled-via-run', command: (root, argv) => [process.execPath, join(root, 'bin', 'run.ts'), ...argv], extraEnv: {}, needsBinary: true },
    { name: 'compiled-direct', command: (root, argv) => [join(root, 'dist', 'tab-recap'), ...argv], extraEnv: {}, needsBinary: true },
    { name: 'source-via-run', command: (root, argv) => [process.execPath, join(root, 'bin', 'run.ts'), ...argv], extraEnv: { TAB_RECAP_FROM_SOURCE: '1' }, needsBinary: false },
];

interface Options {
    readonly root: string;
    readonly runs: number;
    readonly out: string;
}

function optionsOf(argv: readonly string[]): Options {
    const flag = (name: string, fallback: string): string => {
        const at = argv.indexOf(name);
        return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] ?? fallback : fallback;
    };
    return {
        root: resolve(flag('--root', resolve(HERE, '..', '..', '..', '..', '..', 'tab-recap'))),
        runs: Number(flag('--runs', '30')),
        out: resolve(flag('--out', join(STUDY, 'evidence', 'run'))),
    };
}

function envOf(sandbox: string, word: Word, variant: Variant): Record<string, string> {
    return {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: sandbox,
        HERDR_PLUGIN_CONFIG_DIR: join(sandbox, 'config'),
        HERDR_PLUGIN_STATE_DIR: join(sandbox, 'state'),
        TAB_RECAP_STATE: join(sandbox, 'state'),
        XDG_RUNTIME_DIR: join(sandbox, 'run'),
        ...(word.tab ? { HERDR_TAB_ID: 'study-tab' } : {}),
        ...variant.extraEnv,
    };
}

interface Sample {
    readonly variant: string;
    readonly word: string;
    readonly round: number;
    readonly ms: number;
    readonly code: number | null;
}

function once(variant: Variant, word: Word, root: string, sandbox: string): { readonly ms: number; readonly code: number | null; readonly out: string } {
    const started = performance.now();
    const done = Bun.spawnSync([...variant.command(root, word.argv)], { env: envOf(sandbox, word, variant), cwd: sandbox, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    const ms = performance.now() - started;
    return { ms, code: done.exitCode, out: `${done.stdout.toString()}${done.stderr.toString()}` };
}

function percentile(sorted: readonly number[], p: number): number {
    const rank = Math.ceil((p / 100) * sorted.length);
    return sorted[Math.max(0, Math.min(sorted.length - 1, rank - 1))] ?? Number.NaN;
}

function build(root: string): string {
    const done = Bun.spawnSync([process.execPath, join(root, 'bin', 'build.ts')], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    return `${done.stdout.toString()}${done.stderr.toString()}`.trim();
}

async function binaryIsFresh(root: string): Promise<boolean> {
    const run = await import(join(root, 'bin', 'run.ts'));
    return run.freshBinary(root, { PATH: process.env['PATH'] }) !== null;
}

function summarise(samples: readonly Sample[]): string {
    const lines = ['| variant | word | runs | median ms | p95 ms | min ms | max ms | exit codes |', '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |'];
    for (const variant of VARIANTS) {
        for (const word of WORDS) {
            const mine = samples.filter((s) => s.variant === variant.name && s.word === word.name && s.round > 0);
            if (mine.length === 0) {
                continue;
            }
            const sorted = mine.map((s) => s.ms).toSorted((a, b) => a - b);
            const codes = [...new Set(mine.map((s) => String(s.code)))].join(',');
            lines.push(`| ${variant.name} | ${word.name} | ${sorted.length} | ${percentile(sorted, 50).toFixed(1)} | ${percentile(sorted, 95).toFixed(1)} | ${(sorted[0] ?? 0).toFixed(1)} | ${(sorted.at(-1) ?? 0).toFixed(1)} | ${codes} |`);
        }
    }
    return lines.join('\n');
}

function listing(folder: string, prefix = ''): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? listing(join(folder, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]));
}

async function main(): Promise<number> {
    const options = optionsOf(process.argv.slice(2));
    const banned = WORDS.filter((word) => FORBIDDEN.has(word.argv[0] ?? ''));
    if (banned.length > 0) {
        console.error(`refused: ${banned.map((w) => w.name).join(', ')} may start a daemon`);
        return 2;
    }
    const commit = Bun.spawnSync(['git', '-C', options.root, 'rev-parse', 'HEAD']).stdout.toString().trim();
    let buildLine = 'binary present and fresh';
    if (!existsSync(join(options.root, 'dist', 'tab-recap'))) {
        console.log(`building binary: ${build(options.root)}`);
        buildLine = 'built by this run (binary was missing)';
    }
    if (!(await binaryIsFresh(options.root)) && buildLine === 'binary present and fresh') {
        console.log(`rebuilding binary: ${build(options.root)}`);
        buildLine = 'build step run by this run (binary was not fresh)';
    }
    if (!(await binaryIsFresh(options.root))) {
        console.error('the compiled binary is not fresh after a build; compiled variants cannot be measured');
        return 3;
    }
    const sandbox = mkdtempSync(join(tmpdir(), 'cli-startup-'));
    for (const folder of ['config', 'state', 'run']) {
        mkdirSync(join(sandbox, folder), { recursive: true });
    }
    mkdirSync(options.out, { recursive: true });
    const load = { before: loadavg() };
    const samples: Sample[] = [];
    const smoke: string[] = [];
    for (let round = 0; round <= options.runs; round += 1) {
        for (const word of WORDS) {
            for (const variant of VARIANTS) {
                const result = once(variant, word, options.root, sandbox);
                samples.push({ variant: variant.name, word: word.name, round, ms: result.ms, code: result.code });
                if (round === 0) {
                    smoke.push(`## ${variant.name} ${word.name} (exit ${String(result.code)})\n${result.out.trim().split('\n').slice(0, 6).join('\n')}\n`);
                }
            }
        }
    }
    const after = loadavg();
    const all = listing(sandbox);
    const cached = all.filter((file) => file.startsWith('.bun/'));
    const files = [...all.filter((file) => !file.startsWith('.bun/')), `.bun/ (${cached.length} runtime cache files)`];
    rmSync(sandbox, { recursive: true, force: true });
    writeFileSync(join(options.out, 'raw.tsv'), ['variant\tword\tround\tms\texit', ...samples.map((s) => `${s.variant}\t${s.word}\t${s.round}\t${s.ms.toFixed(3)}\t${String(s.code)}`)].join('\n') + '\n');
    writeFileSync(join(options.out, 'smoke.txt'), smoke.join('\n'));
    writeFileSync(join(options.out, 'sandbox-files.txt'), `${files.join('\n')}\n`);
    const summary = summarise(samples);
    const host = [
        `date: ${new Date().toISOString()}`,
        `bun: ${Bun.version}`,
        `kernel: ${release()}`,
        `cpus: ${cpus().length} x ${cpus()[0]?.model ?? 'unknown'}`,
        `load average before: ${load.before.map((n) => n.toFixed(2)).join(' ')}`,
        `load average after: ${after.map((n) => n.toFixed(2)).join(' ')}`,
        `tab-recap commit: ${commit}`,
        `rounds: ${options.runs} measured, 1 smoke round (round 0) not counted`,
        `build: ${buildLine}`,
    ].join('\n');
    writeFileSync(join(options.out, 'summary.md'), `${host}\n\n${summary}\n`);
    console.log(`${host}\n\n${summary}`);
    return 0;
}

process.exitCode = await main();
