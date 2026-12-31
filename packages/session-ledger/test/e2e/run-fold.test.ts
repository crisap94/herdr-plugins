import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accomplishedOf, foldedRun, foldedRunAsync, taskFactsOfAsync, throwingLedger, throwingLedgerAsync } from '@stateforge-labs/session-ledger';
import { brand } from '@stateforge-labs/session-ledger';
import type { Fact, TaskId } from '@stateforge-labs/session-ledger';
import type { Operation } from '@stateforge-labs/session-ledger';
import type { CheckedLedger } from '@stateforge-labs/session-ledger';
import { unknown, type Unknown } from '@stateforge-labs/session-ledger';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { text } from '@stateforge-labs/session-ledger/testkit';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { factIdOf } from '@stateforge-labs/session-ledger';
import { scopeIdOf } from '@stateforge-labs/session-ledger';

const HOUR = 3_600_000;
const AT = 100 * HOUR;
const OWNER = { scope: scopeIdOf('tab-1') };

const factOf = (id: string, over: Partial<Fact> = {}): Fact => ({
    id: brand<string, 'FactId'>(id), task: { ...OWNER, key: textOf('a') }, section: 'now', text: textOf(id), why: null, ref: null, agent: null, anchor: null,
    firstAt: instant(1), lastAt: instant(1), state: 'open', closedWhy: null, closedAt: null, language: textOf('en'), ...over,
});

const ledgerOf = (facts: readonly Fact[]): { openOf(task: TaskId): readonly Fact[]; recentlyClosed(task: TaskId, sinceMs: number): readonly Fact[] } => ({
    openOf: (task) => facts.filter((fact) => fact.task.key === task.key && fact.state === 'open'),
    recentlyClosed: (task, sinceMs) => facts.filter((fact) => fact.task.key === task.key && fact.state === 'closed' && (fact.closedAt ?? 0) >= sinceMs),
});

const runOf = (minted: string[]): { readonly owner: typeof OWNER; readonly at: Instant; readonly language: Text; mint(): Fact['id'] } => ({
    owner: OWNER, at: instant(AT), language: textOf('es'), mint: () => brand<string, 'FactId'>(minted.shift() ?? 'none'),
});

const close = (id: string): Operation => ({ op: 'close', id: factIdOf(id), why: 'done' });

test('an add gets the minted id and the run at and language', () => {
    const add: Operation = { op: 'add', section: 'needs', text: textOf('ship it'), why: null, ref: null, at: null, agent: null };
    const folded = foldedRun(ledgerOf([]), [{ task: textOf('a'), ops: [add] }], runOf(['fct_new']));
    assert.deepEqual(folded.refused, []);
    assert.deepEqual(folded.changed.map((fact) => [fact.id, fact.task, fact.firstAt, fact.lastAt, fact.language]), [['fct_new', { scope: 'tab-1', key: 'a' }, AT, AT, 'es']]);
});

test('a close of an id the ledger does not hold is refused as unknown-id', () => {
    const folded = foldedRun(ledgerOf([]), [{ task: textOf('a'), ops: [close('fct_missing')] }], runOf([]));
    assert.deepEqual(folded.changed, []);
    assert.deepEqual(folded.refused, [{ op: close('fct_missing'), reason: 'unknown-id' }]);
});

test('a fact closed 25 hours before the run is outside the fold, one closed 23 hours before is inside', () => {
    const old = factOf('fct_old', { state: 'closed', closedWhy: 'done', closedAt: instant(AT - 25 * HOUR) });
    const recent = factOf('fct_recent', { state: 'closed', closedWhy: 'done', closedAt: instant(AT - 23 * HOUR) });
    const folded = foldedRun(ledgerOf([old, recent]), [{ task: textOf('a'), ops: [close('fct_old'), close('fct_recent')] }], runOf([]));
    assert.deepEqual(folded.refused.map((refusal) => refusal.reason), ['unknown-id', 'closed']);
});

test('throwingLedger turns an unknown read into an error that says why', () => {
    const checked: CheckedLedger = {
        openOf: () => ({ kind: 'unknown', why: { why: 'not-found', what: text('the ledger') } }),
        recentlyClosed: () => [],
        allOf: () => [],
        keysOf: () => [],
        historyOf: () => [],
    };
    assert.throws(() => throwingLedger(checked).openOf({ ...OWNER, key: textOf('a') }), { message: 'the ledger not found' });
});

test('accomplishedOf reports the done facts that are new after the run, and an unknown read reports nothing and logs once', () => {
    const task = { id: textOf('a'), name: textOf('A'), sessions: [] };
    const old = factOf('fct_old', { section: 'done' });
    const fresh = factOf('fct_new', { section: 'done' });
    const logged: string[] = [];
    const unreported = (failure: Unknown): void => { logged.push(failure.why.why); };
    assert.deepEqual(accomplishedOf([{ task, facts: [old] }], [{ task, facts: [old, fresh] }], instant(AT), unreported).map((item) => item.fact.id), ['fct_new']);
    assert.deepEqual(logged, []);
    assert.deepEqual(accomplishedOf([{ task, facts: [old] }], [{ task, facts: unknown({ why: 'not-found', what: text('the ledger') }) }], instant(AT), unreported), []);
    assert.deepEqual(logged, ['not-found']);
});

test('foldedRunAsync and throwingLedgerAsync work over an async fake store', async () => {
    const add: Operation = { op: 'add', section: 'needs', text: textOf('ship async'), why: null, ref: null, at: null, agent: null };
    const asyncLedger: CheckedLedger extends never ? never : {
        openOf(task: TaskId): Promise<readonly Fact[] | Unknown>;
        recentlyClosed(task: TaskId, sinceMs: Instant): Promise<readonly Fact[] | Unknown>;
        allOf(task: TaskId): Promise<readonly Fact[] | Unknown>;
        keysOf(scope: Fact['task']['scope']): Promise<readonly Text[] | Unknown>;
        historyOf(scope: Fact['task']['scope'], key: Parameters<CheckedLedger['historyOf']>[1]): Promise<ReturnType<CheckedLedger['historyOf']>>;
    } = {
        openOf: (): Promise<readonly Fact[] | Unknown> => Promise.resolve([]),
        recentlyClosed: (): Promise<readonly Fact[] | Unknown> => Promise.resolve([]),
        allOf: (): Promise<readonly Fact[] | Unknown> => Promise.resolve(unknown({ why: 'not-found', what: text('async ledger') })),
        keysOf: (): Promise<readonly Text[] | Unknown> => Promise.resolve([]),
        historyOf: (): Promise<ReturnType<CheckedLedger['historyOf']>> => Promise.resolve([]),
    };
    const wrapped = throwingLedgerAsync(asyncLedger);
    const facts = await taskFactsOfAsync(wrapped, { ...OWNER, key: textOf('a') }, instant(AT));
    assert.deepEqual(facts, { key: textOf('a'), open: [], closed: [] });
    const folded = await foldedRunAsync(wrapped, [{ task: textOf('a'), ops: [add] }], runOf(['fct_async']));
    assert.deepEqual(folded.refused, []);
    assert.deepEqual(folded.changed.map((fact) => fact.id), ['fct_async']);
    await assert.rejects(() => wrapped.allOf({ ...OWNER, key: textOf('a') }), { message: 'async ledger not found' });
});
