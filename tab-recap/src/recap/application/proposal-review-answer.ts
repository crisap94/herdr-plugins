import { textOf, type Text } from '@stateforge-labs/session-ledger';
import type { ProposalVerdict } from '#src/ports/agent-tools.ts';
import { reasonFit, REASON_WORDS } from '#src/recap/domain/proposal.ts';

export interface ReadAnswer {
    readonly kind: 'read';
    readonly verdict: ProposalVerdict;
    readonly reason: Text;
}

export interface Unreadable {
    readonly kind: 'unreadable';
    readonly why: Text;
}

export type Reading = ReadAnswer | Unreadable;

type Fields = Readonly<Record<string, unknown>>;

interface Said {
    readonly verdict: ProposalVerdict | null;
    readonly reason: Text | null;
}

const VERDICTS: readonly ProposalVerdict[] = ['accepted', 'rejected', 'asked'];

const isFields = (input: unknown): input is Fields => typeof input === 'object' && input !== null && !Array.isArray(input);

function saidIn(answer: Text): Said | null {
    const attempts = [answer, answer.slice(Math.max(0, answer.indexOf('{')), answer.lastIndexOf('}') + 1)];
    for (const attempt of attempts) {
        try {
            const parsed: unknown = JSON.parse(attempt);
            if (isFields(parsed)) {
                return { verdict: VERDICTS.find((each) => each === parsed['verdict']) ?? null, reason: typeof parsed['reason'] === 'string' ? textOf(parsed['reason'].trim()) : null };
            }
        } catch {
            continue;
        }
    }
    return null;
}

const unreadable = (why: Text): Reading => ({ kind: 'unreadable', why });

export function readAnswer(answer: Text): Reading {
    const said = saidIn(answer);
    if (said === null) {
        return unreadable(textOf('the answer is not one JSON object {"verdict": …, "reason": …}'));
    }
    const { verdict, reason } = said;
    if (verdict === null) {
        return unreadable(textOf('"verdict" must be accepted, rejected or asked'));
    }
    if (reason === null || reasonFit(reason) === 'empty') {
        return unreadable(textOf('"reason" is missing: say in a few words what shows it, or what is wrong or missing'));
    }
    return reasonFit(reason) === 'long' ? unreadable(textOf(`"reason" has more than ${REASON_WORDS} words: shorten it`)) : { kind: 'read', verdict, reason };
}

export function repairDocument(document: Text, answer: Text, why: Text): Text {
    return textOf([document, '', '<previous-answer>', answer, '</previous-answer>', '', '<refused>', `- ${why}`, '</refused>', '', 'Your previous answer, in <previous-answer>, was refused, as <refused> says. Answer again with the whole JSON object.'].join('\n'));
}
