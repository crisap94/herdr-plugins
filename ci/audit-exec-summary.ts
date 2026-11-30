import { readFileSync } from 'node:fs';

export type ExecCounts = ReadonlyMap<string, ReadonlyMap<string, number>>;
export type TracesByTestFile = ReadonlyMap<string, string>;

const EXECED = /^\d+\s+execve\("([^"]*)"/u;
const FAILED = /\)\s+=\s+-1\s/u;

export function execsOf(trace: string): ReadonlyMap<string, number> {
    const programs = new Map<string, number>();
    for (const line of trace.split('\n')) {
        const execed = EXECED.exec(line);
        if (execed?.[1] === undefined || FAILED.test(line)) continue;
        const program = execed[1].split('/').at(-1) ?? execed[1];
        programs.set(program, (programs.get(program) ?? 0) + 1);
    }
    return programs;
}

export function execsPerTestFile(traces: TracesByTestFile): ExecCounts {
    return new Map([...traces].map(([file, trace]) => [file, execsOf(trace)]));
}

export function summary(counts: ExecCounts): string {
    const rows = [...counts]
        .map(([file, programs]) => ({ file, total: [...programs.values()].reduce((sum, count) => sum + count, 0), programs }))
        .toSorted((left, right) => right.total - left.total || left.file.localeCompare(right.file));
    const total = rows.reduce((sum, row) => sum + row.total, 0);
    const lines = rows.map((row) => {
        const programs = [...row.programs].toSorted((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
        return `${String(row.total).padStart(6)}  ${row.file}  ${programs.map(([program, count]) => `${program}x${count}`).join(' ')}`;
    });
    return [`${total} execve over ${rows.length} test files (each test file traced in its own bun test run)`, ...lines].join('\n');
}

function tracesFromManifest(manifest: string): TracesByTestFile {
    const rows = manifest.split('\n').filter((row) => row.includes('\t'));
    return new Map(rows.map((row) => {
        const [file = '', trace = ''] = row.split('\t');
        return [file, readFileSync(trace, 'utf8')] as const;
    }));
}

if (import.meta.main) {
    const [manifest = ''] = process.argv.slice(2);
    process.stdout.write(`${summary(execsPerTestFile(tracesFromManifest(readFileSync(manifest, 'utf8'))))}\n`);
}
