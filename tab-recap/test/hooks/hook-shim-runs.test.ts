import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCurlVersion, renderCurlShim } from '@stateforge-labs/harness-hooks';
import { must, parseText } from '@stateforge-labs/session-ledger';
import { claudeSettings } from '#src/adapters/hooks/claude-settings.ts';
import { codexSettings } from '#src/adapters/hooks/codex-settings.ts';
import { installHooks, systemInstallIo, uninstallHooks, type InstallIo } from '#src/adapters/hooks/install.ts';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import { hookShimPath, hooksSocketPath } from '#src/wire/paths.ts';
import { hookFixture, readHookCases } from '#test/contracts/wire/fakes/fake-harness.ts';
import { startFakeHookEndpoint, type FakeHookBehaviour } from '#test/contracts/wire/fakes/fake-hook-endpoint.ts';

const SAMPLE = new URL('./fixtures/claude-settings.sample.json', import.meta.url);
const SLOW_ROW_MS = 20_000;
const TEST_SHIM_MS = 1000;
const BEHAVIOURS: readonly FakeHookBehaviour[] = ['absent', 'refuses', 'status-500', 'status-403', 'body-text', 'slow'];

const curlVersion = (): string | undefined => {
    const probe = spawnSync('curl', ['--version'], { encoding: 'utf8' });
    return probe.status === 0 ? parseCurlVersion(probe.stdout) : undefined;
};

const CURL = curlVersion();

if (CURL === undefined) process.stdout.write('NOT COVERED: no curl\n');

const fsPath = (path: string): FsPath => must(parseFsPath(path));

const read = (path: string): string => readFileSync(path, 'utf8');

function runShim(shimPath: string, event: string, body: unknown): Promise<{ stdout: string; code: number }> {
    return new Promise((resolve, reject) => {
        const child = spawn('sh', [shimPath, event], { stdio: ['pipe', 'pipe', 'ignore'] });
        const chunks: Buffer[] = [];
        child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
        child.on('error', reject);
        child.on('close', (code) => resolve({ stdout: Buffer.concat(chunks).toString('utf8'), code: code ?? -1 }));
        child.stdin.end(JSON.stringify(body));
    });
}

interface Room {
    readonly home: string;
    readonly settingsPath: FsPath;
    readonly stateDir: FsPath;
}

async function inRoom(run: (room: Room) => Promise<void> | void): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), 'hook-shim-runs-'));
    const room: Room = { home, settingsPath: fsPath(join(home, '.claude', 'settings.json')), stateDir: fsPath(join(home, 'state')) };
    mkdirSync(join(home, '.claude'), { recursive: true });
    copyFileSync(SAMPLE, room.settingsPath);
    try {
        await run(room);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

function shimIn(stateDir: string, timeoutMs: number): void {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(hookShimPath(stateDir, 'claude'), renderCurlShim({ harness: 'claude', socketPath: hooksSocketPath(stateDir), tokenSource: 'none', failClosed: false, timeoutMs }), { mode: 0o700 });
}

const goodCurl: InstallIo = { curlVersionText: () => must(parseText('curl 8.5.0 (x86_64-pc-linux-gnu) libcurl/8.5.0')) };

test('the shim prints the stdout and exits with the code of every row of shim-failures.tsv', { skip: CURL === undefined }, async () => {
    const rows = hookFixture('shim-failures.tsv').split('\n').filter((line) => line.length > 0).slice(1).map((line) => line.split('\t'));
    const request = readHookCases()[0]?.request;
    for (const [name, endpoint, stdout, code] of rows) {
        await inRoom(async (room) => {
        const stateDir = room.stateDir;
            shimIn(stateDir, TEST_SHIM_MS);
            const behaviour = BEHAVIOURS.find((b) => b === endpoint);
            assert.ok(behaviour, `${name}: ${endpoint} is a behaviour of the fake endpoint`);
            const fake = await startFakeHookEndpoint(hooksSocketPath(stateDir), behaviour);
            try {
                const result = await runShim(hookShimPath(stateDir, 'claude'), 'Stop', request);
                assert.deepEqual(result, { stdout: `${stdout}\n`, code: Number(code) }, name);
            } finally {
                await fake.stop();
            }
        });
    }
});

test('the shim prints the reply of a case answered by the fake endpoint', { skip: CURL === undefined }, async () => {
    const restore = readHookCases().find((c) => c.name === 'K5-session-start-compact-restore');
    assert.ok(restore);
    await inRoom(async (room) => {
        const stateDir = room.stateDir;
        shimIn(stateDir, TEST_SHIM_MS);
        const fake = await startFakeHookEndpoint(hooksSocketPath(stateDir), 'reply-from-cases');
        try {
            const result = await runShim(hookShimPath(stateDir, 'claude'), restore.event, restore.request);
            assert.deepEqual(result, { stdout: `${JSON.stringify(restore.reply)}\n`, code: 0 });
            assert.deepEqual(fake.requests, [{ path: '/hook/claude', body: restore.request }]);
        } finally {
            await fake.stop();
        }
    });
});

test('the installed hook.sh prints {} and exits 0 for every row of shim-failures.tsv', { skip: CURL === undefined, timeout: SLOW_ROW_MS }, async () => {
    const rows = hookFixture('shim-failures.tsv').split('\n').filter((line) => line.length > 0).slice(1).map((line) => line.split('\t'));
    const request = readHookCases()[0]?.request;
    await inRoom(async (room) => {
        assert.deepEqual(installHooks(room.stateDir, claudeSettings(room.settingsPath), systemInstallIo), { kind: 'done', changed: YES });
        for (const [name, endpoint, stdout, code] of rows) {
            const behaviour = BEHAVIOURS.find((b) => b === endpoint);
            assert.ok(behaviour, `${name}: ${endpoint} is a behaviour of the fake endpoint`);
            const fake = await startFakeHookEndpoint(hooksSocketPath(room.stateDir), behaviour);
            try {
                assert.deepEqual(await runShim(hookShimPath(room.stateDir, 'claude'), 'Stop', request), { stdout: `${stdout}\n`, code: Number(code) }, name);
            } finally {
                await fake.stop();
            }
        }
    });
});


test('the installed hook.sh prints the reply of K5-session-start-compact-restore from the fake endpoint', { skip: CURL === undefined }, async () => {
    const restore = readHookCases().find((c) => c.name === 'K5-session-start-compact-restore');
    assert.ok(restore);
    await inRoom(async (room) => {
        installHooks(room.stateDir, claudeSettings(room.settingsPath), systemInstallIo);
        const fake = await startFakeHookEndpoint(hooksSocketPath(room.stateDir), 'reply-from-cases');
        try {
            assert.deepEqual(await runShim(hookShimPath(room.stateDir, 'claude'), restore.event, restore.request), { stdout: `${JSON.stringify(restore.reply)}\n`, code: 0 });
            assert.deepEqual(fake.requests, [{ path: '/hook/claude', body: restore.request }]);
        } finally {
            await fake.stop();
        }
    });
});


test("a state directory with a space and a quote still runs hook.sh and uninstalls cleanly", async () => {
    await inRoom((room) => {
        const dir = fsPath(join(room.home, "my state's dir"));
        const original = read(room.settingsPath);
        const settings = claudeSettings(room.settingsPath);
        installHooks(dir, settings, goodCurl);
        const json = JSON.parse(read(room.settingsPath)) as { hooks: { Stop: { hooks: { command: string }[] }[] } };
        const command = json.hooks.Stop.at(-1)?.hooks[0]?.command;
        assert.ok(command);
        writeFileSync(hookShimPath(dir, 'claude'), '#!/bin/sh\nprintf "%s" "$1"\n', { mode: 0o700 });
        const ran = spawnSync('sh', ['-c', command], { encoding: 'utf8', input: '' });
        assert.equal(ran.status, 0);
        assert.equal(ran.stdout, 'Stop');
        uninstallHooks(dir, settings);
        assert.equal(read(room.settingsPath), original);
        assert.equal(existsSync(hookShimPath(dir, 'claude')), false);
    });
});


test('claude and codex installed together keep one shim each, and each shim posts to its own harness path', { skip: CURL === undefined, timeout: SLOW_ROW_MS }, async () => {
    const request = readHookCases()[0]?.request;
    await inRoom(async (room) => {
        const codexPath = fsPath(join(room.home, '.codex', 'hooks.json'));
        mkdirSync(join(room.home, '.codex'), { recursive: true });
        const claudeShim = hookShimPath(room.stateDir, 'claude');
        const codexShim = hookShimPath(room.stateDir, 'codex');
        assert.deepEqual(installHooks(room.stateDir, claudeSettings(room.settingsPath), systemInstallIo), { kind: 'done', changed: YES });
        assert.deepEqual(installHooks(room.stateDir, codexSettings(codexPath), systemInstallIo), { kind: 'done', changed: YES });
        assert.ok(read(room.settingsPath).includes(`${claudeShim} Stop`));
        assert.ok(!read(room.settingsPath).includes(codexShim));
        assert.ok(read(codexPath).includes(`${codexShim} Stop`));
        assert.ok(!read(codexPath).includes(claudeShim));
        const fake = await startFakeHookEndpoint(hooksSocketPath(room.stateDir), 'reply-from-cases');
        try {
            await runShim(claudeShim, 'Stop', request);
            await runShim(codexShim, 'Stop', request);
            assert.deepEqual(fake.requests.map((posted) => posted.path), ['/hook/claude', '/hook/codex']);
        } finally {
            await fake.stop();
        }
        assert.deepEqual(uninstallHooks(room.stateDir, codexSettings(codexPath)), { kind: 'done', changed: YES });
        assert.equal(existsSync(codexShim), false);
        assert.equal(existsSync(claudeShim), true);
        assert.ok(read(room.settingsPath).includes(`${claudeShim} Stop`));
    });
});

