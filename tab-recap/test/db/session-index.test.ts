import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant } from '@stateforge-labs/session-ledger';
import { tabId } from '#test/support/ids.ts';
import { ADOPT_START, SPLIT, SPLIT_SESSION, factText, laneOfReader, readBy, scopeOfSession, sourceIn, splitFixture, type Reader } from '#test/unify/adoption-world.ts';
import { memoryStore } from './support.ts';

const NEW_VIEW = { tab: 'tbf0000000000000000000000000000099', pane: 't99' };

function adopted(): ReturnType<typeof memoryStore> {
    const store = memoryStore({ now: () => instant(ADOPT_START + 7_200_000) });
    splitFixture(store, sourceIn('/home/u/.claude/projects', SPLIT_SESSION));
    store.scopes.enable();
    store.scopes.attach(tabId(NEW_VIEW.tab), [laneOfReader(NEW_VIEW, SPLIT_SESSION)]);
    return store;
}

test('origins of a session, ranked by first read', () => {
    const store = adopted();
    try {
        const rows = store.db.prepare('SELECT t.tab_id AS tab, o.rank AS rank, o.kind AS kind FROM session_origin o JOIN transcript t ON t.id = o.transcript_id WHERE o.scope_id = ? ORDER BY o.rank').all(scopeOfSession(SPLIT_SESSION));
        assert.deepEqual(rows.map((row) => row['tab']), [SPLIT.desk.tab, SPLIT.w29.tab, SPLIT.w2A.tab, SPLIT.w2C.tab]);
        assert.deepEqual(rows.map((row) => row['rank']), [1, 2, 3, 4]);
        assert.ok(rows.every((row) => row['kind'] === 'union'));
        assert.ok(!rows.some((row) => String(row['tab']) === NEW_VIEW.tab || String(row['tab']).startsWith('ss:')), 'the view itself and session scopes are no origin');
    } finally {
        store.close();
    }
});

test('a fact born in a span another origin read first is shadowed', () => {
    const store = adopted();
    try {
        const shadowed = store.db.prepare('SELECT f.text AS text, f.tab_id AS tab FROM origin_shadow s JOIN fact f ON f.id = s.fact_id WHERE s.scope_id = ? ORDER BY f.text').all(scopeOfSession(SPLIT_SESSION));
        assert.deepEqual(shadowed.map((row) => row['text']), [0, 1, 2, 3].map((n) => factText(SPLIT.w29, 30, n)));
        assert.ok(shadowed.every((row) => row['tab'] === SPLIT.w29.tab), 'only the overlap facts of w29:t1 are shadowed');
        assert.equal(shadowed.filter((row) => row['tab'] === SPLIT.w2A.tab).length, 0, 'the retired tab\'s late span is not shadowed');
    } finally {
        store.close();
    }
});

const SESSION = '5e551011-1111-2222-3333-444455556666';
const SOURCE = sourceIn('/home/u/.claude/projects', SESSION);
const reader = (n: string): Reader => ({ tab: `${n}:t1`, pane: `${n}:p1` });

function followed(build: (store: ReturnType<typeof memoryStore>) => void): ReturnType<typeof memoryStore> {
    const store = memoryStore({ now: () => instant(ADOPT_START + 7_200_000) });
    build(store);
    store.scopes.enable();
    store.scopes.attach(tabId(NEW_VIEW.tab), [laneOfReader(NEW_VIEW, SESSION)]);
    return store;
}

const shadowsIn = (store: ReturnType<typeof memoryStore>): readonly unknown[] => store.db.prepare('SELECT f.text AS text FROM origin_shadow s JOIN fact f ON f.id = s.fact_id WHERE s.scope_id = ?').all(scopeOfSession(SESSION)).map((row) => row['text']);

const originTabs = (store: ReturnType<typeof memoryStore>): readonly unknown[] => store.db.prepare('SELECT t.tab_id AS tab FROM session_origin o JOIN transcript t ON t.id = o.transcript_id WHERE o.scope_id = ? ORDER BY o.rank').all(scopeOfSession(SESSION)).map((row) => row['tab']);

test('a span only the fact\'s own origin read earlier is no shadow', () => {
    const store = followed((at) => {
        readBy(at, SOURCE, reader('w31'), { from: 0, to: 100, minute: 10, facts: 1 });
        readBy(at, SOURCE, reader('w31'), { from: 0, to: 100, minute: 20, facts: 2 });
        readBy(at, SOURCE, reader('w32'), { from: 100, to: 200, minute: 30, facts: 1 });
    });
    try {
        assert.deepEqual(originTabs(store), ['w31:t1', 'w32:t1']);
        assert.deepEqual(shadowsIn(store), []);
    } finally {
        store.close();
    }
});

test('a span with a hole between other origins\' reads is no shadow', () => {
    const store = followed((at) => {
        readBy(at, SOURCE, reader('w41'), { from: 0, to: 100, minute: 10, facts: 1 });
        readBy(at, SOURCE, reader('w42'), { from: 200, to: 300, minute: 20, facts: 1 });
        readBy(at, SOURCE, reader('w43'), { from: 0, to: 300, minute: 30, facts: 2 });
        readBy(at, SOURCE, reader('w44'), { from: 0, to: 100, minute: 40, facts: 1 });
    });
    try {
        assert.deepEqual(shadowsIn(store), [factText(reader('w44'), 40, 0)], 'only the span fully read before is shadowed');
    } finally {
        store.close();
    }
});

test('origins rank by first read, not by tab id', () => {
    const store = followed((at) => {
        readBy(at, SOURCE, reader('w9'), { from: 0, to: 100, minute: 10, facts: 1 });
        readBy(at, SOURCE, reader('w1'), { from: 100, to: 200, minute: 20, facts: 1 });
    });
    try {
        assert.deepEqual(originTabs(store), ['w9:t1', 'w1:t1']);
    } finally {
        store.close();
    }
});
