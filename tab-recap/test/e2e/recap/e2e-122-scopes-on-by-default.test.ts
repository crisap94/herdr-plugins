import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSettings } from '#src/daemon/config.ts';
import { MIGRATIONS } from '#src/adapters/db/schema/index.ts';
import { add } from '#test/e2e/support/engine-world.ts';
import { recapDaemonWorld, SESSION, TAB, type RecapDaemonWorld } from '#test/e2e/support/recap-daemon-world.ts';
import { ADOPT_START, readBy, scopeOfSession, type Reader } from '#test/unify/adoption-world.ts';
import { storeAt } from '#test/unify/prompt-world.ts';

const FIRST = JSON.stringify({ ops: [add('goal', 'Add a cart to the shop', 'Add a cart to the shop'), add('needs', 'Which payment provider', 'Add a cart to the shop')] });
const ELSEWHERE: Reader = { tab: 'w9:t1', pane: 'w9:p1' };
const SCOPE = scopeOfSession(SESSION);

async function booted(env: Readonly<Record<string, string>>, seed?: (world: RecapDaemonWorld) => void): Promise<RecapDaemonWorld> {
    const world = await recapDaemonWorld({ TAB_RECAP_HERDR_EVENTS: 'on', TAB_RECAP_RUN_PACING: 'turn', TAB_RECAP_COMPACT_NOTE: 'skip', ...env });
    world.model.answer(1, FIRST);
    world.model.answer('default', JSON.stringify({ ops: [] }));
    for (const method of ['pane.report_metadata', 'workspace.report_metadata']) {
        world.world.herdr.reply(method as never, { type: 'ok' } as never);
    }
    world.world.herdr.reply('workspace.list' as never, { type: 'workspace_list', workspaces: [{ workspace_id: 'w1' }] } as never);
    world.typing();
    world.announce(['w1:p1']);
    world.grow(1);
    seed?.(world);
    await world.start();
    return world;
}

const firstRun = async (world: RecapDaemonWorld): Promise<void> => {
    world.turn();
    await world.until(() => (world.rows("SELECT id FROM run WHERE cause <> 'imported'").length === 1 ? true : undefined), 'the first run');
};

const factsOf = (world: RecapDaemonWorld, tab: string): number => world.rows(`SELECT id FROM fact WHERE tab_id = '${tab}'`).length;

describe('a fresh install', () => {
    let configDir: string;
    const saved = { dir: process.env['HERDR_PLUGIN_CONFIG_DIR'], scopes: process.env['TAB_RECAP_SESSION_SCOPES'] };

    beforeEach(() => {
        configDir = mkdtempSync(join(tmpdir(), 'e2e122-config-'));
        process.env['HERDR_PLUGIN_CONFIG_DIR'] = configDir;
        delete process.env['TAB_RECAP_SESSION_SCOPES'];
    });

    afterEach(() => {
        for (const [name, value] of [['HERDR_PLUGIN_CONFIG_DIR', saved.dir], ['TAB_RECAP_SESSION_SCOPES', saved.scopes]] as const) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
        rmSync(configDir, { recursive: true, force: true });
    });

    test('an empty config folder gives session scopes on, off turns it off and an unknown value keeps it on', () => {
        assert.equal(loadSettings().sessionScopes, 'on');
        process.env['TAB_RECAP_SESSION_SCOPES'] = 'off';
        assert.equal(loadSettings().sessionScopes, 'off');
        process.env['TAB_RECAP_SESSION_SCOPES'] = 'maybe';
        assert.equal(loadSettings().sessionScopes, 'on');
    });
});

describe('a daemon with the setting unset', () => {
    let world: RecapDaemonWorld;

    before(async () => {
        world = await booted({ TAB_RECAP_SESSION_SCOPES: '' });
    });

    after(async () => {
        await world.close();
    });

    test('follows the session scope: the turn is written there and the view holds no fact', { timeout: 30_000 }, async () => {
        await firstRun(world);
        assert.equal(factsOf(world, TAB), 0);
        assert.equal(factsOf(world, SCOPE), 2);
    });
});

describe('a daemon with the setting off', () => {
    let world: RecapDaemonWorld;

    before(async () => {
        world = await booted({ TAB_RECAP_SESSION_SCOPES: 'off' });
    });

    after(async () => {
        await world.close();
    });

    test('writes the tab as today and no scope row', { timeout: 30_000 }, async () => {
        await firstRun(world);
        assert.equal(factsOf(world, TAB), 2);
        assert.equal(world.rows("SELECT id FROM fact WHERE tab_id LIKE 'ss:%'").length, 0);
        assert.equal(world.rows('SELECT scope FROM session_scope').length, 0);
    });
});

describe('a daemon with the setting unset and session share off', () => {
    let world: RecapDaemonWorld;

    before(async () => {
        world = await booted({ TAB_RECAP_SESSION_SCOPES: '', TAB_RECAP_SESSION_SHARE: 'off' });
    });

    after(async () => {
        await world.close();
    });

    test('says why scopes are off and writes the tab as today, with no scope row', { timeout: 30_000 }, async () => {
        await firstRun(world);
        assert.match(world.world.log(), /session scopes: off, because TAB_RECAP_SESSION_SHARE=off/);
        assert.equal(factsOf(world, TAB), 2);
        assert.equal(world.rows("SELECT id FROM fact WHERE tab_id LIKE 'ss:%'").length, 0);
        assert.equal(world.rows('SELECT scope FROM session_scope').length, 0);
    });
});

describe('an upgraded version 22 store', () => {
    let world: RecapDaemonWorld;

    before(async () => {
        world = await booted({ TAB_RECAP_SESSION_SCOPES: '' }, (made) => {
            mkdirSync(made.world.stateDir, { recursive: true });
            const old = storeAt(join(made.world.stateDir, 'tab-recap.db'), MIGRATIONS.slice(0, 22));
            readBy(old, made.records, ELSEWHERE, { from: 0, to: 10, minute: 10, facts: 3, start: ADOPT_START });
            old.close();
        });
    });

    after(async () => {
        await world.close();
    });

    test('migrates to 23 and the first follow adopts what the other tab holds, as one imported run', { timeout: 30_000 }, async () => {
        const version = await world.until(() => (world.rows('PRAGMA user_version')[0]?.['user_version'] === MIGRATIONS.length ? MIGRATIONS.length : undefined), 'the migration');
        assert.equal(version, MIGRATIONS.length);
        const imported = await world.until(() => {
            const rows = world.rows(`SELECT r.id FROM run r JOIN chapter c ON c.id = r.chapter_id WHERE c.tab_id = '${SCOPE}' AND r.cause = 'imported'`);
            return rows.length > 0 ? rows : undefined;
        }, 'the imported run');
        assert.equal(imported.length, 1);
        assert.equal(factsOf(world, SCOPE), 3);
        assert.equal(factsOf(world, ELSEWHERE.tab), 3, 'the other tab keeps its own rows');
    });
});
