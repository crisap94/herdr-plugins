import { blankRecap, countOf, instant, textOf, type Fact, type Instant, type Recap } from '@stateforge-labs/session-ledger';
import { factOf } from '@stateforge-labs/session-ledger/testkit';
import { BoardCallers } from '#src/adapters/agent/callers.ts';
import { StoreAgentLedger } from '#src/adapters/agent/ledger.ts';
import { MemoryScopeBook } from '#src/engine/scope-book.ts';
import type { AgentSkills } from '#src/ports/agent-skills.ts';
import type { AgentCaller, AgentLedger, ProposalDraft, ProposalRecord, Proposals, Submitted } from '#src/ports/agent-tools.ts';
import type { PaneSessions } from '#src/ports/pane-sessions.ts';
import { sessionKeyOfId, sessionScopeOf } from '#src/ports/session-scopes.ts';
import { AgentTools } from '#src/recap/application/agent-tools.ts';
import { emptyBoard, withLanes, type Board } from '#src/recap/domain/board.ts';
import { parseSessionId, type ScopeId, type SessionId } from '#src/recap/domain/ids.ts';
import { laneFrom, type FollowedSession } from '#src/recap/domain/lane.ts';
import { MemoryLedger } from '#test/fakes/memory-ledger.ts';
import { agentKind } from '#test/support/ids.ts';
import type { AgentCallerClaim } from '#src/wire/agent/contract.ts';
import { seenLane } from '#test/support/seen.ts';
import { must } from '@stateforge-labs/session-ledger';

export const SESSION_A = 'a-session-0001';
export const SESSION_B = 'b-session-0002';
export const PANE_A = 'w1:p1';
export const PANE_B = 'w2:p2';
const TAB_A = 'w1:t1';
const TAB_B = 'w2:t2';
const TASK = textOf('t1');
export const NOW = Date.parse('2026-12-04T10:00:00Z');

export const sessionId = (raw: string): SessionId => must(parseSessionId(raw));

export const laneOf = (pane: string, tab: string, session: string | null, agent = 'claude'): FollowedSession =>
    laneFrom(seenLane({ paneId: pane, tabId: tab, workspaceId: pane.split(':')[0] ?? 'w1', agent, status: 'idle', session, cwd: '/work' }));

export const boardOf = (...lanes: readonly FollowedSession[]): Board => withLanes(emptyBoard(), new Map(lanes.map((lane) => [lane.pane, lane])));

export const claim = (pane: string | null, session: string | null, harness = 'claude'): AgentCallerClaim => ({ harness, pane, session });

export const scopeOfSession = (session: string): ScopeId => sessionScopeOf(agentKind('claude'), sessionId(session));

export const factIn = (session: string, id: string, section: Fact['section'], text: string, over: Partial<Omit<Fact, 'id'>> = {}): Fact =>
    factOf(id, { task: { scope: scopeOfSession(session), key: TASK }, section, text: textOf(text), firstAt: instant(NOW), lastAt: instant(NOW), ...over });

export const closedFact = (session: string, id: string, text: string, why: Fact['closedWhy']): Fact =>
    factIn(session, id, 'needs', text, { state: 'closed', closedWhy: why, closedAt: instant(NOW + 60_000) });

export const recapOfSession = (session: string): Recap => ({ ...blankRecap(scopeOfSession(session)), tasks: [{ id: TASK, name: TASK, sessions: [sessionKeyOfId(sessionId(session))], sections: null, markdown: textOf('') }] });

export interface World {
    readonly tools: AgentTools;
    readonly ledger: AgentLedger;
    readonly submitted: ProposalDraft[];
    callerOf(pane: string, session: string): AgentCaller;
}

export interface WorldParts {
    readonly facts: readonly Fact[];
    readonly lanes?: readonly FollowedSession[];
    readonly now?: number;
    readonly skills?: AgentSkills;
    readonly proposals?: (ledger: AgentLedger, submitted: ProposalDraft[]) => Proposals;
}

export const recordOf = (draft: ProposalDraft, verdict: ProposalRecord['verdict'], reason: string | null): ProposalRecord => ({
    id: textOf('prp_1'), shortId: textOf('#p1a2b3'), draft, round: countOf(1), verdict, reason: reason === null ? null : textOf(reason), appliedFact: null, createdAt: instant(NOW), decidedAt: verdict === 'pending' ? null : instant(NOW),
});

export const acceptingProposals = (ledger: AgentLedger, submitted: ProposalDraft[]): Proposals => ({
    submit: (caller, draft): Promise<Submitted> => {
        submitted.push(draft);
        if (draft.kind === 'close' && ledger.factOf(caller, draft.fact) === null) {
            return Promise.resolve({ kind: 'refused', reason: 'unknown-fact' });
        }
        return Promise.resolve({ kind: 'decided', record: recordOf(draft, 'accepted', 'the work is finished') });
    },
    of: () => submitted.map((draft) => recordOf(draft, 'accepted', 'the work is finished')),
    decidedSince: () => [],
});

export function worldOf(parts: WorldParts): World {
    const lanes = parts.lanes ?? [laneOf(PANE_A, TAB_A, SESSION_A), laneOf(PANE_B, TAB_B, SESSION_B)];
    const memory = new MemoryLedger().seed(...parts.facts);
    const recaps = new Map<ScopeId, Recap>([SESSION_A, SESSION_B].map((session) => [scopeOfSession(session), recapOfSession(session)]));
    const book = new MemoryScopeBook();
    book.enable();
    const held: PaneSessions = { heldBy: () => [] };
    const callers = new BoardCallers({ board: (): Board => boardOf(...lanes), targets: book, held });
    const ledger = new StoreAgentLedger({ records: { readRecap: (scope): Recap | null => recaps.get(scope) ?? null }, ledger: memory, now: (): Instant => instant(parts.now ?? NOW + 120_000) });
    const submitted: ProposalDraft[] = [];
    const proposals = (parts.proposals ?? acceptingProposals)(ledger, submitted);
    const tools = new AgentTools({ callers, ledger, proposals, ...(parts.skills === undefined ? {} : { skills: parts.skills }) });
    return {
        tools,
        ledger,
        submitted,
        callerOf: (pane, session): AgentCaller => {
            const resolved = callers.resolve(claim(pane, session));
            if (resolved.kind !== 'caller') {
                throw new Error(`no caller for ${pane}`);
            }
            return resolved;
        },
    };
}
