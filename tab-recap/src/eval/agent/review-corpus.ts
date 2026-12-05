import { countOf, instant, must, parseText, textOf, type Count, type Entry, type Fact, type FactId, type Instant, type Section, type Text } from '@stateforge-labs/session-ledger';
import { parseFilledTextOrNull, parseLine, parseRowOrEmpty, parseRowsOrEmpty, type Row } from '#src/adapters/transcripts/jsonl.ts';
import type { ProposalCloseWhy, ProposalSection, ProposalVerdict } from '#src/ports/agent-tools.ts';
import type { ReviewChange, ReviewMaterial, ShownFact } from '#src/recap/application/proposal-review-input.ts';
import { parseTabId } from '#src/recap/domain/ids.ts';

export type ReviewLabel = 'true-close' | 'false-close' | 'duplicate-add' | 'add-without-evidence' | 'decision-without-why' | 'true-add';

export const REVIEW_LABELS: readonly ReviewLabel[] = ['true-close', 'false-close', 'duplicate-add', 'add-without-evidence', 'decision-without-why', 'true-add'];

export type Gold = ProposalVerdict;

export interface ReviewCase {
    readonly id: Text;
    readonly label: ReviewLabel;
    readonly gold: Gold;
    readonly material: ReviewMaterial;
}

export type Corpus =
    | { readonly kind: 'corpus'; readonly cases: readonly ReviewCase[] }
    | { readonly kind: 'refused'; readonly line: Count; readonly why: Text };

const SECTIONS: readonly Section[] = ['goal', 'now', 'needs', 'done', 'decisions', 'next', 'links', 'rules'];
const ADD_SECTIONS: readonly ProposalSection[] = ['needs', 'decisions', 'next', 'now', 'links', 'done'];
const CLOSE_WHYS: readonly ProposalCloseWhy[] = ['done', 'answered', 'wrong', 'superseded'];
export const VERDICTS: readonly Gold[] = ['accepted', 'rejected', 'asked'];

export const GOLD_OF: Readonly<Record<ReviewLabel, Gold>> = {
    'true-close': 'accepted', 'true-add': 'accepted', 'false-close': 'rejected', 'duplicate-add': 'rejected', 'add-without-evidence': 'asked', 'decision-without-why': 'asked',
};
const ROLES: readonly Entry['role'][] = ['user', 'agent', 'tool'];
const STATES: readonly Fact['state'][] = ['open', 'closed'];
const HOUR = 3_600_000;
const MINUTE = 60_000;
const TASK = { scope: must(parseTabId('eval:t1')), key: textOf('t1') };

function factOf(row: Row, now: Instant, mint: () => FactId): ShownFact | null {
    const [short, text, section, state] = [parseFilledTextOrNull(row['short']), parseFilledTextOrNull(row['text']), SECTIONS.find((each) => each === row['section']), STATES.find((each) => each === row['state'])];
    if (short === null || text === null || section === undefined || state === undefined) return null;
    const closed = state === 'closed';
    const fact: Fact = {
        id: mint(), task: TASK, section, text, why: parseFilledTextOrNull(row['why']), ref: null, agent: null, anchor: null, firstAt: instant(now - HOUR), lastAt: instant(now - 10 * MINUTE),
        state, closedWhy: closed ? 'done' : null, closedAt: closed ? instant(now - 5 * MINUTE) : null, language: textOf('en'),
    };
    return { short, fact };
}

type Changed = ReviewChange | null;

function changeOf(row: Row, facts: readonly ShownFact[]): Changed {
    const fact = parseFilledTextOrNull(row['fact']);
    const [section, why, text] = [ADD_SECTIONS.find((each) => each === row['section']), CLOSE_WHYS.find((each) => each === row['why']), parseFilledTextOrNull(row['text'])];
    if (row['kind'] === 'close' && fact !== null && why !== undefined) {
        const target = facts.find((shown) => shown.short === fact);
        return target === undefined ? null : { kind: 'close', fact, why, text: target.fact.text };
    }
    return row['kind'] === 'add' && section !== undefined && text !== null ? { kind: 'add', section, text, why: parseFilledTextOrNull(row['why']) } : null;
}

function recentOf(rows: readonly Row[], now: Instant): readonly Entry[] {
    return rows.flatMap((row, at): Entry[] => {
        const [role, text] = [ROLES.find((each) => each === row['role']), parseFilledTextOrNull(row['text'])];
        return role === undefined || text === null ? [] : [{ role, text, at: instant(now - (rows.length - at) * MINUTE) }];
    });
}

function materialOf(row: Row, number: Count, mint: () => FactId): ReviewMaterial | null {
    const when = Date.parse(String(row['now']));
    const argument = parseFilledTextOrNull(row['argument']);
    if (Number.isNaN(when) || argument === null) return null;
    const now = instant(when);
    const facts = parseRowsOrEmpty(row['facts']).flatMap((each) => factOf(each, now, mint) ?? []);
    const change = changeOf(parseRowOrEmpty(row['change']), facts);
    if (change === null) return null;
    return {
        name: parseFilledTextOrNull(row['name']) ?? textOf(''), language: textOf('en'), clock: { now, zone: textOf('UTC') }, facts, short: must(parseText(`#p${number}a1b2`)), round: countOf(1),
        change, argument, earlier: [], recent: { kind: 'turns', entries: recentOf(parseRowsOrEmpty(row['recent']), now) },
    };
}

export function caseOf(row: Row, number: Count, mint: () => FactId): ReviewCase | null {
    const [id, label, gold] = [parseFilledTextOrNull(row['id']), REVIEW_LABELS.find((each) => each === row['label']), VERDICTS.find((each) => each === row['gold'])];
    const material = materialOf(row, number, mint);
    return id === null || label === undefined || gold === undefined || material === null ? null : { id, label, gold, material };
}

export function corpusOf(lines: readonly Text[], mint: () => FactId): Corpus {
    const cases: ReviewCase[] = [];
    for (const [at, line] of lines.entries()) {
        if (line.trim() === '') continue;
        const row = parseLine(line);
        const made = row === null ? null : caseOf(row, countOf(cases.length + 1), mint);
        if (made === null) return { kind: 'refused', line: countOf(at + 1), why: textOf('the line is not a review case') };
        if (made.gold !== GOLD_OF[made.label]) return { kind: 'refused', line: countOf(at + 1), why: textOf(`case ${made.id}: the label ${made.label} has the gold ${GOLD_OF[made.label]}, not ${made.gold}`) };
        cases.push(made);
    }
    return { kind: 'corpus', cases };
}
