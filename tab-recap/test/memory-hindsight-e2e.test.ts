import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isFields } from '@stateforge-labs/herdr-sdk/core';
import {
    countOf,
    factIdOf,
    factToMemoryDocument,
    instant,
    LOCAL_PERSONAL_BANK,
    LOCAL_TENANT,
    memoryIntentOf,
    must,
    needsMemoryEvidenceRefusal,
    parseDirectory,
    parseRedactPatterns,
    redactText,
    textOf,
    type Directory,
    type Fact,
    type RunId,
} from '@stateforge-labs/session-ledger';
import { IN_MEMORY, writeTransaction } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { storeOver } from '#src/adapters/db/database.ts';
import { chapter, run as runTable, tab } from '#src/adapters/db/drizzle/index.ts';
import { LedgerRepository } from '#src/adapters/db/ledger.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { openDatabase } from '#src/adapters/db/open.ts';
import { ormOf } from '#src/adapters/db/orm.ts';
import { typeIdOf } from '#src/adapters/db/typeid.ts';
import { ids } from '#src/adapters/db/uuid7.ts';
import type { MemoryOutboxRepository } from '#src/adapters/db/memory-outbox.ts';
import { HindsightClient } from '#src/adapters/memory/hindsight.ts';
import { backoffMs, createMemorySink, LocalMemoryPort, MAX_PUBLISH_ATTEMPTS, MemoryPublisher, type MemorySettingsView } from '#src/adapters/memory/publisher.ts';
import { extractClaudeOf } from '#src/adapters/transcripts/claude/rows.ts';
import { extractCodexOf } from '#src/adapters/transcripts/codex/transcripts.ts';
import { partsOf } from '#src/adapters/transcripts/opencode/parts.ts';
import type { CommandDeps } from '#src/daemon/commands/deps.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import { configOf } from '#src/daemon/config-of.ts';
import type { MemoryMode } from '#src/daemon/settings.ts';
import { newIdOf, type DaemonCore, type Wired } from '#src/daemon/wired.ts';
import type { AgentCaller, AgentLedger, CallerFacts, Proposals, Submitted } from '#src/ports/agent-tools.ts';
import type { OutboxCounts } from '#src/ports/memory-tools.ts';
import { AgentTools } from '#src/recap/application/agent-tools.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePaneId, parseSessionId, parseTabId, type ScopeId } from '#src/recap/domain/ids.ts';
import { parseRunId } from '#src/recap/domain/run-ids.ts';
import type { AgentResponse } from '#src/wire/agent/contract.ts';
import { apiWorld, type ApiWorld } from '#test/support/api-world.ts';
import { overlay } from '#test/support/env-overlay.ts';

const SECRET = 'hs-secret-key-4d2e';
const KEY_ENV = 'TEST_HINDSIGHT_API_KEY';

interface Captured {
    readonly method: string;
    readonly path: string;
    readonly auth: string | undefined;
    readonly body: Record<string, unknown>;
}

interface FakeHindsight {
    url: string;
    readonly requests: Captured[];
    readonly docs: Map<string, Record<string, unknown>>;
    failWith: number | null;
    close(): Promise<void>;
}

const readBody = (req: IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
});

const sendJson = (res: ServerResponse, status: number, payload: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
};

function recordRetained(state: FakeHindsight, path: string, body: Record<string, unknown>, res: ServerResponse): void {
    const bank = decodeURIComponent(path.split('/')[4] ?? '');
    const items = Array.isArray(body['items']) ? body['items'] : [];
    for (const item of items) {
        if (isFields(item) && typeof item['document_id'] === 'string') {
            state.docs.set(`${bank}:${item['document_id']}`, item);
        }
    }
    sendJson(res, 200, { ok: true });
}

function handleHindsight(state: FakeHindsight, method: string, path: string, body: Record<string, unknown>, res: ServerResponse): void {
    if (state.failWith !== null) {
        sendJson(res, state.failWith, { error: `upstream rejected ${SECRET}` });
        return;
    }
    if (method === 'PUT' && path.startsWith('/v1/default/banks/')) {
        sendJson(res, 200, { ok: true });
        return;
    }
    if (method === 'POST' && path.endsWith('/memories')) {
        recordRetained(state, path, body, res);
        return;
    }
    if (method === 'DELETE' && path.includes('/documents/')) {
        const parts = path.split('/');
        state.docs.delete(`${decodeURIComponent(parts[4] ?? '')}:${decodeURIComponent(parts[6] ?? '')}`);
        sendJson(res, 200, { ok: true });
        return;
    }
    handleHindsightRead(method, path, res);
}

function handleHindsightRead(method: string, path: string, res: ServerResponse): void {
    if (method === 'POST' && path.endsWith('/memories/recall')) {
        const bank = decodeURIComponent(path.split('/')[4] ?? '');
        const score = bank === LOCAL_PERSONAL_BANK ? 0.6 : 0.9;
        sendJson(res, 200, { results: [{ document_id: `fct_${bank}`, text: `Remembered from ${bank}`, score, timestamp: '2026-11-01T00:00:00Z', tags: ['repo:github.com/org/proj'] }] });
        return;
    }
    if (method === 'POST' && path.endsWith('/reflect')) {
        sendJson(res, 200, { text: 'Reflected architectural note.' });
        return;
    }
    const found = method === 'GET' && path === '/v1/default/banks';
    sendJson(res, found ? 200 : 404, found ? { banks: [{ bank_id: LOCAL_PERSONAL_BANK }] } : { error: 'not-found' });
}

async function startHindsight(): Promise<FakeHindsight> {
    const state: FakeHindsight = { url: '', requests: [], docs: new Map(), failWith: null, close: () => Promise.resolve() };
    const server = createServer((req, res) => {
        void readBody(req).then((raw) => {
            const path = req.url ?? '';
            const method = req.method ?? 'GET';
            const parsed: unknown = raw.trim() === '' ? {} : JSON.parse(raw);
            const body = isFields(parsed) ? parsed : {};
            state.requests.push({ method, path, auth: req.headers['authorization'], body });
            handleHindsight(state, method, path, body, res);
            return undefined;
        });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
    const addr = server.address();
    if (addr === null || typeof addr === 'string') throw new Error('expected TCP address');
    state.url = `http://127.0.0.1:${(addr satisfies AddressInfo).port}`;
    state.close = (): Promise<void> => new Promise((resolve, reject) => { server.close((err) => (err ? reject(err) : resolve())); });
    return state;
}

function seedRun(db: ReturnType<typeof openFixtureDb>): { readonly tabId: ScopeId; readonly runId: RunId } {
    const orm = ormOf(db);
    const scope = must(parseTabId('tab-1'));
    const chapterId = ids.next();
    const runBytes = ids.next();
    orm.insert(tab).values({ id: scope, firstSeen: 1_000, lastSeen: 1_000, running: 0 }).run();
    orm.insert(chapter).values({ id: chapterId, tabId: scope, n: 1, startedAt: 1_000 }).run();
    orm.insert(runTable).values({ id: runBytes, chapterId, at: 1_000, cause: 'turn-ended', backend: 'endpoint', language: 'en', costMicroUsd: 0 }).run();
    return { tabId: scope, runId: must(parseRunId(typeIdOf('run', runBytes))) };
}

function openFixtureDb(): ReturnType<typeof storeOver>['db'] {
    const opened = openDatabase(fsPathOf(IN_MEMORY));
    if (opened.kind !== 'ready') throw new Error('expected fresh db');
    return opened.db;
}

function fakeTools(tabId: ScopeId, memoryPort: LocalMemoryPort): AgentTools {
    const caller: AgentCaller = {
        kind: 'caller',
        view: tabId,
        pane: must(parsePaneId('pane-1')),
        session: must(parseSessionId('ses-1')),
        scope: tabId,
        key: must(parsePaneId('pane-1')),
        sessionCheck: 'matched',
    };
    const emptyFacts: CallerFacts = { open: [], closed: [] };
    const ledger: AgentLedger = { factsOf: (): CallerFacts => emptyFacts, factOf: (): null => null, shortIdOf: (): ReturnType<typeof textOf> => textOf('#000000') };
    const proposals: Proposals = {
        of: (): readonly [] => [],
        decidedSince: (): readonly [] => [],
        submit: (): Promise<Submitted> => Promise.resolve({ kind: 'refused', reason: 'review-off' }),
    };
    return new AgentTools({ callers: { resolve: (): AgentCaller => caller }, ledger, proposals, memory: memoryPort });
}

async function checkMcpAndSettings(world: ApiWorld, root: string, hs: FakeHindsight, memoryPort: LocalMemoryPort): Promise<void> {
    const listOn = (await world.call('socket', 'POST', '/api/v1/agent/mcp/', { body: { kind: 'list', caller: { harness: 'claude', pane: 'pane-1', session: 'ses-1' } } })).json() as Extract<AgentResponse, { kind: 'tools' }>;
    assert.equal(listOn.tools.some((t) => t.name === 'memory_recall'), true);
    assert.equal(listOn.tools.some((t) => t.name === 'memory_reflect'), true);

    const recalled = (await world.call('socket', 'POST', '/api/v1/agent/mcp/', { body: { kind: 'call', caller: { harness: 'claude', pane: 'pane-1', session: 'ses-1' }, tool: 'memory_recall', args: { query: 'note' } } })).json() as Extract<AgentResponse, { kind: 'result' }>;
    assert.equal(recalled.isError, false);
    assert.ok(recalled.text.indexOf('project-shared') < recalled.text.indexOf(LOCAL_PERSONAL_BANK));
    assert.equal(recalled.text.includes('<memory ref="'), true);
    assert.equal(recalled.text.includes('may be stale'), true);

    const reflected = (await world.call('socket', 'POST', '/api/v1/agent/mcp/', { body: { kind: 'call', caller: { harness: 'claude', pane: 'pane-1', session: 'ses-1' }, tool: 'memory_reflect', args: { query: 'arch' } } })).json() as Extract<AgentResponse, { kind: 'result' }>;
    assert.equal(reflected.isError, false);
    assert.equal(reflected.text.includes('<memory ref="reflect:user-local">'), true);

    const deniedRecall = (await world.call('socket', 'POST', '/api/v1/agent/mcp/', { body: { kind: 'call', caller: { harness: 'claude', pane: 'pane-1', session: 'ses-1' }, tool: 'memory_recall', args: { query: 'note', banks: ['user-other'] } } })).json() as Extract<AgentResponse, { kind: 'result' }>;
    assert.equal(deniedRecall.isError, true);
    assert.equal(deniedRecall.text.includes('not allowed'), true);
    const deniedReflect = (await world.call('socket', 'POST', '/api/v1/agent/mcp/', { body: { kind: 'call', caller: { harness: 'claude', pane: 'pane-1', session: 'ses-1' }, tool: 'memory_reflect', args: { query: 'arch', bank: 'user-other' } } })).json() as Extract<AgentResponse, { kind: 'result' }>;
    assert.equal(deniedReflect.isError, true);
    assert.equal(deniedReflect.text.includes('not allowed'), true);
    assert.equal(hs.requests.some((r) => r.path.includes('user-other')), false);
    await assert.rejects(() => memoryPort.recall(textOf('q'), { banks: [textOf('user-other')] }), /unauthorized memory bank/i);
    await assert.rejects(() => memoryPort.reflect(textOf('q'), { bank: textOf('user-other') }), /unauthorized memory bank/i);

    const settingsPatch = await world.call('tcp', 'PATCH', '/api/v1/settings/', {
        body: { hindsightUrl: 'http://evil.example', hindsightKeyEnv: 'AWS_SECRET_ACCESS_KEY', memory: 'on' },
    });
    assert.equal(settingsPatch.status, 200);
    const saved = settingsPatch.json() as { readonly saved: readonly string[]; readonly rejected: readonly { readonly id: string }[] };
    assert.deepEqual(saved.saved, ['memory']);
    assert.deepEqual(saved.rejected.map((r) => r.id).toSorted(), ['hindsightKeyEnv', 'hindsightUrl']);
    const cfgPath = join(root, 'config', 'config.env');
    assert.equal(existsSync(cfgPath) && readFileSync(cfgPath, 'utf8').includes(SECRET), false);
    assert.equal(configOf(() => undefined, fsPathOf(root)).loadSettings().memory, 'off');
}

function checkLoopGuard(): void {
    const claudeChunk = extractClaudeOf([
        textOf(JSON.stringify({ type: 'assistant', timestamp: '2026-11-01T00:00:00Z', message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'mcp__tab_recap__memory_recall', input: { query: 'x' } }] } })),
        textOf(JSON.stringify({ type: 'user', timestamp: '2026-11-01T00:00:01Z', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'recalled fact' }] } })),
        textOf(JSON.stringify({ type: 'assistant', timestamp: '2026-11-01T00:00:02Z', message: { content: [{ type: 'text', text: 'Restating recalled fact.' }] } })),
    ]);
    assert.equal(claudeChunk.entries.some((e) => e.kind === 'memory'), true);
    assert.equal(Boolean(needsMemoryEvidenceRefusal(claudeChunk.entries)), true);

    const codexChunk = extractCodexOf([
        textOf(JSON.stringify({ type: 'response_item', timestamp: '2026-11-01T00:00:00Z', payload: { type: 'function_call', call_id: 'c1', name: 'memory_reflect', arguments: '{"query":"q"}' } })),
        textOf(JSON.stringify({ type: 'response_item', timestamp: '2026-11-01T00:00:01Z', payload: { type: 'function_call_output', call_id: 'c1', output: 'reflected' } })),
    ]);
    assert.equal(codexChunk.entries.every((e) => e.kind === 'memory'), true);
    assert.equal(Boolean(needsMemoryEvidenceRefusal(codexChunk.entries)), true);

    const ocParts = partsOf({
        partsOf: () => [JSON.stringify({ id: 'p1', type: 'tool', tool: 'tab_recap_memory_recall', state: { status: 'completed', input: { query: 'q' }, output: '<memory ref="fct_1">Postgres pgvector embeddings</memory>' } })],
    }, { id: 'm1', timeUpdated: 1, data: JSON.stringify({ role: 'assistant', time: { created: 1000 } }) });
    assert.equal(ocParts.entries[0]?.kind, 'memory');
    assert.equal(Boolean(needsMemoryEvidenceRefusal(ocParts.entries)), true);
    assert.equal(Boolean(needsMemoryEvidenceRefusal([...ocParts.entries, { role: 'user', text: textOf('Continue checking the repo.') }], textOf('Use Postgres pgvector embeddings'))), true);
    assert.equal(Boolean(needsMemoryEvidenceRefusal([...ocParts.entries, { role: 'user', text: textOf('Fresh Postgres pgvector embeddings confirmation.') }], textOf('Use Postgres pgvector embeddings'))), false);
}

interface BackoffCtx {
    readonly ledger: LedgerRepository;
    readonly store: ReturnType<typeof storeOver>;
    readonly publisher: MemoryPublisher;
    readonly hs: FakeHindsight;
    readonly runId: RunId;
    readonly task: { readonly scope: ScopeId; readonly key: ReturnType<typeof textOf> };
}

async function checkBackoff(ctx: BackoffCtx): Promise<void> {
    ctx.hs.failWith = 401;
    ctx.ledger.apply({ id: ctx.runId, task: ctx.task, at: instant(5_000), language: textOf('en'), mint: mintFactId }, [
        { op: 'add', section: 'links', text: textOf('Retry link'), why: null, ref: null, at: null, agent: null },
    ]);
    let cursorMs = 5_000;
    for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
        await ctx.publisher.publishDue(instant(cursorMs));
        const row = ctx.store.memoryOutbox.due(instant(cursorMs + 400_000)).find((r) => r.bank === LOCAL_PERSONAL_BANK);
        if (attempt < MAX_PUBLISH_ATTEMPTS) {
            assert.ok(row !== undefined && row.lastError !== null);
            assert.equal(row.attempts, attempt);
            assert.equal(row.lastError.includes(SECRET), false);
            assert.equal(row.lastError.includes('[redacted]'), true);
            cursorMs += backoffMs(countOf(attempt));
        }
    }
    assert.deepEqual(ctx.store.memoryOutbox.counts(), { waiting: 0, failed: 2 });
    ctx.hs.failWith = null;
}

test('memory step 4 e2e: redaction, off no-op, transactional outbox, retain/delete/keep, backoff to failed, MCP tools over api.sock, read-only settings, and loop guard', async () => {
    const hs = await startHindsight();
    const root = mkdtempSync(join(tmpdir(), 'memory-e2e-'));
    const restoreEnv = overlay({ HERDR_PLUGIN_CONFIG_DIR: join(root, 'config'), TAB_RECAP_STATE: join(root, 'state'), XDG_CONFIG_HOME: join(root, 'xdg'), [KEY_ENV]: SECRET });
    const modeRef: { current: MemoryMode } = { current: 'off' };
    const db = openFixtureDb();
    const memoryHook = (outbox: MemoryOutboxRepository): ReturnType<typeof createMemorySink> => createMemorySink(
        outbox,
        (): MemorySettingsView => ({ memory: modeRef.current, redactPatterns: textOf('INTERNAL-[0-9]{4}'), hindsightUrl: textOf(hs.url), hindsightKeyEnv: textOf(KEY_ENV) }),
        () => ({ repo: textOf('https://tok:pass@github.com/org/proj.git?token=abc'), branch: textOf('main'), agent: textOf('claude'), session: textOf('ses-1'), machine: textOf('dev'), evidence: [textOf('t1'), textOf('t2'.repeat(1500))] }),
    );
    const store = storeOver(db, { memoryHook });
    const ledger = new LedgerRepository(db, memoryHook(store.memoryOutbox));
    const { tabId, runId } = seedRun(db);
    const task = { scope: tabId, key: textOf('default') };
    const client = new HindsightClient(() => ({ url: textOf(hs.url), keyEnv: textOf(KEY_ENV) }));
    const publisher = new MemoryPublisher(store.memoryOutbox, client);
    const memoryPort = new LocalMemoryPort(client, () => ({ memory: modeRef.current, redactPatterns: textOf(''), hindsightUrl: textOf(hs.url), hindsightKeyEnv: textOf(KEY_ENV) }), () => [LOCAL_PERSONAL_BANK, textOf('project-shared')]);
    const wired = { store, storeHost: 'terminal', router: { current: emptyBoard(), pushTo: (): void => undefined } } as unknown as Wired;
    const daemon = { log: (): void => undefined, deps: { startedAt: instant(1_700_000_000_000), config: { stateDirectory: (): Directory => must(parseDirectory(join(root, 'state'))) } } } as unknown as DaemonCore;
    const port = daemonCommands({ wired: (): Wired => wired, daemon, bus: { publish: (): void => undefined } as never, newId: newIdOf, now: (): ReturnType<typeof instant> => instant(1_700_000_000_000), log: (): void => undefined } satisfies CommandDeps);
    const world = await apiWorld({
        context: { agentTools: fakeTools(tabId, memoryPort), outbox: (): OutboxCounts => store.memoryOutbox.counts() },
        commands: { settings: () => port.settings(), saveSettings: (values) => port.saveSettings(values) },
    });
    try {
        ledger.apply({ id: runId, task, at: instant(1_000), language: textOf('en'), mint: mintFactId }, [{ op: 'add', section: 'decisions', text: textOf('Off decision'), why: textOf('not saved'), ref: null, at: null, agent: null }]);
        assert.deepEqual(store.memoryOutbox.counts(), { waiting: 0, failed: 0 });
        assert.equal(hs.requests.length, 0);
        const listOff = (await world.call('socket', 'POST', '/api/v1/agent/mcp/', { body: { kind: 'list', caller: { harness: 'claude', pane: 'pane-1', session: 'ses-1' } } })).json() as Extract<AgentResponse, { kind: 'tools' }>;
        assert.equal(listOff.tools.some((t) => t.name === 'memory_recall'), false);

        modeRef.current = 'on';
        assert.throws(() => writeTransaction(db, () => {
            ledger.apply({ id: runId, task, at: instant(2_000), language: textOf('en'), mint: mintFactId }, [{ op: 'add', section: 'decisions', text: textOf('Rollback me'), why: textOf('fail'), ref: null, at: null, agent: null }]);
            throw new Error('rollback');
        }));
        assert.deepEqual(store.memoryOutbox.counts(), { waiting: 0, failed: 0 });

        const added = ledger.apply({ id: runId, task, at: instant(3_000), language: textOf('en'), mint: mintFactId }, [
            { op: 'add', section: 'decisions', text: textOf('Use key sk-1234567890abcdefghij INTERNAL-4242'), why: textOf('Bearer abcdefghijklmnop'), ref: null, at: null, agent: null },
            { op: 'add', section: 'rules', text: textOf('Keep rule'), why: null, ref: null, at: null, agent: null },
            { op: 'add', section: 'goal', text: textOf('Session goal'), why: null, ref: null, at: null, agent: null },
            { op: 'add', section: 'now', text: textOf('Current work'), why: null, ref: null, at: null, agent: null },
            { op: 'add', section: 'next', text: textOf('Next step'), why: null, ref: null, at: null, agent: null },
        ]);
        const decision = added.changed.find((f) => f.section === 'decisions')!;
        const rule = added.changed.find((f) => f.section === 'rules')!;
        assert.equal(memoryIntentOf(added.changed.find((f) => f.section === 'goal')!), null);
        const decisionDoc = store.memoryOutbox.due(instant(3_000)).find((r) => r.fact === textOf(decision.id) && r.bank === LOCAL_PERSONAL_BANK)?.document ?? '';
        assert.ok(!decisionDoc.includes('sk-1234567890abcdefghij') && !decisionDoc.includes('INTERNAL-4242') && !decisionDoc.includes('abcdefghijklmnop') && !decisionDoc.includes('tok:pass'));
        assert.ok(decisionDoc.includes('[redacted:openai-key]') && decisionDoc.includes('[redacted:custom-1]') && decisionDoc.includes('[redacted:bearer]'));
        assert.ok(Buffer.byteLength((JSON.parse(decisionDoc) as { readonly metadata: { readonly ref: string } }).metadata.ref, 'utf8') <= 2048);

        assert.deepEqual(((await world.call('socket', 'GET', '/api/v1/health/')).json() as { readonly outbox: OutboxCounts }).outbox, { waiting: 4, failed: 0 });
        assert.deepEqual(await publisher.publishDue(instant(3_000)), { retained: 4, deleted: 0, failed: 0, deferred: 0 });
        assert.equal(hs.requests.find((r) => r.method === 'POST' && r.path.endsWith('/memories'))?.auth, `Bearer ${SECRET}`);
        assert.equal(store.memoryOutbox.banksHolding(textOf(decision.id)).length, 2);
        const derivedProjectBank = store.memoryOutbox.knownBanks().find((bank) => bank.startsWith('project-'));
        assert.ok(derivedProjectBank !== undefined);
        const wiredMemoryPort = new LocalMemoryPort(client, () => ({ memory: modeRef.current, redactPatterns: textOf(''), hindsightUrl: textOf(hs.url), hindsightKeyEnv: textOf(KEY_ENV) }), () => [
            ...new Set([LOCAL_PERSONAL_BANK, ...store.memoryOutbox.knownBanks()]),
        ]);
        const projectRecall = await wiredMemoryPort.recall(textOf('note'), { banks: [derivedProjectBank] });
        assert.equal(projectRecall.includes(`bank=${derivedProjectBank}`), true);
        await assert.rejects(() => wiredMemoryPort.recall(textOf('note'), { banks: [textOf('project-unknown')] }), /unauthorized memory bank/i);

        ledger.apply({ id: runId, task, at: instant(4_000), language: textOf('en'), mint: mintFactId }, [{ op: 'close', id: decision.id, why: 'wrong' }, { op: 'close', id: rule.id, why: 'done' }]);
        assert.deepEqual(await publisher.publishDue(instant(4_000)), { retained: 0, deleted: 2, failed: 0, deferred: 0 });
        assert.equal(hs.docs.size, 2);

        const extraFact: Fact = { ...decision, id: factIdOf('fct_need_1'), section: 'needs', state: 'closed', closedWhy: 'answered', closedAt: instant(4_000) };
        const needDoc = factToMemoryDocument({ fact: extraFact, bank: LOCAL_PERSONAL_BANK, tenant: LOCAL_TENANT, repo: null, branch: null, agent: null, session: null, machine: null, runId: textOf('r1'), evidence: [], answer: textOf('yes use sk-ant-secretvalue1234'), extraRedact: parseRedactPatterns(textOf('')) });
        assert.ok(!needDoc.content.includes('sk-ant-secretvalue1234') && needDoc.content.includes('[redacted:anthropic-key]'));
        assert.equal(redactText(textOf('https://u:p@example.com/x')).includes('u:p'), false);

        const putBefore = hs.requests.filter((r) => r.method === 'PUT' && r.path.endsWith(`/${LOCAL_PERSONAL_BANK}`)).length;
        hs.failWith = 404;
        assert.equal((await client.recall(LOCAL_PERSONAL_BANK, textOf('gone'))).kind, 'error');
        hs.failWith = null;
        assert.equal((await client.retain(needDoc)).kind, 'ok');
        const putAfter = hs.requests.filter((r) => r.method === 'PUT' && r.path.endsWith(`/${LOCAL_PERSONAL_BANK}`)).length;
        assert.equal(putAfter, putBefore + 1);

        await checkBackoff({ ledger, store, publisher, hs, runId, task });
        await checkMcpAndSettings(world, root, hs, memoryPort);
        checkLoopGuard();
    } finally {
        await world.close();
        await hs.close();
        store.close();
        restoreEnv();
        rmSync(root, { recursive: true, force: true });
    }
});
