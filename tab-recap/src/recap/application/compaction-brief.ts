import type { BriefWriter } from '#src/ports/compaction-briefs.ts';
import { isUnknown } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { forbiddenIn } from '@stateforge-labs/session-ledger';
import { FORBIDDEN, FORBIDDEN_PATTERNS } from '#src/recap/domain/forbidden-words.ts';
import { MESSAGE_LIMIT as BRIEF_LIMIT } from '@stateforge-labs/recap-view';
import { must } from '@stateforge-labs/session-ledger';
import { parseCount, type Count } from '@stateforge-labs/session-ledger';
import { parseText, type Text } from '@stateforge-labs/session-ledger';
import type { Presence } from '#src/recap/domain/presence.ts';

export { FORBIDDEN };

export type Vetted = { readonly kind: 'ok'; readonly text: Text } | { readonly kind: 'bad'; readonly why: Text };

const EMPTY = must(parseText(''));
const EMPTY_ANSWER = must(parseText('the answer is empty'));
const LIMIT = must(parseCount(BRIEF_LIMIT));

function cut(text: Text, limit: Count): Text {
    const head = text.slice(0, limit);
    const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '));
    if (sentence > 0) {
        return must(parseText(head.slice(0, sentence + 1)));
    }
    return must(parseText(/[.?!]$/u.test(head) ? head : head.slice(0, Math.max(1, head.lastIndexOf(' ')))));
}

export function vetted(answer: Text, own: Text = EMPTY): Vetted {
    const line = must(parseText(answer.replace(/\s+/gu, ' ').trim()));
    if (line === '') {
        return { kind: 'bad', why: EMPTY_ANSWER };
    }
    const word = forbiddenIn(line, own, FORBIDDEN_PATTERNS)[0];
    return word === undefined ? { kind: 'ok', text: line.length <= LIMIT ? line : cut(line, LIMIT) } : { kind: 'bad', why: must(parseText(`the answer says "${word}"`)) };
}

export interface BriefDeskDeps {
    readonly writer: () => BriefWriter | null;
    log(line: Text): void;
}

export interface Written {
    readonly text: Text | null;
    readonly why: Text | null;
}

export class BriefDesk {
    private readonly deps: BriefDeskDeps;

    constructor(deps: BriefDeskDeps) {
        this.deps = deps;
    }

    enabled(): Presence {
        return this.deps.writer() === null ? 'absent' : 'present';
    }

    job(): Text | null {
        const job = this.deps.writer()?.job ?? null;
        return job === null ? null : must(parseText(job));
    }

    async write(document: Text, own: Text = EMPTY, correction?: Text): Promise<Written> {
        const writer = this.deps.writer();
        if (writer === null) {
            return { text: null, why: null };
        }
        const answered = await writer.write(document, correction);
        const checked = isUnknown(answered) ? { kind: 'bad' as const, why: must(parseText(saying(answered.why))) } : vetted(must(parseText(answered.text)), own);
        if (checked.kind === 'ok') {
            return { text: checked.text, why: null };
        }
        this.deps.log(must(parseText(`compaction brief: ${writer.backend} gave none (${checked.why}); the template is used`)));
        return { text: null, why: checked.why };
    }
}
