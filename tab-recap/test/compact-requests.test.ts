import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyBoard } from '#src/recap/domain/board.ts';
import type { Board } from '#src/recap/domain/board.ts';
import { laneFrom } from '#src/recap/domain/lane.ts';
import { COMPACT_EXCHANGE } from '#src/recap/domain/compact-request.ts';
import { CompactRequestQueue } from '#src/recap/application/compact-requests.ts';
import { askOf, stageOf, wireOf } from './fakes/wire-tokens.ts';
import { causeOf, instant, must, textOf, unknown, type Instant } from '@stateforge-labs/session-ledger';
import { toolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { fakeDaemonCommands } from './fakes/daemon-commands.ts';
import { paneId } from '#test/support/ids.ts';
import { boardSeeded, seenLane } from '#test/support/seen.ts';

import { uncheckedPaneId } from '#src/recap/domain/ids.ts';
import { RecordingTokens } from './fakes/lane-tokens.ts';
import { MemoryAskLedger, rid } from './fakes/ask-ledger.ts';
import type { Presence } from '#src/recap/domain/presence.ts';

const lane = laneFrom(seenLane({ paneId: 'w1:p1', tabId: 'w1:t1', workspaceId: 'w1', agent: 'claude', status: 'idle' }));
const board = (): Board => ({ ...emptyBoard(), seeded: boardSeeded(true), lanes: new Map([[lane.pane, lane]]) });

const seen = (asks: MemoryAskLedger, tool: string, id: string): boolean => asks.seen(COMPACT_EXCHANGE, must(toolName(tool)), rid(id)) === 'seen';

test('a request is remembered only after it is queued: a refused queue leaves it free to be asked again', async () => {
    const asks = new MemoryAskLedger();
    const tokens = new RecordingTokens();
    let refuse = true;
    const handler = new CompactRequestQueue({
        enabled: (): Presence => 'present', board: (): Board => board(), asks, tokens, now: (): Instant => instant(1000), log: (): void => undefined,
    });
    handler.useCommands(fakeDaemonCommands({
        compact: () => (refuse
            ? Promise.resolve(unknown({ why: 'unreadable', detail: causeOf(textOf('database locked')) }))
            : Promise.resolve({ kind: 'ok', value: { compactions: [], isAskingNote: 'no', text: textOf('queued') } })),
    }));
    handler.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    assert.equal(seen(asks, 'coordinator', 'r7'), false, 'not remembered: nothing was queued');
    refuse = false;
    handler.onPaneTokens(paneId('w1:p1'), wireOf({ 'compact-req-coordinator': 'r7' }));
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    assert.equal(seen(asks, 'coordinator', 'r7'), true);
});

test('no answer is written on an empty pane', async () => {
    const tokens = new RecordingTokens();
    const handler = new CompactRequestQueue({
        enabled: (): Presence => 'present', board, requests: { requestCompact: (): void => undefined }, asks: new MemoryAskLedger(), tokens, now: (): Instant => instant(1000), log: (): void => undefined,
    });
    handler.answer(askOf('r7'), uncheckedPaneId(''), stageOf('queued'));
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    assert.deepEqual(tokens.reports, []);
});
