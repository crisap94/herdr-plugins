import type { Database } from 'bun:sqlite';
import type { AskBook, AskDraft } from '#src/ports/ask-ledger.ts';
import type { HandoffAsk, HandoffAskQueue, HandoffAskRecord } from '#src/ports/requests.ts';
import type { Instant } from '@stateforge-labs/session-ledger';
import { textOf } from '@stateforge-labs/session-ledger';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { handoffIdOf } from './handoff-ids.ts';
import { ids } from './uuid7.ts';

export interface HandoffStart {
    readonly now: () => Instant;
    readonly start: (row: HandoffAskRecord) => void;
}

export class HandoffQueueRepository implements HandoffAskQueue {
    private readonly db: Database;
    private readonly asks: AskBook;
    private readonly begin: HandoffStart;

    constructor(db: Database, asks: AskBook, begin: HandoffStart) {
        this.db = db;
        this.asks = asks;
        this.begin = begin;
    }

    queueHandoff(ask: AskDraft, request: HandoffAsk): void {
        const row: HandoffAskRecord = { ...request, id: handoffIdOf(ids.next()), at: this.begin.now() };
        writeTransaction(this.db, () => {
            this.asks.record(ask);
            this.asks.attach(ask, textOf(row.id));
        });
        this.begin.start(row);
    }
}
