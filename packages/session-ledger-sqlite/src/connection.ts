import { Database } from 'bun:sqlite';

export const IN_MEMORY = ':memory:';

export const BUSY_PRAGMA = 'PRAGMA busy_timeout = 2000';

export const CHECKPOINT_PRAGMA = 'PRAGMA wal_checkpoint(TRUNCATE)';

export function connect(path: string): Database {
    const db = new Database(path);
    db.exec(BUSY_PRAGMA);
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA synchronous = FULL');
    return db;
}

export function closeDatabase(db: Database): void {
    db.exec(CHECKPOINT_PRAGMA);
    db.close();
}

export function connectReadOnly(path: string): Database {
    const db = new Database(path, { readonly: true });
    db.exec(BUSY_PRAGMA);
    return db;
}

export function writeTransaction<T>(db: Database, work: () => T): T {
    if (db.inTransaction) {
        return work();
    }
    db.exec('BEGIN IMMEDIATE');
    try {
        const done = work();
        db.exec('COMMIT');
        return done;
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

const queues = new WeakMap<Database, Promise<void>>();

const rollbackIfOpen = (db: Database): void => {
    if (db.inTransaction) {
        db.exec('ROLLBACK');
    }
};

export function writeTransactionAsync<T>(db: Database, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(db) ?? Promise.resolve();
    const run = previous.then(async (): Promise<T> => {
        if (db.inTransaction) {
            return work();
        }
        db.exec('BEGIN IMMEDIATE');
        try {
            const done = await work();
            db.exec('COMMIT');
            return done;
        } catch (error) {
            rollbackIfOpen(db);
            throw error;
        }
    });
    queues.set(db, run.then(() => undefined, () => undefined));
    return run;
}
