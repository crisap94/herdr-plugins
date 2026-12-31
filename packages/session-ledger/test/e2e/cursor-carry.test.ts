import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEngine, parseSessionId, type SessionId } from '@stateforge-labs/session-ledger';
import { createEngineWorld, cursorAt, followed, key, scope, session, agentKind, text } from '@stateforge-labs/session-ledger/testkit';
import { sessionKeyOf } from '@stateforge-labs/session-ledger';
import { CursorCarry } from '@stateforge-labs/session-ledger';
import type { SessionCursor } from '@stateforge-labs/session-ledger';
import { agentKindOf } from '@stateforge-labs/session-ledger';
import { grewOf, UNREAD, type Located, type Position } from '@stateforge-labs/session-ledger';
import { type LegacySessionReader as SessionReader } from '@stateforge-labs/session-ledger';
import { sourcePath } from '@stateforge-labs/session-ledger/testkit';

const sessionOf = (id: string): SessionId => {
    const read = parseSessionId(id);
    if (read.kind !== 'ok') throw new Error(`not a session id: ${id}`);
    return read.value;
};

const cursorOf = (transcript: string, cursor = 0, agent = 'claude'): SessionCursor => ({ key: sessionKeyOf('p1'), agent: agentKind(agent), transcript: sourcePath(transcript), cursor: cursorAt(cursor), tail: null, title: null, lastPrompt: null, harnessRecap: null });

const readerOf = (asked: string[], same: boolean): SessionReader => ({
    agent: agentKindOf('claude'),
    inFlight: { kind: 'unsupported', why: 'in-flight-unavailable' },
    locate: () => Promise.resolve({ kind: 'unknown', why: { why: 'not-found', what: text('unused') } }),
    read: () => Promise.resolve({ kind: 'unknown', why: { why: 'not-found', what: text('unused') } }),
    latestPrompt: () => Promise.resolve({ kind: 'prompt', text: null }),
    carry: (from: Located, to: Located, at: Position) => {
        asked.push(`${from.kind === 'located' ? from.source : '?'}>${to.kind === 'located' ? to.source : '?'}`);
        return Promise.resolve(same ? at : UNREAD);
    },
});

const S1 = sessionOf('s1');

test('a new source the reader confirms as the same file continues the old cursor', async () => {
    const carry = new CursorCarry();
    const asked: string[] = [];
    const reader = readerOf(asked, true);
    await carry.cursorFor({ session: S1, cursors: [], wanted: cursorOf('x1'), reader });
    const was = await carry.cursorFor({ session: S1, cursors: [cursorOf('x1', 7)], wanted: cursorOf('x2'), reader });
    assert.equal(was.cursor, 7);
    assert.equal(was.transcript, 'x2');
    assert.deepEqual(asked, ['x1>x2']);
});

test('a new source the reader does not confirm starts at UNREAD', async () => {
    const carry = new CursorCarry();
    const reader = readerOf([], false);
    await carry.cursorFor({ session: S1, cursors: [], wanted: cursorOf('x1'), reader });
    assert.deepEqual(await carry.cursorFor({ session: S1, cursors: [cursorOf('x1', 7)], wanted: cursorOf('x2'), reader }), cursorOf('x2'));
});

test('a null session or a changed agent never asks the reader', async () => {
    const carry = new CursorCarry();
    const asked: string[] = [];
    const reader = readerOf(asked, true);
    await carry.cursorFor({ session: null, cursors: [], wanted: cursorOf('x1'), reader });
    assert.deepEqual(await carry.cursorFor({ session: null, cursors: [cursorOf('x1', 7)], wanted: cursorOf('x2'), reader }), cursorOf('x2'));
    await carry.cursorFor({ session: S1, cursors: [], wanted: cursorOf('y1'), reader });
    assert.deepEqual(await carry.cursorFor({ session: S1, cursors: [cursorOf('y1', 7)], wanted: cursorOf('y2', 0, 'codex'), reader }), cursorOf('y2', 0, 'codex'));
    assert.deepEqual(asked, []);
});

test('a source with its own stored cursor reads from that cursor', async () => {
    const carry = new CursorCarry();
    const reader = readerOf([], true);
    assert.equal((await carry.cursorFor({ session: S1, cursors: [cursorOf('x1', 3)], wanted: cursorOf('x1'), reader })).cursor, 3);
});

test('a stored cursor for the same source but another agent is not used, so the new agent reads from the start', async () => {
    const carry = new CursorCarry();
    const reader = readerOf([], true);
    assert.deepEqual(await carry.cursorFor({ session: S1, cursors: [cursorOf('x1', 3)], wanted: cursorOf('x1', 0, 'codex'), reader }), cursorOf('x1', 0, 'codex'));
});

const readerConfirming = (asked: string[], confirmed: readonly string[]): SessionReader => ({
    ...readerOf(asked, false),
    carry: (from: Located, to: Located, at: Position) => {
        const source = from.kind === 'located' ? from.source : '?';
        asked.push(`${source}>${to.kind === 'located' ? to.source : '?'}`);
        return Promise.resolve(confirmed.includes(source) ? at : UNREAD);
    },
});

test('a stale cursor for the new source gives way to a further cursor of an old source the reader confirms', async () => {
    const asked: string[] = [];
    const was = await new CursorCarry().cursorFor({ session: S1, cursors: [cursorOf('new', 5), cursorOf('old', 9)], wanted: cursorOf('new'), reader: readerConfirming(asked, ['old']) });
    assert.equal(was.cursor, 9);
    assert.equal(was.transcript, 'new');
    assert.deepEqual(asked, ['old>new']);
});

test('a fresh carry, as after a daemon restart, still moves to the further cursor', async () => {
    const reader = readerConfirming([], ['old']);
    const was = await new CursorCarry().cursorFor({ session: S1, cursors: [cursorOf('new', 5), cursorOf('old', 9)], wanted: cursorOf('new'), reader });
    assert.equal(was.cursor, 9);
    const again = await new CursorCarry().cursorFor({ session: S1, cursors: [cursorOf('new', 9), cursorOf('old', 9)], wanted: cursorOf('new'), reader });
    assert.equal(again.cursor, 9);
});

test('the furthest old source is asked first and the first confirmed one wins', async () => {
    const asked: string[] = [];
    const was = await new CursorCarry().cursorFor({ session: S1, cursors: [cursorOf('new', 2), cursorOf('a', 9), cursorOf('b', 12), cursorOf('c', 4)], wanted: cursorOf('new'), reader: readerConfirming(asked, ['a', 'c']) });
    assert.equal(was.cursor, 9);
    assert.deepEqual(asked, ['b>new', 'a>new']);
});

test('an old source the reader does not confirm leaves the stored cursor of the new source', async () => {
    const was = await new CursorCarry().cursorFor({ session: S1, cursors: [cursorOf('new', 5), cursorOf('old', 9)], wanted: cursorOf('new'), reader: readerConfirming([], []) });
    assert.equal(was.cursor, 5);
    assert.equal(was.transcript, 'new');
});

test('an old source that is not ahead of the new source, or belongs to another agent, is never asked', async () => {
    const asked: string[] = [];
    const reader = readerConfirming(asked, ['old', 'other']);
    const was = await new CursorCarry().cursorFor({ session: S1, cursors: [cursorOf('new', 9), cursorOf('old', 9), cursorOf('behind', 3), cursorOf('other', 20, 'codex')], wanted: cursorOf('new'), reader });
    assert.equal(was.cursor, 9);
    assert.deepEqual(asked, []);
});

test('a followed pane keeps its current cursor and at most four old ones', async () => {
    const world = createEngineWorld();
    const engine = createEngine(world.plugs);
    const tab = scope('one');
    let source = 'x0';
    world.setLocate(() => ({ kind: 'answer', value: { kind: 'located', source } }));
    world.setRead({ kind: 'answer', value: { kind: 'chunk', entries: [], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorAt(3), tail: null }, grew: grewOf(true) } });
    engine.follow(tab, followed(key('p1'), { session: session('s1') }));
    for (let at = 0; at < 7; at += 1) {
        source = `x${at}`;
        await engine.refresh(tab);
    }
    const recap = await world.store.records.readRecap(tab);
    assert.ok(recap !== null && !('kind' in recap));
    assert.deepEqual(recap.sessions.map((cursor) => cursor.transcript), ['x6', 'x5', 'x4', 'x3', 'x2']);
});
