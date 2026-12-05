import { textOf, type Text } from '@stateforge-labs/session-ledger';
import type { ProposalCloseWhy, ProposalSection } from '#src/ports/agent-tools.ts';

export interface CloseChange {
    readonly kind: 'close';
    readonly fact: Text;
    readonly why: ProposalCloseWhy;
}

export interface AddChange {
    readonly kind: 'add';
    readonly section: ProposalSection;
    readonly text: Text;
    readonly why: Text | null;
}

export type Payload = CloseChange | AddChange;

type Fields = Readonly<Record<string, unknown>>;

const CLOSE_WHYS: readonly ProposalCloseWhy[] = ['done', 'answered', 'wrong', 'superseded'];

const SECTIONS: readonly ProposalSection[] = ['needs', 'decisions', 'next', 'now', 'links', 'done'];

const isFields = (input: unknown): input is Fields => typeof input === 'object' && input !== null;

export const payloadText = (payload: Payload): Text => textOf(JSON.stringify(payload));

export function payloadOf(raw: Text): Payload | null {
    const parsed: unknown = JSON.parse(raw);
    if (!isFields(parsed)) {
        return null;
    }
    if (parsed['kind'] === 'close') {
        const why = CLOSE_WHYS.find((each) => each === parsed['why']);
        return typeof parsed['fact'] === 'string' && why !== undefined ? { kind: 'close', fact: textOf(parsed['fact']), why } : null;
    }
    const section = SECTIONS.find((each) => each === parsed['section']);
    if (parsed['kind'] !== 'add' || section === undefined || typeof parsed['text'] !== 'string') {
        return null;
    }
    return { kind: 'add', section, text: textOf(parsed['text']), why: typeof parsed['why'] === 'string' ? textOf(parsed['why']) : null };
}
