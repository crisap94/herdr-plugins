import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { must, parseText, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import { recentTranscripts, sha256Of, withBoundaries } from '#src/adapters/experiment/files.ts';
import { cutsOf } from '#src/eval/agent/cut.ts';
import type { Cut } from '#src/eval/agent/recall-types.ts';
import { drawsOf, shuffledBy } from '#src/experiment/seeded.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';

export interface SourceHash {
    readonly source: Text;
    readonly sha256: Text;
}

const sessionOf = (path: Text): Text => must(parseText(basename(path, '.jsonl')));

export function cutsIn(root: Text, days: Count): readonly Cut[] {
    const files = withBoundaries(recentTranscripts(root, days).map((file) => textOf(file)));
    return files.flatMap((file) => cutsOf(readFileSync(file, 'utf8').split('\n').filter((line) => line !== '').map((line) => textOf(line)), sessionOf(file), file));
}

export function pickedCuts(cuts: readonly Cut[], count: Count, seed: Count): readonly Cut[] {
    return shuffledBy(cuts, drawsOf(seed)).slice(0, count);
}

export function hashesOf(cuts: readonly Cut[]): readonly SourceHash[] {
    return [...new Set(cuts.map((cut) => cut.source))].toSorted().map((source) => ({ source, sha256: sha256Of(must(parseFsPath(source))) }));
}
