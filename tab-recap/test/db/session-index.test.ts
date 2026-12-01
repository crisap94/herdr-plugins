import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant } from '@stateforge-labs/session-ledger';
import { tabId } from '#test/support/ids.ts';
import { ADOPT_START, SPLIT, SPLIT_SESSION, factText, laneOfReader, scopeOfSession, sourceIn, splitFixture } from '#test/unify/adoption-world.ts';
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
