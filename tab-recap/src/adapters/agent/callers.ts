import { parseHarnessKind, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import type { AgentCallers, CallerRefusal, CallerResolution, SessionCheck } from '#src/ports/agent-tools.ts';
import type { PaneSessions } from '#src/ports/pane-sessions.ts';
import type { ScopeBook } from '#src/ports/session-scopes.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { claimStanding } from '#src/recap/domain/held-sessions.ts';
import type { Board } from '#src/recap/domain/board.ts';
import { parsePaneId, parseSessionId, type HarnessKind, type SessionId } from '#src/recap/domain/ids.ts';
import type { AgentCallerClaim } from '#src/wire/agent/contract.ts';
import { parseAgentHarness } from './install.ts';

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
    return parsed.kind === 'ok' && parseAgentHarness(textOf(parsed.value)) !== null ? parsed.value : null;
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
        const harness = harnessOf(claim);
        const lane = harness !== null && claimed !== null ? this.laneOfSession(harness, claimed) : null;
        if (lane !== null && lane.session !== null) {
            return this.caller(lane, lane.session, 'matched');
        }
        return refused(harness !== null && this.laneAt(claim, harness) !== null ? 'session-mismatch' : 'not-a-lane');
    }

    private byPane(claim: AgentCallerClaim): CallerResolution {
        if (claim.pane === null || claim.pane.trim() === '') {
            return refused('no-pane');
        }
        const harness = harnessOf(claim);
        const lane = harness !== null ? this.laneAt(claim, harness) : null;
        if (lane === null) {
            return refused('not-a-lane');
        }
        return lane.session === null ? refused('not-followed') : this.caller(lane, lane.session, 'absent');
    }

    private caller(lane: FollowedSession, session: SessionId, sessionCheck: SessionCheck): CallerResolution {
        const target = this.parts.targets.targetOf(lane.tab, lane);
        return { kind: 'caller', view: lane.tab, pane: lane.pane, session, scope: target.scope, key: target.key, sessionCheck };
    }

    private lanesOfHarness(harness: HarnessKind): FollowedSession[] {
        return [...this.parts.board().lanes.values()].filter((each) => each.agent === harness);
    }

    private laneAt(claim: AgentCallerClaim, harness: HarnessKind): FollowedSession | null {
        const pane = claim.pane === null ? null : parsePaneId(claim.pane);
        const lane = pane?.kind === 'ok' ? this.parts.board().lanes.get(pane.value) : undefined;
        return lane !== undefined && lane.agent === harness ? lane : null;
    }

    private laneOfSession(harness: HarnessKind, claimed: SessionId): FollowedSession | null {
        const lanes = this.lanesOfHarness(harness);
        const own = lanes.find((each) => each.session === claimed);
        if (own !== undefined) {
            return own;
        }
        const before = lanes.filter((each) => each.session !== null && claimStanding(this.parts.held.heldBy(each.tab, each.pane), each.session, claimed) === 'superseded');
        return before.length === 1 ? (before[0] ?? null) : null;
    }
}
