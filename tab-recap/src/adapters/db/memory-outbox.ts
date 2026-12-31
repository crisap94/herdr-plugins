import type { Database } from 'bun:sqlite';
import { and, asc, eq, lte } from 'drizzle-orm';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { countOf, instant, must, parseText, type Count, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { OutboxCounts } from '#src/ports/memory-tools.ts';
import { memoryDocument, memoryOutbox, type DocumentState, type OutboxIntent, type OutboxState } from './drizzle/memory.ts';
import { ormOf, type Orm } from './orm.ts';

export type { OutboxCounts };

export interface OutboxEntry {
    readonly fact: Text;
    readonly bank: Text;
    readonly intent: OutboxIntent;
    readonly document: Text | null;
    readonly updatedAt: Instant;
}

export interface OutboxRow extends OutboxEntry {
    readonly attempts: Count;
    readonly nextAt: Instant;
    readonly state: OutboxState;
    readonly lastError: Text | null;
}

export interface OutboxFailure {
    readonly fact: Text;
    readonly bank: Text;
    readonly attempts: Count;
    readonly nextAt: Instant;
    readonly state: OutboxState;
    readonly lastError: Text;
    readonly now: Instant;
}

const DEFAULT_DUE_LIMIT = countOf(50);

export class MemoryOutboxRepository {
    private readonly db: Database;
    private readonly orm: Orm;

    constructor(db: Database) {
        this.db = db;
        this.orm = ormOf(db);
    }

    enqueue(entries: readonly OutboxEntry[]): void {
        if (entries.length === 0) {
            return;
        }
        writeTransaction(this.db, () => {
            for (const entry of entries) {
                this.orm.insert(memoryOutbox).values({
                    fact: entry.fact,
                    bank: entry.bank,
                    intent: entry.intent,
                    document: entry.document,
                    attempts: 0,
                    nextAt: entry.updatedAt,
                    state: 'waiting',
                    lastError: null,
                    updatedAt: entry.updatedAt,
                }).onConflictDoUpdate({
                    target: [memoryOutbox.fact, memoryOutbox.bank],
                    set: {
                        intent: entry.intent,
                        document: entry.document,
                        attempts: 0,
                        nextAt: entry.updatedAt,
                        state: 'waiting',
                        lastError: null,
                        updatedAt: entry.updatedAt,
                    },
                }).run();
            }
        });
    }

    due(now: Instant, limit: Count = DEFAULT_DUE_LIMIT): readonly OutboxRow[] {
        return this.orm.select().from(memoryOutbox)
            .where(and(eq(memoryOutbox.state, 'waiting'), lte(memoryOutbox.nextAt, now)))
            .orderBy(asc(memoryOutbox.nextAt), asc(memoryOutbox.fact))
            .limit(limit)
            .all()
            .map((row) => ({
                fact: must(parseText(row.fact)),
                bank: must(parseText(row.bank)),
                intent: row.intent,
                document: row.document === null ? null : must(parseText(row.document)),
                attempts: countOf(row.attempts),
                nextAt: instant(row.nextAt),
                state: row.state,
                lastError: row.lastError === null ? null : must(parseText(row.lastError)),
                updatedAt: instant(row.updatedAt),
            }));
    }

    markDocument(fact: Text, bank: Text, state: DocumentState, now: Instant): void {
        writeTransaction(this.db, () => {
            this.orm.insert(memoryDocument).values({ fact, bank, state, updatedAt: now })
                .onConflictDoUpdate({
                    target: [memoryDocument.fact, memoryDocument.bank],
                    set: { state, updatedAt: now },
                }).run();
            this.orm.delete(memoryOutbox).where(and(eq(memoryOutbox.fact, fact), eq(memoryOutbox.bank, bank))).run();
        });
    }

    recordFailure(failure: OutboxFailure): void {
        writeTransaction(this.db, () => {
            this.orm.update(memoryOutbox).set({
                attempts: failure.attempts,
                nextAt: failure.nextAt,
                state: failure.state,
                lastError: failure.lastError,
                updatedAt: failure.now,
            }).where(and(eq(memoryOutbox.fact, failure.fact), eq(memoryOutbox.bank, failure.bank))).run();
        });
    }

    banksHolding(fact: Text): readonly Text[] {
        return this.orm.select({ bank: memoryDocument.bank }).from(memoryDocument)
            .where(and(eq(memoryDocument.fact, fact), eq(memoryDocument.state, 'retained')))
            .all()
            .map((row) => must(parseText(row.bank)));
    }

    knownBanks(): readonly Text[] {
        const retained = this.orm.select({ bank: memoryDocument.bank }).from(memoryDocument)
            .where(eq(memoryDocument.state, 'retained'))
            .all()
            .map((row) => must(parseText(row.bank)));
        const queued = this.orm.select({ bank: memoryOutbox.bank }).from(memoryOutbox)
            .where(eq(memoryOutbox.intent, 'retain'))
            .all()
            .map((row) => must(parseText(row.bank)));
        return [...new Set<Text>([...retained, ...queued])];
    }

    counts(): OutboxCounts {
        const rows = this.orm.select({ state: memoryOutbox.state }).from(memoryOutbox).all();
        let waiting = 0;
        let failed = 0;
        for (const row of rows) {
            if (row.state === 'waiting') waiting += 1;
            if (row.state === 'failed') failed += 1;
        }
        return { waiting: countOf(waiting), failed: countOf(failed) };
    }
}
