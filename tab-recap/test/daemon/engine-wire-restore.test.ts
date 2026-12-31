import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { brand, instant, textOf, type Curating, type LegacyWriter as Writer, type Text } from '@stateforge-labs/session-ledger';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { wireEngine } from '#src/daemon/engine-wire.ts';
import { keyOf, scopeOf } from '#src/engine/engine-adapter.ts';
import { EventStream } from '#src/recap/application/lane-events.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import { scratchDir } from '#test/db/support.ts';
import type { Turn } from '#test/e2e/support/replay-world.ts';
import { overlay } from '#test/support/env-overlay.ts';
import { NO_REPOS } from '#test/support.ts';
import { SESSION_X, TERMINAL_LANE, scopeWorld, type WirePlugs } from '#test/unify/scope-world.ts';

const FACTS_PER_TURN = 30;
const TURNS = 8;
const WORDS_PER_FACT = 11;

const letters = (n: number): string => (n < 26 ? String.fromCharCode(97 + n) : `${letters(Math.floor(n / 26) - 1)}${String.fromCharCode(97 + (n % 26))}`);

const sentenceOf = (n: number): string => `Confirm ${Array.from({ length: WORDS_PER_FACT }, (_, k) => `q${letters(n * WORDS_PER_FACT + k)}`).join(' ')}`;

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

const wiring = (plugs: WirePlugs): ReturnType<typeof wireEngine> => wireEngine({
    store: plugs.store, backends: { summarizer: () => plugs.writer, enumerator: () => null }, transcripts: plugs.transcripts, clock: plugs.clock,
    repos: NO_REPOS, curation, events: quietEvents(), board: emptyBoard, ledger: (): void => undefined, log: (line: Text): void => { plugs.log(line); },
});

test('the restore a hook hands back fits the context a harness shows whole, however large the ledger', async () => {
    const home = scratchDir('wire-restore-home');
    mkdirSync(join(home, 'config'), { recursive: true });
    const restore = overlay({ HOME: home, HERDR_PLUGIN_CONFIG_DIR: join(home, 'config'), TAB_RECAP_SESSION_SCOPES: 'off' });
    const world = scopeWorld({ name: 'wire-restore', wire: wiring, writer: needsWriter });
    try {
        const lane = world.lane(TERMINAL_LANE);
        for (let turn = 0; turn < TURNS; turn += 1) {
            world.say(SESSION_X, turnsOf(turn * FACTS_PER_TURN));
            await world.turn(TERMINAL_LANE, [lane]);
        }
        const reader = new Database(world.path, { readonly: true });
        const open = reader.prepare("SELECT text FROM fact WHERE state = 'open' AND section = 'needs'").all().map((row) => String(row['text']));
        reader.close();
        const whole = open.reduce((sum, text) => sum + Buffer.byteLength(text) + 1, 0);
        assert.ok(whole > HOOK_LIMITS.contextBytes, `the ledger is larger than the budget (${whole} bytes in ${open.length} facts)`);
        const scope = scopeOf(tabId(TERMINAL_LANE.tab));
        const key = keyOf(paneId(TERMINAL_LANE.pane));
        assert.ok(scope !== null && key !== null);
        const text = String(await world.engine.compacted(scope, key));
        const bytes = Buffer.byteLength(text);
        assert.ok(bytes <= HOOK_LIMITS.contextBytes, `the restore is ${bytes} bytes`);
        assert.ok(bytes > HOOK_LIMITS.contextBytes / 2, `the restore uses the budget (${bytes} bytes)`);
        assert.match(text, /left out/u, 'the restore says what it left out');
    } finally {
        world.done();
        restore();
        rmSync(home, { recursive: true, force: true });
    }
});

