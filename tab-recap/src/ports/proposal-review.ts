import type { Text, Unknown, Usd } from '@stateforge-labs/session-ledger';

export interface Reviewed {
    readonly kind: 'reviewed';
    readonly text: Text;
    readonly costUsd: Usd;
}

export type ReviewAnswer = Reviewed | Unknown;

export interface Reviewers {
    readonly backend: Text;
    review(document: Text): Promise<ReviewAnswer>;
}
