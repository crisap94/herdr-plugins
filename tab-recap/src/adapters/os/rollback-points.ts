import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { countOf, instant, must, parseDirectory, parseText, type Count, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';

export const ROLLBACK_FOLDER = 'rollback';
export const STORE_FILE_NAME = 'tab-recap.db';

const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const POINT_SUFFIX = /^\.v(\d+)\.(\d{8}T\d{6}Z)$/;

type Ordering = -1 | 0 | 1;

export interface RollbackPointFile {
    readonly path: FsPath;
    readonly version: Count;
    readonly takenAt: Instant;
}

const instantOfStamp = (stamp: Text): Instant | null => {
    const iso = stamp.replace(STAMP, '$1-$2-$3T$4:$5:$6Z');
    const at = Date.parse(iso);
    return iso === stamp || Number.isNaN(at) ? null : instant(at);
};

const newestFirst = (a: RollbackPointFile, b: RollbackPointFile): Ordering => {
    if (a.takenAt === b.takenAt) {
        return 0;
    }
    return a.takenAt > b.takenAt ? -1 : 1;
};

export const rollbackFolderOf = (root: Directory): Directory => must(parseDirectory(join(root, ROLLBACK_FOLDER)));

function pointOf(folder: Directory, store: Text, name: Text): RollbackPointFile | null {
    const match = POINT_SUFFIX.exec(name.slice(store.length));
    const stamp = match?.[2];
    if (!name.startsWith(store) || match === null || stamp === undefined) {
        return null;
    }
    const takenAt = instantOfStamp(must(parseText(stamp)));
    return takenAt === null ? null : { path: fsPathOf(join(folder, name)), version: countOf(Number(match[1])), takenAt };
}

export function pointsIn(root: Directory): readonly RollbackPointFile[] {
    const folder = rollbackFolderOf(root);
    const store = must(parseText(STORE_FILE_NAME));
    let names: readonly Text[] = [];
    try {
        names = readdirSync(folder).flatMap((name) => (name === '' ? [] : [must(parseText(name))]));
    } catch {
        return [];
    }
    return names.flatMap((name) => pointOf(folder, store, name) ?? []).toSorted(newestFirst);
}
