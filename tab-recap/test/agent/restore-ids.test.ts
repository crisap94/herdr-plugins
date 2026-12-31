import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { brand, instant, textOf, type Curating, type Instant, type LegacyWriter as Writer, type Text } from '@stateforge-labs/session-ledger';
import { StoreAgentLedger } from '#src/adapters/agent/ledger.ts';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { wireEngine } from '#src/daemon/engine-wire.ts';
import { keyOf, scopeOf } from '#src/engine/engine-adapter.ts';
import type { AgentCaller } from '#src/ports/agent-tools.ts';
import { AGENT_TOOLS_CLOSING } from '#src/recap/application/agent-restore-ids.ts';
import { EventStream } from '#src/recap/application/lane-events.ts';
import { emptyBoard, enabledOf } from '#src/recap/domain/board.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import { scratchDir } from '#test/db/support.ts';
import type { Turn } from '#test/e2e/support/replay-world.ts';
import { overlay } from '#test/support/env-overlay.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { NO_REPOS } from '#test/support.ts';
import { SESSION_X, TERMINAL_LANE, scopeWorld, type WirePlugs } from '#test/unify/scope-world.ts';
import { sessionId } from './agent-world.ts';

const FACTS_PER_TURN = 30;
const TURNS = 8;

const letters = (n: number): string => (n < 26 ? String.fromCharCode(97 + n) : `${letters(Math.floor(n / 26) - 1)}${String.fromCharCode(97 + (n % 26))}`);

const sentenceOf = (n: number): string => `Confirm ${Array.from({ length: 11 }, (_, k) => `q${letters(n * 11 + k)}`).join(' ')}`;

const turnsOf = (from: number): readonly Turn[] => Array.from({ length: FACTS_PER_TURN }, (_, i) => ({ prompt: sentenceOf(from + i), said: ['noted'] }));

const userTexts = (prompt: string): readonly string[] => [...prompt.matchAll(/<turn role="user"[^>]*>([^<]+)<\/turn>/g)].flatMap((found) => (found[1] === undefined ? [] : [found[1]]));

const needsWriter = (inner: Writer): Writer => ({
    backend: inner.backend,
    contract: inner.contract,
    write: (request) => {
        const ops = userTexts(promptText(request)).map((said) => ({ op: 'add', section: 'needs', text: said, anchor: said }));
        return Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops })), costUsd: brand<number, 'Usd'>(0) });
    },
});

const curation: Curating = { request: (): Promise<void> => Promise.resolve(), afterRun: (): Promise<void> => Promise.resolve() };

const quietEvents = (): EventStream => new EventStream({
    tokens: { report: () => Promise.resolve({ kind: 'done' }) },
    workspaces: { reportWorkspace: () => Promise.resolve({ kind: 'done' }), workspaces: () => Promise.resolve({ kind: 'workspaces', ids: [] }) },
    enabled: () => 'present',
    startedAt: instant(1),
    log: (): void => undefined,
});

const wiring = (agentTools: boolean) => (plugs: WirePlugs): ReturnType<typeof wireEngine> => wireEngine({
    store: plugs.store, backends: { summarizer: () => plugs.writer, enumerator: () => null }, transcripts: plugs.transcripts, clock: plugs.clock,
    repos: NO_REPOS, curation, events: quietEvents(), board: emptyBoard, ledger: (): void => undefined, log: (line: Text): void => { plugs.log(line); },
    agentTools: () => enabledOf(agentTools),
});

type Inspect = (text: string, lookup: (shortId: string) => string | null) => void;

async function restoreOf(agentTools: boolean, inspect: Inspect): Promise<void> {
    const home = scratchDir('agent-restore-home');
    mkdirSync(join(home, 'config'), { recursive: true });
    const restore = overlay({ HOME: home, HERDR_PLUGIN_CONFIG_DIR: join(home, 'config'), TAB_RECAP_SESSION_SCOPES: 'off' });
    const world = scopeWorld({ name: 'agent-restore', wire: wiring(agentTools), writer: needsWriter });
    try {
        const lane = world.lane(TERMINAL_LANE);
        for (let turn = 0; turn < TURNS; turn += 1) {
            world.say(SESSION_X, turnsOf(turn * FACTS_PER_TURN));
            await world.turn(TERMINAL_LANE, [lane]);
        }
        const view = tabId(TERMINAL_LANE.tab);
        const pane = paneId(TERMINAL_LANE.pane);
        const scope = scopeOf(view);
        const key = keyOf(pane);
        assert.ok(scope !== null && key !== null);
        const caller: AgentCaller = { kind: 'caller', view, pane, session: sessionId(SESSION_X), scope: view, key: pane, sessionCheck: 'matched' };
        const ledger = new StoreAgentLedger({ records: world.store.records, ledger: world.store.ledger, now: (): Instant => instant(Date.now()) });
        inspect(String(await world.engine.compacted(scope, key)), (shortId) => ledger.factOf(caller, textOf(shortId))?.text ?? null);
    } finally {
        world.done();
        restore();
        rmSync(home, { recursive: true, force: true });
    }
}

test('with the agent tools on, the restore carries a short id per note that the tools resolve, and a closing line, inside the budget', async () => {
    await restoreOf(true, checkIds);
});

function checkIds(text: string, lookup: (shortId: string) => string | null): void {
    assert.ok(Buffer.byteLength(text) <= HOOK_LIMITS.contextBytes, `the restore is ${Buffer.byteLength(text)} bytes`);
    assert.ok(text.endsWith(`\n\n${AGENT_TOOLS_CLOSING}`), 'the closing line names the tools');
    const entries = text.split('\n').filter((line) => line.startsWith('- '));
    assert.ok(entries.length > 20, `${entries.length} notes are shown`);
    for (const entry of entries) {
        const found = /^- \S+ \S+ (#[0-9a-f]{6,16}) (.+)$/u.exec(entry);
        assert.ok(found !== null, entry);
        assert.equal(lookup(found[1] ?? ''), found[2], `${found[1]} names the note it stands before`);
    }
    assert.equal(new Set(entries.map((entry) => /#[0-9a-f]+/u.exec(entry)?.[0])).size, entries.length, 'no two notes share a short id');
}

test('with the agent tools off, the restore has no short id and no closing line', async () => {
    await restoreOf(false, (text) => {
        assert.ok(!/#[0-9a-f]{6}/u.test(text));
        assert.ok(!text.includes('recap_open'));
    });
});
