import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cursorOf, instant, sourcePathOf, textOf } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { dumpOf } from '#test/unify/store-dump.ts';
import { sharedWorld } from '#test/unify/shared-world.ts';

const SOURCE = '/home/u/.claude/projects/-floors/9b35eba4-1111-2222-3333-444455556666.jsonl';
const FORK = '/home/u/.codex/sessions/rollout-9b35eba4-fork.jsonl';

interface Row {
    readonly tab: string;
    readonly source: string;
    readonly cursor: number;
    readonly at: number;
    readonly agent?: string;
}

function row(store: Store, one: Row): void {
    const pane = one.tab.replace(':t', ':p');
    store.records.advance({ scope: tabId(one.tab), at: instant(one.at), error: null, sessions: [{ key: paneId(pane), agent: agentKind(one.agent ?? 'claude'), transcript: sourcePathOf(one.source), cursor: cursorOf(one.cursor), tail: textOf(`${one.tab}@${String(one.cursor)}`), title: null, lastPrompt: null, harnessRecap: null }] });
}

test('floorOf picks the highest cursor, then the oldest row', () => {
    const world = sharedWorld('floors-pick');
    try {
        row(world.store, { tab: 'w1:t1', source: SOURCE, cursor: 4_000, at: 1_000 });
        row(world.store, { tab: 'w2:t1', source: SOURCE, cursor: 9_000, at: 3_000 });
        row(world.store, { tab: 'w3:t1', source: SOURCE, cursor: 9_000, at: 2_000 });
        row(world.store, { tab: 'w9:t1', source: SOURCE, cursor: 20_000, at: 500 });
        assert.deepEqual(world.store.floors.floorOf(tabId('w9:t1'), agentKind('claude'), sourcePathOf(SOURCE)), { cursor: 9_000, tail: 'w3:t1@9000' }, 'the reading tab\'s own row never lifts it; of two tied rows the older one wins');
        assert.equal(world.store.floors.maxOtherCursor(tabId('w9:t1'), agentKind('claude'), sourcePathOf(SOURCE)), 9_000);
        assert.equal(world.store.floors.floorOf(tabId('w1:t1'), agentKind('claude'), sourcePathOf(SOURCE))?.cursor, 20_000);
        assert.equal(world.store.floors.floorOf(tabId('w1:t1'), agentKind('claude'), sourcePathOf('/elsewhere.jsonl')), null);
    } finally {
        world.done();
    }
});

test('floorOf reads only the same source', () => {
    const world = sharedWorld('floors-source');
    try {
        row(world.store, { tab: 'w1:t1', source: SOURCE, cursor: 4_000, at: 1_000 });
        row(world.store, { tab: 'w2:t1', source: FORK, cursor: 90_000, at: 2_000, agent: 'codex' });
        row(world.store, { tab: 'w3:t1', source: `${SOURCE}.bak`, cursor: 80_000, at: 2_000 });
        assert.equal(world.store.floors.floorOf(tabId('w9:t1'), agentKind('claude'), sourcePathOf(SOURCE))?.cursor, 4_000, 'a fork of the same session in its own file does not lift the first file');
        assert.equal(world.store.floors.floorOf(tabId('w9:t1'), agentKind('codex'), sourcePathOf(SOURCE)), null, 'another agent on the same file is not the floor');
    } finally {
        world.done();
    }
});

test('nothing is written', () => {
    const world = sharedWorld('floors-read-only');
    try {
        row(world.store, { tab: 'w1:t1', source: SOURCE, cursor: 4_000, at: 1_000 });
        row(world.store, { tab: 'w2:t1', source: SOURCE, cursor: 9_000, at: 2_000 });
        world.store.checkpoint();
        const before = dumpOf(world.path);
        for (let n = 0; n < 50; n += 1) {
            world.store.floors.floorOf(tabId(n % 2 === 0 ? 'w1:t1' : 'w5:t1'), agentKind('claude'), sourcePathOf(SOURCE));
            world.store.floors.maxOtherCursor(tabId('w2:t1'), agentKind('claude'), sourcePathOf(SOURCE));
        }
        world.store.checkpoint();
        assert.deepEqual(dumpOf(world.path), before);
    } finally {
        world.done();
    }
});
