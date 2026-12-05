import { parseArgs } from 'node:util';
import { EFFORTS, textOf, type Effort } from '@stateforge-labs/session-ledger';
import type { HarnessChoice } from '#src/ports/harness.ts';

export const REVIEW_MODELS = ['gpt-6-luna', 'gpt-6.1-sol'] as const;

export const SMOKE = { cuts: 2, questions: 3, repeats: 1 } as const;

export const SMOKE_CONFIGS = 2;

export const SMOKE_CASES = 12;

export const RECALL_USAGE = [
    'usage: bun bin/recall-eval.ts --out <dir> [--root ~/.claude/projects] [--days 30] [--cuts 20] [--questions 8] [--repeats 2]',
    '       [--subject claude-sonnet:medium] [--judge <model>:<effort>] [--seed 42] [--merge-turns 3] [--smoke] [--resume]',
].join('\n');

export const REVIEW_USAGE = 'usage: bun bin/review-eval.ts --out <dir> --corpus <file.jsonl> [--models gpt-6-luna,gpt-6.1-sol] [--efforts low,medium,high] [--repeats 1] [--smoke]';

export interface RecallOptions {
    readonly out: string;
    readonly root: string | null;
    readonly days: number;
    readonly cuts: number;
    readonly questions: number;
    readonly repeats: number;
    readonly subject: string;
    readonly judge: string | null;
    readonly seed: number;
    readonly mergeTurns: number;
    readonly smoke: boolean;
    readonly resume: boolean;
}

export interface ReviewOptions {
    readonly out: string;
    readonly corpus: string;
    readonly models: readonly string[];
    readonly efforts: readonly Effort[];
    readonly repeats: number;
    readonly smoke: boolean;
}

export interface Problem {
    readonly problem: string;
}

const CLAUDE_ALIASES: ReadonlySet<string> = new Set(['haiku', 'sonnet', 'opus', 'fable']);

const numberOf = (raw: string | undefined, fallback: number): number => (raw === undefined ? fallback : Number(raw));

const textOr = (raw: string | undefined, fallback: string): string => raw ?? fallback;

const positive = (...values: readonly number[]): boolean => values.every((value) => Number.isInteger(value) && value > 0);

const RECALL_OPTIONS = {
    out: { type: 'string' }, root: { type: 'string' }, days: { type: 'string' }, cuts: { type: 'string' }, questions: { type: 'string' }, repeats: { type: 'string' }, subject: { type: 'string' }, judge: { type: 'string' },
    seed: { type: 'string' }, 'merge-turns': { type: 'string' }, smoke: { type: 'boolean' }, resume: { type: 'boolean' },
} as const;

function recallFrom(values: Readonly<Record<string, string | boolean | undefined>>): RecallOptions {
    const text = (name: string): string | undefined => {
        const raw = values[name];
        return typeof raw === 'string' ? raw : undefined;
    };
    const smoke = values['smoke'] === true;
    const [cuts, questions, repeats] = smoke ? [SMOKE.cuts, SMOKE.questions, SMOKE.repeats] : [numberOf(text('cuts'), 20), numberOf(text('questions'), 8), numberOf(text('repeats'), 2)];
    return {
        out: textOr(text('out'), ''), root: text('root') ?? null, days: numberOf(text('days'), 30), cuts, questions, repeats, subject: textOr(text('subject'), 'claude-sonnet:medium'), judge: text('judge') ?? null,
        seed: numberOf(text('seed'), 42), mergeTurns: numberOf(text('merge-turns'), 3), smoke, resume: values['resume'] === true,
    };
}

export function recallOptionsOf(argv: readonly string[]): RecallOptions | Problem {
    try {
        const made = recallFrom(parseArgs({ args: [...argv], strict: true, options: RECALL_OPTIONS }).values);
        if (made.out === '') return { problem: '--out is required' };
        return positive(made.days, made.cuts, made.questions, made.repeats, made.mergeTurns, made.seed) ? made : { problem: 'a count option is not a positive whole number' };
    } catch (error) {
        return { problem: error instanceof Error ? error.message : String(error) };
    }
}

export function reviewOptionsOf(argv: readonly string[]): ReviewOptions | Problem {
    try {
        const { values } = parseArgs({ args: [...argv], strict: true, options: { out: { type: 'string' }, corpus: { type: 'string' }, models: { type: 'string' }, efforts: { type: 'string' }, repeats: { type: 'string' }, smoke: { type: 'boolean' } } });
        const efforts = (values.efforts ?? 'low,medium,high').split(',').map((word) => word.trim());
        const known = efforts.flatMap((word) => EFFORTS.filter((each) => each === word));
        if (values.out === undefined || values.corpus === undefined) return { problem: '--out and --corpus are required' };
        if (known.length !== efforts.length) return { problem: `--efforts takes ${EFFORTS.join(', ')}` };
        const repeats = numberOf(values.repeats, 1);
        return positive(repeats)
            ? { out: values.out, corpus: values.corpus, models: (values.models ?? REVIEW_MODELS.join(',')).split(',').map((word) => word.trim()).filter((word) => word !== ''), efforts: known, repeats, smoke: values.smoke === true }
            : { problem: '--repeats is not a positive whole number' };
    } catch (error) {
        return { problem: error instanceof Error ? error.message : String(error) };
    }
}

export function choiceOf(spec: string, fallback: HarnessChoice | null): HarnessChoice | null {
    if (spec === '') return fallback;
    const cut = spec.lastIndexOf(':');
    const [model, word] = cut < 0 ? [spec, 'medium'] : [spec.slice(0, cut), spec.slice(cut + 1)];
    const effort = EFFORTS.find((each) => each === word);
    const bare = model.replace(/^claude-/u, '');
    return effort === undefined || model === '' ? null : { model: textOf(CLAUDE_ALIASES.has(bare) ? bare : model), effort };
}
