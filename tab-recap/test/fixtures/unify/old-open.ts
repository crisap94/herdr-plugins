import { connect } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { migrate } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { storeOver } from '#src/adapters/db/database.ts';
import { openDatabase, openForRole } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';

const OLD = MIGRATIONS.slice(0, 20);
const path = fsPathOf(process.argv[2] ?? '');
const kinds: string[] = [];

function oldDesktopDaemon(): string {
    const db = connect(path);
    try {
        migrate(db, OLD);
        db.prepare("INSERT INTO request (id, at, kind, target) VALUES (randomblob(16), 1, 'refresh', 'x')").run();
        return 'wrote';
    } catch (error) {
        return `refused ${error instanceof Error ? error.message : String(error)}`;
    } finally {
        db.close();
    }
}

if (process.argv[3] === 'desktop-daemon') {
    process.stdout.write(`${oldDesktopDaemon()}\n`);
    process.exit(0);
}

const opened = openDatabase(path, OLD);
kinds.push(opened.kind);
if (opened.kind === 'ready') {
    storeOver(opened.db).close();
} else {
    opened.db.close();
}
const reader = openForRole(path, OLD, 'reader');
kinds.push(reader.kind);
if (reader.kind === 'ready') {
    storeOver(reader.db).close();
} else if (reader.kind === 'stale-store') {
    reader.close();
} else {
    reader.db.close();
}
process.stdout.write(`${kinds.join(' ')}\n`);
