import { connect, writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { threadData } from '#test/support/threads.ts';

const db = connect(threadData() as string);
writeTransaction(db, () => db.exec('INSERT INTO t VALUES (1)'));
db.close();
