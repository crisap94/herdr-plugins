import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isFields } from '@stateforge-labs/herdr-sdk/core';
import { instant, isUnknown, must, parseDirectory, textOf, type Directory } from '@stateforge-labs/session-ledger';
import type { CommandDeps } from '#src/daemon/commands/deps.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { MAKERS } from '#src/daemon/harness-makers.ts';
import { newIdOf, type DaemonCore, type Wired } from '#src/daemon/wired.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { memoryStore } from '#test/db/support.ts';
import { choice, fakeRuntime } from '#test/fakes/harness-runtime.ts';
import { apiWorld } from '#test/support/api-world.ts';
import { overlay } from '#test/support/env-overlay.ts';

interface Captured {
    readonly path: string;
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    readonly body: Record<string, unknown>;
}

interface FakeEndpoint {
    readonly url: string;
    readonly requests: Captured[];
    close(): Promise<void>;
}

const SECRET = 'test-secret-key-9f3c';
const KEY_ENV = 'TEST_ENDPOINT_API_KEY';

const readBody = (req: IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
});

const respondJson = (res: ServerResponse, status: number, payload: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
};

const routeFixture = (path: string, res: ServerResponse): void => {
    const answers: Readonly<Record<string, unknown>> = {
        '/chat/completions': { choices: [{ message: { content: JSON.stringify({ ops: [] }) } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } },
        '/responses': { output: [{ content: [{ text: JSON.stringify({ ops: [] }) }] }], usage: { input_tokens: 800, output_tokens: 200 } },
        '/messages': { content: [{ type: 'tool_use', name: 'answer', input: { ops: [], story: 'Done.' } }], usage: { input_tokens: 2000, output_tokens: 1000 } },
    };
    if (Object.hasOwn(answers, path)) {
        respondJson(res, 200, answers[path]);
        return;
    }
    if (path === '/bad/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('not-json');
        return;
    }
    if (path === '/echo-secret/chat/completions') {
        respondJson(res, 401, { error: `invalid token ${SECRET}` });
        return;
    }
    respondJson(res, 500, { error: 'boom' });
};

async function startEndpoint(): Promise<FakeEndpoint> {
    const requests: Captured[] = [];
    const server = createServer((req, res) => {
        void readBody(req).then((raw) => {
            const path = req.url ?? '';
            const parsed: unknown = JSON.parse(raw);
            requests.push({ path, headers: req.headers, body: isFields(parsed) ? parsed : {} });
            routeFixture(path, res);
            return undefined;
        });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
    const addr = server.address();
    if (addr === null || typeof addr === 'string') throw new Error('expected TCP address');
    return {
        url: `http://127.0.0.1:${(addr satisfies AddressInfo).port}`,
        requests,
        close: (): Promise<void> => new Promise((resolve, reject) => { server.close((err) => (err ? reject(err) : resolve())); }),
    };
}

const settingsFor = (root: string, env: Readonly<Record<string, string>>): ReturnType<typeof configOf> =>
    configOf((key) => (Object.hasOwn(env, key) ? textOf(env[key] ?? '') : undefined), fsPathOf(root));

const workDir = (root: string): Directory => must(parseDirectory(join(root, 'work')));

const lastRequest = (server: FakeEndpoint): Captured => {
    const req = server.requests.at(-1);
    assert.ok(req !== undefined);
    return req;
};

async function checkOpenai(server: FakeEndpoint, root: string): Promise<void> {
    const runtime = fakeRuntime({ scripts: {} });
    const openai = MAKERS.endpoint(settingsFor(root, { TAB_RECAP_ENDPOINT_URL: server.url, TAB_RECAP_ENDPOINT_PROTOCOL: 'openai', TAB_RECAP_ENDPOINT_KEY_ENV: KEY_ENV }).loadSettings(), workDir(root), runtime);
    assert.equal(openai.id, 'endpoint');
    assert.equal(openai.label(choice('gpt-4o-mini', 'low')), 'endpoint/gpt-4o-mini');
    const chatRan = await openai.run({ instructions: textOf('sys'), input: textOf('in'), answer: { kind: 'schema', schema: 'writer' } }, choice('gpt-4o-mini', 'low'));
    assert.equal(chatRan.kind, 'ran');
    assert.deepEqual([chatRan.text, chatRan.costBasis], ['{"ops":[]}', 'list']);
    assert.ok(Math.abs(chatRan.costUsd - 0.00045) < 1e-12);
    const chatReq = lastRequest(server);
    assert.deepEqual([chatReq.path, chatReq.headers['authorization']], ['/chat/completions', `Bearer ${SECRET}`]);
    assert.equal((chatReq.body['response_format'] as { readonly type?: string } | undefined)?.type, 'json_schema');

    const responses = MAKERS.endpoint(settingsFor(root, { TAB_RECAP_ENDPOINT_URL: `${server.url}/responses`, TAB_RECAP_ENDPOINT_PROTOCOL: 'openai' }).loadSettings(), workDir(root), runtime);
    const respRan = await responses.run({ instructions: textOf('sys'), input: textOf('in'), answer: { kind: 'schema', schema: 'writer' } }, choice('local-qwen', 'low'));
    assert.equal(respRan.kind, 'ran');
    assert.deepEqual([respRan.text, respRan.costBasis, respRan.costUsd], ['{"ops":[]}', 'unreported', 0]);
    const respReq = lastRequest(server);
    assert.deepEqual([respReq.path, respReq.headers['authorization'], respReq.headers['x-api-key']], ['/responses', undefined, undefined]);
    assert.equal((respReq.body['text'] as { readonly format?: { readonly type?: string } } | undefined)?.format?.type, 'json_schema');
}

async function checkErrors(server: FakeEndpoint, root: string): Promise<void> {
    const runtime = fakeRuntime({ scripts: {} });
    const ask = { instructions: textOf('s'), input: textOf('i') };
    const failed = await MAKERS.endpoint(settingsFor(root, { TAB_RECAP_ENDPOINT_URL: `${server.url}/fail` }).loadSettings(), workDir(root), runtime).run(ask, choice('gpt-4o-mini', 'low'));
    assert.ok(isUnknown(failed) && failed.why.why === 'failed' && failed.why.code === 500);
    const unreadable = await MAKERS.endpoint(settingsFor(root, { TAB_RECAP_ENDPOINT_URL: `${server.url}/bad` }).loadSettings(), workDir(root), runtime).run(ask, choice('gpt-4o-mini', 'low'));
    assert.ok(isUnknown(unreadable) && unreadable.why.why === 'unreadable');
    const missingKey = await MAKERS.endpoint(settingsFor(root, { TAB_RECAP_ENDPOINT_URL: server.url, TAB_RECAP_ENDPOINT_KEY_ENV: 'MISSING_ENDPOINT_KEY_XYZ' }).loadSettings(), workDir(root), runtime).run(ask, choice('gpt-4o-mini', 'low'));
    assert.ok(isUnknown(missingKey) && missingKey.why.why === 'not-found');
    const emptyUrl = await MAKERS.endpoint(settingsFor(root, {}).loadSettings(), workDir(root), runtime).run(ask, choice('gpt-4o-mini', 'low'));
    assert.ok(isUnknown(emptyUrl) && emptyUrl.why.why === 'not-found');
    const echoed = await MAKERS.endpoint(settingsFor(root, { TAB_RECAP_ENDPOINT_URL: `${server.url}/echo-secret`, TAB_RECAP_ENDPOINT_KEY_ENV: KEY_ENV }).loadSettings(), workDir(root), runtime).run(ask, choice('gpt-4o-mini', 'low'));
    assert.ok(isUnknown(echoed) && echoed.why.why === 'failed' && echoed.why.code === 401);
    assert.equal(echoed.why.detail.includes(SECRET), false);
    assert.equal(echoed.why.detail.includes('[redacted]'), true);
}

test('endpoint backend runs OpenAI chat/responses and Anthropic messages over HTTP, prices known models, handles errors, and keeps keys out of config.env', async () => {
    const server = await startEndpoint();
    const root = mkdtempSync(join(tmpdir(), 'endpoint-e2e-'));
    const restoreEnv = overlay({
        HERDR_PLUGIN_CONFIG_DIR: join(root, 'config'),
        TAB_RECAP_STATE: join(root, 'state'),
        XDG_CONFIG_HOME: join(root, 'xdg'),
        [KEY_ENV]: SECRET,
    });
    const store = memoryStore();
    const wired = { store, storeHost: 'terminal', router: { current: emptyBoard(), pushTo: (): void => undefined } } as unknown as Wired;
    const daemon = { log: (): void => undefined, deps: { startedAt: instant(1_700_000_000_000), config: { stateDirectory: (): Directory => must(parseDirectory(join(root, 'state'))) } } } as unknown as DaemonCore;
    const deps: CommandDeps = { wired: () => wired, daemon, bus: { publish: (): void => undefined } as never, newId: newIdOf, now: () => instant(1_700_000_000_000), log: (): void => undefined };
    const port = daemonCommands(deps);
    const world = await apiWorld({ commands: { settings: () => port.settings(), saveSettings: (values) => port.saveSettings(values) } });
    try {
        await checkOpenai(server, root);
        const envForAnthropic: Readonly<Record<string, string>> = {
            TAB_RECAP_ENDPOINT_URL: server.url,
            TAB_RECAP_ENDPOINT_PROTOCOL: 'anthropic',
            TAB_RECAP_ENDPOINT_KEY_ENV: KEY_ENV,
        };
        const patched = await world.call('tcp', 'PATCH', '/api/v1/settings/', {
            body: {
                endpointUrl: server.url,
                endpointProtocol: 'anthropic',
                endpointKeyEnv: KEY_ENV,
                engineUrl: 'http://evil.example',
                hindsightUrl: 'http://evil.example',
                hindsightKeyEnv: 'AWS_SECRET_ACCESS_KEY',
            },
        });
        assert.equal(patched.status, 200);
        const saved = patched.json() as { readonly saved: readonly string[]; readonly rejected: readonly { readonly id: string; readonly reason: string }[] };
        assert.deepEqual(saved.saved, ['endpointProtocol']);
        assert.deepEqual(
            saved.rejected.map((entry) => entry.id).toSorted(),
            ['endpointKeyEnv', 'endpointUrl', 'engineUrl', 'hindsightKeyEnv', 'hindsightUrl'],
        );

        const listed = await world.call('socket', 'GET', '/api/v1/settings/');
        assert.equal(listed.status, 200);
        assert.equal(listed.text.includes(SECRET), false);
        const configPath = join(root, 'config', 'config.env');
        assert.ok(existsSync(configPath));
        const configText = readFileSync(configPath, 'utf8');
        assert.match(configText, /^TAB_RECAP_ENDPOINT_PROTOCOL=anthropic$/mu);
        assert.equal(configText.includes('TAB_RECAP_ENDPOINT_URL='), false);
        assert.equal(configText.includes('TAB_RECAP_ENDPOINT_KEY_ENV='), false);
        assert.equal(configText.includes(SECRET), false);

        const loaded = configOf((key) => (Object.hasOwn(envForAnthropic, key) ? textOf(envForAnthropic[key] ?? '') : undefined), fsPathOf(root)).loadSettings();
        const anthRan = await MAKERS.endpoint(loaded, workDir(root), fakeRuntime({ scripts: {} })).run({ instructions: textOf('sys'), input: textOf('in'), answer: { kind: 'schema', schema: 'story' } }, choice('claude-sonnet-4-5', 'low'));
        assert.equal(anthRan.kind, 'ran');
        assert.deepEqual([anthRan.text, anthRan.costBasis], ['{"ops":[],"story":"Done."}', 'list']);
        assert.ok(Math.abs(anthRan.costUsd - 0.021) < 1e-12);
        const anthReq = lastRequest(server);
        assert.deepEqual([anthReq.path, anthReq.headers['x-api-key'], anthReq.headers['anthropic-version']], ['/messages', SECRET, '2023-06-01']);
        assert.deepEqual(anthReq.body['tool_choice'], { type: 'tool', name: 'answer' });

        await checkErrors(server, root);
    } finally {
        await world.close();
        await server.close();
        restoreEnv();
        rmSync(root, { recursive: true, force: true });
    }
});
