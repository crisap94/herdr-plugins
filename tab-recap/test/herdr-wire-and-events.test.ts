import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { HerdrTransportError, Method } from '@stateforge-labs/herdr-sdk';
import { createFakeHerdr } from '@stateforge-labs/herdr-sdk/test-kit';
import { countOf, environmentName, instant, textOf } from '@stateforge-labs/session-ledger';
import { resetHerdrClients, usePlugin } from '#src/adapters/herdr/client.ts';
import { parseJsonObject } from '#src/adapters/herdr/json-object.ts';
import { subscribeTopics } from '#src/adapters/herdr/subscriptions.ts';
import { changes, draftFrom, initial, locksOf, type Draft } from '#src/recap/application/setup-keys.ts';
import { awaitingOf, notesOf } from '#src/recap/domain/coordination.ts';
import { VALUE_MAX, eventValue, seqOf } from '#src/recap/domain/event-token.ts';
import { LEASE, leaseBlocked } from '#src/recap/domain/typing-lease.ts';
import { readerOf } from '#test/fakes/environment.ts';
import { tokenEntries } from './fakes/token-entries.ts';

describe('herdr wire helpers and event settings', () => {
    test('parseJsonObject keeps plain objects and rejects arrays, null and strings', () => {
        assert.deepEqual(parseJsonObject({ a: 1 }), { kind: 'ok', value: { a: 1 } });
        for (const input of [['x', 'y'], null, 'text']) {
            assert.equal(parseJsonObject(input).kind, 'err');
        }
    });

    test('the modal writes TAB_RECAP_HERDR_EVENTS when the row changes, and a locked row is never written', () => {
        const models = { claude: textOf(''), codex: textOf(''), opencode: textOf(''), antigravity: textOf(''), custom: textOf(''), endpoint: textOf('') };
        const draft: Draft = draftFrom({ backend: 'codex', models }, { locale: undefined, recapLanguage: undefined });
        const state = initial({ ...draft, herdrEvents: 'on' }, {});
        assert.deepEqual([...changes({ ...state, stored: draft })], [['TAB_RECAP_HERDR_EVENTS', 'on']]);
        assert.deepEqual(locksOf(readerOf({ TAB_RECAP_HERDR_EVENTS: 'on' })), { herdrEvents: 'TAB_RECAP_HERDR_EVENTS' });
        assert.equal(changes({ ...state, stored: draft, locks: { herdrEvents: environmentName(textOf('TAB_RECAP_HERDR_EVENTS')) } }).size, 0);
    });

    test('a transport failure on a shared call leaves a live event subscription open', async () => {
        const herdr = await createFakeHerdr();
        const before = process.env['HERDR_SOCKET_PATH'];
        process.env['HERDR_SOCKET_PATH'] = herdr.path;
        resetHerdrClients();
        try {
            const subscription = await subscribeTopics([{ type: textOf('tab.focused') }]);
            const frames = subscription[Symbol.asyncIterator]();
            herdr.rawReply(Method.PaneRead, 'not a json line');
            await assert.rejects(usePlugin((client) => client.call('pane.read', { pane_id: 'w1:p1', source: 'recent_unwrapped', lines: 10, format: 'text' })), HerdrTransportError);
            const next = frames.next();
            herdr.push({ event: 'unknown.probe', data: {} });
            const frame = await next;
            assert.equal(frame.done, false, 'the subscription must still deliver frames after the failed call');
            subscription.close();
        } finally {
            if (before === undefined) {
                delete process.env['HERDR_SOCKET_PATH'];
            } else {
                process.env['HERDR_SOCKET_PATH'] = before;
            }
            resetHerdrClients();
            await herdr.stop();
        }
    });
});

describe('herdr coordination tokens', () => {
    test('awaiting, notes, plain-text sanitizing, typing leases, and event values', () => {
        assert.equal(awaitingOf(tokenEntries({ 'awaiting-coordinator': 'reviewer' })), 'reviewer');
        assert.equal(awaitingOf(tokenEntries({ awaiting: 'the build' })), 'the build');
        assert.equal(awaitingOf(tokenEntries({ 'awaiting-b': 'second', 'awaiting-a': 'first' })), 'first', 'the first by name');
        assert.equal(awaitingOf(tokenEntries({ 'awaiting-coordinator': '' })), null);
        assert.equal(awaitingOf(tokenEntries({ 'awaiting-': 'x', awaitingly: 'x', 'tab-recap-api': '1' })), null);

        assert.deepEqual(notesOf(tokenEntries({ 'note-coordinator': 'waiting for review', note: 'hold', 'typing-coordinator': '5', 'tab-recap-api': '1', 'note-x': '' })), [
            { label: 'note', value: 'hold' },
            { label: 'coordinator', value: 'waiting for review' },
        ]);
        assert.deepEqual(notesOf(tokenEntries({ 'note-x': 'a\u001b[31mred\u001b[0m\nline\there' })), [{ label: 'x', value: 'a [31mred [0m line here' }]);
        assert.deepEqual(notesOf(tokenEntries({ 'note-x': '\u0007\u0008' })), []);

        assert.equal(leaseBlocked(tokenEntries({ 'typing-coordinator': '100' }), instant(200)), 'blocked');
        assert.equal(leaseBlocked(tokenEntries({ 'typing-coordinator': '300' }), instant(200)), 'clear', 'a later lease: the other tool waits for us');
        assert.equal(leaseBlocked(tokenEntries({ 'typing-aaa': '200' }), instant(200)), 'blocked', 'same stamp, smaller name');
        assert.equal(leaseBlocked(tokenEntries({ 'typing-zzz': '200' }), instant(200)), 'clear', 'same stamp, larger name');
        assert.equal(leaseBlocked(tokenEntries({ [LEASE]: '100' }), instant(200)), 'clear', 'our own lease is never a block');
        assert.equal(leaseBlocked(tokenEntries({ 'typing-coordinator': 'soon' }), instant(200)), 'clear', 'an unreadable stamp blocks nothing');
        assert.equal(leaseBlocked(tokenEntries({ 'typing-coordinator': '' }), instant(200)), 'clear');
        assert.equal(leaseBlocked(tokenEntries({ 'typing-coordinator': '0' }), instant(200)), 'clear');
        assert.equal(leaseBlocked(tokenEntries({ 'typing-coordinator': '-5' }), instant(200)), 'clear');

        assert.equal(eventValue(textOf('abc'), 'recap-written', textOf('turn-ended')), 'abc:recap-written:turn-ended');
        assert.equal(eventValue(textOf('abc'), 'lane-closed'), 'abc:lane-closed');
        assert.equal(eventValue(textOf('abc'), 'lane-closed', textOf('')), 'abc:lane-closed');
        assert.equal(eventValue(textOf('abc'), 'compact-failed', textOf('x'.repeat(200))).length, VALUE_MAX);
        assert.equal(seqOf(instant(36 * 36), countOf(0)), '100');
        assert.equal(seqOf(instant(36 * 36), countOf(1)), '101');
    });
});
