import { openDatabase } from '#src/adapters/db/open.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { threadData } from '#test/support/threads.ts';

const opened = openDatabase(fsPathOf(threadData() as string));
if (opened.kind !== 'ready') {
    throw new Error(`the database did not open: ${opened.kind}`);
}
opened.db.close();
