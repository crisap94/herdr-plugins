import type { Store } from '#src/adapters/db/database.ts';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { importFilesAt } from '#src/adapters/db/import/import-files.ts';
import { LegacyStoreFiles } from '#src/adapters/db/import/legacy-files.ts';
import { takeRollbackPoint } from '#src/adapters/db/merge/rollback-point.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { must } from '@stateforge-labs/session-ledger';
import type { NotifierPort } from '#src/ports/notifier.ts';
import type { Directory } from '@stateforge-labs/session-ledger';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { parseText } from '@stateforge-labs/session-ledger';
import { instant } from '@stateforge-labs/session-ledger';
import { loadSettings, messagesOf } from './config.ts';
import { parseLine, type Line } from './slots.ts';

export const OWN_PID: Pid = must(parsePid(process.pid));

async function refuse(notifier: NotifierPort, log: (line: Line) => void, why: Line): Promise<null> {
    log(why);
    await notifier.notify(must(parseText('Tab Recap')), must(parseText(why)));
    return null;
}

export async function openStateAt(root: Directory, notifier: NotifierPort, log: (line: Line) => void): Promise<Store | null> {
    const version = codeVersion();
    const say = parseLineSink.bind(undefined, log);
    const point = takeRollbackPoint(root);
    if (point.kind === 'failed') {
        return refuse(notifier, log, parseLine(`tab-recap: ${messagesOf().rollback.refusedCopy(point.why)}`));
    }
    if (point.kind === 'taken') {
        log(parseLine(`took a rollback copy of the v${point.point.version} store before upgrading it: ${point.point.path}`));
    }
    const store = openStoreAt(databaseFile(root), { daemonVersion: version, log: say, closedDays: loadSettings().closedLaneDays });
    if (store.kind === 'newer-store') {
        store.db.close();
        return refuse(notifier, log, parseLine(`tab-recap: ${messagesOf().database.newer(store.backup === null ? null : must(parseText(store.backup)))}`));
    }
    const outcome = importFilesAt(store, new LegacyStoreFiles(must(parseFsPath(root))), { now: () => instant(Date.now()) });
    if (outcome.kind === 'failed') {
        store.close();
        return refuse(notifier, log, parseLine(`tab-recap: could not move the state files into the database (${outcome.why}); they are untouched`));
    }
    if (outcome.kind === 'imported') {
        const { report } = outcome;
        log(parseLine(`imported ${report.recaps} recaps, ${report.views} views, ${report.requests + report.visibility} requests; the files are in ${outcome.movedTo ?? '?'}`));
    }
    return store;
}

export type LineSink = (line: Line) => void;

export function parseLineSink(log: LineSink, line: unknown): Line {
    const parsed = parseLine(line);
    log(parsed);
    return parsed;
}
