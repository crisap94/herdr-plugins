import { test } from 'node:test';
import type { Directory } from '@stateforge-labs/session-ledger';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';

const ENTRY = join(import.meta.dirname, '..', 'bin', 'tab-recap-desktop.ts');

function withStore(home: string): void {
    const owner = openStoreAt(databaseFile(home as Directory));
    if (owner.kind === 'ready') {
        owner.close();
    }
}

const under = (home: string, path: string | undefined): boolean => path !== undefined && (path === home || path.startsWith(`${home}/`));

function desktop(home: string, args: string[], env: Record<string, string>): { status: number | null; out: string; err: string } {
    if (!under(home, env['TAB_RECAP_STATE']) && !under(home, env['HERDR_PLUGIN_STATE_DIR'])) {
        throw new Error('a desktop entry run must name a state folder under its home');
    }
    const done = spawnSync(process.execPath, [ENTRY, ...args], {
        encoding: 'utf8', timeout: 20_000,
        env: {
            ...process.env, TAB_RECAP_STATE: '', HERDR_PLUGIN_STATE_DIR: '', HERDR_PLUGIN_CONFIG_DIR: join(tmpdir(), 'tab-recap-no-config'), TAB_RECAP_LOCALE: 'en',
            HOME: join(home, 'home'), XDG_CONFIG_HOME: join(home, 'xdg', 'config'), XDG_STATE_HOME: join(home, 'xdg', 'state'), XDG_DATA_HOME: join(home, 'xdg', 'data'), XDG_CACHE_HOME: join(home, 'xdg', 'cache'), XDG_RUNTIME_DIR: join(home, 'xdg', 'run'),
            HERDR_SOCKET_PATH: join(home, 'no-herdr.sock'), HERDR_SOCKET: join(home, 'no-herdr.sock'), HC_SOCKET: join(home, 'no-hc.sock'), TAB_RECAP_SCOPE: 'off', TAB_RECAP_ROOT: '', TAB_RECAP_GUI_DIR: '',
            ...env,
        },
    });
    return { status: done.status, out: done.stdout, err: done.stderr };
}

function inFolder(run: (home: string) => void): void {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-desktop-'));
    try {
        run(home);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

test('the desktop entry reports the root state folder herdr names', () => {
    inFolder((home) => {
        const done = desktop(home, ['status'], { HERDR_PLUGIN_STATE_DIR: home, HERDR_PLUGIN_CONFIG_DIR: home });
        assert.equal(done.status, 0);
        assert.match(done.out, new RegExp(`state\\s+${home.replaceAll('.', '\\.')}\\n`));
        assert.match(done.out, /not running/);
    });
});

test('an explicit TAB_RECAP_STATE names the desktop folder and its parent is the root', () => {
    inFolder((home) => {
        const done = desktop(home, ['status'], { TAB_RECAP_STATE: join(home, 'desktop'), HERDR_PLUGIN_CONFIG_DIR: home });
        assert.match(done.out, new RegExp(`state\\s+${home.replaceAll('.', '\\.')}\\n`));
    });
});

test('an unknown word or a missing tab is a usage error, exit 2', () => {
    inFolder((home) => {
        const env = { TAB_RECAP_STATE: join(home, 'desktop'), HERDR_PLUGIN_CONFIG_DIR: home };
        assert.equal(desktop(home, ['nope'], env).status, 2);
        assert.equal(desktop(home, [], env).status, 2);
        assert.equal(desktop(home, ['refresh'], env).status, 2);
        assert.equal(desktop(home, ['doc'], env).status, 2);
    });
});

test('doc for a tab without a recap or a view fails with exit 1 and prints nothing', () => {
    inFolder((home) => {
        withStore(home);
        const done = desktop(home, ['doc', 't-none'], { TAB_RECAP_STATE: join(home, 'desktop'), HERDR_PLUGIN_CONFIG_DIR: home });
        assert.equal(done.status, 1);
        assert.equal(done.out, '');
        assert.match(done.err, /no recap for t-none/);
    });
});

test('refresh queues a request for the tab and says so', () => {
    inFolder((home) => {
        withStore(home);
        const done = desktop(home, ['refresh', 't-one'], { TAB_RECAP_STATE: join(home, 'desktop'), HERDR_PLUGIN_CONFIG_DIR: home });
        assert.equal(done.status, 0);
        assert.match(done.out, /t-one/);
    });
});

test('stop switches the daemon off and ensure then leaves it off', () => {
    inFolder((home) => {
        const env = { TAB_RECAP_STATE: join(home, 'desktop'), HERDR_PLUGIN_CONFIG_DIR: home };
        assert.equal(desktop(home, ['stop'], env).status, 0);
        assert.equal(desktop(home, ['ensure'], env).status, 0);
        const shown = desktop(home, ['status'], env).out;
        assert.ok(existsSync(join(home, 'desktop', 'disabled')));
        assert.match(shown, /desktop\s+off/);
        assert.match(shown, /daemon\s+not running\n/);
        assert.doesNotMatch(shown, /switched off/);
    });
});
