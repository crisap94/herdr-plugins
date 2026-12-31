import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { toolName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { instant, must, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { AskBookRepository } from '#src/adapters/db/ask-ledger.ts';
import type { Store } from '#src/adapters/db/database.ts';
import { handoffIdOf } from '#src/adapters/db/handoff-ids.ts';
import { HandoffQueueRepository } from '#src/adapters/db/handoff-queue.ts';
import { ids } from '#src/adapters/db/uuid7.ts';
import type { AskDraft } from '#src/ports/ask-ledger.ts';
import type { HandoffAnswerStore } from '#src/ports/handoff-answers.ts';
import type { HandoffAsk, HandoffAskRecord } from '#src/ports/requests.ts';
import { deliverHandoff, type DaemonReading, type DeliverDeps, type DeliverRequest } from '#src/recap/application/handoff-request.ts';
import { HANDOFF_OUTCOME_ROWS } from '#src/recap/domain/handoff-outcome.ts';
import { HANDOFF_EXCHANGE } from '#src/recap/domain/handoff.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { countOfRows } from '#test/support/request-rows.ts';
import { refreshFirstOf } from '../bin/handoff.ts';
import { memoryStore } from './db/support.ts';
import { rid } from './fakes/ask-ledger.ts';
import { MemoryHandoffAnswers } from './fakes/handoff-answers.ts';
import { storedOutcomeOf } from './fakes/handoff-outcome-readers.ts';

describe('handoff answer store contract', () => {
    interface Subject {
        readonly name: string;
        readonly make: (clock: { now: number }) => HandoffAnswerStore;
    }

    const subjects: readonly Subject[] = [
        { name: 'SQLite', make: (clock) => memoryStore({ now: () => instant(clock.now) }).handoffs },
        { name: 'in-memory double', make: (clock) => new MemoryHandoffAnswers(() => clock.now) },
    ];

    for (const { name, make } of subjects) {
        test(`${name}: delivered/failed answers, missing lookup, first-verdict-wins, and prune`, () => {
            const clock = { now: 10 };
            const answers = make(clock);
            const [delivered, failed] = [handoffIdOf(ids.next()), handoffIdOf(ids.next())];
            answers.answerHandoff(delivered, { kind: 'delivered' });
            answers.answerHandoff(failed, { kind: 'failed', reason: 'interrupted' });
            const deliveredRow = { id: delivered, at: 10, kind: 'delivered', reason: null };
            assert.deepEqual(answers.handoffAnswer(delivered), deliveredRow);
            assert.deepEqual(answers.handoffAnswer(delivered), deliveredRow, 'reading never deletes');
            assert.deepEqual(answers.handoffAnswer(failed), { id: failed, at: 10, kind: 'failed', reason: 'interrupted' });
            assert.equal(make({ now: 1 }).handoffAnswer(handoffIdOf(ids.next())), null);

            const writeOnceClock = { now: 1 };
            const writeOnce = make(writeOnceClock);
            const id = handoffIdOf(ids.next());
            writeOnce.answerHandoff(id, { kind: 'failed', reason: 'interrupted' });
            writeOnceClock.now = 9;
            writeOnce.answerHandoff(id, { kind: 'delivered' });
            assert.deepEqual(writeOnce.handoffAnswer(id), { id, at: 1, kind: 'failed', reason: 'interrupted' });

            const pruneClock = { now: 1 };
            const pruned = make(pruneClock);
            const [old, recent] = [handoffIdOf(ids.next()), handoffIdOf(ids.next())];
            pruned.answerHandoff(old, { kind: 'delivered' });
            pruneClock.now = 50;
            pruned.answerHandoff(recent, { kind: 'delivered' });
            pruned.prune(instant(50));
            assert.equal(pruned.handoffAnswer(old), null);
            assert.equal(pruned.handoffAnswer(recent)?.at, 50);
        });
    }

    test('every storable row of the outcome table is accepted by the answer repository', () => {
        const storable = HANDOFF_OUTCOME_ROWS.filter((row) => row.storable);
        const answers = memoryStore().handoffs;
        assert.equal(storable.length, 19);
        for (const row of storable) {
            const id = handoffIdOf(ids.next());
            const outcome = storedOutcomeOf(row.outcome, row.reason);
            assert.ok(outcome !== null);
            answers.answerHandoff(id, outcome);
            assert.equal(answers.handoffAnswer(id)?.kind, outcome.kind);
            assert.equal(answers.handoffAnswer(id)?.reason, 'reason' in outcome ? outcome.reason : null);
        }
    });
});

const queueOf = (store: Store, started: HandoffAskRecord[]): HandoffQueueRepository =>
    new HandoffQueueRepository(store.db, store.asks, { now: () => instant(5), start: (row) => { started.push(row); } });

describe('handoff queue', () => {
    const ask: AskDraft = { exchange: HANDOFF_EXCHANGE, requester: must(toolName('coordinator')), id: rid('h1'), pane: paneId('w1:p1'), at: instant(1), ref: null };
    const request: HandoffAsk = { tab: tabId('w1:t1'), pane: paneId('w1:p1'), toPane: paneId('w1:p2'), note: null, refresh: 'as-is', source: { kind: 'live' }, answer: must(parseText('h1')) };

    test('a queued handoff records its ask, attaches the handoff id to the ask, hands the record to the runner and writes no request row', () => {
        const store = memoryStore();
        const started: HandoffAskRecord[] = [];
        queueOf(store, started).queueHandoff(ask, request);
        const [row] = started;
        assert.ok(row);
        assert.equal(started.length, 1);
        assert.equal(row.answer, 'h1');
        assert.equal(row.at, 5);
        assert.deepEqual(store.asks.unfinished().map((each) => each.ref), [String(row.id)]);
        assert.equal(countOfRows(store), 0);
    });

    test('a failing attach leaves neither the ask nor a started handoff, and a restart finds no half state', () => {
        const store = memoryStore();
        const started: HandoffAskRecord[] = [];
        store.db.exec("CREATE TRIGGER refuse_attach BEFORE UPDATE OF ref ON ask BEGIN SELECT RAISE(ABORT, 'attach refused'); END");
        assert.throws(() => { queueOf(store, started).queueHandoff(ask, request); }, /attach refused/);
        assert.deepEqual([store.asks.unfinished(), started, new AskBookRepository(store.db).unfinished()], [[], [], []]);
    });
});

describe('handoff request and CLI refresh wiring', () => {
    const SOURCE = paneId('w1:p1');
    const TARGET = paneId('w1:p2');
    const ONE = must(parsePid(1));
    const V24 = textOf('2.4.0');
    const RUNNING: DaemonReading = { pid: ONE, version: V24 };
    const request = (over: Partial<DeliverRequest> = {}): DeliverRequest => ({ from: SOURCE, to: TARGET, note: null, refresh: 'as-is', closed: null, ...over });
    const depsOf = (daemon: DaemonReading, cli: Text | null = V24): DeliverDeps => ({ daemon: () => daemon, cliVersion: cli });

    test('the handoff CLI queues refresh true as refresh-first and false as as-is', () => {
        assert.deepEqual([refreshFirstOf(true), refreshFirstOf(false)], ['refresh-first', 'as-is']);
    });

    test('legacy deliverHandoff refuses self-handoff, missing daemon, mismatched/unknown versions, and restarts same-version daemons', async () => {
        assert.deepEqual(await deliverHandoff(request({ to: SOURCE }), depsOf({ pid: null, version: null })), { kind: 'refused', reason: 'source-equals-target' });
        assert.deepEqual(await deliverHandoff(request(), depsOf({ pid: null, version: V24 })), { kind: 'refused', reason: 'daemon-not-running' });
        const outdated: readonly { daemon: DaemonReading; cli: Text | null }[] = [
            { daemon: { pid: ONE, version: textOf('2.3.0') }, cli: V24 },
            { daemon: { pid: ONE, version: null }, cli: V24 },
            { daemon: { pid: ONE, version: V24 }, cli: null },
            { daemon: { pid: ONE, version: null }, cli: null },
        ];
        for (const { daemon, cli } of outdated) {
            assert.deepEqual(await deliverHandoff(request(), depsOf(daemon, cli)), { kind: 'refused', reason: 'daemon-outdated' }, JSON.stringify({ daemon, cli }));
        }
        assert.deepEqual(await deliverHandoff(request(), depsOf(RUNNING)), { kind: 'refused', reason: 'daemon-outdated' });
    });
});
