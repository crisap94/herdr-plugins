import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderCurlShim } from '@stateforge-labs/harness-hooks';
import { claudeSettings, claudeSettingsPath } from '#src/adapters/hooks/claude-settings.ts';
import { codexSettings, codexSettingsPath } from '#src/adapters/hooks/codex-settings.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parseText } from '@stateforge-labs/session-ledger';
import { installHooks, retireSharedShim, swapCurlProbe, uninstallHooks, type InstallIo } from '#src/adapters/hooks/install.ts';
import { renderPreCompactScript } from '#src/adapters/hooks/pre-compact-script.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import { hookShimPath, hooksSocketPath } from '#src/wire/paths.ts';
import { hookPreCompactPath } from '#src/adapters/hooks/install.ts';
import { runCli } from '#test/support/cli-in-process.ts';

const SAMPLE = new URL('./fixtures/claude-settings.sample.json', import.meta.url);

const fsPath = (path: string): FsPath => must(parseFsPath(path));

const curlSays = (text: string): InstallIo => ({ curlVersionText: () => must(parseText(text)) });

const GOOD_CURL = 'curl 8.5.0 (x86_64-pc-linux-gnu) libcurl/8.5.0';

const goodCurl = curlSays(GOOD_CURL);

interface Room {
    readonly home: string;
    readonly settingsPath: FsPath;
    readonly stateDir: FsPath;
    readonly otherStateDir: FsPath;
}

async function inRoom(run: (room: Room) => Promise<void> | void): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), 'hooks-install-'));
    const room: Room = { home, settingsPath: fsPath(join(home, '.claude', 'settings.json')), stateDir: fsPath(join(home, 'state')), otherStateDir: fsPath(join(home, 'desktop')) };
    mkdirSync(join(home, '.claude'), { recursive: true });
    copyFileSync(SAMPLE, room.settingsPath);
    try {
        await run(room);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

const read = (path: string): string => readFileSync(path, 'utf8');

function settingsStayInRoom(room: Room): void {
    const saved = process.env['HOME'];
    process.env['HOME'] = room.home;
    try {
        assert.ok(claudeSettingsPath().startsWith(room.home), claudeSettingsPath());
        assert.ok(codexSettingsPath().startsWith(room.home), codexSettingsPath());
    } finally {
        process.env['HOME'] = saved;
    }
}

async function cli(room: Room, args: readonly string[], switched = 'on'): Promise<{ status: number | null; stderr: string }> {
    settingsStayInRoom(room);
    const restore = swapCurlProbe(() => must(parseText(GOOD_CURL)));
    try {
        const done = await runCli(['hooks', ...args], { env: { PATH: process.env['PATH'] ?? '', HOME: room.home, TAB_RECAP_STATE: room.stateDir, HERDR_PLUGIN_CONFIG_DIR: join(room.home, 'config'), TAB_RECAP_LOCALE: 'en', TAB_RECAP_HOOKS: switched } });
        return { status: done.status, stderr: done.stderr };
    } finally {
        restore();
    }
}

test('install, install, uninstall leaves the sample settings file byte-identical and removes hook.sh', async () => {
    await inRoom((room) => {
        const original = read(room.settingsPath);
        const settings = claudeSettings(room.settingsPath);
        assert.deepEqual(installHooks(room.stateDir, settings, goodCurl), { kind: 'done', changed: YES });
        const once = read(room.settingsPath);
        assert.deepEqual(installHooks(room.stateDir, settings, goodCurl), { kind: 'done', changed: NO });
        assert.equal(read(room.settingsPath), once);
        assert.deepEqual(uninstallHooks(room.stateDir, settings), { kind: 'done', changed: YES });
        assert.equal(read(room.settingsPath), original);
        assert.equal(existsSync(hookShimPath(room.stateDir, 'claude')), false);
        assert.equal(existsSync(hookPreCompactPath(room.stateDir)), false);
    });
});

test('install appends one group per event, keeps the other keys in order, and writes hook.sh and the PreCompact script with mode 0700', async () => {
    await inRoom((room) => {
        installHooks(room.stateDir, claudeSettings(room.settingsPath), goodCurl);
        const shim = hookShimPath(room.stateDir, 'claude');
        const script = hookPreCompactPath(room.stateDir);
        const json: { hooks: Record<string, unknown[]> } = JSON.parse(read(room.settingsPath));
        assert.deepEqual(Object.keys(json), ['model', 'permissions', 'hooks', 'effortLevel']);
        assert.deepEqual(Object.keys(json.hooks), ['SessionStart', 'Stop', 'UserPromptSubmit', 'PreCompact']);
        assert.equal(json.hooks['SessionStart']?.length, 2);
        for (const event of ['Stop', 'SessionStart', 'UserPromptSubmit']) assert.deepEqual(json.hooks[event]?.at(-1), { hooks: [{ type: 'command', command: `${shim} ${event}` }] }, event);
        assert.deepEqual(json.hooks['PreCompact']?.at(-1), { hooks: [{ type: 'command', command: `${script} PreCompact` }] });
        assert.equal(statSync(shim).mode & 0o777, 0o700);
        assert.equal(read(shim), renderCurlShim({ harness: 'claude', socketPath: hooksSocketPath(room.stateDir), timeoutMs: HOOK_LIMITS.shimMs, tokenSource: 'none', failClosed: false }));
        assert.equal(statSync(script).mode & 0o777, 0o700);
        assert.equal(read(script), renderPreCompactScript(fsPath(hooksSocketPath(room.stateDir))));
    });
});

test('an old PreCompact entry that points at the shared shim is replaced by the script entry', async () => {
    await inRoom((room) => {
        const shim = hookShimPath(room.stateDir, 'claude');
        const sample: { hooks: Record<string, unknown[]> } = JSON.parse(read(room.settingsPath));
        sample.hooks['PreCompact'] = [{ hooks: [{ type: 'command', command: `${shim} PreCompact` }] }];
        writeFileSync(room.settingsPath, JSON.stringify(sample, null, 2) + '\n');
        installHooks(room.stateDir, claudeSettings(room.settingsPath), goodCurl);
        const text = read(room.settingsPath);
        assert.equal(text.includes(`${shim} PreCompact`), false);
        assert.ok(text.includes(`${hookPreCompactPath(room.stateDir)} PreCompact`));
        assert.deepEqual(installHooks(room.stateDir, claudeSettings(room.settingsPath), goodCurl), { kind: 'done', changed: NO });
    });
});

test("a second state directory's entries survive the first's uninstall", async () => {
    await inRoom((room) => {
        const original = read(room.settingsPath);
        const settings = claudeSettings(room.settingsPath);
        installHooks(room.stateDir, settings, goodCurl);
        installHooks(room.otherStateDir, settings, goodCurl);
        uninstallHooks(room.stateDir, settings);
        const text = read(room.settingsPath);
        assert.equal(text.includes(hookShimPath(room.stateDir, 'claude')), false);
        for (const event of ['Stop', 'SessionStart', 'UserPromptSubmit']) assert.ok(text.includes(`${hookShimPath(room.otherStateDir, 'claude')} ${event}`), event);
        assert.ok(text.includes(`${hookPreCompactPath(room.otherStateDir)} PreCompact`));
        assert.equal(text.includes(hookPreCompactPath(room.stateDir)), false);
        assert.ok(existsSync(hookShimPath(room.otherStateDir, 'claude')));
        uninstallHooks(room.otherStateDir, settings);
        assert.equal(read(room.settingsPath), original);
    });
});

test('malformed settings JSON is refused and nothing is written', async () => {
    await inRoom((room) => {
        writeFileSync(room.settingsPath, '{ "hooks": ');
        const result = installHooks(room.stateDir, claudeSettings(room.settingsPath), goodCurl);
        assert.equal(result.kind === 'refused' && result.why, 'malformed');
        assert.equal(read(room.settingsPath), '{ "hooks": ');
        assert.equal(existsSync(hookShimPath(room.stateDir, 'claude')), false);
    });
});

test('tab-recap hooks install exits 1 on malformed settings JSON and writes nothing', async () => {
    await inRoom(async (room) => {
        writeFileSync(room.settingsPath, '[1, 2');
        const done = await cli(room, ['install', '--harness', 'claude']);
        assert.equal(done.status, 1, done.stderr);
        assert.equal(read(room.settingsPath), '[1, 2');
        assert.equal(existsSync(hookShimPath(room.stateDir, 'claude')), false);
    });
});

test('tab-recap hooks exits 2 on an unknown sub-word or harness', async () => {
    await inRoom(async (room) => {
        assert.equal((await cli(room, ['frobnicate'])).status, 2);
        assert.equal((await cli(room, ['install', '--harness', 'nobody'])).status, 2);
        assert.equal(read(room.settingsPath), read(SAMPLE.pathname));
    });
});

test('tab-recap hooks install then uninstall, switched on, edits ~/.claude/settings.json and restores its bytes', async () => {
    await inRoom(async (room) => {
        const original = read(room.settingsPath);
        const installed = await cli(room, ['install']);
        assert.equal(installed.status, 0, installed.stderr);
        assert.ok(read(room.settingsPath).includes(`${hookShimPath(room.stateDir, 'claude')} Stop`));
        const removed = await cli(room, ['uninstall', '--harness', 'claude']);
        assert.equal(removed.status, 0, removed.stderr);
        assert.equal(read(room.settingsPath), original);
    });
});

test('tab-recap hooks install stays dark while TAB_RECAP_HOOKS is off: exit 3, nothing written', async () => {
    await inRoom(async (room) => {
        const done = await cli(room, ['install'], 'off');
        assert.equal(done.status, 3, done.stderr);
        assert.equal(done.stderr, 'tab-recap: 3 — hooks: not available\n');
        assert.equal(read(room.settingsPath), read(SAMPLE.pathname));
        assert.equal(existsSync(hookShimPath(room.stateDir, 'claude')), false);
    });
});

test('curl missing or older than 7.55.0 is refused and nothing is written', async () => {
    const cases: readonly (readonly [InstallIo, string])[] = [
        [{ curlVersionText: () => null }, 'curl-missing'],
        [curlSays('curl 7.54.0 (x86_64-pc-linux-gnu) libcurl/7.54.0'), 'curl-old'],
    ];
    for (const [io, why] of cases) {
        await inRoom((room) => {
            const result = installHooks(room.stateDir, claudeSettings(room.settingsPath), io);
            assert.equal(result.kind === 'refused' && result.why, why);
            assert.equal(read(room.settingsPath), read(SAMPLE.pathname));
            assert.equal(existsSync(hookShimPath(room.stateDir, 'claude')), false);
        });
    }
});

test('a settings file at mode 0600 stays 0600 through install and uninstall, and no temporary copy is left', async () => {
    await inRoom((room) => {
        chmodSync(room.settingsPath, 0o600);
        const settings = claudeSettings(room.settingsPath);
        installHooks(room.stateDir, settings, goodCurl);
        assert.equal(statSync(room.settingsPath).mode & 0o777, 0o600);
        uninstallHooks(room.stateDir, settings);
        assert.equal(statSync(room.settingsPath).mode & 0o777, 0o600);
        assert.deepEqual(readdirSync(join(room.home, '.claude')).filter((name) => name.endsWith('.tmp')), []);
    });
});

test('an upgrade from the shared hook.sh drops its entries and deletes it once no harness uses it', async () => {
    await inRoom((room) => {
        const codexPath = fsPath(join(room.home, '.codex', 'hooks.json'));
        mkdirSync(join(room.home, '.codex'), { recursive: true });
        const shared = join(room.stateDir, 'hook.sh');
        const everyHarness = [claudeSettings(room.settingsPath), codexSettings(codexPath)];
        installHooks(room.stateDir, claudeSettings(room.settingsPath), goodCurl);
        installHooks(room.stateDir, codexSettings(codexPath), goodCurl);
        writeFileSync(room.settingsPath, read(room.settingsPath).replaceAll(hookShimPath(room.stateDir, 'claude'), shared));
        writeFileSync(codexPath, read(codexPath).replaceAll(hookShimPath(room.stateDir, 'codex'), shared));
        writeFileSync(shared, '#!/bin/sh\n', { mode: 0o700 });
        assert.deepEqual(installHooks(room.stateDir, claudeSettings(room.settingsPath), goodCurl), { kind: 'done', changed: YES });
        assert.ok(!read(room.settingsPath).includes(`${shared} `));
        assert.equal(read(room.settingsPath).split(`${hookShimPath(room.stateDir, 'claude')} Stop`).length, 2);
        assert.equal(retireSharedShim(room.stateDir, everyHarness), NO);
        assert.equal(existsSync(shared), true);
        assert.deepEqual(uninstallHooks(room.stateDir, codexSettings(codexPath)), { kind: 'done', changed: YES });
        assert.ok(!read(codexPath).includes(shared));
        assert.equal(retireSharedShim(room.stateDir, everyHarness), YES);
        assert.equal(existsSync(shared), false);
        assert.ok(read(room.settingsPath).includes(`${hookShimPath(room.stateDir, 'claude')} Stop`));
    });
});
