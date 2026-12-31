import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AntigravityHook } from '@stateforge-labs/harness-hooks';
import { instant, must, parseText, type Instant, type RestoreText } from '@stateforge-labs/session-ledger';
import { antigravitySettings } from '#src/adapters/hooks/antigravity-settings.ts';
import { claudeSettings } from '#src/adapters/hooks/claude-settings.ts';
import { codexSettings } from '#src/adapters/hooks/codex-settings.ts';
import { startHookEndpoint } from '#src/adapters/hooks/endpoint.ts';
import { installHooks, uninstallHooks, type InstallIo } from '#src/adapters/hooks/install.ts';
import { opencodeSettings } from '#src/adapters/hooks/opencode-settings.ts';
import { createPreCompacts } from '#src/adapters/hooks/pre-compacts.ts';
import { createReceiver } from '#src/adapters/hooks/receiver.ts';
import type { HarnessSettings } from '#src/adapters/hooks/settings.ts';
import { createTurnEnds } from '#src/adapters/hooks/turn-ends.ts';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { laneStatus } from '#src/recap/domain/status.ts';
import { HOOK_EVENTS, type HookHarness } from '#src/wire/hooks/contract.ts';
import { hooksSocketPath } from '#src/wire/paths.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';

const fsPath = (path: string): FsPath => must(parseFsPath(path));
const goodCurl: InstallIo = { curlVersionText: () => must(parseText('curl 8.5.0')) };
const missingCurl: InstallIo = { curlVersionText: () => null };
const EMPTY_RESTORE = '' as RestoreText;

interface Payloads {
    readonly start: unknown;
    readonly prompt?: unknown;
    readonly stop: unknown;
    readonly expectsPromptContext: boolean;
}

const SETTINGS_MAKERS: Readonly<Record<HookHarness, (home: string) => HarnessSettings>> = {
    claude: (home) => {
        const path = fsPath(join(home, '.claude', 'settings.json'));
        mkdirSync(join(home, '.claude'), { recursive: true });
        writeFileSync(path, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: '/other/hook Stop' }] }] } }, null, 2) + '\n');
        return claudeSettings(path);
    },
    codex: (home) => {
        const path = fsPath(join(home, '.codex', 'hooks.json'));
        mkdirSync(join(home, '.codex'), { recursive: true });
        writeFileSync(path, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: '/other/hook Stop' }] }] } }, null, 2) + '\n');
        return codexSettings(path);
    },
    antigravity: (home) => {
        const path = fsPath(join(home, '.gemini', 'config', 'hooks.json'));
        mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
        writeFileSync(path, JSON.stringify({ 'other-tool': { enabled: true, [AntigravityHook.Stop]: [{ type: 'command', command: '/other/agy Stop' }] } }, null, 2) + '\n');
        return antigravitySettings(path);
    },
    opencode: (home) => opencodeSettings(fsPath(join(home, '.config', 'opencode', 'plugins', 'tab-recap-hooks.js'))),
};

const PAYLOAD_MAKERS: Readonly<Record<HookHarness, (session: string) => Payloads>> = {
    claude: (session) => ({
        start: { hook_event_name: 'SessionStart', session_id: session, source: 'startup', cwd: '/work/repo' },
        prompt: { hook_event_name: 'UserPromptSubmit', session_id: session, cwd: '/work/repo' },
        stop: { hook_event_name: 'Stop', session_id: session, cwd: '/work/repo' },
        expectsPromptContext: true,
    }),
    codex: (session) => ({
        start: { hook_event_name: 'SessionStart', session_id: session, source: 'startup', cwd: '/work/repo' },
        stop: { hook_event_name: 'Stop', session_id: session, cwd: '/work/repo' },
        expectsPromptContext: false,
    }),
    opencode: (session) => ({
        start: { hook_event_name: 'session.context', sessionID: session, session_id: session, directory: '/work/repo' },
        prompt: { hook_event_name: 'session.prompt', sessionID: session, session_id: session, directory: '/work/repo' },
        stop: { hook_event_name: 'session.experimental.idle', sessionID: session, session_id: session, directory: '/work/repo' },
        expectsPromptContext: false,
    }),
    antigravity: (session) => ({
        start: { hookEventName: 'SessionStart', conversationId: session, workspacePaths: ['/work/repo'] },
        prompt: { hookEventName: 'PreInvocation', conversationId: session, workspacePaths: ['/work/repo'] },
        stop: { hookEventName: 'Stop', conversationId: session, workspacePaths: ['/work/repo'] },
        expectsPromptContext: true,
    }),
};

function postJson(socketPath: string, harness: HookHarness, body: unknown): Promise<{ readonly status: number; readonly json: unknown }> {
    return new Promise((resolve, reject) => {
        const text = JSON.stringify(body);
        const req = request(
            { socketPath, method: 'POST', path: `/hook/${harness}`, headers: { host: 'localhost', 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } },
            (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
                res.on('error', reject);
            },
        );
        req.on('error', reject);
        req.end(text);
    });
}

interface UninstallCheck {
    readonly harness: HookHarness;
    readonly stateDir: FsPath;
    readonly otherStateDir: FsPath;
    readonly settings: HarnessSettings;
    readonly original: string | null;
    readonly io: InstallIo;
}

function assertUninstall({ harness, stateDir, otherStateDir, settings, original, io }: UninstallCheck): void {
    if (harness !== 'opencode') {
        assert.equal(installHooks(otherStateDir, settings, io).kind, harness === 'antigravity' ? 'refused' : 'done');
    }
    assert.deepEqual(uninstallHooks(stateDir, settings), { kind: 'done', changed: YES });
    if (harness === 'claude' || harness === 'codex') {
        assert.equal(readFileSync(settings.path, 'utf8').includes('/other/hook Stop'), true);
    } else if (harness === 'antigravity') {
        assert.equal(readFileSync(settings.path, 'utf8'), original);
    } else {
        assert.equal(existsSync(settings.path), false);
    }
    if (harness !== 'opencode') {
        uninstallHooks(otherStateDir, settings);
        assert.equal(readFileSync(settings.path, 'utf8'), original);
    }
}

async function exerciseEvents(socketPath: FsPath, harness: HookHarness, followedSession: string, recorded: { readonly started: string[]; readonly feedStarted: string[]; readonly feedPrompted: string[]; readonly rebound: string[]; readonly turns: string[] }): Promise<void> {
    const payloads = PAYLOAD_MAKERS[harness](followedSession);
    const startReply = await postJson(socketPath, harness, payloads.start);
    assert.equal(startReply.status, 200);
    assert.deepEqual(recorded.started, [followedSession]);
    assert.deepEqual(recorded.feedStarted, [followedSession]);
    if (payloads.prompt !== undefined) {
        const promptReply = await postJson(socketPath, harness, payloads.prompt);
        assert.equal(promptReply.status, 200);
        assert.deepEqual(recorded.feedPrompted, [followedSession]);
        if (payloads.expectsPromptContext) {
            assert.ok(JSON.stringify(promptReply.json).includes('FEED-TEXT'), `${harness} should carry FEED-TEXT: ${JSON.stringify(promptReply.json)}`);
        }
    }
    const unfollowedReply = await postJson(socketPath, harness, PAYLOAD_MAKERS[harness]('s-new-session').start);
    assert.equal(unfollowedReply.status, 200);
    assert.deepEqual(recorded.rebound, [`${harness}:s-new-session`]);
    const stopReply = await postJson(socketPath, harness, payloads.stop);
    assert.equal(stopReply.status, 200);
    assert.deepEqual(recorded.turns, ['w1:t1']);
}

for (const harness of Object.keys(HOOK_EVENTS) as HookHarness[]) {
    test(`hooks e2e (${harness}): install -> session-start -> feed/rebind -> stop -> uninstall`, async () => {
        const home = mkdtempSync(join(tmpdir(), `hooks-e2e-${harness}-`));
        const stateDir = fsPath(join(home, 'state'));
        const otherStateDir = fsPath(join(home, 'other-state'));
        const socketPath = fsPath(hooksSocketPath(stateDir));
        const settings = SETTINGS_MAKERS[harness](home);
        const original = existsSync(settings.path) ? readFileSync(settings.path, 'utf8') : null;
        const io = harness === 'opencode' ? missingCurl : goodCurl;
        const recorded = { started: [] as string[], feedStarted: [] as string[], feedPrompted: [] as string[], rebound: [] as string[], turns: [] as string[] };
        const followedSession = 's-followed';
        const lane = laneFrom(seenLane({ paneId: 'w1:p1', tabId: 'w1:t1', workspaceId: 'w1', agent: harness, status: laneStatus('idle'), session: followedSession, cwd: '/work/repo' }));
        const clock = { now: (): Instant => instant(1_000_000) };
        const receiver = createReceiver({
            followed: (seenHarness, session) => (seenHarness === harness && session === followedSession ? { tab: tabId('w1:t1'), pane: paneId('w1:p1'), lane } : null),
            lanesOf: () => [lane],
            observe: () => {},
            recaps: { turnEnded: (tab) => { recorded.turns.push(tab); } },
            engine: { sessionStarted: (_scope, _key, now) => { recorded.started.push(now.session ?? ''); }, compacted: () => Promise.resolve(EMPTY_RESTORE) },
            turnEnds: createTurnEnds(clock),
            preCompacts: createPreCompacts(),
            claimIdle: () => 'declined',
            restoreMode: () => 'on',
            feed: { started: (session) => { recorded.feedStarted.push(session); }, prompted: (caller) => { recorded.feedPrompted.push(caller.session); return must(parseText('FEED-TEXT')); } },
            feedMode: () => 'on',
            rebindMode: () => 'on',
            rebind: { rebind: async (seenHarness, session) => { recorded.rebound.push(`${seenHarness}:${session}`); } },
            clock,
            log: () => {},
        });
        const endpoint = await startHookEndpoint({ socketPath, receiver, log: () => {} });
        assert.ok(endpoint !== null, `${harness} endpoint must start`);
        try {
            assert.deepEqual(installHooks(stateDir, settings, io), { kind: 'done', changed: YES });
            const installedContent = readFileSync(settings.path, 'utf8');
            assert.deepEqual(installHooks(stateDir, settings, io), { kind: 'done', changed: NO });
            assert.equal(readFileSync(settings.path, 'utf8'), installedContent);
            await exerciseEvents(socketPath, harness, followedSession, recorded);
            assertUninstall({ harness, stateDir, otherStateDir, settings, original, io });
        } finally {
            await endpoint.stop();
            rmSync(home, { recursive: true, force: true });
        }
    });
}
