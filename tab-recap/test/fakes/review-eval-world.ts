import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EvalWorld } from '../../bin/eval-world.ts';
import { answering, worldOver, type Printed } from '#test/fakes/eval-runtime.ts';

export const CORPUS = join(import.meta.dirname, '..', 'fixtures', 'agent-eval', 'review-cases.jsonl');

export interface Case {
    readonly id: string;
    readonly gold: string;
    readonly argument: string;
}

export interface Config {
    readonly config: string;
    readonly cases: number;
    readonly calls: number;
    readonly acceptedByModel: number;
    readonly acceptedRight: number;
    readonly goldAccepted: number;
    readonly precision: number;
    readonly precisionWilsonLow: number;
    readonly recall: number;
    readonly askedRate: number;
    readonly repeatAgreement: number;
    readonly retries: number;
    readonly costUsd: number;
    readonly meetsBar: string;
    readonly byLabel: readonly { label: string; rejected: number; asked: number }[];
}

export interface Tally {
    readonly winner: string | null;
    readonly configs: readonly Config[];
}

export const linesOf = (path: string): readonly string[] => readFileSync(path, 'utf8').trim().split('\n');

export const casesOf = (path: string): readonly Case[] => linesOf(path).map((line) => JSON.parse(line) as Case);

const verdictJson = (verdict: string): string => JSON.stringify({ verdict, reason: 'the notes and the turns show it' });

const REPAIRED = 'the answer is not one JSON object';

interface Asked {
    readonly model?: string | undefined;
    readonly effort?: unknown;
    readonly input: string;
}

const LENIENT = ['rc-03', 'rc-05'];

const lenientTo = (asked: Asked, id: string): boolean => asked.model === 'gpt-6.1-sol' && asked.effort === 'low' && LENIENT.some((prefix) => id.startsWith(prefix));

function reviewerReply(cases: readonly Case[], request: Asked): string {
    const found = cases.find((each) => request.input.includes(each.argument));
    if (found === undefined) return 'no case';
    if (request.model === 'gpt-6-luna' && request.effort === 'low' && found.id.startsWith('rc-07')) return request.input.includes(REPAIRED) ? verdictJson(found.gold) : 'I think so';
    return verdictJson(lenientTo(request, found.id) ? 'accepted' : found.gold);
}

const COSTS: Readonly<Record<string, number>> = { 'gpt-6-luna:low': 0.005, 'gpt-6-luna:high': 0.01, 'gpt-6.1-sol:low': 0.02, 'gpt-6.1-sol:high': 0.05 };

export const runtimeOver = (cases: readonly Case[]): ReturnType<typeof answering> => answering(
    { codex: (request) => reviewerReply(cases, request) },
    (request) => COSTS[`${request.model ?? ''}:${typeof request.effort === 'string' ? request.effort : ''}`] ?? 0,
);

export function configOf(tally: Tally, name: string): Config {
    const found = tally.configs.find((each) => each.config === name);
    assert.ok(found !== undefined, name);
    return found;
}

export const rounded = (value: number, digits: number): number => Number(value.toFixed(digits));

export interface Sandbox {
    readonly base: string;
    readonly out: string;
}

export function sandbox(): Sandbox {
    const base = mkdtempSync(join(tmpdir(), 'review-eval-'));
    for (const name of ['state', 'repo', 'projects']) mkdirSync(join(base, name));
    return { base, out: join(base, 'cache', 'out') };
}

export const worldIn = (box: Sandbox, runtime: ReturnType<typeof answering>, printed: Printed): EvalWorld => worldOver(runtime, { home: box.base, state: join(box.base, 'state'), repository: join(box.base, 'repo') }, printed);

export function distinctCopies(box: Sandbox, copies: number): string {
    const lines = linesOf(CORPUS).flatMap((line) => Array.from({ length: copies }, (_, copy) => {
        const row = JSON.parse(line) as Case;
        return JSON.stringify({ ...(JSON.parse(line) as object), id: `${row.id}-c${copy}`, argument: `${row.argument} (copy ${copy})` });
    }));
    const path = join(box.base, `copies-${copies}.jsonl`);
    writeFileSync(path, `${lines.join('\n')}\n`);
    return path;
}
