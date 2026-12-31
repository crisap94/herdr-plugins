import { IN_MEMORY } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { storeOver } from '../database.ts';
import { openDatabase } from '../open.ts';
import { compareLegacyFiles } from './import-files.ts';
import { LegacyStoreFiles } from './legacy-files.ts';
import { must } from '@stateforge-labs/session-ledger';
import { fsPathOf, parseFsPath } from '#src/recap/domain/fs-path.ts';
import { instant } from '@stateforge-labs/session-ledger';

const directory = process.argv.slice(2).find((argument) => !argument.startsWith('--'));
if (directory === undefined) {
    process.stderr.write('usage: node src/adapters/db/import/dry-run.ts [--dry-run] <state-dir>\n');
    process.exit(2);
}
const opened = openDatabase(fsPathOf(IN_MEMORY));
if (opened.kind !== 'ready') {
    throw new Error('an in-memory database cannot be newer');
}
const report = compareLegacyFiles(storeOver(opened.db), new LegacyStoreFiles(must(parseFsPath(directory))), instant(Date.now()));
process.stdout.write(`recaps ${report.recaps} · views ${report.views} · requests dropped ${report.requests} · visibility requests dropped ${report.visibility} · hidden.json ${report.hidden === 'present' ? 'yes' : 'no'}\n`);
process.stdout.write(`${report.differences.length === 0 ? 'no differences' : `${report.differences.length} difference(s):\n${report.differences.map((line) => `  ${line}`).join('\n')}`}\n`);
process.exitCode = report.differences.length === 0 ? 0 : 1;
