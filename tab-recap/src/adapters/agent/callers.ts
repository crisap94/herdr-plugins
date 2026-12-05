import { parseHarnessKind, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import type { AgentCallers, CallerRefusal, CallerResolution } from '#src/ports/agent-tools.ts';
import type { PaneSessions } from '#src/ports/pane-sessions.ts';
import type { ScopeBook } from '#src/ports/session-scopes.ts';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { claimStanding } from '#src/recap/domain/held-sessions.ts';
import type { Board } from '#src/recap/domain/board.ts';
import { parsePaneId, parseSessionId, type SessionId } from '#src/recap/domain/ids.ts';
import type { AgentCallerClaim } from '#src/wire/agent/contract.ts';

export interface CallerParts {
    readonly board: () => Board;
    readonly targets: Pick<ScopeBook, 'targetOf'>;
    readonly held: PaneSessions;
}

const refused = (reason: CallerRefusal): CallerResolution => ({ kind: 'refused', reason });

const claimedSession = (raw: Text | null): SessionId | null => {
    const parsed = raw === null ? null : parseSessionId(raw);
    return parsed?.kind === 'ok' ? parsed.value : null;
};

type Found = FollowedSession | 'no-pane' | 'not-a-lane';

const sentSession = (raw: Text | null): Text | null => {
    const trimmed = raw === null ? '' : raw.trim();
    return trimmed === '' ? null : textOf(trimmed);
};

export class BoardCallers implements AgentCallers {
    private readonly parts: CallerParts;

    constructor(parts: CallerParts) {
        this.parts = parts;
    }

    resolve(claim: AgentCallerClaim): CallerResolution {
        const lane = this.laneOf(claim);
        if (lane === 'no-pane' || lane === 'not-a-lane') {
            return refused(lane);
        }
        if (lane.session === null) {
            return refused('not-followed');
        }
        const typed = claim.session === null ? null : parseText(claim.session);
        const sent = sentSession(typed?.kind === 'ok' ? typed.value : null);
        const claimed = claimedSession(sent);
        if (sent !== null && this.heldClaim(lane, claimed) === null) {
            return refused('session-mismatch');
        }
        const target = this.parts.targets.targetOf(lane.tab, lane);
        return { kind: 'caller', view: lane.tab, pane: lane.pane, session: lane.session, scope: target.scope, key: target.key, sessionCheck: claimed === null ? 'absent' : 'matched' };
    }

    private laneOf(claim: AgentCallerClaim): Found {
        const sent = [claim.pane, claim.terminal ?? null].filter((each): each is string => each !== null && each.trim() !== '');
        if (sent.length === 0) {
            return 'no-pane';
        }
        const lanes = this.parts.board().lanes;
        const lane = sent.map((each) => parsePaneId(each)).flatMap((pane) => (pane.kind === 'ok' ? [lanes.get(pane.value)] : [])).find((each) => each !== undefined);
        const harness = parseHarnessKind(claim.harness);
        return lane === undefined || harness.kind !== 'ok' || lane.agent !== harness.value || harness.value !== 'claude' ? 'not-a-lane' : lane;
    }

    private heldClaim(lane: FollowedSession, claimed: SessionId | null): SessionId | null {
        if (claimed === null || lane.session === null) {
            return null;
        }
        return claimStanding(this.parts.held.heldBy(lane.tab, lane.pane), lane.session, claimed) === 'refused' ? null : claimed;
    }
}
