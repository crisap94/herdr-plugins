import { must } from '@stateforge-labs/session-ledger';
import { parseDirectory } from '@stateforge-labs/session-ledger';
import { storeRead } from '#test/db/support.ts';
import type { Directory } from '@stateforge-labs/session-ledger';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { latestVersion } from '@stateforge-labs/session-ledger-sqlite/unstable/migrate.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { databaseFile } from '#src/adapters/db/database.ts';
import { openStateAt } from '#src/daemon/state.ts';
import type { Notice, NotifierPort } from '#src/ports/notifier.ts';
import { openFixture, scratchDir } from './support.ts';
import { everyShape, put, sections } from './import/support.ts';
import { tabId } from '#test/support/ids.ts';

const recorder = (): { notifier: NotifierPort; told: string[]; lines: string[] } => {
    const told: string[] = [];
    return { told, lines: [], notifier: { notify: (_title, body): Promise<Notice> => { told.push(body); return Promise.resolve({ kind: 'shown' }); } } };
};

test('the daemon starts on a state directory of the old files: it imports once, says so, and the files move aside', async () => {
    const dir = scratchDir('daemon-import');
    try {
        everyShape(dir);
        const { notifier, told } = recorder();
        const lines: string[] = [];
        const store = await openStateAt(must(parseDirectory(dir)), notifier, (line) => { lines.push(line); });
        if (store === null) {
            assert.fail('the daemon starts');
        }
        assert.match(lines.join('\n'), /imported 6 recaps, 3 views, 3 old requests dropped; the files are in .*legacy-files-/);
        assert.deepEqual(told, []);
        assert.equal(storeRead(store.records.readRecap(tabId('w1:t1')))?.tasks.at(0)?.sections?.goal, 'ship');
        store.close();
        assert.ok(!existsSync(join(dir, 'recaps')));
        const again = await openStateAt(must(parseDirectory(dir)), notifier, (line) => { lines.push(line); });
        assert.notEqual(again, null, 'a second start does not import again, and starts');
        again?.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a failed import: logged, shown on screen, the daemon does not run, the files are untouched', async () => {
    const dir = scratchDir('daemon-failed');
    try {
        everyShape(dir);
        put(dir, 'recaps', 'w1_t1.json', { tab: 'w1:t1', lanes: [], at: 1, running: false, backend: null, error: null, costUsd: 0, tasks: [{ id: 't1', name: '', lanes: [], sections: { ...sections, now: ['1', '2', '3', '4'] }, markdown: 'x' }] });
        const { notifier, told } = recorder();
        const lines: string[] = [];
        assert.equal(await openStateAt(must(parseDirectory(dir)), notifier, (line) => { lines.push(line); }), null);
        assert.match(lines.join('\n'), /could not move the state files into the database .*recap w1:t1.*untouched/);
        assert.equal(told.length, 1);
        assert.ok(existsSync(join(dir, 'recaps')));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a database newer than this plugin: the daemon says which backup to restore, shows it, and does not run', async () => {
    const dir = scratchDir('daemon-newer');
    const locale = process.env['TAB_RECAP_LOCALE'];
    process.env['TAB_RECAP_LOCALE'] = 'en';
    try {
        const db = openFixture(databaseFile(dir as Directory));
        db.exec(`PRAGMA user_version = ${latestVersion(MIGRATIONS) + 1}`);
        db.close();
        const { notifier, told } = recorder();
        const lines: string[] = [];
        assert.equal(await openStateAt(must(parseDirectory(dir)), notifier, (line) => { lines.push(line); }), null);
        assert.match(told.join(), /database is newer than this plugin — restore a backup or upgrade/);
        assert.match(lines.join(), /newer than this plugin/);
    } finally {
        if (locale === undefined) {
            delete process.env['TAB_RECAP_LOCALE'];
        } else {
            process.env['TAB_RECAP_LOCALE'] = locale;
        }
        rmSync(dir, { recursive: true, force: true });
    }
});

const modeOf = (path: string): number => statSync(path).mode & 0o777;

test('the daemon keeps its state folder, its store and the store\'s write-ahead files to the owner alone', async () => {
    const dir = scratchDir('daemon-modes');
    try {
        chmodSync(dir, 0o755);
        const { notifier } = recorder();
        const store = await openStateAt(must(parseDirectory(dir)), notifier, () => undefined);
        if (store === null) {
            assert.fail('the daemon starts');
        }
        const file = databaseFile(must(parseDirectory(dir)));
        assert.equal(modeOf(dir), 0o700);
        assert.equal(modeOf(file), 0o600);
        for (const side of [`${file}-wal`, `${file}-shm`].filter((path) => existsSync(path))) {
            assert.equal(modeOf(side), 0o600, side);
        }
        store.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
