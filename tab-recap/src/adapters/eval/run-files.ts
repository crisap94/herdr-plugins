import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { must, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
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

export function openRun(out: FsPath, id: Text): RunFolder {
    const folder = folderOf(out, id);
    mkdirSync(folder.dir, { recursive: true });
    mkdirSync(folder.scratch, { recursive: true });
    return folder;
}

export function latestRun(out: FsPath): RunFolder | null {
    const names = existsSync(out) ? readdirSync(out).filter((name) => name !== SCRATCH_FOLDER && existsSync(join(out, name, RUN_FILES.run))).toSorted() : [];
    const last = names.at(-1);
    return last === undefined ? null : openRun(out, must(parseText(last)));
}

export const pathIn = (folder: RunFolder, file: RunFileName): FsPath => must(parseFsPath(join(folder.dir, file)));

export const append = (path: FsPath, row: Row): void => { appendFileSync(path, `${JSON.stringify(row)}\n`); };

export const rowsIn = (path: FsPath): readonly Row[] => jsonLines(textOf(path)).flatMap((line) => { const row = parseLine(line); return row === null ? [] : [row]; });

export const yamlOf = (row: Row): Text => textOf(`${Object.entries(row).map(([key, value]) => (Array.isArray(value) && value.length > 0 ? `${key}:\n${value.map((item) => `  - ${JSON.stringify(item)}`).join('\n')}` : `${key}: ${JSON.stringify(value)}`)).join('\n')}\n`);

export const writeRunFile = (folder: RunFolder, file: RunFileName, text: Text): void => { writeFileSync(pathIn(folder, file), text); };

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
