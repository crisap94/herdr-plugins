import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant } from '@stateforge-labs/session-ledger';
import { BoardCallers } from '#src/adapters/agent/callers.ts';
import type { HeldSession } from '#src/recap/domain/held-sessions.ts';
import { MemoryScopeBook } from '#src/engine/scope-book.ts';
import type { CallerResolution } from '#src/ports/agent-tools.ts';
import type { PaneSessions } from '#src/ports/pane-sessions.ts';
import { PANE_A, PANE_B, SESSION_A, SESSION_B, boardOf, claim, laneOf, scopeOfSession, sessionId } from './agent-world.ts';

const NOBODY: PaneSessions = { heldBy: () => [] };

function callersOver(lanes: ReturnType<typeof laneOf>[], held: PaneSessions = NOBODY): BoardCallers {
    const book = new MemoryScopeBook();
    book.enable();
    return new BoardCallers({ board: () => boardOf(...lanes), targets: book, held });
}

const TWO_LANES = [laneOf(PANE_A, 'w1:t1', SESSION_A), laneOf(PANE_B, 'w2:t2', SESSION_B)];

const shown = (resolved: CallerResolution): string => (resolved.kind === 'refused' ? `refused ${resolved.reason}` : resolved.kind);

test('two lanes in two panes each resolve to their own session and scope', () => {
    const callers = callersOver(TWO_LANES);
    const a = callers.resolve(claim(PANE_A, SESSION_A));
    const b = callers.resolve(claim(PANE_B, SESSION_B));
    assert.ok(a.kind === 'caller' && b.kind === 'caller', `${shown(a)} / ${shown(b)}`);
    assert.equal(a.session, sessionId(SESSION_A));
    assert.equal(a.scope, scopeOfSession(SESSION_A));
    assert.equal(b.scope, scopeOfSession(SESSION_B));
    assert.equal(a.sessionCheck, 'matched');
    assert.notEqual(a.scope, b.scope);
});

test('a session id of another pane, as a nested Claude Code sends it, is a session mismatch', () => {
    const callers = callersOver(TWO_LANES);
    assert.equal(shown(callers.resolve(claim(PANE_A, SESSION_B))), 'refused session-mismatch');
    assert.equal(shown(callers.resolve(claim(PANE_A, 'a-nested-session'))), 'refused session-mismatch');
});

const seen = (session: string, firstSeen: number, lastSeen: number): HeldSession => ({ session: sessionId(session), firstSeen: instant(firstSeen), lastSeen: instant(lastSeen) });

const heldOn = (pane: string, history: readonly HeldSession[]): PaneSessions => ({ heldBy: (_view, which) => (which === pane ? history : []) });

const onPaneA = (current: string, history: readonly HeldSession[]): BoardCallers => callersOver([laneOf(PANE_A, 'w1:t1', current), TWO_LANES[1]!], heldOn(PANE_A, history));

test('after a /clear the session before the current one still resolves, to the pane\'s current session', () => {
    const callers = onPaneA('a-session-0003', [seen(SESSION_A, 1_000, 2_000), seen('a-session-0003', 3_000, 3_000)]);
    const resolved = callers.resolve(claim(PANE_A, SESSION_A));
    assert.ok(resolved.kind === 'caller', shown(resolved));
    assert.equal(resolved.session, sessionId('a-session-0003'));
    assert.equal(resolved.scope, scopeOfSession('a-session-0003'));
    assert.equal(resolved.sessionCheck, 'matched');
    assert.equal(shown(callers.resolve(claim(PANE_A, 'never-held'))), 'refused session-mismatch');
});

test('a session two sessions back is refused, the one before the current one is not', () => {
    const callers = onPaneA('a-session-0004', [seen(SESSION_A, 1_000, 2_000), seen('a-session-0003', 3_000, 4_000), seen('a-session-0004', 5_000, 5_000)]);
    assert.equal(shown(callers.resolve(claim(PANE_A, SESSION_A))), 'refused session-mismatch');
    assert.equal(shown(callers.resolve(claim(PANE_A, 'a-session-0003'))), 'caller');
});

test('on a pane whose board alternates between two sessions, as with a nested agent, the older one is refused', () => {
    const callers = onPaneA('a-session-0003', [seen(SESSION_A, 1_000, 6_000), seen('a-session-0003', 2_000, 7_000)]);
    assert.equal(shown(callers.resolve(claim(PANE_A, SESSION_A))), 'refused session-mismatch');
    assert.equal(shown(callers.resolve(claim(PANE_A, 'a-session-0003'))), 'caller');
});

test('a held session of a pane whose current session has no row is refused', () => {
    const callers = onPaneA('a-session-0003', [seen(SESSION_A, 1_000, 2_000)]);
    assert.equal(shown(callers.resolve(claim(PANE_A, SESSION_A))), 'refused session-mismatch');
});

test('with no session id the caller is resolved unchecked', () => {
    const resolved = callersOver(TWO_LANES).resolve(claim(PANE_A, null));
    assert.ok(resolved.kind === 'caller', shown(resolved));
    assert.equal(resolved.sessionCheck, 'absent');
    assert.equal(resolved.scope, scopeOfSession(SESSION_A));
});

const DESKTOP_LANES = [laneOf('t3p', 'w1:t1', SESSION_A), laneOf('t3q', 'w2:t2', SESSION_B)];

const desktopClaim = (pane: string | null, terminal: string | null, session: string | null): ReturnType<typeof claim> => ({ ...claim(pane, session), terminal });

test('under herdr-app the board knows the pane by its herdr-core terminal id: the claim\'s terminal id finds the lane', () => {
    const resolved = callersOver(DESKTOP_LANES).resolve(desktopClaim('w2F:p1', 't3p', SESSION_A));
    assert.ok(resolved.kind === 'caller');
    assert.equal(resolved.scope, scopeOfSession(SESSION_A));
});

test('a terminal id of another lane with this session id is a session mismatch, and no ids at all are no pane', () => {
    const callers = callersOver(DESKTOP_LANES);
    assert.equal(shown(callers.resolve(desktopClaim('w2F:p1', 't3q', SESSION_A))), 'refused session-mismatch');
    assert.equal(shown(callers.resolve(desktopClaim('w2F:p1', 't9z', SESSION_A))), 'refused not-a-lane');
    assert.equal(shown(callers.resolve(desktopClaim(null, '', SESSION_A))), 'refused no-pane');
});

test('a claim without a terminal id, as an older relay sends it, resolves by the pane id as before', () => {
    assert.equal(callersOver(TWO_LANES).resolve(claim(PANE_A, SESSION_A)).kind, 'caller');
    assert.equal(shown(callersOver(DESKTOP_LANES).resolve(claim('w2F:p1', SESSION_A))), 'refused not-a-lane');
});

test('a claim that names no lane is refused', () => {
    const callers = callersOver([...TWO_LANES, laneOf('w3:p3', 'w3:t3', 'c-session-0004', 'codex'), laneOf('w4:p4', 'w4:t4', null)]);
    assert.equal(shown(callers.resolve(claim(null, SESSION_A))), 'refused no-pane');
    assert.equal(shown(callers.resolve(claim('  ', SESSION_A))), 'refused no-pane');
    assert.equal(shown(callers.resolve(claim('w9:p9', SESSION_A))), 'refused not-a-lane');
    assert.equal(shown(callers.resolve(claim('w3:p3', 'c-session-0004'))), 'refused not-a-lane');
    assert.equal(shown(callers.resolve(claim('w3:p3', 'c-session-0004', 'codex'))), 'refused not-a-lane', 'the tools are for Claude Code only');
    assert.equal(shown(callers.resolve(claim('w4:p4', null))), 'refused not-followed');
});
