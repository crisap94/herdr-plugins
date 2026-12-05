import type { Database } from 'bun:sqlite';
import { desc, eq } from 'drizzle-orm';
import { causeOf, must, parseText, unknown, type Applied, type Instant, type TaskId, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import { writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import type { LedgerAdditions } from '#src/ports/proposal-rows.ts';
import { parseRunId } from '#src/recap/domain/run-ids.ts';
import { chapter, run as runs } from './drizzle/index.ts';
import type { LedgerRepository } from './ledger.ts';
import { mintFactId } from './ledger-rows.ts';
import { ormOf, type Orm } from './orm.ts';
import { typeIdOf } from './typeid.ts';

export class LedgerAdditionsRepository implements LedgerAdditions {
    private readonly db: Database;
    private readonly orm: Orm;
    private readonly ledger: LedgerRepository;

    constructor(db: Database, ledger: LedgerRepository) {
        this.db = db;
        this.orm = ormOf(db);
        this.ledger = ledger;
    }

    add(task: TaskId, at: Instant, language: Text, op: Parameters<LedgerAdditions['add']>[3]): Applied | Unknown {
        return writeTransaction(this.db, () => {
            const latest = this.orm.select({ id: runs.id }).from(runs).innerJoin(chapter, eq(chapter.id, runs.chapterId)).where(eq(chapter.tabId, task.scope)).orderBy(desc(runs.id)).limit(1).get();
            if (latest === undefined) {
                return unknown({ why: 'not-found', what: must(parseText(`${task.scope} has no run yet`)) });
            }
            const id = parseRunId(typeIdOf('run', latest.id));
            if (id.kind === 'err') {
                return unknown({ why: 'unreadable', detail: causeOf(must(parseText('the latest run of the scope has no valid id'))) });
            }
            return this.ledger.apply({ id: id.value, task, at, language, mint: mintFactId }, [op]);
        });
    }
}
