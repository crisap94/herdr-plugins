import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant, textOf } from '@stateforge-labs/session-ledger';
import { MemoryScopeBook, issuerOf } from '#src/engine/scope-book.ts';
import { DesktopGate, sharedStore } from '#src/daemon/owned-store.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { displayedRequest } from '#src/adapters/job/scope-display.ts';
import { scopedVisible } from '#src/engine/scoped-recaps.ts';
import { laneFrom, type FollowedSession } from '#src/recap/domain/lane.ts';
import { agentKind } from '#test/support/ids.ts';
import { memoryStore } from '#test/db/support.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';

const SESSION = 'a1005eba-1111-2222-3333-444455556666';
const SCOPE = tabId(`ss:claude:${SESSION}`);
const TERMINAL = tabId('w1:t1');
const DESKTOP = tabId('tb00000000000000000000000000000001');
const laneOf = (tab: string, pane: string, session: string | null = SESSION): FollowedSession => laneFrom(seenLane({ paneId: pane, tabId: tab, workspaceId: 'w1', agent: 'claude', session: session ?? '' }));
const TERMINAL_LANE = laneOf(TERMINAL, 'w1:p1');
const DESKTOP_LANE = laneOf(DESKTOP, 't19');

const enabled = (): MemoryScopeBook => {
    const book = new MemoryScopeBook();
    book.enable();
    return book;
};

test('a scope is unfollowed only when its last view goes', () => {
    const book = enabled();
    book.attach(TERMINAL, [TERMINAL_LANE]);
    book.attach(DESKTOP, [DESKTOP_LANE]);
    const first = book.attach(TERMINAL, []);
    assert.deepEqual(first.detached.map((pair) => pair.scope), [SCOPE]);
    assert.deepEqual(book.viewsOf(SCOPE), [{ view: DESKTOP, pane: paneId('t19') }], 'still attached through the desktop view');
    const last = book.attach(DESKTOP, []);
    assert.deepEqual(last.detached.map((pair) => [pair.scope, pair.key]), [[SCOPE, SESSION]]);
    assert.deepEqual(book.viewsOf(SCOPE), []);
});

test('the pin is the first view and never moves', () => {
    const book = enabled();
    book.attach(TERMINAL, [TERMINAL_LANE]);
    book.attach(DESKTOP, [DESKTOP_LANE]);
    book.attach(TERMINAL, []);
    assert.deepEqual(book.pinOf(SCOPE), { view: TERMINAL, pane: paneId('w1:p1') });
    book.attach(TERMINAL, [TERMINAL_LANE]);
    assert.deepEqual(book.pinOf(SCOPE), { view: TERMINAL, pane: paneId('w1:p1') });
});

test('an attach listener fires once per new view', () => {
    const book = enabled();
    const heard: string[] = [];
    book.onAttach((view) => { heard.push(view); });
    book.attach(TERMINAL, [TERMINAL_LANE]);
    book.attach(TERMINAL, [TERMINAL_LANE]);
    book.attach(DESKTOP, [DESKTOP_LANE]);
    assert.deepEqual(heard, [TERMINAL, DESKTOP]);
});

test('an attach listener fires at a view\'s first sync and again when it shows a new session scope', () => {
    const book = enabled();
    const heard: string[] = [];
    book.onAttach((view) => { heard.push(view); });
    const bare = laneOf(TERMINAL, 'w1:p2', null);
    book.attach(TERMINAL, [bare]);
    assert.deepEqual(heard, [TERMINAL], 'the first sync of a view with no session lane');
    book.attach(TERMINAL, [bare]);
    assert.deepEqual(heard, [TERMINAL], 'an unchanged sync is quiet');
    book.attach(TERMINAL, [bare, TERMINAL_LANE]);
    assert.deepEqual(heard, [TERMINAL, TERMINAL], 'a new session scope in a view it already synced');
    book.attach(TERMINAL, [TERMINAL_LANE, bare]);
    assert.deepEqual(heard, [TERMINAL, TERMINAL]);
});

test('the issuer of a scope is its pin when the pin view is back, not the earliest view still attached', () => {
    const book = enabled();
    book.attach(TERMINAL, [TERMINAL_LANE]);
    book.attach(DESKTOP, [DESKTOP_LANE]);
    book.attach(TERMINAL, []);
    assert.deepEqual(issuerOf(book, SCOPE), { view: DESKTOP, pane: paneId('t19') }, 'the pin view is gone');
    book.attach(TERMINAL, [TERMINAL_LANE]);
    assert.deepEqual(book.viewsOf(SCOPE).map((held) => held.view), [DESKTOP, TERMINAL]);
    assert.deepEqual(issuerOf(book, SCOPE), { view: TERMINAL, pane: paneId('w1:p1') });
});

test('a lane with no session id targets its own view and pane', () => {
    const book = enabled();
    assert.deepEqual(book.targetOf(TERMINAL, laneOf(TERMINAL, 'w1:p1', null)), { scope: TERMINAL, key: paneId('w1:p1') });
    assert.deepEqual(book.targetOf(TERMINAL, TERMINAL_LANE), { scope: SCOPE, key: SESSION });
});

test('ranks follow attach time in a view and stay when lanes are added', () => {
    const book = enabled();
    const other = laneOf(TERMINAL, 'w1:p2', 'b2005eba-1111-2222-3333-444455556666');
    book.attach(TERMINAL, [TERMINAL_LANE]);
    book.attach(TERMINAL, [other, TERMINAL_LANE]);
    assert.deepEqual(book.scopesOf(TERMINAL).map((scope) => [scope.pane, scope.rank]), [['w1:p2', 2], ['w1:p1', 1]]);
});

test('an inert book is the identity', () => {
    const store = memoryStore();
    try {
        const book = store.scopes;
        assert.equal(book.active(), 'inert');
        assert.deepEqual(book.attach(TERMINAL, [TERMINAL_LANE]), { attached: [], detached: [] }, 'attach is refused');
        assert.deepEqual(book.scopesOf(TERMINAL), []);
        assert.deepEqual(book.viewsOf(SCOPE), []);
        assert.deepEqual(book.targetOf(TERMINAL, TERMINAL_LANE), { scope: TERMINAL, key: paneId('w1:p1') });
        const scoped = scopedStore(store);
        assert.equal(scoped.records.readRecap(TERMINAL), store.records.readRecap(TERMINAL));
        assert.deepEqual(scoped.ledger.keysOf(TERMINAL), store.ledger.keysOf(TERMINAL));
        const request = { input: { scope: { id: textOf(SCOPE), now: instant(1), zone: textOf('UTC') }, agents: [], tasks: [], ledgers: [], notes: [], transcripts: [] }, language: textOf('en'), previousLanguage: textOf('en') };
        assert.equal(displayedRequest(request, book), request);
        assert.equal(scopedVisible(() => 'shown', book)(TERMINAL), 'shown');
    } finally {
        store.close();
    }
});

test('a write in a session scope publishes every desktop view that shows it, and a view at its first sync', () => {
    const store = memoryStore();
    try {
        store.scopes.enable();
        const other = tabId('tb00000000000000000000000000000002');
        [DESKTOP, other].forEach((tab) => { store.records.beginRun(tab, null, instant(0)); store.tabHosts.claim(tab, 'desktop'); });
        const published: string[] = [];
        const gate = new DesktopGate(store.tabHosts);
        gate.serve({ publish: (tab): void => { published.push(tab); }, close: (): void => undefined });
        const shared = sharedStore({ owned: store, opened: store, gate, terminal: 'absent' });
        store.views.writeTab({ tab: DESKTOP, column: null, lanes: [{ pane: paneId('t19'), agent: agentKind('claude'), status: textOf('idle'), title: null, cwd: null }], at: instant(1) });
        shared.records.beginRun(DESKTOP, null, instant(1));
        assert.equal(published.length, 0, 'a view with lanes is not published before its first sync');
        store.scopes.attach(DESKTOP, [DESKTOP_LANE]);
        store.scopes.attach(other, [laneOf(other, 't21')]);
        store.scopes.attach(TERMINAL, [TERMINAL_LANE]);
        assert.deepEqual(published.splice(0), [DESKTOP, other], 'each desktop view is published when it attaches');
        shared.records.beginRun(SCOPE, null, instant(2));
        assert.deepEqual(published.toSorted((a, b) => a.localeCompare(b)), [DESKTOP, other].toSorted((a, b) => a.localeCompare(b)));
    } finally {
        store.close();
    }
});

test('a herdr-app view with no lane is published on every write, though it never syncs', () => {
    const store = memoryStore();
    try {
        store.scopes.enable();
        store.records.beginRun(DESKTOP, null, instant(0));
        store.tabHosts.claim(DESKTOP, 'desktop');
        const published: string[] = [];
        const gate = new DesktopGate(store.tabHosts);
        gate.serve({ publish: (tab): void => { published.push(tab); }, close: (): void => undefined });
        const shared = sharedStore({ owned: store, opened: store, gate, terminal: 'absent' });
        shared.views.writeTab({ tab: DESKTOP, column: textOf('shell'), lanes: [], at: instant(1) });
        shared.views.writeTab({ tab: DESKTOP, column: textOf('renamed shell'), lanes: [], at: instant(2) });
        shared.records.beginRun(DESKTOP, null, instant(3));
        assert.deepEqual(published, [DESKTOP, DESKTOP, DESKTOP]);
        assert.equal(store.scopes.synced(DESKTOP), 'absent');
    } finally {
        store.close();
    }
});
