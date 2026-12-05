import { chmodSync, existsSync, statSync } from 'node:fs';
import type { Directory } from '@stateforge-labs/session-ledger';

const OWNER_ONLY_FOLDER = 0o700;

export function keepFolderOwnerOnly(folder: Directory): void {
    if (existsSync(folder) && (statSync(folder).mode & 0o777) !== OWNER_ONLY_FOLDER) {
        chmodSync(folder, OWNER_ONLY_FOLDER);
    }
}
