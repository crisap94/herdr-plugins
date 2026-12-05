import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countOf, must, parseText, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import { jsonLines } from '#src/adapters/experiment/io.ts';
import { parseLine, type Row } from '#src/adapters/transcripts/jsonl.ts';
import { answerFromRow, itemFromRow, scoreFromRow } from '#src/eval/agent/recall-decode.ts';
import type { Journal } from '#src/eval/agent/recall-run.ts';
import type { RecallAnswer, RecallItem, RecallScore } from '#src/eval/agent/recall-types.ts';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';

export const RUN_FILES = { run: 'run.yaml', items: 'items.jsonl', answers: 'answers.jsonl', scores: 'scores.jsonl', reportText: 'summary.md', reportData: 'summary.json' } as const;

export type RunFileName = (typeof RUN_FILES)[keyof typeof RUN_FILES];

export const SCRATCH_FOLDER = 'scratch';

export interface RunFolder {
    readonly id: Text;
    readonly dir: FsPath;
    readonly scratch: FsPath;
}

const folderOf = (out: FsPath, id: Text): RunFolder => ({ id, dir: must(parseFsPath(join(out, id))), scratch: must(parseFsPath(join(out, SCRATCH_FOLDER))) });

function reopenRun(out: FsPath, id: Text): RunFolder {
    const folder = folderOf(out, id);
    mkdirSync(folder.scratch, { recursive: true });
    return folder;
}

const TAKEN_LIMIT = 1000;

export function openRun(out: FsPath, stamp: Text): RunFolder {
    mkdirSync(out, { recursive: true });
    for (let taken = 0; taken < TAKEN_LIMIT; taken += 1) {
        const id = taken === 0 ? stamp : must(parseText(`${stamp}-${String(taken + 1).padStart(3, '0')}`));
        try {
            mkdirSync(join(out, id));
        } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'EEXIST') continue;
            throw error;
        }
        return reopenRun(out, id);
    }
    throw new Error(`no free run folder for ${stamp} under ${out}`);
}

export function latestRun(out: FsPath): RunFolder | null {
    const names = existsSync(out) ? readdirSync(out).filter((name) => name !== SCRATCH_FOLDER && existsSync(join(out, name, RUN_FILES.run))).toSorted() : [];
    const last = names.at(-1);
    return last === undefined ? null : reopenRun(out, must(parseText(last)));
}

export const pathIn = (folder: RunFolder, file: RunFileName): FsPath => must(parseFsPath(join(folder.dir, file)));

export const append = (path: FsPath, row: Row): void => { appendFileSync(path, `${JSON.stringify(row)}\n`); };

export const rowsIn = (path: FsPath): readonly Row[] => jsonLines(textOf(path)).flatMap((line) => { const row = parseLine(line); return row === null ? [] : [row]; });

export const yamlOf = (row: Row): Text => textOf(`${Object.entries(row).map(([key, value]) => (Array.isArray(value) && value.length > 0 ? `${key}:\n${value.map((item) => `  - ${JSON.stringify(item)}`).join('\n')}` : `${key}: ${JSON.stringify(value)}`)).join('\n')}\n`);

export const writeRunFile = (folder: RunFolder, file: RunFileName, text: Text): void => { writeFileSync(pathIn(folder, file), text); };

const PARAMS_PREFIX = 'params: ';

const RESUME_PREFIX = 'resumed_';

export type RunParams = Row;

export interface Differs {
    readonly kind: 'differs';
    readonly param: Text;
    readonly recorded: Text;
    readonly wanted: Text;
}

export type Resumable = { readonly kind: 'same' } | { readonly kind: 'unrecorded' } | Differs;

const runLines = (folder: RunFolder): readonly Text[] => jsonLines(textOf(pathIn(folder, RUN_FILES.run)));

export function recordedParams(folder: RunFolder): RunParams | null {
    const line = runLines(folder).find((each) => each.startsWith(PARAMS_PREFIX));
    return line === undefined ? null : parseLine(textOf(line.slice(PARAMS_PREFIX.length)));
}

export function resumable(folder: RunFolder, wanted: RunParams): Resumable {
    const recorded = recordedParams(folder);
    if (recorded === null) return { kind: 'unrecorded' };
    const param = Object.keys(wanted).find((key) => JSON.stringify(recorded[key]) !== JSON.stringify(wanted[key]));
    return param === undefined ? { kind: 'same' } : { kind: 'differs', param: textOf(param), recorded: textOf(JSON.stringify(recorded[param] ?? null)), wanted: textOf(JSON.stringify(wanted[param])) };
}

export function appendResume(folder: RunFolder, row: Row): Count {
    const number = countOf(runLines(folder).filter((each) => each.startsWith(RESUME_PREFIX)).length + 1);
    appendFileSync(pathIn(folder, RUN_FILES.run), `${RESUME_PREFIX}${number}: ${JSON.stringify(row)}\n`);
    return number;
}

export class RecallFiles implements Journal {
    readonly items: RecallItem[];
    readonly answers: RecallAnswer[];
    readonly scores: RecallScore[];
    private readonly folder: RunFolder;

    constructor(folder: RunFolder) {
        this.folder = folder;
        this.items = rowsIn(pathIn(folder, RUN_FILES.items)).flatMap((row) => itemFromRow(row) ?? []);
        this.answers = rowsIn(pathIn(folder, RUN_FILES.answers)).flatMap((row) => answerFromRow(row) ?? []);
        this.scores = rowsIn(pathIn(folder, RUN_FILES.scores)).flatMap((row) => scoreFromRow(row) ?? []);
    }

    addItems(items: readonly RecallItem[]): void {
        for (const item of items) {
            this.items.push(item);
            append(pathIn(this.folder, RUN_FILES.items), { ...item });
        }
    }

    addAnswer(answer: RecallAnswer): void {
        this.answers.push(answer);
        append(pathIn(this.folder, RUN_FILES.answers), { ...answer });
    }

    addScore(score: RecallScore): void {
        this.scores.push(score);
        append(pathIn(this.folder, RUN_FILES.scores), { ...score });
    }
}
