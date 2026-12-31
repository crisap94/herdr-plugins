import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyBoard } from '#src/recap/domain/board.ts';
import type { Board } from '#src/recap/domain/board.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { COMPACT_EXCHANGE } from '#src/recap/domain/compact-request.ts';
import { CompactRequestQueue, takeOfferedAnswer } from '#src/recap/application/compact-requests.ts';
import { wireOf } from './fakes/wire-tokens.ts';
import { restartAnswers } from '#src/recap/application/ask-restart.ts';
import { REGISTRY } from '#src/recap/domain/token-registry.ts';
import { toolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { causeOf, instant, must, parseCount, textOf, unknown, type Count, type Instant } from '@stateforge-labs/session-ledger';
import { RecordingTokens } from './fakes/lane-tokens.ts';
import { MemoryAskLedger, rid } from './fakes/ask-ledger.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { paneId } from '#test/support/ids.ts';
import { boardSeeded, seenLane } from '#test/support/seen.ts';
import { fakeDaemonCommands } from './fakes/daemon-commands.ts';

const lane = laneFrom(seenLane({ paneId: 'w1:p1', tabId: 'w1:t1', workspaceId: 'w1', agent: 'claude', status: 'idle' }));
const board = (): Board => ({ ...emptyBoard(), seeded: boardSeeded(true), lanes: new Map([[lane.pane, lane]]) });
const flush = (): Promise<void> => new Promise<void>((resolve) => { setImmediate(resolve); });
const coordinator = must(toolName('coordinator'));

class CrashingLedger extends MemoryAskLedger {
    override withdraw(): void { }
}

function handler(asks: MemoryAskLedger, tokens: RecordingTokens, state: { failing: boolean }, asked: string[]): CompactRequestQueue {
    const queue = new CompactRequestQueue({
        enabled: (): Presence => 'present',
        board,
        asks,
        tokens,
        now: (): Instant => instant(1000),
        log: (): void => undefined,
    });
    const commands = fakeDaemonCommands({
        compact: (ask) => {
            const answer = takeOfferedAnswer(ask.pane ?? lane.pane);
            if (state.failing) {
                return Promise.resolve(unknown({ why: 'unreadable', detail: causeOf(textOf('the command failed')) }));
            }
            asked.push(answer ?? '');
            return Promise.resolve({ kind: 'ok', value: { compactions: [], isAskingNote: 'no', text: textOf('queued') } });
        },
    });
    queue.useCommands(commands);
    return queue;
}

test('a compaction command that answers unknown leaves no ask behind, so the same request is taken again on the next read', async () => {
    const asks = new MemoryAskLedger();
    const tokens = new RecordingTokens();
    const asked: string[] = [];
    const state = { failing: true };
    const first = handler(asks, tokens, state, asked);
    first.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
    await flush();
    assert.deepEqual([asks.seen(COMPACT_EXCHANGE, coordinator, rid('r7')) === 'seen', tokens.reports.length, asked.length], [false, 0, 0]);
    state.failing = false;
    first.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
    await flush();
    assert.deepEqual([asked, tokens.reports.map((report) => report.tokens)], [['r7'], [{ 'tab-recap-compact': 'r7:queued' }]]);
});

test('a crash between recording the ask and finishing leaves an unfinished ask that a restart answers failed-interrupted', async () => {
    const asks = new CrashingLedger();
    const tokens = new RecordingTokens();
    const asked: string[] = [];
    handler(asks, tokens, { failing: true }, asked).onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
    await flush();
    assert.deepEqual([asked.length, asks.unfinished().map((ask) => ask.id)], [0, ['r7']]);
    restartAnswers({
        exchanges: REGISTRY.exchanges,
        ledger: asks,
        compactions: { interrupted: (): Count => must(parseCount(0)) },
        tokens,
        enabled: (): Presence => 'present',
        local: (): void => undefined,
        handoff: (): void => undefined,
        log: (): void => undefined,
        now: (): Instant => instant(1000),
        restartedWhy: textOf('restarted'),
    });
    await flush();
    assert.deepEqual(tokens.reports.map((report) => report.tokens), [{ 'tab-recap-compact': 'r7:failed-interrupted' }]);
    assert.deepEqual(asks.unfinished(), []);
});

test('the ask is recorded before the command runs, so the command never sees an ask the ledger does not hold', async () => {
    const asks = new MemoryAskLedger();
    const tokens = new RecordingTokens();
    const seenAtStart: boolean[] = [];
    const probing = new CompactRequestQueue({
        enabled: (): Presence => 'present',
        board,
        asks,
        tokens,
        now: (): Instant => instant(1000),
        log: (): void => undefined,
    });
    probing.useCommands(fakeDaemonCommands({
        compact: () => {
            seenAtStart.push(asks.seen(COMPACT_EXCHANGE, coordinator, rid('r7')) === 'seen');
            return Promise.resolve({ kind: 'ok', value: { compactions: [], isAskingNote: 'no', text: textOf('queued') } });
        },
    }));
    probing.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
    await flush();
    assert.deepEqual(seenAtStart, [true]);
});
