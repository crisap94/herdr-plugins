import type { Engine } from '@stateforge-labs/session-ledger';
import { keyOf, ledgerDirectoryOf, ledgerSessionOf, scopeOf } from '#src/engine/engine-adapter.ts';
import type { TabRecaps } from '#src/engine/tab-recaps.ts';
import { parseLine, parseMessage, type Line } from '#src/daemon/slots.ts';
import type { Clock } from '@stateforge-labs/session-ledger';
import type { Observation } from '#src/recap/domain/fold.ts';
import { parseDirectory } from '@stateforge-labs/session-ledger';
import type { FollowedSession } from '#src/recap/domain/lane.ts';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { parseSessionId, type SessionKey, type SessionId, type ScopeId } from '#src/recap/domain/ids.ts';
import type { HookAnswer, HookCall, HookHarness, HookReceiver, HookReply, PreCompactAnswer } from '#src/wire/hooks/contract.ts';
import { PRE_COMPACT_HOLD_REASON } from '#src/wire/hooks/contract.ts';
import type { PreCompactCall, PreCompactReceiver } from '#src/adapters/hooks/endpoint.ts';
import type { IdleClaim } from '@stateforge-labs/session-ledger';
import { turnSignalOf } from '#src/wire/hooks/turn-signal.ts';
import type { PreCompacts } from '#src/adapters/hooks/pre-compacts.ts';
import type { TurnEnds } from '#src/adapters/hooks/turn-ends.ts';
import type { Rebind, RebindMode } from '#src/adapters/hooks/rebind.ts';
import type { ScopeBook, ScopeTarget } from '#src/ports/session-scopes.ts';
import type { AgentCaller } from '#src/ports/agent-tools.ts';
import type { ChangeFeed, FeedMode } from '#src/recap/application/change-feed.ts';

export interface Followed {
    readonly tab: ScopeId;
    readonly pane: SessionKey;
    readonly lane: FollowedSession;
}

export type RestoreMode = 'on' | 'off';

export interface ReceiverDeps {
    followed(harness: HookHarness, session: SessionId): Followed | null;
    lanesOf(tab: ScopeId): readonly FollowedSession[];
    observe(observation: Observation): void;
    recaps: Pick<TabRecaps, 'turnEnded'>;
    engine: Pick<Engine, 'sessionStarted' | 'compacted'>;
    targets?: Pick<ScopeBook, 'targetOf'>;
    turnEnds: TurnEnds;
    preCompacts: PreCompacts;
    claimIdle(lane: FollowedSession): IdleClaim;
    restoreMode(): RestoreMode;
    feed?: Pick<ChangeFeed, 'started' | 'prompted'>;
    feedMode?(): FeedMode;
    rebindMode(): RebindMode;
    rebind: Rebind;
    clock: Clock;
    log(line: Line): void;
}

const NOTHING: HookAnswer = { kind: 'nothing' };
const PRE_COMPACT_NOTHING: PreCompactAnswer = { kind: 'nothing' };

const stopped = (deps: ReceiverDeps, followed: Followed): void => {
    const signal = turnSignalOf(followed.lane, deps.turnEnds.endedAt(followed.pane), deps.clock.now());
    if (signal.kind === 'as-status') {
        deps.observe({ kind: 'status', pane: followed.pane, status: textOf('idle') });
    }
    if (signal.kind === 'direct') {
        deps.recaps.turnEnded(followed.tab, deps.lanesOf(followed.tab), 'turn-ended');
    }
};

const restoreAnswer = async (deps: ReceiverDeps, session: SessionId, scope: ScopeId, key: SessionKey): Promise<HookAnswer> => {
    const facts = await deps.engine.compacted(scope, key);
    if (deps.restoreMode() !== 'on') {
        return NOTHING;
    }
    const held = deps.preCompacts.served(session);
    const text = held.kind === 'offered' ? held.text : facts;
    return held.kind === 'typed' || text === '' ? NOTHING : { kind: 'context', text };
};

const sessionStartedAnswer = (deps: ReceiverDeps, call: HookCall, session: SessionId, scope: ScopeId, key: SessionKey): HookReply => {
    if (call.source === 'compact') {
        return restoreAnswer(deps, session, scope, key);
    }
    const read = call.cwd === null ? null : parseDirectory(call.cwd);
    const cwd = read !== null && read.kind === 'ok' ? ledgerDirectoryOf(read.value) : null;
    deps.engine.sessionStarted(scope, key, { session: ledgerSessionOf(session), cwd });
    return NOTHING;
};

const callerOf = (followed: Followed, session: SessionId, scope: ScopeId, key: SessionKey): AgentCaller => ({
    kind: 'caller',
    view: followed.tab,
    pane: followed.pane,
    session,
    scope,
    key,
    sessionCheck: 'matched',
});

const feedModeOf = (deps: ReceiverDeps): FeedMode => (deps.feed === undefined ? 'off' : (deps.feedMode?.() ?? 'off'));

const promptAnswer = (deps: ReceiverDeps, caller: AgentCaller): HookAnswer => {
    if (deps.feed === undefined || feedModeOf(deps) === 'off') {
        return NOTHING;
    }
    const text = deps.feed.prompted(caller);
    return text === null ? NOTHING : { kind: 'context', text };
};

const feedStarted = (deps: ReceiverDeps, call: HookCall, session: SessionId): void => {
    if (call.kind === 'session-start' && call.source !== 'compact' && feedModeOf(deps) === 'on') {
        deps.feed?.started(session);
    }
};

const rebound = (deps: ReceiverDeps, call: HookCall, session: SessionId): void => {
    if (call.kind === 'session-start' && deps.rebindMode() === 'on') {
        void deps.rebind.rebind(call.harness, session);
    }
};

const preCompactAnswer = (deps: ReceiverDeps, call: PreCompactCall): PreCompactAnswer => {
    if (call.session === null) {
        return PRE_COMPACT_NOTHING;
    }
    const session = parseSessionId(call.session);
    if (session.kind === 'err') {
        return PRE_COMPACT_NOTHING;
    }
    const followed = deps.followed(call.harness ?? 'claude', session.value);
    if (followed === null) {
        return PRE_COMPACT_NOTHING;
    }
    deps.preCompacts.mark(session.value, deps.clock.now());
    if (call.trigger !== 'auto') {
        return PRE_COMPACT_NOTHING;
    }
    return deps.claimIdle(followed.lane) === 'claimed' ? { kind: 'hold', reason: PRE_COMPACT_HOLD_REASON } : PRE_COMPACT_NOTHING;
};

const targetOf = (deps: ReceiverDeps, followed: Followed): ScopeTarget => deps.targets?.targetOf(followed.tab, followed.lane) ?? { scope: followed.tab, key: followed.pane };

interface Placed {
    readonly session: SessionId;
    readonly scope: ScopeId;
    readonly key: SessionKey;
}

const answerOf = (deps: ReceiverDeps, call: HookCall, followed: Followed, placed: Placed): HookReply => {
    const { session, scope, key } = placed;
    switch (call.kind) {
        case 'stop':
            stopped(deps, followed);
            return NOTHING;
        case 'session-start':
            return sessionStartedAnswer(deps, call, session, scope, key);
        case 'pre-compact':
            deps.preCompacts.mark(session, deps.clock.now());
            return NOTHING;
        case 'prompt-submit':
            return promptAnswer(deps, callerOf(followed, session, scope, key));
        default:
            return NOTHING;
    }
};

export function createReceiver(deps: ReceiverDeps): HookReceiver & PreCompactReceiver {
    const route = (call: HookCall): HookReply => {
        if (call.session === null || call.kind === 'other') {
            return NOTHING;
        }
        const session = parseSessionId(call.session);
        if (session.kind === 'err') {
            return NOTHING;
        }
        feedStarted(deps, call, session.value);
        const followed = deps.followed(call.harness, session.value);
        if (followed === null) {
            rebound(deps, call, session.value);
            return NOTHING;
        }
        const target = targetOf(deps, followed);
        const scope = scopeOf(target.scope);
        const key = keyOf(target.key);
        if (scope === null || key === null) {
            return NOTHING;
        }
        return answerOf(deps, call, followed, { session: session.value, scope, key });
    };

    const failHandle = (detail: Text): HookAnswer => {
        deps.log(parseLine(`hook receiver: ${detail}`));
        return NOTHING;
    };

    const settleAnswer = async (pending: Promise<HookAnswer>): Promise<HookAnswer> => {
        try {
            return await pending;
        } catch (error) {
            return failHandle(textOf(parseMessage(error)));
        }
    };

    return {
        handle: (call: HookCall): HookReply => {
            try {
                const answer = route(call);
                return answer instanceof Promise ? settleAnswer(answer) : answer;
            } catch (error) {
                return failHandle(textOf(parseMessage(error)));
            }
        },
        preCompact: (call: PreCompactCall): PreCompactAnswer => {
            try {
                return preCompactAnswer(deps, call);
            } catch (error) {
                deps.log(parseLine(`hook receiver: ${parseMessage(error)}`));
                return PRE_COMPACT_NOTHING;
            }
        },
    };
}
