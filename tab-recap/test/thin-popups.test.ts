import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { must, parseNonEmptyText, parseText, type Directory, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { databaseFile, openStoreAt } from '#src/adapters/db/database.ts';
import { environmentOf } from '#src/daemon/config.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { rawSettingsFrom } from '#src/daemon/desktop-settings-model.ts';
import { settingGetOf } from '#src/daemon/config.ts';
import type { PaneIo } from '#src/pane/pane-io.ts';
import type { SettingView } from '#src/ports/daemon-commands.ts';
import { entriesOf } from '#src/recap/application/setup-changes.ts';
import { draftFrom } from '#src/recap/application/setup-keys.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { createClient } from '#src/wire/api/index.ts';
import type { ApiAnswer, ApiClient } from '#src/wire/api/index.ts';
import { runCompact } from '#src/compact/run-compact.ts';
import { runSetup } from '#src/setup/run-setup.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';
import type { Connection } from '../bin/api/connect.ts';
import { requestRows } from '#test/support/request-rows.ts';

type Handler = (chunk: string) => void;

interface Pane {
    readonly io: PaneIo;
    readonly keys: () => Handler | null;
    readonly exited: () => number | null;
    readonly shown: () => string;
}

const text = (value: string): Text => must(parseText(value));
const named = (value: string): NonEmptyText => must(parseNonEmptyText(value));

function envOf(home: string): Record<string, string> {
    return {
        PATH: process.env['PATH'] ?? '', HOME: join(home, 'home'), TAB_RECAP_STATE: home, HERDR_PLUGIN_STATE_DIR: '', HERDR_PLUGIN_CONFIG_DIR: home, TAB_RECAP_LOCALE: 'en', TAB_RECAP_GUI_DIR: '',
        HERDR_SOCKET_PATH: join(home, 'no-herdr.sock'), HERDR_SOCKET: join(home, 'no-herdr.sock'), HC_SOCKET: join(home, 'no-hc.sock'), TAB_RECAP_TAB: 'tab-1', TAB_RECAP_PANE: 'pane-1',
    };
}

const quiet = (): unknown => undefined;

function paneOf(env: Record<string, string>): Pane {
    let handler: Handler | null = null;
    let code: number | null = null;
    let written = '';
    const out = { write: (chunk: string): boolean => { written += chunk; return true; }, columns: 80, rows: 24, hasColors: (): boolean => false, getWindowSize: (): [number, number] => [80, 24], on: quiet };
    const input = { isTTY: true, setRawMode: quiet, setEncoding: quiet, on: (event: string, listener: Handler): void => { if (event === 'data') { handler = listener; } } };
    const io = { env, out, err: { write: (): boolean => true }, input, process: { on: quiet }, exit: (status: number | undefined): never => { code = status ?? 0; return undefined as never; } };
    return { io: io as unknown as PaneIo, keys: () => handler, exited: () => code, shown: () => written };
}

async function until(done: () => boolean): Promise<void> {
    for (let waited = 0; waited < 3000 && !done(); waited += 5) {
        await new Promise<void>((resolve) => { setTimeout(resolve, 5); });
    }
    assert.ok(done(), 'the popup did not get there');
}

async function connection(world: ApiWorld): Promise<Connection | null> {
    const client = createClient({ kind: 'tcp', port: world.tcp.port, token: world.tcp.token });
    const health = await client.health();
    return health === null ? null : { client, health };
}

type Tap = (id: string, options: Parameters<ApiClient['call']>[2]) => Promise<ApiAnswer<unknown>> | null;

function tapped(real: Connection | null, tap: Tap): Connection | null {
    return real === null ? null : { ...real, client: { health: (): ReturnType<ApiClient['health']> => real.client.health(), call: <T>(id: Parameters<ApiClient['call']>[0], params: Readonly<Record<string, string>>, options?: Parameters<ApiClient['call']>[2]): Promise<ApiAnswer<T>> => (tap(id, options) ?? real.client.call<T>(id, params, options)) as Promise<ApiAnswer<T>> } };
}

const pending = (): Promise<never> => new Promise<never>(() => undefined);

async function inHome(body: (home: string) => Promise<void>): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-popups-'));
    mkdirSync(join(home, 'home'));
    try {
        await body(home);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

function seeded(home: string): void {
    const store = openStoreAt(databaseFile(home as Directory));
    if (store.kind === 'ready') {
        store.close();
    }
}

function queued(home: string): readonly unknown[] {
    const store = openStoreAt(databaseFile(home as Directory));
    if (store.kind !== 'ready') {
        return [];
    }
    try {
        const refreshes = requestRows(store).refreshes().map(String);
        return [...refreshes, ...requestRows(store).compactions().map((ask) => ({ tab: ask.tab, pane: ask.pane, note: ask.note }))];
    } finally {
        store.close();
    }
}

function listingOf(home: string): readonly SettingView[] {
    const config = configOf(environmentOf(envOf(home)), fsPathOf(home));
    const draft = draftFrom(config.loadSettings(), rawSettingsFrom(settingGetOf(config)));
    return entriesOf(draft).map(([field, env, value]): SettingView => ({
        id: named(field === 'model' ? `model.${env.replace('TAB_RECAP_MODEL_', '').toLowerCase()}` : field), env: named(env), kind: 'choice', value, options: [], labels: null, isOtherAllowed: NO, isLocked: NO, appliesOn: 'now',
    }));
}

async function typeNote(pane: Pane, note: string): Promise<void> {
    await until(() => pane.keys() !== null);
    for (const key of [...note.split(''), '\r']) {
        pane.keys()?.(key);
    }
}

test('the compaction popup posts the note to the compactions route and opens no store', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            const pane = paneOf(envOf(home));
            runCompact(pane.io, configOf(environmentOf(pane.io.env), fsPathOf(home)), () => connection(world));
            await typeNote(pane, 'hi');
            await until(() => pane.exited() !== null);
            assert.deepEqual(world.commands.callsOf('compact').map((call) => call.args[0]), [{ tab: 'tab-1', pane: 'pane-1', note: 'hi', origin: 'operator' }]);
            assert.deepEqual([pane.exited(), queued(home)], [0, []]);
        } finally {
            await world.close();
        }
    });
});

test('a second Enter while the first note is being sent posts nothing more', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            const pane = paneOf(envOf(home));
            runCompact(pane.io, configOf(environmentOf(pane.io.env), fsPathOf(home)), () => connection(world));
            await until(() => pane.keys() !== null);
            pane.keys()?.('\r');
            pane.keys()?.('\r');
            await until(() => pane.exited() !== null);
            assert.equal(world.commands.callsOf('compact').length, 1);
        } finally {
            await world.close();
        }
    });
});

test('the compaction popup sends an empty note as empty, so the daemon does not ask again, and a cancelled popup sends nothing', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            const sent = paneOf(envOf(home));
            runCompact(sent.io, configOf(environmentOf(sent.io.env), fsPathOf(home)), () => connection(world));
            await typeNote(sent, '');
            await until(() => sent.exited() !== null);
            const cancelled = paneOf(envOf(home));
            runCompact(cancelled.io, configOf(environmentOf(cancelled.io.env), fsPathOf(home)), () => connection(world));
            await until(() => cancelled.keys() !== null);
            cancelled.keys()?.('\u001b');
            await until(() => cancelled.exited() !== null);
            assert.deepEqual(world.commands.callsOf('compact').map((call) => (call.args[0] as { note: string }).note), ['']);
            assert.deepEqual(queued(home), []);
        } finally {
            await world.close();
        }
    });
});

const SAYS = {
    none: 'tab-recap: 1 — the daemon is not running',
    older: 'restart the daemon',
    stopping: 'tab-recap: 1 — the daemon is restarting, try again',
} as const;

async function saidAndClosed(pane: Pane, line: string): Promise<void> {
    await until(() => pane.shown().includes(line));
    assert.equal(pane.exited(), null);
    pane.keys()?.('q');
    assert.equal(pane.exited(), 1);
}

test('the compaction popup says the daemon is not running or must restart, writes no row, and closes with exit 1 on a key', async () => {
    for (const groups of [undefined, ['health'] as const]) {
        await inHome(async (home) => {
            const world = await apiWorld(groups === undefined ? {} : { groups });
            try {
                seeded(home);
                const pane = paneOf(envOf(home));
                runCompact(pane.io, configOf(environmentOf(pane.io.env), fsPathOf(home)), () => (groups === undefined ? Promise.resolve(null) : connection(world)));
                await typeNote(pane, 'old');
                await saidAndClosed(pane, groups === undefined ? SAYS.none : SAYS.older);
                assert.deepEqual([world.commands.callsOf('compact').length, queued(home)], [0, []]);
            } finally {
                await world.close();
            }
        });
    }
});

test('the compaction popup says the daemon is restarting or not running when the daemon answers 503 or drops the connection, and writes no row', async () => {
    for (const [answer, line] of [[{ kind: 'refused', status: 503, body: { code: 503001, error: 'daemon-stopping', message: 'stopping' }, requestId: '' }, SAYS.stopping], [{ kind: 'down', why: 'dropped' }, SAYS.none]] as const) {
        await inHome(async (home) => {
            const world = await apiWorld();
            try {
                seeded(home);
                const real = await connection(world);
                const lost = real === null ? null : { ...real, client: { call: <T>(): Promise<ApiAnswer<T>> => Promise.resolve(answer), health: (): ReturnType<ApiClient['health']> => real.client.health() } };
                const pane = paneOf(envOf(home));
                runCompact(pane.io, configOf(environmentOf(pane.io.env), fsPathOf(home)), () => Promise.resolve(lost));
                await typeNote(pane, 'keep');
                await saidAndClosed(pane, line);
                assert.deepEqual(queued(home), [], answer.kind);
            } finally {
                await world.close();
            }
        });
    }
});

test('the compaction popup repeats the request without its pane when the daemon refuses the pane, and keeps no row', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            world.commands.answer('compact', (ask) => Promise.resolve(ask.pane === null ? { kind: 'ok', value: { compactions: [], isAskingNote: NO, text: text('queued') } } : { kind: 'refused', reason: 'not-a-lane', detail: null }));
            const pane = paneOf(envOf(home));
            runCompact(pane.io, configOf(environmentOf(pane.io.env), fsPathOf(home)), () => connection(world));
            await typeNote(pane, 'again');
            await until(() => pane.exited() !== null);
            assert.deepEqual([pane.exited(), world.commands.callsOf('compact').map((call) => (call.args[0] as { pane: unknown }).pane === null), queued(home)], [0, [false, true], []]);
        } finally {
            await world.close();
        }
    });
});

test('the compaction popup gives its call a timeout and closes on Esc or Ctrl-C while the call is in flight', async () => {
    for (const key of ['\u001b', '\u0003']) {
        await inHome(async (home) => {
            const world = await apiWorld();
            try {
                seeded(home);
                const timeouts: unknown[] = [];
                const held = tapped(await connection(world), (id, options) => { timeouts.push(options?.timeoutMs); return id === 'compactions.create' ? pending() : null; });
                const pane = paneOf(envOf(home));
                runCompact(pane.io, configOf(environmentOf(pane.io.env), fsPathOf(home)), () => Promise.resolve(held));
                await typeNote(pane, 'stuck');
                await until(() => timeouts.length > 0);
                assert.equal(pane.exited(), null);
                pane.keys()?.(key);
                assert.deepEqual([pane.exited(), timeouts], [0, [5000]]);
            } finally {
                await world.close();
            }
        });
    }
});

const GIT_NOTE = ['j', 'j', 'j', 'j', 'j', '\r', 'j', '\r', 's'];
const LOCALE = ['j', 'j', '\r', 'j', '\r', 's'];

async function savedBy(home: string, connecting: () => Promise<Connection | null>, keys: readonly string[] = GIT_NOTE, env: Record<string, string> = envOf(home)): Promise<Pane> {
    const pane = paneOf(env);
    runSetup(pane.io, configOf(environmentOf(pane.io.env), fsPathOf(home)), connecting);
    await until(() => pane.keys() !== null);
    for (const key of keys) {
        pane.keys()?.(key);
    }
    return pane;
}

test('the setup popup ignores keys while a save is in flight, so one edit is sent once', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: listingOf(home), effectiveLocale: text('en') } }));
            const real = await connection(world);
            const release: { go: () => void } = { go: () => undefined };
            const gate = new Promise<void>((resolve) => { release.go = resolve; });
            const updates: string[] = [];
            const slow = real === null ? null : { ...real, client: { health: (): ReturnType<ApiClient['health']> => real.client.health(), call: async <T>(id: string, params: Readonly<Record<string, string>>, options?: Parameters<typeof real.client.call>[2]): Promise<ApiAnswer<T>> => {
                if (id === 'settings.update') {
                    updates.push(id);
                    await gate;
                }
                return real.client.call<T>(id as 'settings.update', params, options);
            } } };
            const pane = await savedBy(home, () => Promise.resolve(slow));
            pane.keys()?.('s');
            pane.keys()?.('s');
            release.go();
            await until(() => updates.length > 0);
            await new Promise((resolve) => { setTimeout(resolve, 50); });
            assert.equal(updates.length, 1);
        } finally {
            await world.close();
        }
    });
});

test('the setup popup reads the settings from the route, saves through the patch, and opens no store', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: listingOf(home), effectiveLocale: text('en') } }));
            await savedBy(home, () => connection(world));
            await until(() => world.commands.callsOf('saveSettings').length === 1);
            const sent = world.commands.callsOf('saveSettings')[0]?.args[0] as Map<string, string>;
            assert.deepEqual([...sent], [['gitNote', 'off']]);
            assert.equal(world.commands.callsOf('settings').length, 1);
            assert.deepEqual(queued(home), []);
        } finally {
            await world.close();
        }
    });
});

test('the setup popup gives its save a timeout, closes on Ctrl-C while it is in flight, and saves to config.env when the daemon is gone', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: listingOf(home), effectiveLocale: text('en') } }));
            const timeouts: unknown[] = [];
            const held = tapped(await connection(world), (id, options) => { if (id === 'settings.update') { timeouts.push(options?.timeoutMs); return pending(); } return null; });
            const pane = await savedBy(home, () => Promise.resolve(held));
            await until(() => timeouts.length > 0);
            pane.keys()?.('\u0003');
            assert.deepEqual([pane.exited(), timeouts], [0, [5000]]);
        } finally {
            await world.close();
        }
    });
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            writeFileSync(join(home, 'config.env'), 'TAB_RECAP_BACKEND=auto\n');
            world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: listingOf(home), effectiveLocale: text('en') } }));
            const gone = tapped(await connection(world), (id) => (id === 'settings.update' ? Promise.resolve({ kind: 'down', why: 'no-daemon' }) : null));
            await savedBy(home, () => Promise.resolve(gone));
            await until(() => /^TAB_RECAP_GIT_NOTE=off$/mu.test(readFileSync(join(home, 'config.env'), 'utf8')));
        } finally {
            await world.close();
        }
    });
});

test('the setup popup writes no rewrite request when the language changes: the daemon queues them', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: listingOf(home), effectiveLocale: text('en') } }));
            await savedBy(home, () => connection(world), LOCALE);
            await until(() => world.commands.callsOf('saveSettings').length === 1);
            const sent = world.commands.callsOf('saveSettings')[0]?.args[0] as Map<string, string>;
            assert.deepEqual([...sent.keys()], ['locale']);
            assert.deepEqual(queued(home), []);
        } finally {
            await world.close();
        }
    });
});

test('the setup popup saves a language locally without request rows and says to restart when the daemon is absent or older', async () => {
    for (const older of [false, true]) {
        await inHome(async (home) => {
            const world = await apiWorld({ groups: ['health'] });
            try {
                seeded(home);
                const pane = await savedBy(home, () => (older ? connection(world) : Promise.resolve(null)), LOCALE, { ...envOf(home), TAB_RECAP_LOCALE: '' });
                assert.match(pane.shown(), /the setting is saved; restart the daemon/u);
                assert.doesNotMatch(pane.shown(), /could not save:/u);
                assert.match(readFileSync(join(home, 'config.env'), 'utf8'), /^TAB_RECAP_LOCALE=en$/mu);
                assert.deepEqual(queued(home), []);
                pane.keys()?.('q');
                assert.equal(pane.exited(), 0);
            } finally {
                await world.close();
            }
        });
    }
});

test('the setup popup shows a setting the daemon locks as locked, and refuses to edit it', async () => {
    await inHome(async (home) => {
        const world = await apiWorld();
        try {
            seeded(home);
            const locked = listingOf(home).map((view) => (view.id === 'gitNote' ? Object.assign({}, view, { isLocked: YES }) : view));
            world.commands.answer('settings', () => Promise.resolve({ kind: 'ok', value: { settings: locked, effectiveLocale: text('en') } }));
            await savedBy(home, () => connection(world));
            await new Promise<void>((resolve) => { setTimeout(resolve, 100); });
            assert.deepEqual([world.commands.callsOf('saveSettings').length, queued(home)], [0, []]);
        } finally {
            await world.close();
        }
    });
});

test('the setup popup falls back to config.env with no daemon and with an older daemon', async () => {
    for (const groups of [undefined, ['health'] as const]) {
        await inHome(async (home) => {
            const world = await apiWorld(groups === undefined ? {} : { groups });
            try {
                writeFileSync(join(home, 'config.env'), 'TAB_RECAP_BACKEND=auto\n');
                await savedBy(home, () => (groups === undefined ? Promise.resolve(null) : connection(world)));
                await until(() => /^TAB_RECAP_GIT_NOTE=off$/mu.test(readFileSync(join(home, 'config.env'), 'utf8')));
                assert.deepEqual([world.commands.callsOf('saveSettings').length, world.commands.callsOf('settings').length], [0, 0]);
            } finally {
                await world.close();
            }
        });
    }
});
