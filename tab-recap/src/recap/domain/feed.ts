import { countOf, textOf, type ClosedWhy, type Count, type Section, type Text } from '@stateforge-labs/session-ledger';

export type FeedVerdict = 'accepted' | 'rejected' | 'asked';

export interface VerdictItem {
    readonly kind: 'verdict';
    readonly proposal: Text;
    readonly asks: 'close' | 'add';
    readonly subject: Text;
    readonly verdict: FeedVerdict;
    readonly reason: Text | null;
}

export interface ClosedItem {
    readonly kind: 'closed';
    readonly fact: Text;
    readonly why: ClosedWhy;
    readonly text: Text;
}

export interface AddedItem {
    readonly kind: 'added';
    readonly fact: Text;
    readonly section: Section;
    readonly text: Text;
}

export interface UpdatedItem {
    readonly kind: 'updated';
    readonly fact: Text;
    readonly section: Section;
    readonly text: Text;
}

export type FeedItem = VerdictItem | ClosedItem | AddedItem | UpdatedItem;

const HEAD = textOf('tab-recap, since your last prompt:');
const SUBJECT_CHARS = countOf(140);
const REASON_CHARS = countOf(200);
const ENCODER = new TextEncoder();

const SECTION_NAMES: Readonly<Record<Section, Text>> = {
    goal: textOf('goal'),
    now: textOf('now note'),
    needs: textOf('need'),
    done: textOf('done note'),
    decisions: textOf('decision'),
    next: textOf('next step'),
    links: textOf('link'),
    rules: textOf('rule'),
};

const VERDICT_WORDS: Readonly<Record<FeedVerdict, Text>> = {
    accepted: textOf('accepted'),
    rejected: textOf('rejected'),
    asked: textOf('answered with a question'),
};

const clipped = (text: Text, chars: Count): Text => {
    const flat = text.replaceAll(/\s+/gu, ' ').trim();
    const letters = Array.from(flat);
    return textOf(letters.length <= chars ? flat : `${letters.slice(0, chars - 1).join('')}…`);
};

const bytesOf = (text: Text): Count => countOf(ENCODER.encode(text).byteLength);

const lineOf = (item: FeedItem): Text => {
    switch (item.kind) {
        case 'verdict': {
            const reason = item.reason === null ? '' : `: ${clipped(item.reason, REASON_CHARS)}`;
            return textOf(`- your proposal ${item.proposal} to ${item.asks} "${clipped(item.subject, SUBJECT_CHARS)}" was ${VERDICT_WORDS[item.verdict]}${reason}`);
        }
        case 'closed':
            return textOf(`- ${item.fact} closed (${item.why}): ${clipped(item.text, SUBJECT_CHARS)}`);
        case 'added':
            return textOf(`- new ${SECTION_NAMES[item.section]} ${item.fact}: ${clipped(item.text, SUBJECT_CHARS)}`);
        case 'updated':
            return textOf(`- updated ${SECTION_NAMES[item.section]} ${item.fact}: ${clipped(item.text, SUBJECT_CHARS)}`);
        default:
            return item satisfies never;
    }
};

const moreLine = (left: Count): Text => textOf(`- and ${left} more: recap_open lists them`);

export function feedTextOf(items: readonly FeedItem[], budget: Count): Text | null {
    if (items.length === 0) {
        return null;
    }
    const lines = items.map(lineOf);
    const taken: Text[] = [];
    let used = bytesOf(HEAD);
    for (const line of lines) {
        const next = bytesOf(textOf(`\n${line}`));
        const left = lines.length - taken.length - 1;
        const reserve = left === 0 ? 0 : bytesOf(textOf(`\n${moreLine(countOf(left))}`));
        if (used + next + reserve > budget) {
            break;
        }
        taken.push(line);
        used = countOf(used + next);
    }
    const rest = lines.length - taken.length;
    const text = textOf([HEAD, ...taken, ...(rest === 0 ? [] : [moreLine(countOf(rest))])].join('\n'));
    return bytesOf(text) <= budget ? text : HEAD;
}
