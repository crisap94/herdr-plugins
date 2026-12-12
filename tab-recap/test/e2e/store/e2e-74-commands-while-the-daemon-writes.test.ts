import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { runCliInThread } from '#test/support/cli-thread.ts';
import { add } from '../support/engine-world.ts';
import { recapDaemonWorld, type RecapDaemonWorld } from '../support/recap-daemon-world.ts';
import type { Ran } from '../support/daemon-world.ts';

const TABS = Array.from({ length: 12 }, (_, at) => `w1:t${at + 2}`);
const FIRST = JSON.stringify({ ops: [add('goal', 'Add a cart to the shop', 'Add a cart to the shop')] });
const LOCKED = /database is locked|SQLITE_BUSY/iu;

describe('commands run while the daemon writes', () => {
    let world: RecapDaemonWorld;
    let ran: readonly Ran[] = [];
    let status: readonly Ran[] = [];

    const asTab = async (tab: string, ...args: readonly string[]): Promise<Ran> => {
        const env = { ...world.world.env, HERDR_PLUGIN_CONTEXT_JSON: JSON.stringify({ tab_id: tab, pane_id: `${tab}.p` }) };
        const done = await runCliInThread(args, env);
        return { code: done.status, stdout: done.stdout, stderr: done.stderr };
    };

    before(async () => {
        world = await recapDaemonWorld({ TAB_RECAP_RUN_PACING: 'turn', TAB_RECAP_COMPACT_NOTE: 'skip' });
        world.model.answer(1, FIRST);
        world.model.answer('default', JSON.stringify({ ops: [] }));
        world.typing();
        world.announce(['w1:p1']);
        world.grow(1);
        await world.start();
    });

    after(async () => {
        await world.close();
    });

    test('the daemon records the first turn and keeps the store in WAL mode', { timeout: 30_000 }, async () => {
        world.turn();
        await world.until(() => (world.rows('SELECT id FROM run').length === 1 ? true : undefined), 'the first run');
        assert.deepEqual(world.rows('PRAGMA journal_mode').map((row) => row['journal_mode']), ['wal']);
    });

    test('twelve tabs ask for their column while the daemon keeps writing runs: every command exits 0 and says what it did', { timeout: 30_000 }, async () => {
        const asking = TABS.map((tab) => asTab(tab, 'column'));
        const reading = TABS.map((tab) => asTab(tab, 'status'));
        for (let turn = 0; turn < 3; turn += 1) {
            world.grow(1);
            world.turn();
        }
        ran = await Promise.all(asking);
        status = await Promise.all(reading);
        assert.deepEqual(ran.map((each) => each.code), TABS.map(() => 0), ran.map((each) => each.stderr).join('\n'));
        assert.ok(ran.every((each) => each.stdout.trim() !== ''), ran.map((each) => each.stdout).join('|'));
        assert.deepEqual(status.map((each) => each.code), TABS.map(() => 0), status.map((each) => each.stderr).join('\n'));
    });

    test('no command printed "database is locked" or a busy error, on stdout or stderr', { timeout: 30_000 }, () => {
        for (const each of [...ran, ...status]) {
            assert.doesNotMatch(each.stdout, LOCKED);
            assert.doesNotMatch(each.stderr, LOCKED);
        }
    });

    test('no write is lost: every tab that asked has its row in the store, and the daemon takes none of them', { timeout: 30_000 }, async () => {
        await world.until(() => (world.rows("SELECT target FROM request WHERE kind = 'visibility'").length === TABS.length ? true : undefined), 'every ask written');
        assert.deepEqual(world.rows("SELECT target FROM request WHERE kind = 'visibility'").map((row) => String(row['target'])).toSorted(), TABS.toSorted());
        assert.deepEqual(world.rows('SELECT tab_id FROM tab_visibility'), []);
    });

    test('the daemon\'s own writes landed too: the turns it was recording are runs, and it logged no lock', { timeout: 30_000 }, async () => {
        await world.until(() => (world.rows('SELECT id FROM run').length >= 2 ? true : undefined), 'a run after the first');
        assert.doesNotMatch(world.world.log(), LOCKED);
        assert.equal(world.world.alive(world.world.pidfile().pid ?? -1), true);
    });
});
