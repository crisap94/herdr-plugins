import type { ScopeId, SessionKey } from '#src/contract/ids.ts';
import type { FollowedSession } from '#src/contract/session.ts';
import type { Engine as LegacyEngine } from '#src/recap/application/engine.ts';
import type { FollowSet } from './follow-set.ts';
import { followedOf, legacySessionOf, tabOf } from './translate.ts';

export type Started = Pick<FollowedSession, 'session' | 'cwd'>;

export type Followed = NonNullable<ReturnType<FollowSet['followed']>>;


export interface Rebound {
    readonly scope: ScopeId;
    readonly key: SessionKey;
}

export function sessionStarted(set: FollowSet, legacy: LegacyEngine, target: Rebound, now: Started): void {
    const { scope, key } = target;
    const was = set.followed(scope, key);
    const into = tabOf(scope);
    if (was === undefined || into === null) {
        return;
    }
    const followed = followedOf(was);
    const rebound = followed === null ? null : legacySessionOf(scope, { ...followed, session: now.session, cwd: now.cwd });
    if (rebound === null) {
        return;
    }
    set.follow(scope, key, rebound);
    void legacy.refresh(into, set.lanesOf(scope));
}
