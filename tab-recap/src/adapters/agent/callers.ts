import { parseHarnessKind, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import type { AgentCallers, CallerRefusal, CallerResolution, SessionCheck } from '#src/ports/agent-tools.ts';
import type { PaneSessions } from '#src/ports/pane-sessions.ts';
import type { ScopeBook } from '#src/ports/session-scopes.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { claimStanding } from '#src/recap/domain/held-sessions.ts';
import type { Board } from '#src/recap/domain/board.ts';
import { parsePaneId, parseSessionId, type HarnessKind, type SessionId } from '#src/recap/domain/ids.ts';
import type { AgentCallerClaim } from '#src/wire/agent/contract.ts';

export interface CallerParts {
    readonly board: () => Board;
    readonly targets: Pick<ScopeBook, 'targetOf'>;
    readonly held: PaneSessions;
}

const refused = (reason: CallerRefusal): CallerResolution => ({ kind: 'refused', reason });

const claimedSession = (raw: Text): SessionId | null => {
    const parsed = parseSessionId(raw);
    return parsed.kind === 'ok' ? parsed.value : null;
};

const sentSession = (claim: AgentCallerClaim): Text | null => {
    const typed = claim.session === null ? null : parseText(claim.session);
    const trimmed = typed?.kind === 'ok' ? typed.value.trim() : '';
    return trimmed === '' ? null : textOf(trimmed);
};

const harnessOf = (claim: AgentCallerClaim): HarnessKind | null => {
    const parsed = parseHarnessKind(claim.harness);
    return parsed.kind === 'ok' ? parsed.value : null;
};

export class BoardCallers implements AgentCallers {
    private readonly parts: CallerParts;

    constructor(parts: CallerParts) {
        this.parts = parts;
    }

    resolve(claim: AgentCallerClaim): CallerResolution {
        const sent = sentSession(claim);
        return sent === null ? this.byPane(claim) : this.bySession(claim, claimedSession(sent));
    }

    private bySession(claim: AgentCallerClaim, claimed: SessionId | null): CallerResolution {
        const claude = harnessOf(claim) === 'claude';
        const lane = claude && claimed !== null ? this.laneOfSession(claimed) : null;
        if (lane !== null && lane.session !== null) {
            return this.caller(lane, lane.session, 'matched');
        }
        return refused(claude && this.laneAt(claim) !== null ? 'session-mismatch' : 'not-a-lane');
    }

    private byPane(claim: AgentCallerClaim): CallerResolution {
        if (claim.pane === null || claim.pane.trim() === '') {
            return refused('no-pane');
        }
        const lane = harnessOf(claim) === 'claude' ? this.laneAt(claim) : null;
        if (lane === null) {
            return refused('not-a-lane');
        }
        return lane.session === null ? refused('not-followed') : this.caller(lane, lane.session, 'absent');
    }

    private caller(lane: FollowedSession, session: SessionId, sessionCheck: SessionCheck): CallerResolution {
        const target = this.parts.targets.targetOf(lane.tab, lane);
        return { kind: 'caller', view: lane.tab, pane: lane.pane, session, scope: target.scope, key: target.key, sessionCheck };
    }

    private claudeLanes(): FollowedSession[] {
        return [...this.parts.board().lanes.values()].filter((each) => each.agent === 'claude');
    }

    private laneAt(claim: AgentCallerClaim): FollowedSession | null {
        const pane = claim.pane === null ? null : parsePaneId(claim.pane);
        const lane = pane?.kind === 'ok' ? this.parts.board().lanes.get(pane.value) : undefined;
        return lane !== undefined && lane.agent === 'claude' ? lane : null;
    }

    private laneOfSession(claimed: SessionId): FollowedSession | null {
        const lanes = this.claudeLanes();
        const own = lanes.find((each) => each.session === claimed);
        if (own !== undefined) {
            return own;
        }
        const before = lanes.filter((each) => each.session !== null && claimStanding(this.parts.held.heldBy(each.tab, each.pane), each.session, claimed) === 'superseded');
        return before.length === 1 ? (before[0] ?? null) : null;
    }
}
