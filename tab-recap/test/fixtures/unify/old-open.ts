import { storeOver } from '#src/adapters/db/database.ts';
import { openDatabase, openForRole } from '#src/adapters/db/open.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';

const OLD = MIGRATIONS.slice(0, 20);
const path = fsPathOf(process.argv[2] ?? '');
const kinds: string[] = [];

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
