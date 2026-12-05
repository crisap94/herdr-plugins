import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { HeldSession } from '#src/recap/domain/held-sessions.ts';

export interface PaneSessions {
    heldBy(view: ScopeId, pane: SessionKey): readonly HeldSession[];
}
