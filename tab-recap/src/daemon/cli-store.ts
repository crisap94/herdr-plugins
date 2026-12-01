import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { readsScopes, scopedStore } from '#src/adapters/db/scoped-reads.ts';
import type { NewerDatabase, StaleDatabase } from '#src/adapters/db/open.ts';
import type { Messages } from '#src/i18n/index.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseText, type Text } from '@stateforge-labs/session-ledger';
import { systemConfig, type Config } from './config.ts';

export type CliOpened = Store | NewerDatabase | StaleDatabase;

export function openCliStore(config: Config = systemConfig()): CliOpened {
    const settings = config.loadSettings();
    const opened = openStoreAt(databaseFile(config.stateDirectory()), { closedDays: settings.closedLaneDays }, 'reader');
    if (opened.kind !== 'ready' || readsScopes(settings) === 'off') {
        return opened;
    }
    opened.scopes.enable('reads');
    return scopedStore(opened);
}

export const notReadyText = (opened: NewerDatabase | StaleDatabase, messages: Messages): Text =>
    must(parseText(opened.kind === 'newer-store' ? messages.database.newer(opened.backup === null ? null : must(parseText(opened.backup))) : messages.database.stale(opened.found, opened.known)));

export function release(opened: NewerDatabase | StaleDatabase): void {
    if (opened.kind === 'newer-store') {
        opened.db.close();
        return;
    }
    opened.close();
}

export function notReadyLine(opened: NewerDatabase | StaleDatabase, messages: Messages): Text {
    release(opened);
    return notReadyText(opened, messages);
}
