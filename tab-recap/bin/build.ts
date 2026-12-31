import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { installOf } from '#src/host/install.mjs';
import { BINARY, inputsOf, STAMP } from './inputs.ts';
import { bunAtLeast, MIN_BUN } from '#src/host/policy.mjs';
import { parseVersion } from '#src/adapters/os/plugin-version.ts';
import { textOf } from '@stateforge-labs/session-ledger';

export { BINARY, STAMP };
export const ENTRY = join('bin', 'compiled.ts');
export const SOFT_FLAG = '--soft';
const EXTERNAL = ['@anthropic-ai/claude-agent-sdk', '@modelcontextprotocol/sdk'];
const FAILED = 1;
const OK = 0;

export type Built = 'compiled' | 'current' | 'failed' | 'skipped';

export interface BuildPorts {
    readonly compile: (entry: string, outfile: string) => Promise<void>;
    readonly bunVersion: string;
    readonly pid: number;
    readonly err: (line: string) => void;
    readonly out: (line: string) => void;
}

export function fingerprintOf(root: string): string {
    const hash = createHash('sha256');
    for (const file of inputsOf(root)) {
        hash.update(`${relative(root, file)}\0`);
        hash.update(readFileSync(file));
        hash.update('\0');
    }
    return hash.digest('hex');
}

const stampOf = (version: string, bun: string, fingerprint: string): string => `version=${version}\nbun=${bun}\nfingerprint=${fingerprint}\n`;

function readStamp(path: string): string | null {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return null;
    }
}

function touch(path: string): void {
    const now = new Date();
    utimesSync(path, now, now);
}

function skip(root: string, ports: BuildPorts): Built {
    rmSync(join(root, STAMP), { force: true });
    rmSync(join(root, BINARY), { force: true });
    ports.err(`tab-recap: Bun ${ports.bunVersion} is older than ${MIN_BUN}, so nothing is compiled and the plugin runs from source`);
    return 'skipped';
}

export async function build(root: string, ports: BuildPorts): Promise<Built> {
    const binary = join(root, BINARY);
    const stamp = join(root, STAMP);
    const temporary = `${binary}.${ports.pid}.tmp`;
    if (!bunAtLeast(ports.bunVersion)) {
        return skip(root, ports);
    }
    try {
        const version = parseVersion(textOf(readFileSync(join(root, 'herdr-plugin.toml'), 'utf8')));
        if (version === null) {
            throw new Error('herdr-plugin.toml has no version');
        }
        const wanted = stampOf(version, ports.bunVersion, fingerprintOf(root));
        if (existsSync(binary) && readStamp(stamp) === wanted) {
            touch(binary);
            touch(stamp);
            return 'current';
        }
        rmSync(stamp, { force: true });
        mkdirSync(dirname(binary), { recursive: true });
        await ports.compile(join(root, ENTRY), temporary);
        chmodSync(temporary, 0o755);
        renameSync(temporary, binary);
        writeFileSync(stamp, wanted);
        return 'compiled';
    } catch (error) {
        rmSync(stamp, { force: true });
        rmSync(temporary, { force: true });
        ports.err(`tab-recap: build failed, running from source: ${error instanceof Error ? error.message : String(error)}`);
        return 'failed';
    }
}

export async function runBuild(argv: readonly string[], root: string, ports: BuildPorts): Promise<number> {
    const built = await build(root, ports);
    if (built === 'compiled' || built === 'current') {
        ports.out(`tab-recap: ${built === 'current' ? 'binary is current' : 'binary compiled'} (${join(root, BINARY)})`);
    }
    return built === 'failed' && !argv.includes(SOFT_FLAG) ? FAILED : OK;
}

export const compileWithBun: BuildPorts['compile'] = async (entry, outfile) => {
    const result = await Bun.build({ entrypoints: [entry], compile: { outfile }, bytecode: true, format: 'esm', minify: true, external: EXTERNAL });
    if (!result.success) {
        throw new Error(result.logs.map((log) => log.message).join('; '));
    }
};

if (import.meta.main) {
    process.exitCode = await runBuild(process.argv.slice(2), installOf().root, {
        compile: compileWithBun,
        bunVersion: Bun.version,
        pid: process.pid,
        err: (line) => { console.error(line); },
        out: (line) => { console.log(line); },
    });
}
